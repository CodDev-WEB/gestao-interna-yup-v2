-- PIN do acesso de veterinário guardado também cifrado (AES-GCM, chave do servidor),
-- para a loja poder consultá-lo no painel. O login continua conferindo pelo hash.
alter table public.vet_medico add column if not exists pin_cifrado text;
