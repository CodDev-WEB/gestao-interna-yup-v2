-- Vendas perdidas: nome e WhatsApp do cliente (opcionais), para a loja avisar quando o produto chegar. Idempotente.
alter table public.falta_registro add column if not exists cliente_nome text;
alter table public.falta_registro add column if not exists cliente_whatsapp text;  -- só dígitos, com DDD
