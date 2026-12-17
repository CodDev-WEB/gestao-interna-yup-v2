-- Log de movimentações: inclui os ajustes de lote. Até aqui o log só lia o histórico de saldo total do item;
-- o saldo por lote só aparecia (como foto atual) dentro do produto. Agora o sync traz o histórico de saldos por
-- lote do ERP (mercadoria_estoque_lote_historico) e o log mostra:
--   * tipo 'ajuste_lote': mudança no saldo de um lote sem movimento no estoque total (troca de lote, acerto
--     de saldo ou validade do lote), com lote, validade, observação do ERP e saldo do lote antes e depois;
--   * campo 'lote' (no resultado de log_movimentos) nos movimentos normais (vendas, entradas, ajustes), com os lotes envolvidos.
-- Idempotente.

create table if not exists public.erp_mercadoria_estoque_lote_historico (
  _idhistorico bigint not null,
  sync_seen_at timestamptz not null default now(),
  sync_deleted_at timestamptz,
  primary key (_idhistorico)
);
alter table public.erp_mercadoria_estoque_lote_historico add column if not exists iddocumento bigint;
alter table public.erp_mercadoria_estoque_lote_historico add column if not exists idlocalestoque bigint;
alter table public.erp_mercadoria_estoque_lote_historico add column if not exists idmercadoriavariacao bigint;
alter table public.erp_mercadoria_estoque_lote_historico add column if not exists datahora timestamptz;
alter table public.erp_mercadoria_estoque_lote_historico add column if not exists lote text;
alter table public.erp_mercadoria_estoque_lote_historico add column if not exists dtentrada date;
alter table public.erp_mercadoria_estoque_lote_historico add column if not exists dtvalidade date;
alter table public.erp_mercadoria_estoque_lote_historico add column if not exists qtdsaldoatual numeric;
alter table public.erp_mercadoria_estoque_lote_historico add column if not exists qtdnovosaldo numeric;
alter table public.erp_mercadoria_estoque_lote_historico add column if not exists observacao text;
alter table public.erp_mercadoria_estoque_lote_historico enable row level security;
create index if not exists erp_mercadoria_estoque_lote_historico_seen_idx on public.erp_mercadoria_estoque_lote_historico (sync_seen_at);
create index if not exists erp_mercadoria_estoque_lote_historico_ix1 on public.erp_mercadoria_estoque_lote_historico (idmercadoriavariacao, datahora);
create index if not exists erp_mercadoria_estoque_lote_historico_ix2 on public.erp_mercadoria_estoque_lote_historico (datahora);

create index if not exists erp_mercadoria_estoque_historico_docitem on public.erp_mercadoria_estoque_historico (_iddocumento, idmercadoriavariacao);
create index if not exists erp_mercadoria_estoque_lote_historico_doc on public.erp_mercadoria_estoque_lote_historico (iddocumento, idmercadoriavariacao);

create or replace view public.vw_log_movimento with (security_invoker = true) as
select 'e' || h.idh || '-' || h._iddocumento || '-' || h._idlocalestoque as id,
       'estoque'::text as origem,
       h.datahora,
       h.idmercadoriavariacao,
       h._idlocalestoque as idlocal,
       case
         when d._iddocumento is null then 'outro'
         when d.tipomovimento = 'S' and d.tipomovimentofinanceiro = 'R' then 'venda'
         when d.modelo = 'TM' then 'devolucao'
         when d.tipomovimento = 'E' and d.tipomovimentofinanceiro = 'P' then 'entrada'
         when d.modelo = 'IM' then 'implantacao'
         when d.modelo = 'AS' then 'ajuste'
         when d.tipomovimento = 'E' then 'outra_entrada'
         when d.tipomovimento = 'S' then 'outra_saida'
         else 'outro' end as tipo,
       case
         when d._iddocumento is null then 'Movimento sem documento no sistema'
         when d.modelo = 'AS' then 'Ajuste de estoque (' || case when d.tipomovimento = 'E' then 'entrada' else 'saída' end || ')'
         when d.modelo = 'IM' then 'Implantação de estoque'
         when d.modelo in ('LA', 'LS') and n.descricao is null then 'Lançamento manual de ' || case when d.tipomovimento = 'E' then 'entrada' else 'saída' end
         else coalesce(upper(left(n.descricao, 1)) || lower(substring(n.descricao from 2)), d.modelo || ' ' || d.tipomovimento) end as operacao,
       d.status = 'C' as cancelado,
       h.antes,
       h.depois,
       h.quantidade,
       d._iddocumento as iddocumento,
       nullif(trim(concat_ws(' ', d.modelo, d.numero)), '') as documento,
       d.idusuario,
       coalesce(un.nome, case when d.idusuario is not null then 'Usuário nº ' || d.idusuario end) as usuario,
       d.idpessoa,
       nullif(trim(concat_ws(' ', pp.nome, pp.sobrenome)), '') as pessoa,
       it.valor,
       it.vendedora,
       h.registros
  -- O ERP grava uma linha por bipe/alteração (12 unidades bipadas = 12 linhas de -1): junta por documento e item.
  from (select x._iddocumento, x._idlocalestoque, x.idmercadoriavariacao, max(x.datahora) as datahora, min(x._idhistorico) as idh, count(*) as registros,
               (array_agg(x.qtdsaldoatual order by x.datahora, x._idhistorico))[1] as antes,
               (array_agg(x.qtdnovosaldo order by x.datahora desc, x._idhistorico desc))[1] as depois,
               sum(x.qtdnovosaldo - x.qtdsaldoatual) as quantidade
          from public.erp_mercadoria_estoque_historico x
         group by x._iddocumento, x._idlocalestoque, x.idmercadoriavariacao) h
  left join public.erp_documento d on d._iddocumento = h._iddocumento
  left join public.erp_natureza_operacao n on n._idnatureza = d.idnaturezaoperacao and n._idempresa = d.idempresa
  -- documento.idusuario é o usuário do ERP (não a pessoa): nome pelo funcionário ligado ou pelo login.
  left join public.vw_usuario_nome un on un.idusuario = d.idusuario
  left join public.erp_pessoa pp on pp._idpessoa = d.idpessoa
  left join lateral (
    select sum(dm.valtotalliquido) as valor,
           max(nullif(trim(concat_ws(' ', pf.nome, pf.sobrenome)), '')) as vendedora
      from public.erp_documento_mercadoria dm
      left join public.erp_pessoa pf on pf._idpessoa = dm.idpessoafuncionario
     where dm._iddocumento = h._iddocumento and dm.idmercadoriavariacao = h.idmercadoriavariacao) it on true
union all
select 'p' || t._idhistorico || '-' || t._idtabela,
       'preco', t.datahora, t._idmercadoriavariacao, null, 'preco',
       'Mudança de preço de venda' || case when t._idtabela <> 1 then ' (tabela ' || t._idtabela || ')' else '' end,
       false, t.valprecotual, t.valpreconovo, t.valpreconovo - t.valprecotual,
       null, null, t.idusuarioalteracao, coalesce((select un2.nome from public.vw_usuario_nome un2 where un2.idusuario = t.idusuarioalteracao), nullif(trim(t.nomeusuarioalteracao), '')), null, null, null, null, 1::bigint
  from public.erp_mercadoria_tabela_preco_historico t
union all
-- Ajustes de lote: mudança de saldo de um lote que não mexeu no estoque total do item (sem documento, ou com
-- documento que não aparece no histórico de saldos): troca de lote, correção de validade, acerto do saldo do lote.
select 'l' || g.idh || '-' || g.idlocalestoque,
       'lote', g.datahora, g.idmercadoriavariacao, g.idlocalestoque, 'ajuste_lote',
       'Ajuste do lote ' || coalesce(nullif(trim(g.lote), ''), 'sem número')
         || coalesce(' (validade ' || to_char(g.dtvalidade, 'DD/MM/YYYY') || ')', '')
         || case when g.quantidade > 0 then ': entrou no lote' when g.quantidade < 0 then ': saiu do lote' else ': só dados do lote' end
         || coalesce(' · ' || g.observacao, ''),
       coalesce(d.status = 'C', false), g.antes, g.depois, g.quantidade,
       d._iddocumento, nullif(trim(concat_ws(' ', d.modelo, d.numero)), ''),
       d.idusuario, coalesce(un.nome, case when d.idusuario is not null then 'Usuário nº ' || d.idusuario end),
       d.idpessoa, nullif(trim(concat_ws(' ', pp.nome, pp.sobrenome)), ''), null, null, g.registros
  from (select x.idmercadoriavariacao, x.idlocalestoque, x.lote, max(x.iddocumento) as iddocumento, max(x.datahora) as datahora,
               min(x._idhistorico) as idh, count(*) as registros, max(x.dtvalidade) as dtvalidade,
               string_agg(distinct nullif(trim(x.observacao), ''), ' / ') as observacao,
               (array_agg(x.qtdsaldoatual order by x.datahora, x._idhistorico))[1] as antes,
               (array_agg(x.qtdnovosaldo order by x.datahora desc, x._idhistorico desc))[1] as depois,
               sum(x.qtdnovosaldo - x.qtdsaldoatual) as quantidade
          from public.erp_mercadoria_estoque_lote_historico x
         where not exists (select 1 from public.erp_mercadoria_estoque_historico e
                            where coalesce(x.iddocumento, 0) <> 0 and e._iddocumento = x.iddocumento and e.idmercadoriavariacao = x.idmercadoriavariacao)
         -- Sem documento: cada registro é um ajuste; com documento: junta por documento, local, item e lote.
         group by x.idmercadoriavariacao, x.idlocalestoque, x.lote, case when coalesce(x.iddocumento, 0) = 0 then -x._idhistorico else x.iddocumento end) g
  left join public.erp_documento d on d._iddocumento = nullif(g.iddocumento, 0)
  left join public.vw_usuario_nome un on un.idusuario = d.idusuario
  left join public.erp_pessoa pp on pp._idpessoa = d.idpessoa;

create or replace function public.log_movimentos(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_catalog as $$
declare
  v bigint := nullif(p->>'variacao', '')::bigint;
  de timestamptz := coalesce((nullif(p->>'de', '')::date)::timestamp at time zone 'America/Belem', '-infinity');
  ate timestamptz := coalesce(((nullif(p->>'ate', '')::date) + 1)::timestamp at time zone 'America/Belem', 'infinity');
  p_tipo text := nullif(p->>'tipo', '');
  p_usuario bigint := nullif(p->>'usuario', '')::bigint;
  busca text := nullif(trim(p->>'busca'), '');
  limite int := least(greatest(coalesce((p->>'limite')::int, 50), 1), 500);
  desloc int := greatest(coalesce((p->>'offset')::int, 0), 0);
  linhas jsonb; total bigint;
begin
  -- Mesmo conteúdo de vw_log_movimento, mas com item e período filtrados antes de juntar (rápido).
  with l as (
select 'e' || h.idh || '-' || h._iddocumento || '-' || h._idlocalestoque as id,
       'estoque'::text as origem,
       h.datahora,
       h.idmercadoriavariacao,
       h._idlocalestoque as idlocal,
       case
         when d._iddocumento is null then 'outro'
         when d.tipomovimento = 'S' and d.tipomovimentofinanceiro = 'R' then 'venda'
         when d.modelo = 'TM' then 'devolucao'
         when d.tipomovimento = 'E' and d.tipomovimentofinanceiro = 'P' then 'entrada'
         when d.modelo = 'IM' then 'implantacao'
         when d.modelo = 'AS' then 'ajuste'
         when d.tipomovimento = 'E' then 'outra_entrada'
         when d.tipomovimento = 'S' then 'outra_saida'
         else 'outro' end as tipo,
       case
         when d._iddocumento is null then 'Movimento sem documento no sistema'
         when d.modelo = 'AS' then 'Ajuste de estoque (' || case when d.tipomovimento = 'E' then 'entrada' else 'saída' end || ')'
         when d.modelo = 'IM' then 'Implantação de estoque'
         when d.modelo in ('LA', 'LS') and n.descricao is null then 'Lançamento manual de ' || case when d.tipomovimento = 'E' then 'entrada' else 'saída' end
         else coalesce(upper(left(n.descricao, 1)) || lower(substring(n.descricao from 2)), d.modelo || ' ' || d.tipomovimento) end as operacao,
       d.status = 'C' as cancelado,
       h.antes,
       h.depois,
       h.quantidade,
       d._iddocumento as iddocumento,
       nullif(trim(concat_ws(' ', d.modelo, d.numero)), '') as documento,
       d.idusuario,
       coalesce(un.nome, case when d.idusuario is not null then 'Usuário nº ' || d.idusuario end) as usuario,
       d.idpessoa,
       nullif(trim(concat_ws(' ', pp.nome, pp.sobrenome)), '') as pessoa,
       it.valor,
       it.vendedora,
       h.registros,
       (select string_agg(distinct lh.lote, ', ') from public.erp_mercadoria_estoque_lote_historico lh
         where lh.iddocumento = h._iddocumento and lh.idmercadoriavariacao = h.idmercadoriavariacao and nullif(trim(lh.lote), '') is not null) as lote
  -- O ERP grava uma linha por bipe/alteração (12 unidades bipadas = 12 linhas de -1): junta por documento e item.
  from (select x._iddocumento, x._idlocalestoque, x.idmercadoriavariacao, max(x.datahora) as datahora, min(x._idhistorico) as idh, count(*) as registros,
               (array_agg(x.qtdsaldoatual order by x.datahora, x._idhistorico))[1] as antes,
               (array_agg(x.qtdnovosaldo order by x.datahora desc, x._idhistorico desc))[1] as depois,
               sum(x.qtdnovosaldo - x.qtdsaldoatual) as quantidade
          from public.erp_mercadoria_estoque_historico x
         where (v is null or x.idmercadoriavariacao = v) and x.datahora >= de and x.datahora < ate
         group by x._iddocumento, x._idlocalestoque, x.idmercadoriavariacao) h
  left join public.erp_documento d on d._iddocumento = h._iddocumento
  left join public.erp_natureza_operacao n on n._idnatureza = d.idnaturezaoperacao and n._idempresa = d.idempresa
  -- documento.idusuario é o usuário do ERP (não a pessoa): nome pelo funcionário ligado ou pelo login.
  left join public.vw_usuario_nome un on un.idusuario = d.idusuario
  left join public.erp_pessoa pp on pp._idpessoa = d.idpessoa
  left join lateral (
    select sum(dm.valtotalliquido) as valor,
           max(nullif(trim(concat_ws(' ', pf.nome, pf.sobrenome)), '')) as vendedora
      from public.erp_documento_mercadoria dm
      left join public.erp_pessoa pf on pf._idpessoa = dm.idpessoafuncionario
     where dm._iddocumento = h._iddocumento and dm.idmercadoriavariacao = h.idmercadoriavariacao) it on true
union all
select 'p' || t._idhistorico || '-' || t._idtabela,
       'preco', t.datahora, t._idmercadoriavariacao, null, 'preco',
       'Mudança de preço de venda' || case when t._idtabela <> 1 then ' (tabela ' || t._idtabela || ')' else '' end,
       false, t.valprecotual, t.valpreconovo, t.valpreconovo - t.valprecotual,
       null, null, t.idusuarioalteracao, coalesce((select un2.nome from public.vw_usuario_nome un2 where un2.idusuario = t.idusuarioalteracao), nullif(trim(t.nomeusuarioalteracao), '')), null, null, null, null, 1::bigint, null
  from public.erp_mercadoria_tabela_preco_historico t
 where (v is null or t._idmercadoriavariacao = v) and t.datahora >= de and t.datahora < ate
union all
-- Ajustes de lote: mudança de saldo de um lote que não mexeu no estoque total do item (sem documento, ou com
-- documento que não aparece no histórico de saldos): troca de lote, correção de validade, acerto do saldo do lote.
select 'l' || g.idh || '-' || g.idlocalestoque,
       'lote', g.datahora, g.idmercadoriavariacao, g.idlocalestoque, 'ajuste_lote',
       'Ajuste do lote ' || coalesce(nullif(trim(g.lote), ''), 'sem número')
         || coalesce(' (validade ' || to_char(g.dtvalidade, 'DD/MM/YYYY') || ')', '')
         || case when g.quantidade > 0 then ': entrou no lote' when g.quantidade < 0 then ': saiu do lote' else ': só dados do lote' end
         || coalesce(' · ' || g.observacao, ''),
       coalesce(d.status = 'C', false), g.antes, g.depois, g.quantidade,
       d._iddocumento, nullif(trim(concat_ws(' ', d.modelo, d.numero)), ''),
       d.idusuario, coalesce(un.nome, case when d.idusuario is not null then 'Usuário nº ' || d.idusuario end),
       d.idpessoa, nullif(trim(concat_ws(' ', pp.nome, pp.sobrenome)), ''), null, null, g.registros, g.lote
  from (select x.idmercadoriavariacao, x.idlocalestoque, x.lote, max(x.iddocumento) as iddocumento, max(x.datahora) as datahora,
               min(x._idhistorico) as idh, count(*) as registros, max(x.dtvalidade) as dtvalidade,
               string_agg(distinct nullif(trim(x.observacao), ''), ' / ') as observacao,
               (array_agg(x.qtdsaldoatual order by x.datahora, x._idhistorico))[1] as antes,
               (array_agg(x.qtdnovosaldo order by x.datahora desc, x._idhistorico desc))[1] as depois,
               sum(x.qtdnovosaldo - x.qtdsaldoatual) as quantidade
          from public.erp_mercadoria_estoque_lote_historico x
         where (v is null or x.idmercadoriavariacao = v) and x.datahora >= de and x.datahora < ate
           and not exists (select 1 from public.erp_mercadoria_estoque_historico e
                            where coalesce(x.iddocumento, 0) <> 0 and e._iddocumento = x.iddocumento and e.idmercadoriavariacao = x.idmercadoriavariacao)
         -- Sem documento: cada registro é um ajuste; com documento: junta por documento, local, item e lote.
         group by x.idmercadoriavariacao, x.idlocalestoque, x.lote, case when coalesce(x.iddocumento, 0) = 0 then -x._idhistorico else x.iddocumento end) g
  left join public.erp_documento d on d._iddocumento = nullif(g.iddocumento, 0)
  left join public.vw_usuario_nome un on un.idusuario = d.idusuario
  left join public.erp_pessoa pp on pp._idpessoa = d.idpessoa),
  f as (
    select l.*, n.nome as produto
      from l
      left join public.vw_variacao_nome n on n.idmercadoriavariacao = l.idmercadoriavariacao
     where (p_tipo is null or l.tipo = p_tipo or (p_tipo = 'saidas' and l.quantidade < 0 and l.origem = 'estoque') or (p_tipo = 'entradas' and l.quantidade > 0 and l.origem = 'estoque'))
       and (p_usuario is null or l.idusuario = p_usuario)
       and (busca is null or (busca ~ '^\d{1,9}$' and l.idmercadoriavariacao = busca::bigint) or n.nome ilike '%' || replace(busca, ' ', '%') || '%'))
  select (select count(*) from f),
         (select coalesce(jsonb_agg(to_jsonb(x) order by x.datahora desc, x.id desc), '[]'::jsonb)
            from (select * from f order by datahora desc, id desc limit limite offset desloc) x)
    into total, linhas;
  return jsonb_build_object('linhas', linhas, 'total', total);
end $$;

do $$
declare f text;
begin
  foreach f in array array['public.log_movimentos(jsonb)', 'public.log_usuarios()'] loop
    execute format('revoke execute on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke execute on function %s from anon', f); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke execute on function %s from authenticated', f); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function %s to service_role', f); end if;
  end loop;
end $$;
