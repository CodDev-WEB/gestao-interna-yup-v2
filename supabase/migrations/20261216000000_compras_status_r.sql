-- Compras: notas de entrada com situação "R" que já entraram no estoque passam a contar como compra.
-- O ERP passou a deixar as notas de entrada recém-lançadas com situação "R" (em dez/2026 quase todas), mesmo já tendo
-- movimentado o estoque; a visão só aceitava "E" e o Resumo do mês, Fornecedores, Compras e o Sugestivo de pedido
-- deixavam essas notas de fora. Notas "R" antigas que nunca movimentaram o estoque (rascunhos, algumas duplicadas)
-- continuam fora: só entra a nota "R" que tem movimento no histórico de estoque do ERP.
-- Mesmas colunas, na mesma ordem, da versão anterior (20261212000000_fornecedor_unificado.sql). Idempotente.

create index if not exists erp_mercadoria_estoque_historico_doc on public.erp_mercadoria_estoque_historico (_iddocumento, idmercadoriavariacao);

create or replace view public.vw_compra_item with (security_invoker = true) as
select d._iddocumento as iddocumento, dm._idsequencia as idsequencia, d.idempresa, d.datahora,
       (d.datahora at time zone 'America/Belem')::date as data,
       coalesce(u.idprincipal, d.idpessoa) as idfornecedor, d.idnaturezaoperacao, dm.idmercadoria, dm.idmercadoriavariacao, dm.descricao,
       dm.qtd, dm.qtdestoque, dm.valunitarioliquido, dm.valtotalliquido,
       c.valcusto as custo_unitario, dm.lote, dm.dtvalidade
  from public.erp_documento d
  join public.erp_documento_mercadoria dm on dm._iddocumento = d._iddocumento
  left join public.erp_documento_mercadoria_custo c on c._iddocumento = dm._iddocumento and c._idsequencia = dm._idsequencia
  left join public.fornecedor_unificado u on u.idpessoa = d.idpessoa
 where d.tipomovimento = 'E' and d.tipomovimentofinanceiro = 'P' and coalesce(d.modelo, '') <> 'TM'
   and (d.status = 'E'
        or (d.status = 'R' and exists (select 1 from public.erp_mercadoria_estoque_historico h
                                        where h._iddocumento = d._iddocumento and h.sync_deleted_at is null)));

-- Seletor de meses do site: conta também as notas "R" (o mês aparece mesmo que só tenha notas nessa situação).
create or replace view public.vw_meses_movimento with (security_invoker = true) as
select to_char(date_trunc('month', datahora at time zone 'America/Belem'), 'YYYY-MM') as mes, count(*) as documentos
  from public.erp_documento
 where status in ('E', 'R')
 group by 1;
