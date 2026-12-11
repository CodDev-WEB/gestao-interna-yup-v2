-- Fornecedores que são a mesma empresa (cadastros diferentes no ERP).
-- Cada linha diz: as compras do cadastro idpessoa contam como do cadastro idprincipal.
-- Os dados ficam só no banco; a view de compras usa o principal em todo o sistema.
create table if not exists public.fornecedor_unificado (
  idpessoa    bigint primary key,
  idprincipal bigint not null,
  criado_em   timestamptz not null default now(),
  check (idpessoa <> idprincipal)
);
alter table public.fornecedor_unificado enable row level security;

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
 where d.tipomovimento = 'E' and d.tipomovimentofinanceiro = 'P' and d.status = 'E' and coalesce(d.modelo, '') <> 'TM';
