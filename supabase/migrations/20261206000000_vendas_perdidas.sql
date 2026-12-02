-- Vendas perdidas (produto em falta): o que o cliente veio procurar e a loja não tinha, quanto queria, quem atendeu
-- e se a venda foi convertida para outro produto. Registrado pelo app das atendentes (/faltas), que entra com o
-- código da loja (PIN) e fica com o nome da atendente no aparelho. Idempotente.

create table if not exists public.cfg_faltas (
  id int primary key default 1 check (id = 1),
  pin_hash text,
  atualizado_em timestamptz not null default now(),
  atualizado_por text
);
alter table public.cfg_faltas enable row level security;

create table if not exists public.falta_registro (
  id bigserial primary key,
  criado_em timestamptz not null default now(),
  vendedora_id bigint,                 -- pessoa (funcionário) no ERP
  vendedora_nome text not null,
  idmercadoriavariacao bigint,         -- produto procurado (null = não cadastrado: descrição livre)
  descricao text not null,
  qtd numeric not null check (qtd > 0),
  preco_unitario numeric,              -- preço de venda no momento, para estimar o valor perdido
  convertido boolean not null default false,
  conv_idmercadoriavariacao bigint,    -- produto vendido no lugar
  conv_descricao text,
  conv_qtd numeric,
  conv_preco_unitario numeric,
  observacao text,
  dispositivo text,
  apagado_em timestamptz
);
alter table public.falta_registro enable row level security;
create index if not exists falta_registro_data on public.falta_registro (criado_em);
create index if not exists falta_registro_item on public.falta_registro (idmercadoriavariacao);
