-- Ficha do medicamento, preenchida pela loja a partir da bula: para que serve, em quais espécies,
-- dose de referência e avisos. O veterinário vê a ficha no portal (estoque e receita).
create table if not exists public.vet_ficha (
  idmercadoriavariacao bigint primary key,
  indicacoes text,
  especies text[] not null default '{}',
  dose text,
  avisos text,
  atualizado_em timestamptz not null default now(),
  atualizado_por text
);
create index if not exists vet_ficha_especies_idx on public.vet_ficha using gin (especies);
-- Só o Worker (service role) lê e grava.
alter table public.vet_ficha enable row level security;
