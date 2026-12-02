-- Prateleiras da loja (mapa 3D): cada gôndola tem prateleiras individuais (frente e costas com 4 níveis, topo
-- único no nível 5, laterais só para pendurar); cada prateleira tem produtos referenciados, um saldo próprio e o
-- histórico do que saiu (venda), foi reposto (depósito → prateleira), contado ou retirado.
-- Estoque de um produto = depósito + prateleiras; depósito = saldo do ERP − soma das prateleiras.
-- Venda tira da prateleira principal do produto e, se zerar, das outras na ordem; o que passar fica registrado
-- como "venda sem saldo na prateleira" (reposição não registrada ou venda do depósito). Idempotente.

create table if not exists public.map_prateleira (
  id bigserial primary key,
  codigo text not null unique,            -- ex.: H3-F2 (gôndola H, módulo 3, frente, nível 2)
  gondola text not null,                  -- ex.: H3
  letra text not null,                    -- ex.: H (setor do desenho da loja)
  lado text not null check (lado in ('frente', 'costas', 'topo', 'lateral_esq', 'lateral_dir', 'unico')),
  nivel int,
  tipo text not null default 'nivel' check (tipo in ('nivel', 'gancheira', 'unico')),
  nome text,
  ativo boolean not null default true,
  criado_em timestamptz not null default now()
);
alter table public.map_prateleira enable row level security;
create index if not exists map_prateleira_gondola on public.map_prateleira (gondola);

create table if not exists public.map_produto_prateleira (
  prateleira_id bigint not null references public.map_prateleira (id) on delete cascade,
  idmercadoriavariacao bigint not null,
  principal boolean not null default false,
  ordem int not null default 100,
  capacidade numeric,
  saldo numeric not null default 0 check (saldo >= 0),
  atualizado_em timestamptz not null default now(),
  primary key (prateleira_id, idmercadoriavariacao)
);
alter table public.map_produto_prateleira enable row level security;
create index if not exists map_produto_prateleira_item on public.map_produto_prateleira (idmercadoriavariacao);
-- Um produto tem no máximo uma prateleira principal.
create unique index if not exists map_produto_principal on public.map_produto_prateleira (idmercadoriavariacao) where principal;

create table if not exists public.map_movimento (
  id bigserial primary key,
  datahora timestamptz not null default now(),
  tipo text not null check (tipo in ('venda', 'venda_sem_saldo', 'reposicao', 'contagem', 'retirada')),
  prateleira_id bigint references public.map_prateleira (id) on delete set null,
  idmercadoriavariacao bigint not null,
  qtd numeric not null,                   -- + entrou na prateleira, − saiu
  saldo_depois numeric,
  iddocumento bigint, idsequencia int,    -- venda do ERP que gerou o movimento
  quem text, observacao text
);
alter table public.map_movimento enable row level security;
create index if not exists map_movimento_data on public.map_movimento (datahora);
create index if not exists map_movimento_prat on public.map_movimento (prateleira_id, datahora);
create index if not exists map_movimento_item on public.map_movimento (idmercadoriavariacao, datahora);

create table if not exists public.map_venda_processada (
  iddocumento bigint not null, idsequencia int not null, processado_em timestamptz not null default now(),
  primary key (iddocumento, idsequencia)
);
alter table public.map_venda_processada enable row level security;

create table if not exists public.map_controle (nome text primary key, valor timestamptz not null);
alter table public.map_controle enable row level security;
-- Vendas anteriores à instalação não mexem nas prateleiras (elas começam vazias e são contadas na implantação).
insert into public.map_controle (nome, valor) values ('vendas_desde', now()) on conflict (nome) do nothing;

-- Movimento manual numa prateleira: reposicao (+qtd), retirada (−qtd, volta ao depósito) ou contagem (qtd = contado).
create or replace function public.map_mover(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  v_prat bigint := (p->>'prateleira_id')::bigint;
  v_item bigint := (p->>'idmercadoriavariacao')::bigint;
  v_tipo text := p->>'tipo';
  v_qtd numeric := (p->>'qtd')::numeric;
  v_atual numeric; v_novo numeric; v_mov numeric;
begin
  if v_tipo not in ('reposicao', 'retirada', 'contagem') then raise exception 'Tipo inválido: %', v_tipo; end if;
  if v_qtd is null or v_qtd < 0 then raise exception 'Quantidade inválida.'; end if;
  select saldo into v_atual from map_produto_prateleira where prateleira_id = v_prat and idmercadoriavariacao = v_item for update;
  if not found then raise exception 'Este produto não está nesta prateleira.'; end if;
  v_novo := case v_tipo when 'reposicao' then v_atual + v_qtd when 'retirada' then greatest(0, v_atual - v_qtd) else v_qtd end;
  v_mov := v_novo - v_atual;
  update map_produto_prateleira set saldo = v_novo, atualizado_em = now() where prateleira_id = v_prat and idmercadoriavariacao = v_item;
  insert into map_movimento (tipo, prateleira_id, idmercadoriavariacao, qtd, saldo_depois, quem, observacao)
    values (v_tipo, v_prat, v_item, v_mov, v_novo, p->>'quem', nullif(p->>'observacao', ''));
  return jsonb_build_object('saldo', v_novo, 'movimento', v_mov);
end $$;

-- Baixa nas prateleiras as vendas novas (dos produtos que estão em alguma prateleira), uma linha de venda por vez:
-- prateleira principal primeiro, depois as outras pela ordem. Roda pelo cron; processa até 3000 linhas por vez.
create or replace function public.map_processar_vendas() returns integer
language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  desde timestamptz;
  l record; s record;
  resto numeric; tira numeric; n int := 0; principal_id bigint;
begin
  select valor into desde from map_controle where nome = 'vendas_desde';
  for l in
    select v.iddocumento, v.idsequencia, v.idmercadoriavariacao, v.qtd, v.datahora
      from vw_venda_item v
     where v.idempresa = 1 and v.datahora >= greatest(desde, now() - interval '7 days')
       and exists (select 1 from map_produto_prateleira pp where pp.idmercadoriavariacao = v.idmercadoriavariacao)
       and not exists (select 1 from map_venda_processada x where x.iddocumento = v.iddocumento and x.idsequencia = v.idsequencia)
     order by v.datahora, v.iddocumento, v.idsequencia
     limit 3000
  loop
    resto := coalesce(l.qtd, 0); principal_id := null;
    for s in
      select pp.prateleira_id, pp.saldo, pp.principal from map_produto_prateleira pp join map_prateleira pr on pr.id = pp.prateleira_id
       where pp.idmercadoriavariacao = l.idmercadoriavariacao and pr.ativo
       order by pp.principal desc, pp.ordem, pp.prateleira_id for update of pp
    loop
      if principal_id is null then principal_id := s.prateleira_id; end if;
      exit when resto <= 0;
      tira := least(resto, greatest(s.saldo, 0));
      if tira > 0 then
        update map_produto_prateleira set saldo = saldo - tira, atualizado_em = now() where prateleira_id = s.prateleira_id and idmercadoriavariacao = l.idmercadoriavariacao;
        insert into map_movimento (datahora, tipo, prateleira_id, idmercadoriavariacao, qtd, saldo_depois, iddocumento, idsequencia)
          values (l.datahora, 'venda', s.prateleira_id, l.idmercadoriavariacao, -tira, s.saldo - tira, l.iddocumento, l.idsequencia);
        resto := resto - tira;
      end if;
    end loop;
    if resto > 0 then
      insert into map_movimento (datahora, tipo, prateleira_id, idmercadoriavariacao, qtd, saldo_depois, iddocumento, idsequencia)
        values (l.datahora, 'venda_sem_saldo', principal_id, l.idmercadoriavariacao, -resto, 0, l.iddocumento, l.idsequencia);
    end if;
    insert into map_venda_processada (iddocumento, idsequencia) values (l.iddocumento, l.idsequencia) on conflict do nothing;
    n := n + 1;
  end loop;
  delete from map_venda_processada where processado_em < now() - interval '30 days';
  return n;
end $$;

do $$
declare f text;
begin
  foreach f in array array['public.map_mover(jsonb)', 'public.map_processar_vendas()'] loop
    execute format('revoke all on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke execute on function %s from anon', f); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke execute on function %s from authenticated', f); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function %s to service_role', f); end if;
  end loop;
end $$;
