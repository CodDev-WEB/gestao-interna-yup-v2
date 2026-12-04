-- Móveis montáveis do mapa da loja: toda a loja (gôndolas, paredes, pallets, balcões e checkouts) é montada no mapa,
-- com tipo, posição, direção e medidas. Códigos:
--   gôndola (dupla face) e parede (uma face): uma letra (H); os módulos são H1, H2…;
--   pallet, balcão e checkout: letra + número (Q3), uma posição única de estoque (Q3-U).
-- A montagem de cada módulo diz o que vai em cada lado (A = frente, B = costas da gôndola): prateleiras, ganchos ou
-- misto (prateleiras embaixo, ganchos em cima). As prateleiras de estoque (map_prateleira) acompanham a montagem:
--   lado com prateleiras: níveis 1 até o número de prateleiras como "nivel", os de cima desativados;
--   lado com ganchos: níveis 1 a 4 como "gancheira"; misto: níveis 1 e 2 "nivel", 3 e 4 "gancheira";
--   topo (T5) de cada módulo ativo; pontas da gôndola: LE do primeiro módulo e LD do último, ativas só com ponta;
--   parede: só a frente (F1–F4) e o topo.
-- O que sai da montagem (módulo retirado, nível a menos, ponta sem prateleiras, móvel desmontado) é desativado e o
-- saldo que estava nele volta ao depósito como retirada. Nada é apagado: produtos, nomes e histórico continuam.
-- Idempotente.

-- Versão anterior desta migração (só gôndolas, por letra), se chegou a rodar.
do $$
begin
  if to_regclass('public.map_gondola') is not null and to_regclass('public.map_movel') is null then
    alter table public.map_gondola rename to map_movel;
    alter table public.map_movel rename column letra to codigo;
    alter table public.map_movel drop constraint if exists map_gondola_letra_check;
  end if;
  if to_regclass('public.map_gondola_historico') is not null and to_regclass('public.map_movel_historico') is null then
    alter table public.map_gondola_historico rename to map_movel_historico;
    alter table public.map_movel_historico rename column letra to codigo;
  end if;
end $$;
drop function if exists public.map_gondola_acao(jsonb);
drop function if exists public.map_gondola_recolher(text, text, text);

create table if not exists public.map_movel (
  codigo text primary key,
  tipo text not null default 'gondola',
  nome text,
  x numeric not null,                     -- centro do móvel no mapa 3D (metros)
  z numeric not null,
  rotacao numeric not null default 0,     -- graus, sentido anti-horário visto de cima
  config jsonb not null,                  -- medidas, módulos, lados, pontas, faixas de categoria
  ativa boolean not null default true,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  atualizado_por text
);
alter table public.map_movel add column if not exists tipo text not null default 'gondola';
alter table public.map_movel enable row level security;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'map_movel_codigo_ck') then
    alter table public.map_movel add constraint map_movel_codigo_ck check (
      (tipo in ('gondola', 'parede') and codigo ~ '^[A-Z]$') or (tipo in ('pallet', 'balcao', 'checkout') and codigo ~ '^[A-Z][0-9]{1,2}$'));
  end if;
end $$;

create table if not exists public.map_movel_historico (
  id bigserial primary key,
  datahora timestamptz not null default now(),
  codigo text not null,
  acao text not null check (acao in ('criar', 'montar', 'desmontar')),
  x numeric, z numeric, rotacao numeric,
  config jsonb,
  retirado numeric not null default 0,    -- unidades que voltaram ao depósito nesta ação
  quem text
);
alter table public.map_movel_historico add column if not exists tipo text;
alter table public.map_movel_historico enable row level security;
create index if not exists map_movel_historico_codigo on public.map_movel_historico (codigo, datahora);

-- Prateleiras de um móvel: da letra (H1, H2…) ou a posição única (Q3).
create or replace function public.map_movel_do(v_codigo text, pr public.map_prateleira) returns boolean
language sql immutable as $$
  select case when v_codigo ~ '^[A-Z]$' then pr.letra = v_codigo and pr.gondola ~ ('^' || v_codigo || '[0-9]+$') else pr.gondola = v_codigo end
$$;

-- Prateleiras inativas de um móvel que ainda têm saldo: o saldo volta ao depósito (retirada).
create or replace function public.map_movel_recolher(v_codigo text, v_quem text, v_obs text) returns numeric
language plpgsql security definer set search_path = public, pg_catalog as $$
declare r record; total numeric := 0;
begin
  for r in
    select pp.prateleira_id, pp.idmercadoriavariacao, pp.saldo
      from map_produto_prateleira pp join map_prateleira pr on pr.id = pp.prateleira_id
     where map_movel_do(v_codigo, pr) and not pr.ativo and pp.saldo > 0
     for update of pp
  loop
    update map_produto_prateleira set saldo = 0, atualizado_em = now() where prateleira_id = r.prateleira_id and idmercadoriavariacao = r.idmercadoriavariacao;
    insert into map_movimento (tipo, prateleira_id, idmercadoriavariacao, qtd, saldo_depois, quem, observacao)
      values ('retirada', r.prateleira_id, r.idmercadoriavariacao, -r.saldo, 0, v_quem, v_obs);
    total := total + r.saldo;
  end loop;
  return total;
end $$;

-- p = { acao: 'montar' | 'desmontar', codigo, tipo, nome, x, z, rotacao, config, quem }
-- config = { comprimento, altura, alturaTampo, profundidade, prateleiras (1–4), pontaInicio, pontaFim, inverter,
--            categoriaA, corA, categoriaB, corB, modulos: [{ a: 'prateleiras'|'ganchos'|'misto', b: … }, …] }
create or replace function public.map_movel_acao(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  v_acao text := p->>'acao';
  v_cod text := p->>'codigo';
  v_tipo_m text := coalesce(p->>'tipo', 'gondola');
  v_quem text := p->>'quem';
  cfg jsonb := p->'config';
  letra text := left(v_cod, 1);
  n int; k int; i int; lv int; g text; t text; v_ativo boolean; v_tipo text; lados text[];
  existia boolean; retirado numeric := 0; ativas int;
begin
  if v_acao not in ('montar', 'desmontar') then raise exception 'Ação inválida: %', v_acao; end if;
  if v_tipo_m not in ('gondola', 'parede', 'pallet', 'balcao', 'checkout') then raise exception 'Tipo de móvel inválido.'; end if;
  if v_cod is null or (v_tipo_m in ('gondola', 'parede') and v_cod !~ '^[A-Z]$') or (v_tipo_m not in ('gondola', 'parede') and v_cod !~ '^[A-Z][0-9]{1,2}$') then
    raise exception 'Código do móvel inválido: gôndola e parede usam uma letra (H); pallet, balcão e checkout, letra e número (Q3).';
  end if;
  if cfg is null or jsonb_typeof(cfg) <> 'object' then raise exception 'Montagem inválida.'; end if;
  -- Uma letra é de uma gôndola/parede (H1, H2…) ou de móveis de posição única (Q1, Q2…), nunca dos dois.
  if v_acao = 'montar' and exists (select 1 from map_movel m where m.ativa and m.codigo <> v_cod and
      (case when v_cod ~ '^[A-Z]$' then m.codigo ~ ('^' || v_cod || '[0-9]+$') else m.codigo = letra end)) then
    raise exception 'A letra % já está em uso por outro tipo de móvel. Escolha outro código.', letra;
  end if;
  if v_tipo_m in ('gondola', 'parede') then
    if jsonb_typeof(cfg->'modulos') <> 'array' then raise exception 'Montagem inválida.'; end if;
    n := jsonb_array_length(cfg->'modulos');
    if n < 1 or n > 12 then raise exception 'A gôndola precisa ter de 1 a 12 módulos.'; end if;
  end if;
  k := least(4, greatest(1, coalesce((cfg->>'prateleiras')::int, 4)));

  select true into existia from map_movel where codigo = v_cod;
  insert into map_movel (codigo, tipo, nome, x, z, rotacao, config, ativa, atualizado_por)
    values (v_cod, v_tipo_m, nullif(p->>'nome', ''), (p->>'x')::numeric, (p->>'z')::numeric, coalesce((p->>'rotacao')::numeric, 0), cfg, v_acao = 'montar', v_quem)
    on conflict (codigo) do update set tipo = excluded.tipo, nome = excluded.nome, x = excluded.x, z = excluded.z, rotacao = excluded.rotacao,
      config = excluded.config, ativa = excluded.ativa, atualizado_em = now(), atualizado_por = excluded.atualizado_por;

  if v_acao = 'desmontar' then
    update map_prateleira pr set ativo = false where map_movel_do(v_cod, pr) and pr.ativo;
    retirado := map_movel_recolher(v_cod, v_quem, 'Móvel desmontado no mapa');
  elsif v_tipo_m in ('pallet', 'balcao', 'checkout') then
    insert into map_prateleira (codigo, gondola, letra, lado, nivel, tipo, ativo) values (v_cod || '-U', v_cod, letra, 'unico', null, 'unico', true)
      on conflict (codigo) do update set ativo = true, gondola = excluded.gondola, letra = excluded.letra;
    update map_prateleira pr set ativo = false where pr.gondola = v_cod and pr.codigo <> v_cod || '-U' and pr.ativo;
    retirado := map_movel_recolher(v_cod, v_quem, 'Saiu da montagem do móvel no mapa');
  else
    lados := case when v_tipo_m = 'gondola' then array['a', 'b'] else array['a'] end;
    -- Módulos além do último saem da montagem.
    update map_prateleira pr set ativo = false where map_movel_do(v_cod, pr) and substring(pr.gondola from 2)::int > n and pr.ativo;
    for i in 1..n loop
      g := v_cod || i;
      foreach t in array lados loop
        for lv in 1..4 loop
          case cfg->'modulos'->(i - 1)->>t
            when 'ganchos' then v_ativo := true; v_tipo := 'gancheira';
            when 'misto' then v_ativo := true; v_tipo := case when lv <= 2 then 'nivel' else 'gancheira' end;
            else v_ativo := lv <= k; v_tipo := 'nivel';
          end case;
          insert into map_prateleira (codigo, gondola, letra, lado, nivel, tipo, ativo)
            values (g || '-' || case t when 'a' then 'F' else 'C' end || lv, g, v_cod, case t when 'a' then 'frente' else 'costas' end, lv, v_tipo, v_ativo)
            on conflict (codigo) do update set gondola = excluded.gondola, letra = excluded.letra, lado = excluded.lado, nivel = excluded.nivel, tipo = excluded.tipo, ativo = excluded.ativo;
        end loop;
      end loop;
      insert into map_prateleira (codigo, gondola, letra, lado, nivel, tipo, ativo) values (g || '-T5', g, v_cod, 'topo', 5, 'nivel', true)
        on conflict (codigo) do update set ativo = true, gondola = excluded.gondola, letra = excluded.letra;
    end loop;
    if v_tipo_m = 'parede' then
      -- Parede: sem costas e sem pontas.
      update map_prateleira pr set ativo = false where map_movel_do(v_cod, pr) and pr.lado in ('costas', 'lateral_esq', 'lateral_dir') and pr.ativo;
    else
      -- Pontas: LE no primeiro módulo, LD no último; uma ponta sem prateleiras sai da montagem.
      insert into map_prateleira (codigo, gondola, letra, lado, nivel, tipo, ativo)
        values (v_cod || '1-LE', v_cod || '1', v_cod, 'lateral_esq', null, 'nivel', coalesce((cfg->>'pontaInicio')::boolean, false))
        on conflict (codigo) do update set tipo = excluded.tipo, ativo = excluded.ativo;
      insert into map_prateleira (codigo, gondola, letra, lado, nivel, tipo, ativo)
        values (v_cod || n || '-LD', v_cod || n, v_cod, 'lateral_dir', null, 'nivel', coalesce((cfg->>'pontaFim')::boolean, false))
        on conflict (codigo) do update set tipo = excluded.tipo, ativo = excluded.ativo;
      update map_prateleira pr set ativo = false
       where map_movel_do(v_cod, pr) and pr.ativo
         and ((pr.lado = 'lateral_esq' and pr.gondola <> v_cod || '1') or (pr.lado = 'lateral_dir' and pr.gondola <> v_cod || n));
    end if;
    retirado := map_movel_recolher(v_cod, v_quem, 'Saiu da montagem do móvel no mapa');
  end if;

  insert into map_movel_historico (codigo, tipo, acao, x, z, rotacao, config, retirado, quem)
    values (v_cod, v_tipo_m, case when v_acao = 'desmontar' then 'desmontar' when existia then 'montar' else 'criar' end,
      (p->>'x')::numeric, (p->>'z')::numeric, coalesce((p->>'rotacao')::numeric, 0), cfg, retirado, v_quem);
  select count(*) into ativas from map_prateleira pr where map_movel_do(v_cod, pr) and pr.ativo;
  return jsonb_build_object('codigo', v_cod, 'ativa', v_acao = 'montar', 'prateleiras_ativas', ativas, 'retirado', retirado);
end $$;

do $$
declare f text;
begin
  foreach f in array array['public.map_movel_acao(jsonb)', 'public.map_movel_recolher(text, text, text)'] loop
    execute format('revoke all on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke execute on function %s from anon', f); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke execute on function %s from authenticated', f); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function %s to service_role', f); end if;
  end loop;
end $$;
