-- Conferência física de estoque: contagem manual × saldo do ERP no mesmo instante.
-- Só lê as tabelas do ERP (espelho). Grava apenas nas tabelas próprias do módulo (cf_*); nada volta para o ERP.
--
-- Quantidade esperada = saldo do ERP no instante da contagem do item, pela linha do tempo do estoque
-- (erp_mercadoria_estoque_historico): o "novo saldo" do último movimento até aquele instante. O ERP já aplica nesse
-- saldo todas as movimentações (compras, vendas, devoluções, transferências, ajustes), então nenhuma é somada duas
-- vezes. Sem movimento até o instante: o "saldo anterior" do primeiro movimento depois; sem nenhum movimento: o saldo
-- atual. Contagem feita depois da última leitura da linha do tempo fica "provisória" até a próxima sincronização.

create table if not exists public.cf_conferencia (
  id bigserial primary key,
  titulo text not null,
  origem jsonb not null default '{}'::jsonb,
  status text not null default 'nao_iniciada'
    check (status in ('nao_iniciada', 'em_andamento', 'finalizada', 'finalizada_divergencias')),
  local bigint not null default 1,
  criado_por text,
  criado_em timestamptz not null default now(),
  iniciado_em timestamptz,
  finalizado_em timestamptz,
  finalizado_por text,
  observacao text
);

create table if not exists public.cf_item (
  id bigserial primary key,
  conferencia_id bigint not null references public.cf_conferencia (id) on delete cascade,
  idmercadoriavariacao bigint not null,
  descricao text,
  codigobarras text,
  grupo text,
  setor text,
  idfornecedor bigint,
  fornecedor text,
  iddocumento_entrada bigint,
  nota text,
  data_entrada timestamptz,
  qtd_recebida numeric,
  qtd_fisica numeric check (qtd_fisica is null or qtd_fisica >= 0),
  contado_em timestamptz,
  contado_por text,
  qtd_esperada numeric,
  saldo_fonte text,
  saldo_provisorio boolean not null default false,
  custo_unitario numeric,
  unique (conferencia_id, idmercadoriavariacao)
);
create index if not exists cf_item_conf_idx on public.cf_item (conferencia_id);
create index if not exists cf_item_contado_idx on public.cf_item (contado_em);
create index if not exists cf_item_var_idx on public.cf_item (idmercadoriavariacao);

create table if not exists public.cf_alteracao (
  id bigserial primary key,
  conferencia_id bigint not null references public.cf_conferencia (id) on delete cascade,
  item_id bigint references public.cf_item (id) on delete cascade,
  campo text not null,
  anterior text,
  novo text,
  motivo text,
  por text,
  em timestamptz not null default now()
);
create index if not exists cf_alteracao_conf_idx on public.cf_alteracao (conferencia_id, em);

alter table public.cf_conferencia enable row level security;
alter table public.cf_item enable row level security;
alter table public.cf_alteracao enable row level security;

-- Saldo do ERP de cada item num instante (linha do tempo do estoque).
create or replace function public.cf_saldo_em(p_ids bigint[], p_em timestamptz, p_local bigint default 1)
returns table (idmercadoriavariacao bigint, saldo numeric, fonte text)
language sql stable security definer set search_path = public, pg_catalog as $$
  select i.id,
         coalesce(antes.qtdnovosaldo, depois.qtdsaldoatual, e.qtdsaldo),
         case when antes.qtdnovosaldo is not null then 'movimento_anterior'
              when depois.qtdsaldoatual is not null then 'movimento_posterior'
              when e.qtdsaldo is not null then 'saldo_atual' end
    from unnest(p_ids) as i(id)
    left join lateral (select h.qtdnovosaldo from public.erp_mercadoria_estoque_historico h
                        where h.idmercadoriavariacao = i.id and h._idlocalestoque = p_local and h.sync_deleted_at is null and h.datahora <= p_em
                        order by h._idhistorico desc limit 1) antes on true
    left join lateral (select h.qtdsaldoatual from public.erp_mercadoria_estoque_historico h
                        where h.idmercadoriavariacao = i.id and h._idlocalestoque = p_local and h.sync_deleted_at is null and h.datahora > p_em
                        order by h._idhistorico asc limit 1) depois on true
    left join public.erp_mercadoria_estoque e
      on e._idmercadoriavariacao = i.id and e._idlocalestoque = p_local and e._idempresa = 1 and e.sync_deleted_at is null
$$;

-- Recalcula a quantidade esperada dos itens contados de uma conferência ainda não finalizada.
create or replace function public.cf_recalcular(p_conf bigint)
returns void
language plpgsql volatile security definer set search_path = public, pg_catalog as $$
declare
  v_status text; v_sync timestamptz;
begin
  select status into v_status from public.cf_conferencia where id = p_conf;
  if v_status is null or v_status in ('finalizada', 'finalizada_divergencias') then return; end if;
  select last_synced_at into v_sync from public.sync_state where dataset = 'mercadoria_estoque_historico';
  with calc as (
    select it.id, s.saldo, s.fonte, it.contado_em
      from public.cf_item it
      join public.cf_conferencia c on c.id = it.conferencia_id
      cross join lateral public.cf_saldo_em(array[it.idmercadoriavariacao], it.contado_em, c.local) s
     where it.conferencia_id = p_conf and it.contado_em is not null
  )
  update public.cf_item t
     set qtd_esperada = calc.saldo, saldo_fonte = calc.fonte,
         saldo_provisorio = (v_sync is null or calc.contado_em > v_sync)
    from calc
   where t.id = calc.id;
end $$;

-- Cria a conferência a partir das entradas (nota, fornecedor, período, categoria) e/ou de produtos escolhidos.
-- p: { titulo, nota (iddocumento), fornecedor (idfornecedor), de, ate (data de entrada), grupo (idgrupo),
--      setor (setor comercial), ids [idmercadoriavariacao], so_com_saldo (bool) }
create or replace function public.cf_criar(p jsonb, p_quem text)
returns jsonb
language plpgsql volatile security definer set search_path = public, pg_catalog as $$
declare
  v_id bigint; v_n int;
  v_nota bigint := nullif(p->>'nota', '')::bigint;
  v_forn bigint := nullif(p->>'fornecedor', '')::bigint;
  v_de date := nullif(p->>'de', '')::date;
  v_ate date := nullif(p->>'ate', '')::date;
  v_grupo bigint := nullif(p->>'grupo', '')::bigint;
  v_setor text := nullif(p->>'setor', '');
  v_ids bigint[] := coalesce((select array_agg(x::bigint) from jsonb_array_elements_text(coalesce(p->'ids', '[]'::jsonb)) x), '{}');
  v_saldo boolean := coalesce((p->>'so_com_saldo')::boolean, false);
  v_por_entrada boolean := v_nota is not null or v_forn is not null or v_de is not null or v_ate is not null;
begin
  if coalesce(trim(p->>'titulo'), '') = '' then raise exception 'Dê um nome para a conferência.'; end if;
  if not v_por_entrada and v_grupo is null and v_setor is null and cardinality(v_ids) = 0 then
    raise exception 'Escolha uma nota, um fornecedor, um período de entrada, uma categoria ou produtos.';
  end if;

  insert into public.cf_conferencia (titulo, origem, criado_por) values (trim(p->>'titulo'), p - 'titulo', p_quem) returning id into v_id;

  with entradas as (
    select c.idmercadoriavariacao, c.iddocumento, c.datahora, c.idfornecedor, sum(c.qtdestoque) as qtd
      from public.vw_compra_item c
     where v_por_entrada
       and (v_nota is null or c.iddocumento = v_nota)
       and (v_forn is null or c.idfornecedor = v_forn)
       and (v_de is null or c.data >= v_de)
       and (v_ate is null or c.data <= v_ate)
     group by 1, 2, 3, 4
  ), escolhidos as (
    select distinct on (e.idmercadoriavariacao) e.idmercadoriavariacao, e.iddocumento, e.datahora, e.idfornecedor, e.qtd
      from entradas e order by e.idmercadoriavariacao, e.datahora desc
  ), alvo as (
    select idmercadoriavariacao from escolhidos
    union
    select unnest(v_ids)
    union
    select v._idmercadoriavariacao
      from public.erp_mercadoria_variacao v join public.erp_mercadoria m on m._idmercadoria = v.idmercadoria
      left join public.cad_setor_comercial sc on sc.idmercadoriavariacao = v._idmercadoriavariacao
     where not v_por_entrada and v.sync_deleted_at is null and (v_grupo is not null or v_setor is not null)
       and (v_grupo is null or m.idgrupo = v_grupo) and (v_setor is null or sc.setor = v_setor)
  ), ultima as ( -- última entrada de cada produto (para quem não veio de uma entrada filtrada)
    select distinct on (c.idmercadoriavariacao) c.idmercadoriavariacao, c.iddocumento, c.datahora, c.idfornecedor, c.qtdestoque as qtd
      from public.vw_compra_item c join alvo a using (idmercadoriavariacao)
     order by c.idmercadoriavariacao, c.datahora desc
  ), linhas as (
    select a.idmercadoriavariacao, coalesce(e.iddocumento, u.iddocumento) as iddoc, coalesce(e.datahora, u.datahora) as data_entrada,
           coalesce(e.idfornecedor, u.idfornecedor) as idforn, coalesce(e.qtd, u.qtd) as qtd
      from alvo a left join escolhidos e using (idmercadoriavariacao) left join ultima u using (idmercadoriavariacao)
  )
  insert into public.cf_item (conferencia_id, idmercadoriavariacao, descricao, codigobarras, grupo, setor, idfornecedor, fornecedor,
                              iddocumento_entrada, nota, data_entrada, qtd_recebida)
  select v_id, l.idmercadoriavariacao, coalesce(nullif(trim(v.descricao), ''), m.descricao), v.codigobarras, g.descricao, sc.setor, l.idforn,
         nullif(trim(concat_ws(' ', pe.nome, pe.sobrenome)), ''), l.iddoc, d.numero, l.data_entrada, l.qtd
    from linhas l
    join public.erp_mercadoria_variacao v on v._idmercadoriavariacao = l.idmercadoriavariacao
    left join public.erp_mercadoria m on m._idmercadoria = v.idmercadoria
    left join public.erp_mercadoria_grupo g on g._idgrupo = m.idgrupo
    left join public.cad_setor_comercial sc on sc.idmercadoriavariacao = l.idmercadoriavariacao
    left join public.erp_pessoa pe on pe._idpessoa = l.idforn
    left join public.erp_documento d on d._iddocumento = l.iddoc
   where not v_saldo or exists (select 1 from public.erp_mercadoria_estoque e where e._idmercadoriavariacao = l.idmercadoriavariacao
                                   and e._idlocalestoque = 1 and e._idempresa = 1 and e.sync_deleted_at is null and e.qtdsaldo > 0)
  on conflict (conferencia_id, idmercadoriavariacao) do nothing;

  get diagnostics v_n = row_count;
  if v_n = 0 then
    delete from public.cf_conferencia where id = v_id;
    raise exception 'Nenhum produto encontrado com esses filtros.';
  end if;
  if v_n > 3000 then
    delete from public.cf_conferencia where id = v_id;
    raise exception 'São % produtos: divida em conferências menores (até 3.000).', v_n;
  end if;
  insert into public.cf_alteracao (conferencia_id, campo, novo, por) values (v_id, 'criacao', v_n || ' produtos', p_quem);
  return jsonb_build_object('id', v_id, 'itens', v_n);
end $$;

-- Registra (ou corrige) a quantidade física de um item.
-- Conferência aberta: a recontagem muda o instante da contagem e a quantidade esperada é recalculada; o valor anterior
-- fica no histórico. Conferência finalizada: exige motivo, mantém o instante e a esperada congelados e registra a correção.
create or replace function public.cf_contar(p_item bigint, p_qtd numeric, p_quem text, p_motivo text default null)
returns jsonb
language plpgsql volatile security definer set search_path = public, pg_catalog as $$
declare
  it public.cf_item; c public.cf_conferencia; v_custo numeric; v_final boolean;
begin
  select * into it from public.cf_item where id = p_item for update;
  if it.id is null then raise exception 'Item não encontrado.'; end if;
  select * into c from public.cf_conferencia where id = it.conferencia_id for update;
  if p_qtd is not null and p_qtd < 0 then raise exception 'A quantidade física não pode ser negativa.'; end if;
  v_final := c.status in ('finalizada', 'finalizada_divergencias');
  if v_final and coalesce(trim(p_motivo), '') = '' then raise exception 'Conferência finalizada: informe o motivo da correção.'; end if;
  if v_final and p_qtd is null then raise exception 'Conferência finalizada: a quantidade não pode ficar em branco.'; end if;
  if it.qtd_fisica is not distinct from p_qtd then return jsonb_build_object('ok', true, 'sem_mudanca', true); end if;

  if it.qtd_fisica is not null or v_final then
    insert into public.cf_alteracao (conferencia_id, item_id, campo, anterior, novo, motivo, por)
    values (c.id, it.id, 'qtd_fisica', it.qtd_fisica::text, p_qtd::text, nullif(trim(p_motivo), ''), p_quem);
  end if;

  if v_final then
    update public.cf_item set qtd_fisica = p_qtd where id = it.id;
    update public.cf_conferencia set status = case when exists (
        select 1 from public.cf_item x where x.conferencia_id = c.id and x.qtd_fisica is distinct from x.qtd_esperada)
      then 'finalizada_divergencias' else 'finalizada' end where id = c.id;
  else
    select coalesce(nullif(mc.valcustomedio, 0), mc.valcusto) into v_custo from public.erp_mercadoria_custo mc
     where mc._idmercadoriavariacao = it.idmercadoriavariacao and mc._idempresa = 1 and mc.sync_deleted_at is null limit 1;
    update public.cf_item set qtd_fisica = p_qtd,
           contado_em = case when p_qtd is null then null else now() end,
           contado_por = case when p_qtd is null then null else p_quem end,
           qtd_esperada = case when p_qtd is null then null else qtd_esperada end,
           custo_unitario = coalesce(v_custo, custo_unitario)
     where id = it.id;
    if c.status = 'nao_iniciada' then update public.cf_conferencia set status = 'em_andamento', iniciado_em = now() where id = c.id; end if;
    perform public.cf_recalcular(c.id);
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- Finaliza: sem pendentes e sem saldo provisório. Congela as quantidades esperadas.
create or replace function public.cf_finalizar(p_conf bigint, p_quem text)
returns jsonb
language plpgsql volatile security definer set search_path = public, pg_catalog as $$
declare
  c public.cf_conferencia; v_pend int; v_prov int; v_sem int; v_div int;
begin
  select * into c from public.cf_conferencia where id = p_conf for update;
  if c.id is null then raise exception 'Conferência não encontrada.'; end if;
  if c.status in ('finalizada', 'finalizada_divergencias') then raise exception 'Esta conferência já foi finalizada.'; end if;
  perform public.cf_recalcular(p_conf);
  select count(*) filter (where qtd_fisica is null), count(*) filter (where qtd_fisica is not null and saldo_provisorio),
         count(*) filter (where qtd_fisica is not null and qtd_esperada is null),
         count(*) filter (where qtd_fisica is distinct from qtd_esperada)
    into v_pend, v_prov, v_sem, v_div from public.cf_item where conferencia_id = p_conf;
  if v_pend > 0 then raise exception 'Ainda há % produtos pendentes. Conte todos antes de finalizar.', v_pend; end if;
  if v_prov > 0 then raise exception '% produtos foram contados depois da última leitura do estoque do ERP. Aguarde a próxima sincronização (até 30 minutos) e finalize de novo.', v_prov; end if;
  if v_sem > 0 then raise exception '% produtos não têm saldo no ERP para comparar.', v_sem; end if;
  update public.cf_conferencia set status = case when v_div > 0 then 'finalizada_divergencias' else 'finalizada' end,
         finalizado_em = now(), finalizado_por = p_quem where id = p_conf;
  -- As contagens também alimentam a Conciliação (acurácia) e a Prevenção de perdas, com o saldo do mesmo instante.
  insert into public.cnt_contagem (idmercadoriavariacao, qtd_contada, qtd_sistema, custo_unitario, classe, observacao, contado_por, contado_em)
  select i.idmercadoriavariacao, i.qtd_fisica, i.qtd_esperada, i.custo_unitario, coalesce(a.classe, 'C'),
         left('Conferência física nº ' || p_conf || ': ' || c.titulo, 300), i.contado_por, i.contado_em
    from public.cf_item i left join public.mv_produto_abc a on a.idmercadoriavariacao = i.idmercadoriavariacao
   where i.conferencia_id = p_conf;
  insert into public.cf_alteracao (conferencia_id, campo, novo, por) values (p_conf, 'finalizacao', case when v_div > 0 then v_div || ' divergências' else 'sem divergências' end, p_quem);
  return jsonb_build_object('ok', true, 'divergencias', v_div);
end $$;

-- Movimentações do item entre a entrada e a contagem (para mostrar como a esperada foi formada).
create or replace function public.cf_movimentos(p_item bigint)
returns jsonb
language sql stable security definer set search_path = public, pg_catalog as $$
  with it as (select i.*, c.local from public.cf_item i join public.cf_conferencia c on c.id = i.conferencia_id where i.id = p_item),
  mov as (
    select m.tipo, m.operacao, m.datahora, m.quantidade, m.antes, m.depois, m.documento
      from public.vw_log_movimento m, it
     where m.origem = 'estoque' and m.idmercadoriavariacao = it.idmercadoriavariacao and m.idlocal = it.local
       and not coalesce(m.cancelado, false)
       and m.datahora >= coalesce(it.data_entrada, it.contado_em - interval '30 days', now() - interval '30 days')
       and m.datahora <= coalesce(it.contado_em, now())
  )
  select jsonb_build_object(
    'resumo', coalesce((select jsonb_agg(jsonb_build_object('tipo', tipo, 'movimentos', n, 'quantidade', q) order by tipo)
                          from (select tipo, count(*) n, sum(quantidade) q from mov group by tipo) r), '[]'::jsonb),
    'movimentos', coalesce((select jsonb_agg(to_jsonb(x) order by x.datahora desc) from (select * from mov order by datahora desc limit 200) x), '[]'::jsonb))
$$;

-- Itens com a situação calculada (Conforme, Falta, Sobra, Pendente, Sem saldo) e o valor da diferença.
create or replace view public.cf_item_v with (security_invoker = true) as
select i.*, c.titulo, c.status, c.criado_em as conferencia_criada_em, c.finalizado_em,
       case when i.qtd_fisica is null then 'pendente'
            when i.qtd_esperada is null then 'sem_saldo'
            when i.qtd_fisica = i.qtd_esperada then 'conforme'
            when i.qtd_fisica < i.qtd_esperada then 'falta'
            else 'sobra' end as situacao,
       i.qtd_fisica - i.qtd_esperada as diferenca,
       round((i.qtd_fisica - i.qtd_esperada) * i.custo_unitario, 2) as valor_diferenca
  from public.cf_item i join public.cf_conferencia c on c.id = i.conferencia_id;

-- Resumo de cada conferência para a lista.
create or replace view public.cf_conferencia_v with (security_invoker = true) as
select c.*,
       count(i.id) as itens,
       count(i.id) filter (where i.qtd_fisica is not null) as contados,
       count(i.id) filter (where i.qtd_fisica is null) as pendentes,
       count(i.id) filter (where i.qtd_fisica is not null and i.qtd_fisica = i.qtd_esperada) as conformes,
       count(i.id) filter (where i.qtd_fisica < i.qtd_esperada) as faltas,
       count(i.id) filter (where i.qtd_fisica > i.qtd_esperada) as sobras,
       coalesce(sum(i.qtd_esperada - i.qtd_fisica) filter (where i.qtd_fisica < i.qtd_esperada), 0) as unidades_falta,
       coalesce(sum(i.qtd_fisica - i.qtd_esperada) filter (where i.qtd_fisica > i.qtd_esperada), 0) as unidades_sobra,
       round(coalesce(sum((i.qtd_fisica - i.qtd_esperada) * i.custo_unitario) filter (where i.qtd_fisica is distinct from i.qtd_esperada and i.qtd_fisica is not null), 0), 2) as valor_diferenca,
       max(i.contado_em) as ultima_contagem
  from public.cf_conferencia c left join public.cf_item i on i.conferencia_id = c.id
 group by c.id;

do $$
declare f text;
begin
  foreach f in array array['public.cf_saldo_em(bigint[], timestamptz, bigint)', 'public.cf_recalcular(bigint)', 'public.cf_criar(jsonb, text)',
                           'public.cf_contar(bigint, numeric, text, text)', 'public.cf_finalizar(bigint, text)', 'public.cf_movimentos(bigint)'] loop
    execute format('revoke execute on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke execute on function %s from anon', f); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke execute on function %s from authenticated', f); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function %s to service_role', f); end if;
  end loop;
end $$;
