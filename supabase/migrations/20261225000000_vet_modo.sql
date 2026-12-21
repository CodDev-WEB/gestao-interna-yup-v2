-- Portal do veterinário: modo de cada acesso.
--   receita = sistema com receita (catálogo + emissão de receitas)
--   estoque = apenas visualização de estoque (só o catálogo)
alter table public.vet_medico add column if not exists modo text not null default 'receita';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'vet_medico_modo_check') then
    alter table public.vet_medico add constraint vet_medico_modo_check check (modo in ('receita', 'estoque'));
  end if;
end $$;
