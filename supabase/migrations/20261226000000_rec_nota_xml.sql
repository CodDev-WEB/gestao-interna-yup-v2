-- Conferência de recebimento: guarda o XML original de cada NF-e, para a nota ser vista com todas as informações.
alter table public.rec_nota add column if not exists xml text;
