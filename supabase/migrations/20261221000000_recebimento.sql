-- Conferência de recebimento (Estoque → Conferência de recebimento).
-- Cada conferência junta as NF-e de um recebimento (a faturada e a de bonificação) a partir do XML, antes ou depois
-- de entrarem no ERP. O Worker compara a nota com o físico (contado na hora) e com o sistema, calcula o custo correto
-- (diluição da bonificação), confere preço, markup e o lançamento no ERP, e gera o documento de auditoria.
-- Só o Worker (chave de serviço) lê e grava: RLS ligado e sem políticas bloqueia anon e authenticated.

create table if not exists public.rec_auditoria (
  id            bigint generated always as identity primary key,
  titulo        text not null default '' check (length(titulo) <= 200),
  status        text not null default 'aberta' check (status in ('aberta', 'fechada')),
  observacao    text not null default '' check (length(observacao) <= 2000),
  criado_por    text,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  fechado_por   text,
  fechado_em    timestamptz
);
create index if not exists rec_auditoria_criado on public.rec_auditoria (criado_em desc);
alter table public.rec_auditoria enable row level security;

-- Uma NF-e (chave de 44 dígitos) pertence a uma só conferência. dados: cabeçalho, itens e totais lidos do XML.
create table if not exists public.rec_nota (
  id           bigint generated always as identity primary key,
  auditoria_id bigint not null references public.rec_auditoria (id) on delete cascade,
  chave        text not null unique check (chave ~ '^\d{44}$'),
  numero       text,
  serie        text,
  emissao      timestamptz,
  natureza     text,
  emit_cnpj    text,
  emit_nome    text,
  dest_cnpj    text,
  dest_nome    text,
  valor_total  numeric(14,2),
  bonificacao  boolean not null default false,
  dados        jsonb not null,
  enviado_por  text,
  enviado_em   timestamptz not null default now()
);
create index if not exists rec_nota_auditoria on public.rec_nota (auditoria_id);
alter table public.rec_nota enable row level security;

-- Código do produto do fornecedor → cadastro da loja (quando o código de barras não resolve) e fator de embalagem
-- (ex.: 1 display = 12 unidades). Vale para as próximas notas do mesmo fornecedor.
create table if not exists public.rec_vinculo (
  emit_cnpj            text not null,
  cprod                text not null,
  idmercadoriavariacao bigint,
  fator                numeric(12,4) not null default 1 check (fator > 0),
  definido_por         text,
  definido_em          timestamptz not null default now(),
  primary key (emit_cnpj, cprod)
);
alter table public.rec_vinculo enable row level security;

-- Contagem da conferência, por produto: recebido = unidades que chegaram (contadas na caixa), avariado = chegaram
-- quebradas/vencidas, fisico = o que já havia na loja, sem a mercadoria nova.
create table if not exists public.rec_contagem (
  auditoria_id         bigint not null references public.rec_auditoria (id) on delete cascade,
  chave_item           text not null check (length(chave_item) <= 200),
  idmercadoriavariacao bigint,
  recebido             numeric(14,3) check (recebido is null or recebido >= 0),
  avariado             numeric(14,3) check (avariado is null or avariado >= 0),
  fisico               numeric(14,3) check (fisico is null or fisico >= 0),
  sistema_no_momento   numeric(14,3),
  observacao           text not null default '' check (length(observacao) <= 500),
  contado_por          text,
  contado_em           timestamptz not null default now(),
  primary key (auditoria_id, chave_item)
);
alter table public.rec_contagem enable row level security;

-- Configuração (uma linha): CNPJ(s) da loja para conferir o destinatário e markup padrão.
create table if not exists public.rec_config (
  id            boolean primary key default true check (id),
  cnpj_loja     text[] not null default '{}',
  markup_padrao numeric(8,4) not null default 1.59 check (markup_padrao > 1),
  atualizado_por text,
  atualizado_em timestamptz not null default now()
);
insert into public.rec_config (id) values (true) on conflict (id) do nothing;
alter table public.rec_config enable row level security;

-- Últimas compras normais (sem bonificação) de cada produto, para comparar o preço da nota nova.
create or replace function public.rec_ultimas_compras(p_ids bigint[], p_excluir bigint[], p_ate timestamptz)
returns table (idmercadoriavariacao bigint, iddocumento bigint, datahora timestamptz, numero text, idpessoa bigint, qtd numeric, valor numeric, custo numeric)
language sql stable security definer set search_path = public, pg_catalog as $$
  select x.idmercadoriavariacao, x.iddocumento, x.datahora, x.numero, x.idpessoa, x.qtd, x.valor, x.custo
    from (
      select m.idmercadoriavariacao::bigint, d._iddocumento::bigint as iddocumento, d.datahora, d.numero::text, d.idpessoa::bigint,
             m.qtdestoque::numeric as qtd, m.valtotalliquido::numeric as valor, c.valcusto::numeric as custo,
             row_number() over (partition by m.idmercadoriavariacao order by d.datahora desc) as rn
        from public.erp_documento_mercadoria m
        join public.erp_documento d on d._iddocumento = m._iddocumento
        left join public.erp_documento_mercadoria_custo c on c._iddocumento = m._iddocumento and c._idsequencia = m._idsequencia
       where m.idmercadoriavariacao = any (p_ids)
         and not (d._iddocumento = any (coalesce(p_excluir, '{}')))
         and d.idempresa = 1 and d.tipomovimento = 'E' and d.modelo in ('55', '1A')
         and d.idnaturezaoperacao in (4, 5) and coalesce(d.status, '') not in ('C', 'X')
         and d.sync_deleted_at is null and m.sync_deleted_at is null
         and coalesce(m.flagbonificacao, 'F') <> 'T'
         and m.qtdestoque > 0 and m.valtotalliquido > 0
         and d.datahora <= p_ate
    ) x
   where x.rn <= 3
$$;
revoke execute on function public.rec_ultimas_compras(bigint[], bigint[], timestamptz) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke execute on function public.rec_ultimas_compras(bigint[], bigint[], timestamptz) from anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke execute on function public.rec_ultimas_compras(bigint[], bigint[], timestamptz) from authenticated'; end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then execute 'grant execute on function public.rec_ultimas_compras(bigint[], bigint[], timestamptz) to service_role'; end if;
end $$;
