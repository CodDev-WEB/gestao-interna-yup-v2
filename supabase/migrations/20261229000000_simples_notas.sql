-- Simples Nacional: notas fiscais de saída (NF-e modelo 55 e NFC-e modelo 65) por mês, situação e natureza da operação.
-- O valor é a soma do valor líquido dos itens de cada nota. A data é a de emissão, no horário de Belém.
create or replace function public.simples_notas(p_de date, p_ate date)
returns jsonb
language sql stable security definer set search_path = public, pg_catalog as $$
  with d as (
    select d._iddocumento, d.modelo, coalesce(d.status, '') as status,
           to_char(d.datahora at time zone 'America/Belem', 'YYYY-MM') as mes,
           coalesce(n.descricao, '') as natureza,
           case when d.modelo = '65' or n.descricao ilike 'VENDA%' then 'venda'
                when n.descricao ilike 'DEVOLU%' then 'devolucao_compra'
                else 'outra' end as classe
      from public.erp_documento d
      left join public.erp_natureza_operacao n on n._idnatureza = d.idnaturezaoperacao and n._idempresa = d.idempresa
     where d.sync_deleted_at is null and d.tipomovimento = 'S' and d.modelo in ('55', '65')
       and d.datahora >= (p_de::timestamp at time zone 'America/Belem')
       and d.datahora < ((p_ate + 1)::timestamp at time zone 'America/Belem')
  ), v as (
    select m._iddocumento, sum(m.valtotalliquido) as valor
      from public.erp_documento_mercadoria m join d using (_iddocumento)
     where m.sync_deleted_at is null
     group by 1
  )
  select coalesce(jsonb_agg(to_jsonb(x) order by x.mes, x.modelo, x.classe, x.status, x.natureza), '[]'::jsonb)
    from (select d.mes, d.modelo, d.classe, d.status, d.natureza, count(*)::int as notas, round(coalesce(sum(v.valor), 0), 2) as valor
            from d left join v using (_iddocumento)
           group by 1, 2, 3, 4, 5) x
$$;

do $$
declare f text := 'public.simples_notas(date, date)';
begin
  execute format('revoke execute on function %s from public', f);
  if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke execute on function %s from anon', f); end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke execute on function %s from authenticated', f); end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function %s to service_role', f); end if;
end $$;
