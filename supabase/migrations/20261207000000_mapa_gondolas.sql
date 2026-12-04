-- Gôndolas montáveis do mapa da loja. Cada letra das ilhas (P, N, K, H, E…) é uma gôndola dupla face com módulos
-- (P1, P2…), na posição e direção escolhidas no mapa. A montagem diz, em cada módulo, se cada lado (A = frente,
-- B = costas) tem prateleiras, ganchos ou os dois (misto: prateleiras embaixo, ganchos em cima), e se as pontas
-- têm prateleiras. As prateleiras de estoque (map_prateleira) acompanham a montagem:
--   lado com prateleiras: níveis 1 até o número de prateleiras como "nivel", os de cima desativados;
--   lado com ganchos: níveis 1 a 4 como "gancheira"; misto: níveis 1 e 2 "nivel", 3 e 4 "gancheira";
--   topo (T5) de cada módulo ativo; pontas: LE do primeiro módulo e LD do último, ativas só com prateleiras na ponta
--   (as laterais dos módulos do meio, criadas pelo padrão antigo, saem da montagem).
-- O que sai da montagem (módulo retirado, nível a menos, ponta sem prateleiras, gôndola desmontada) é desativado e o
-- saldo que estava nela volta ao depósito como retirada. Nada é apagado: produtos, nomes e histórico continuam.
-- Idempotente.

create table if not exists public.map_gondola (
  letra text primary key check (letra ~ '^[A-Z]$'),
  nome text,
  x numeric not null,                     -- centro da gôndola no mapa 3D (metros)
  z numeric not null,
  rotacao numeric not null default 0,     -- graus, sentido anti-horário visto de cima
  config jsonb not null,                  -- comprimento, altura, módulos, lados, pontas, faixas de categoria
  ativa boolean not null default true,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  atualizado_por text
);
alter table public.map_gondola enable row level security;

create table if not exists public.map_gondola_historico (
  id bigserial primary key,
  datahora timestamptz not null default now(),
  letra text not null,
  acao text not null check (acao in ('criar', 'montar', 'desmontar')),
  x numeric, z numeric, rotacao numeric,
  config jsonb,
  retirado numeric not null default 0,    -- unidades que voltaram ao depósito nesta ação
  quem text
);
alter table public.map_gondola_historico enable row level security;
create index if not exists map_gondola_historico_letra on public.map_gondola_historico (letra, datahora);

-- Desativa as prateleiras inativas que ainda têm saldo de uma gôndola: o saldo volta ao depósito (retirada).
create or replace function public.map_gondola_recolher(v_letra text, v_quem text, v_obs text) returns numeric
language plpgsql security definer set search_path = public, pg_catalog as $$
declare r record; total numeric := 0;
begin
  for r in
    select pp.prateleira_id, pp.idmercadoriavariacao, pp.saldo
      from map_produto_prateleira pp join map_prateleira pr on pr.id = pp.prateleira_id
     where pr.letra = v_letra and pr.gondola ~ ('^' || v_letra || '[0-9]+$') and not pr.ativo and pp.saldo > 0
     for update of pp
  loop
    update map_produto_prateleira set saldo = 0, atualizado_em = now() where prateleira_id = r.prateleira_id and idmercadoriavariacao = r.idmercadoriavariacao;
    insert into map_movimento (tipo, prateleira_id, idmercadoriavariacao, qtd, saldo_depois, quem, observacao)
      values ('retirada', r.prateleira_id, r.idmercadoriavariacao, -r.saldo, 0, v_quem, v_obs);
    total := total + r.saldo;
  end loop;
  return total;
end $$;

-- p = { acao: 'montar' | 'desmontar', letra, nome, x, z, rotacao, config, quem }
-- config = { comprimento, altura, alturaTampo, profundidade, prateleiras (1–4), pontaInicio, pontaFim,
--            categoriaA, corA, categoriaB, corB, modulos: [{ a: 'prateleiras'|'ganchos'|'misto', b: … }, …] }
create or replace function public.map_gondola_acao(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  v_acao text := p->>'acao';
  v_letra text := p->>'letra';
  v_quem text := p->>'quem';
  cfg jsonb := p->'config';
  n int; k int; i int; lv int; g text; t text; v_ativo boolean; v_tipo text;
  existia boolean; retirado numeric := 0; ativas int;
begin
  if v_letra is null or v_letra !~ '^[A-Z]$' then raise exception 'Letra da gôndola inválida.'; end if;
  if v_acao not in ('montar', 'desmontar') then raise exception 'Ação inválida: %', v_acao; end if;
  if cfg is null or jsonb_typeof(cfg->'modulos') <> 'array' then raise exception 'Montagem inválida.'; end if;
  n := jsonb_array_length(cfg->'modulos');
  if n < 1 or n > 12 then raise exception 'A gôndola precisa ter de 1 a 12 módulos.'; end if;
  k := least(4, greatest(1, coalesce((cfg->>'prateleiras')::int, 4)));

  select true into existia from map_gondola where letra = v_letra;
  insert into map_gondola (letra, nome, x, z, rotacao, config, ativa, atualizado_por)
    values (v_letra, nullif(p->>'nome', ''), (p->>'x')::numeric, (p->>'z')::numeric, coalesce((p->>'rotacao')::numeric, 0), cfg, v_acao = 'montar', v_quem)
    on conflict (letra) do update set nome = excluded.nome, x = excluded.x, z = excluded.z, rotacao = excluded.rotacao,
      config = excluded.config, ativa = excluded.ativa, atualizado_em = now(), atualizado_por = excluded.atualizado_por;

  if v_acao = 'desmontar' then
    update map_prateleira set ativo = false where letra = v_letra and gondola ~ ('^' || v_letra || '[0-9]+$') and ativo;
    retirado := map_gondola_recolher(v_letra, v_quem, 'Gôndola desmontada no mapa');
  else
    -- Módulos além do último saem da montagem.
    update map_prateleira set ativo = false
     where letra = v_letra and gondola ~ ('^' || v_letra || '[0-9]+$') and substring(gondola from 2)::int > n and ativo;
    for i in 1..n loop
      g := v_letra || i;
      foreach t in array array['a', 'b'] loop
        for lv in 1..4 loop
          case cfg->'modulos'->(i - 1)->>t
            when 'ganchos' then v_ativo := true; v_tipo := 'gancheira';
            when 'misto' then v_ativo := true; v_tipo := case when lv <= 2 then 'nivel' else 'gancheira' end;
            else v_ativo := lv <= k; v_tipo := 'nivel';
          end case;
          insert into map_prateleira (codigo, gondola, letra, lado, nivel, tipo, ativo)
            values (g || '-' || case t when 'a' then 'F' else 'C' end || lv, g, v_letra, case t when 'a' then 'frente' else 'costas' end, lv, v_tipo, v_ativo)
            on conflict (codigo) do update set gondola = excluded.gondola, letra = excluded.letra, lado = excluded.lado, nivel = excluded.nivel, tipo = excluded.tipo, ativo = excluded.ativo;
        end loop;
      end loop;
      insert into map_prateleira (codigo, gondola, letra, lado, nivel, tipo, ativo) values (g || '-T5', g, v_letra, 'topo', 5, 'nivel', true)
        on conflict (codigo) do update set ativo = true, gondola = excluded.gondola, letra = excluded.letra;
    end loop;
    -- Pontas: LE no primeiro módulo, LD no último; uma ponta sem prateleiras sai da montagem.
    insert into map_prateleira (codigo, gondola, letra, lado, nivel, tipo, ativo)
      values (v_letra || '1-LE', v_letra || '1', v_letra, 'lateral_esq', null, 'nivel', coalesce((cfg->>'pontaInicio')::boolean, false))
      on conflict (codigo) do update set tipo = excluded.tipo, ativo = excluded.ativo;
    insert into map_prateleira (codigo, gondola, letra, lado, nivel, tipo, ativo)
      values (v_letra || n || '-LD', v_letra || n, v_letra, 'lateral_dir', null, 'nivel', coalesce((cfg->>'pontaFim')::boolean, false))
      on conflict (codigo) do update set tipo = excluded.tipo, ativo = excluded.ativo;
    -- Laterais dos módulos do meio não existem numa gôndola montada (as pontas ficam só nas cabeceiras).
    update map_prateleira set ativo = false
     where letra = v_letra and gondola ~ ('^' || v_letra || '[0-9]+$') and ativo
       and ((lado = 'lateral_esq' and gondola <> v_letra || '1') or (lado = 'lateral_dir' and gondola <> v_letra || n));
    retirado := map_gondola_recolher(v_letra, v_quem, 'Saiu da montagem da gôndola no mapa');
  end if;

  insert into map_gondola_historico (letra, acao, x, z, rotacao, config, retirado, quem)
    values (v_letra, case when v_acao = 'desmontar' then 'desmontar' when existia then 'montar' else 'criar' end,
      (p->>'x')::numeric, (p->>'z')::numeric, coalesce((p->>'rotacao')::numeric, 0), cfg, retirado, v_quem);
  select count(*) into ativas from map_prateleira where letra = v_letra and gondola ~ ('^' || v_letra || '[0-9]+$') and ativo;
  return jsonb_build_object('letra', v_letra, 'ativa', v_acao = 'montar', 'prateleiras_ativas', ativas, 'retirado', retirado);
end $$;

do $$
declare f text;
begin
  foreach f in array array['public.map_gondola_acao(jsonb)', 'public.map_gondola_recolher(text, text, text)'] loop
    execute format('revoke all on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke execute on function %s from anon', f); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke execute on function %s from authenticated', f); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function %s to service_role', f); end if;
  end loop;
end $$;
