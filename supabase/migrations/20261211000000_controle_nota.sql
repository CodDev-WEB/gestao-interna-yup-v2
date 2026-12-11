-- Controle de saída por nota de entrada (Fornecedores → Controle por nota).
-- Uma linha por nota acompanhada à parte; itens e parcelas em JSON. Só o Worker (chave de serviço) lê: RLS ligado e sem políticas bloqueia anon e authenticated.
create table if not exists public.controle_nota (
  chave      text primary key,
  entrada    date not null,
  dados      jsonb not null,  -- { titulo, fornecedor, destinatario?, numero?, entrada, valor_nota?, observacao?, parcelas?: [{vencimento, valor}], itens: [{id, codigo_fornecedor?, descricao, ean?, qtd, custo}] }
  criado_em  timestamptz not null default now(),
  alterado_em timestamptz not null default now()
);
alter table public.controle_nota enable row level security;
