-- Log: lançamentos manuais julgados por grupo. A equipe corrige lote tirando de um lote e pondo em outro, às vezes
-- em quantidades diferentes; parear por quantidade igual marcava os dois lados como suspeitos. Agora os lançamentos
-- manuais do mesmo item feitos em sequência (até 2 h entre um e outro) formam um grupo, julgado pelo saldo líquido.
-- Produto e seu cadastro "<nome> B.O" (avaria/vencido) contam como o mesmo produto: transferir para o B.O não é perda.
-- Totais contam por grupo. Idempotente; substitui a função de 20261219000000_log_auditoria_manual.sql.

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
  linhas jsonb; total bigint; resumo jsonb;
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
         when d.modelo in ('LA', 'LS') and coalesce(d.idnaturezaoperacao, 0) = 0 and it.lote is not null then 'ajuste_lote'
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
         when d.modelo in ('LA', 'LS') and coalesce(d.idnaturezaoperacao, 0) = 0 and it.lote is not null then 'Ajuste do lote ' || it.lote
           || coalesce(' (validade ' || to_char(it.validade, 'DD/MM/YYYY') || ')', '')
           || case when d.tipomovimento = 'E' then ': entrada no lote' else ': saída do lote' end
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
       coalesce(it.lote, (select string_agg(distinct lh.lote, ', ') from public.erp_mercadoria_estoque_lote_historico lh
         where lh.iddocumento = h._iddocumento and lh.idmercadoriavariacao = h.idmercadoriavariacao and nullif(trim(lh.lote), '') is not null)) as lote,
       d.modelo,
       coalesce(cu.custo, mc.valcustomedio) as custo_unit,
       null::numeric as estoque_momento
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
           max(nullif(trim(concat_ws(' ', pf.nome, pf.sobrenome)), '')) as vendedora,
           string_agg(distinct nullif(trim(dm.lote), ''), ', ') as lote, min(dm.dtvalidade) as validade
      from public.erp_documento_mercadoria dm
      left join public.erp_pessoa pf on pf._idpessoa = dm.idpessoafuncionario
     where dm._iddocumento = h._iddocumento and dm.idmercadoriavariacao = h.idmercadoriavariacao) it on true
  -- Custo médio do item no documento (na hora do movimento); sem ele, o custo médio atual.
  left join lateral (
    select max(c.valcustomedio) filter (where c.valcustomedio > 0) as custo
      from public.erp_documento_mercadoria_custo c
     where c._iddocumento = h._iddocumento and c.idmercadoriavariacao = h.idmercadoriavariacao) cu on true
  left join public.erp_mercadoria_custo mc on mc._idempresa = 1 and mc._idmercadoriavariacao = h.idmercadoriavariacao
union all
select 'p' || t._idhistorico || '-' || t._idtabela,
       'preco', t.datahora, t._idmercadoriavariacao, null, 'preco',
       'Mudança de preço de venda' || case when t._idtabela <> 1 then ' (tabela ' || t._idtabela || ')' else '' end,
       false, t.valprecotual, t.valpreconovo, t.valpreconovo - t.valprecotual,
       null, null, t.idusuarioalteracao, coalesce((select un2.nome from public.vw_usuario_nome un2 where un2.idusuario = t.idusuarioalteracao), nullif(trim(t.nomeusuarioalteracao), '')), null, null, null, null, 1::bigint, null,
       null, null,
       -- Estoque do item no momento da mudança de preço (último saldo registrado até ali).
       (select e.qtdnovosaldo from public.erp_mercadoria_estoque_historico e
         where e.idmercadoriavariacao = t._idmercadoriavariacao and e.datahora <= t.datahora
         order by e.datahora desc, e._idhistorico desc limit 1)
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
       d.idpessoa, nullif(trim(concat_ws(' ', pp.nome, pp.sobrenome)), ''), null, null, g.registros, g.lote,
       d.modelo, mc.valcustomedio, null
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
  left join public.erp_pessoa pp on pp._idpessoa = d.idpessoa
  left join public.erp_mercadoria_custo mc on mc._idempresa = 1 and mc._idmercadoriavariacao = g.idmercadoriavariacao),
  -- Lançamento manual: ajuste (AS), lançamento manual (LA/LS), implantação (IM), ajuste só do lote e saldo que
  -- mudou sem documento. São os movimentos que alguém faz à mão e que podem esconder perda ou desvio.
  m as (
    select l.*, coalesce(l.modelo in ('AS', 'LA', 'LS', 'IM') or l.origem = 'lote' or (l.origem = 'estoque' and l.iddocumento is null), false) as manual
      from l),
  -- Agrupa os lançamentos manuais do mesmo item feitos em sequência (até 2 horas entre um e outro): é como a equipe
  -- corrige lote (tira de um lote, põe em outro, às vezes em quantidades diferentes). O grupo é julgado pelo saldo
  -- líquido: zero = compensado; negativo = saiu sem voltar (perda/desvio); positivo = entrou sem nota.
  -- O produto é reconhecido pelo nome, sem o sufixo "B.O": a equipe passa avaria/vencido para um cadastro separado
  -- "<nome> B.O"; a saída do cadastro original e a entrada no B.O formam um grupo só (transferência, não perda).
  m0 as (
    select m.id, m.idmercadoriavariacao, m.quantidade, m.datahora, m.custo_unit,
           coalesce(nullif(regexp_replace(regexp_replace(upper(trim(vn.nome)), '\s+', ' ', 'g'), ' B\.? ?O\.?$', ''), ''), m.idmercadoriavariacao::text) as chave,
           coalesce(upper(trim(vn.nome)) ~ '\sB\.? ?O\.?$', false) as bo
      from m left join public.vw_variacao_nome vn on vn.idmercadoriavariacao = m.idmercadoriavariacao
     where m.manual and m.origem <> 'preco' and coalesce(m.quantidade, 0) <> 0),
  mm as (
    select m0.*, case when lag(m0.datahora) over w is null or m0.datahora - lag(m0.datahora) over w > interval '2 hours' then 1 else 0 end as novo
      from m0 window w as (partition by m0.chave order by m0.datahora, m0.id)),
  mg as (
    select mm.*, mm.chave || '#' || sum(mm.novo) over (partition by mm.chave order by mm.datahora, mm.id) as grupo from mm),
  gr as (
    select grupo, count(*) as lancamentos, min(datahora) as inicio, max(datahora) as fim,
           count(distinct idmercadoriavariacao) as itens, bool_or(bo) as tem_bo,
           sum(quantidade) as liquido,
           coalesce(-sum(quantidade) filter (where quantidade < 0), 0) as saiu,
           coalesce(sum(quantidade) filter (where quantidade > 0), 0) as entrou,
           round(abs(sum(quantidade)) * max(custo_unit), 2) as valor_liquido,
           -- Saldo líquido só do cadastro B.O (o que foi parar no B.O dentro do grupo).
           coalesce(sum(quantidade) filter (where bo), 0) as liquido_bo
      from mg group by grupo),
  f0 as (
    select m.*, n.nome as produto,
           case when not m.manual then null
                when m.origem = 'estoque' and m.iddocumento is null then 'sem_documento'
                when gr.grupo is null then null
                when gr.liquido = 0 then 'compensado'
                when gr.liquido < 0 then 'saida_sem_par'
                else 'entrada_sem_par' end as alerta,
           gr.grupo, gr.lancamentos as grupo_lancamentos, gr.inicio as grupo_inicio, gr.fim as grupo_fim,
           gr.itens as grupo_itens, gr.tem_bo as grupo_bo, gr.liquido_bo as grupo_liquido_bo, mg.bo as item_bo,
           gr.liquido as grupo_liquido, gr.saiu as grupo_saiu, gr.entrou as grupo_entrou, gr.valor_liquido as grupo_valor,
           case when m.origem <> 'preco' and m.custo_unit > 0 then round(abs(m.quantidade) * m.custo_unit, 2) end as valor_custo,
           case when m.origem = 'preco' then round(m.estoque_momento * m.antes, 2) end as valor_estoque_antes,
           case when m.origem = 'preco' then round(m.estoque_momento * m.depois, 2) end as valor_estoque_depois
      from m
      left join mg on mg.id = m.id
      left join gr on gr.grupo = mg.grupo
      left join public.vw_variacao_nome n on n.idmercadoriavariacao = m.idmercadoriavariacao
     where (busca is null or (busca ~ '^\d{1,9}$' and m.idmercadoriavariacao = busca::bigint) or n.nome ilike '%' || replace(busca, ' ', '%') || '%')
       and (p_usuario is null or m.idusuario = p_usuario)),
  -- Um registro por grupo (para os totais não contarem o mesmo ajuste várias vezes).
  g1 as (
    select distinct on (grupo) grupo, alerta, grupo_liquido, grupo_valor, usuario, idusuario
      from f0 where grupo is not null order by grupo, datahora desc),
  f as (
    select * from f0
     where (p_tipo is null or f0.tipo = p_tipo
            or (p_tipo = 'saidas' and f0.quantidade < 0 and f0.origem = 'estoque')
            or (p_tipo = 'entradas' and f0.quantidade > 0 and f0.origem = 'estoque')
            or (p_tipo = 'manuais' and f0.manual)
            or (p_tipo = 'suspeitos' and f0.alerta in ('saida_sem_par', 'entrada_sem_par', 'sem_documento'))))
  select (select count(*) from f),
         (select coalesce(jsonb_agg(to_jsonb(x) order by x.datahora desc, x.id desc), '[]'::jsonb)
            from (select * from f order by datahora desc, id desc limit limite offset desloc) x),
         -- Resumo dos lançamentos manuais do período e dos filtros de produto/usuário (independe do tipo).
         -- Saídas/entradas sem compensação contam por grupo de ajuste (saldo líquido), não por lançamento.
         (select jsonb_build_object(
                   'manuais', (select count(*) from f0 where manual),
                   'grupos', count(*),
                   'compensados', count(*) filter (where alerta = 'compensado'),
                   'saidas_sem_par', count(*) filter (where alerta = 'saida_sem_par'),
                   'saidas_sem_par_qtd', coalesce(-sum(grupo_liquido) filter (where alerta = 'saida_sem_par'), 0),
                   'saidas_sem_par_valor', coalesce(sum(grupo_valor) filter (where alerta = 'saida_sem_par'), 0),
                   'entradas_sem_par', count(*) filter (where alerta = 'entrada_sem_par'),
                   'entradas_sem_par_qtd', coalesce(sum(grupo_liquido) filter (where alerta = 'entrada_sem_par'), 0),
                   'entradas_sem_par_valor', coalesce(sum(grupo_valor) filter (where alerta = 'entrada_sem_par'), 0),
                   'sem_documento', (select count(*) from f0 where alerta = 'sem_documento'),
                   'por_usuario', coalesce((
                     select jsonb_agg(u order by u.saidas_valor desc, u.lancamentos desc) from (
                       select coalesce(z.usuario, 'Sem usuário') as usuario, z.idusuario,
                              (select count(*) from f0 y where y.manual and y.idusuario is not distinct from z.idusuario) as lancamentos,
                              count(*) filter (where z.alerta = 'compensado') as compensados,
                              count(*) filter (where z.alerta = 'saida_sem_par') as saidas,
                              coalesce(-sum(z.grupo_liquido) filter (where z.alerta = 'saida_sem_par'), 0) as saidas_qtd,
                              coalesce(sum(z.grupo_valor) filter (where z.alerta = 'saida_sem_par'), 0) as saidas_valor,
                              count(*) filter (where z.alerta = 'entrada_sem_par') as entradas,
                              coalesce(sum(z.grupo_liquido) filter (where z.alerta = 'entrada_sem_par'), 0) as entradas_qtd,
                              coalesce(sum(z.grupo_valor) filter (where z.alerta = 'entrada_sem_par'), 0) as entradas_valor
                         from g1 z group by z.usuario, z.idusuario) u), '[]'::jsonb))
            from g1)
    into total, linhas, resumo;
  return jsonb_build_object('linhas', linhas, 'total', total, 'manuais', resumo);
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
