-- Portal do veterinário: cadastro dos tutores e dos pacientes (pets) a partir das receitas, para relacionamento
-- e ofertas. Ofertas só para quem autorizou (LGPD): o consentimento fica registrado com data, origem e quem anotou,
-- e cada mudança vai para o histórico.
-- Rode depois de 20261223000000_portal_vet.sql.

create table if not exists public.vet_tutor (
  id bigint generated always as identity primary key,
  nome text not null,
  telefone text not null unique,
  email text,
  aceita_ofertas boolean not null default false,
  consentimento_em timestamptz,
  consentimento_origem text,
  consentimento_por text,
  observacao text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  ultima_receita_em timestamptz
);

create table if not exists public.vet_paciente (
  id bigint generated always as identity primary key,
  tutor_id bigint not null references public.vet_tutor(id) on delete cascade,
  nome text not null,
  chave text not null,
  especie text,
  raca text,
  idade text,
  peso text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  unique (tutor_id, chave)
);

create table if not exists public.vet_consentimento (
  id bigint generated always as identity primary key,
  tutor_id bigint not null references public.vet_tutor(id) on delete cascade,
  aceita boolean not null,
  origem text not null,
  por text,
  em timestamptz not null default now()
);

alter table public.vet_receita add column if not exists tutor_id bigint references public.vet_tutor(id);
alter table public.vet_receita add column if not exists paciente_id bigint references public.vet_paciente(id);
alter table public.vet_receita add column if not exists tutor_email text;
create index if not exists vet_receita_tutor_idx on public.vet_receita (tutor_id);
create index if not exists vet_paciente_tutor_idx on public.vet_paciente (tutor_id);

-- Receitas emitidas antes deste cadastro: cria o tutor (pelo telefone) e o paciente e liga a receita.
insert into public.vet_tutor (nome, telefone, criado_em, ultima_receita_em)
select distinct on (tutor_telefone) tutor_nome, tutor_telefone, criado_em, criado_em
from public.vet_receita
where tutor_telefone is not null and tutor_id is null
order by tutor_telefone, criado_em desc
on conflict (telefone) do nothing;

update public.vet_receita r set tutor_id = t.id
from public.vet_tutor t
where r.tutor_id is null and r.tutor_telefone = t.telefone;

insert into public.vet_paciente (tutor_id, nome, chave, especie, raca, idade, peso)
select distinct on (tutor_id, lower(btrim(regexp_replace(paciente_nome, '\s+', ' ', 'g'))))
  tutor_id, paciente_nome, lower(btrim(regexp_replace(paciente_nome, '\s+', ' ', 'g'))), especie, raca, idade, peso
from public.vet_receita
where tutor_id is not null and paciente_id is null
order by tutor_id, lower(btrim(regexp_replace(paciente_nome, '\s+', ' ', 'g'))), criado_em desc
on conflict (tutor_id, chave) do nothing;

update public.vet_receita r set paciente_id = p.id
from public.vet_paciente p
where r.paciente_id is null and r.tutor_id = p.tutor_id and p.chave = lower(btrim(regexp_replace(r.paciente_nome, '\s+', ' ', 'g')));

alter table public.vet_tutor enable row level security;
alter table public.vet_paciente enable row level security;
alter table public.vet_consentimento enable row level security;
