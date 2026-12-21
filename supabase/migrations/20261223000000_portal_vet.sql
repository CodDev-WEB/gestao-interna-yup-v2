-- Portal do veterinário: a clínica consulta o estoque da loja e emite receitas só com o que está disponível.
-- O acesso é por código + PIN de cada veterinário (cadastrado no sistema); as receitas ficam salvas para reimpressão
-- e para a loja dar baixa (separada / retirada) no balcão.

create table if not exists public.vet_config (
  id int primary key default 1 check (id = 1),
  setores text[] not null default array['Farmácia / Medicamentos', 'Rações / Alimentação', 'Higiene / Beleza', 'Petiscos', 'Areias / Banheiro para Gatos'],
  mostrar_preco boolean not null default true,
  mostrar_qtd boolean not null default false,
  limite_ultimas int not null default 3,
  validade_dias int not null default 30,
  clinica_nome text,
  clinica_endereco text,
  clinica_telefone text,
  loja_nome text,
  loja_endereco text,
  loja_telefone text,
  atualizado_em timestamptz not null default now(),
  atualizado_por text
);
insert into public.vet_config (id) values (1) on conflict (id) do nothing;

create table if not exists public.vet_medico (
  id bigint generated always as identity primary key,
  nome text not null,
  crmv text not null,
  uf text not null default 'PA',
  telefone text,
  codigo text not null unique,
  pin_hash text not null,
  pin_salt text not null,
  ativo boolean not null default true,
  sessao_v int not null default 1,
  tentativas int not null default 0,
  bloqueado_ate timestamptz,
  ultimo_acesso timestamptz,
  criado_por text,
  criado_em timestamptz not null default now()
);

create table if not exists public.vet_controlado (
  idmercadoriavariacao bigint primary key,
  tipo text not null check (tipo in ('controlado', 'antimicrobiano')),
  definido_por text,
  definido_em timestamptz not null default now()
);

create table if not exists public.vet_receita (
  id bigint generated always as identity primary key,
  codigo text not null unique,
  medico_id bigint not null references public.vet_medico(id),
  tutor_nome text not null,
  tutor_telefone text,
  paciente_nome text not null,
  especie text,
  raca text,
  idade text,
  peso text,
  observacao text,
  itens jsonb not null default '[]'::jsonb,
  status text not null default 'emitida' check (status in ('emitida', 'separada', 'retirada', 'cancelada')),
  criado_em timestamptz not null default now(),
  separada_em timestamptz,
  separada_por text,
  retirada_em timestamptz,
  retirada_por text,
  cancelada_em timestamptz,
  cancelada_por text,
  motivo_cancelamento text,
  impressoes int not null default 0
);
create index if not exists vet_receita_medico_idx on public.vet_receita (medico_id, criado_em desc);
create index if not exists vet_receita_criado_idx on public.vet_receita (criado_em desc);

create table if not exists public.vet_evento (
  id bigint generated always as identity primary key,
  medico_id bigint references public.vet_medico(id),
  tipo text not null,
  idmercadoriavariacao bigint,
  descricao text,
  em timestamptz not null default now()
);
create index if not exists vet_evento_em_idx on public.vet_evento (em desc);

-- Só o Worker (service role) lê e grava: RLS ligado e nenhuma política para anon/authenticated.
alter table public.vet_config enable row level security;
alter table public.vet_medico enable row level security;
alter table public.vet_controlado enable row level security;
alter table public.vet_receita enable row level security;
alter table public.vet_evento enable row level security;
