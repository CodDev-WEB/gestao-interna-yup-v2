-- Sugestivo de pedido salvo (Estoque → Sugestivo de pedido). Um pedido é de um único fornecedor; itens em JSON.
-- Situação: aberto (em montagem, pode ser editado), enviado (fechado) ou cancelado. Só um aberto por fornecedor.
-- Só o Worker (chave de serviço) lê e grava: RLS ligado e sem políticas bloqueia anon e authenticated.
create table if not exists public.pedido_sugestivo (
  id           bigint generated always as identity primary key,
  idfornecedor integer not null,
  status       text not null default 'aberto' check (status in ('aberto', 'enviado', 'cancelado')),
  obs          text not null default '',
  itens        jsonb not null default '[]'::jsonb,  -- [{id, descricao, qtd, custo?, manual?}]
  qtd_itens    integer not null default 0,
  unidades     numeric(14,3) not null default 0,
  total        numeric(14,2) not null default 0,
  criado_por   text,
  criado_em    timestamptz not null default now(),
  alterado_por text,
  alterado_em  timestamptz not null default now()
);
create unique index if not exists pedido_sugestivo_um_aberto on public.pedido_sugestivo (idfornecedor) where status = 'aberto';
create index if not exists pedido_sugestivo_alterado on public.pedido_sugestivo (alterado_em desc);
alter table public.pedido_sugestivo enable row level security;
