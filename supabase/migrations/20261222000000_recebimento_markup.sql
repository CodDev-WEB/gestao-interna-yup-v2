-- Conferência de recebimento: markup alvo por setor (preço = custo de reposição × markup).
-- Setor sem markup definido usa o markup praticado hoje no setor (mediana de preço ÷ custo dos itens com venda em 90 dias).
-- Só o Worker (chave de serviço) lê e grava: RLS ligado e sem políticas.
create table if not exists public.rec_markup_setor (
  setor          text primary key check (length(setor) between 1 and 120),
  markup         numeric(8,4) not null check (markup > 1 and markup <= 10),
  atualizado_por text,
  atualizado_em  timestamptz not null default now()
);
alter table public.rec_markup_setor enable row level security;
insert into public.rec_markup_setor (setor, markup) values
  ('Rações / Alimentação', 1.40),
  ('Farmácia / Medicamentos', 1.45)
on conflict (setor) do nothing;

create or replace function public.rec_markup_praticado()
returns table (setor text, itens bigint, mediano numeric, p25 numeric, p75 numeric)
language sql stable security definer set search_path = public, pg_catalog as $$
  with p as (
    select coalesce(l.setor_comercial, l.setor, 'Sem setor')::text as setor, t.valpreco::numeric / c.valcusto::numeric as mk
      from public.vw_produto_lista l
      join public.erp_mercadoria_tabela_preco t on t._idmercadoriavariacao = l.idmercadoriavariacao and t._idempresa = 1 and t._idtabela = 1
           and t.sync_deleted_at is null and coalesce(t.flaginativo, 'F') <> 'T'
      join public.erp_mercadoria_custo c on c._idmercadoriavariacao = l.idmercadoriavariacao and c._idempresa = 1
     where t.valpreco > 0 and c.valcusto > 0 and coalesce(l.qtd_90d, 0) > 0)
  select setor, count(*)::bigint,
         round(percentile_cont(0.5) within group (order by mk)::numeric, 4),
         round(percentile_cont(0.25) within group (order by mk)::numeric, 4),
         round(percentile_cont(0.75) within group (order by mk)::numeric, 4)
    from p group by setor
$$;
revoke execute on function public.rec_markup_praticado() from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke execute on function public.rec_markup_praticado() from anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke execute on function public.rec_markup_praticado() from authenticated'; end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then execute 'grant execute on function public.rec_markup_praticado() to service_role'; end if;
end $$;
