-- Conferência física: o nome do produto vem do cadastro da mercadoria quando a variação do ERP tem descrição vazia
-- (no ERP a descrição da variação vem sempre em branco). Recria cf_criar e corrige os itens já criados.

create or replace function public.cf_criar(p jsonb, p_quem text)
returns jsonb
language plpgsql volatile security definer set search_path = public, pg_catalog as $$
declare
  v_id bigint; v_n int;
  v_nota bigint := nullif(p->>'nota', '')::bigint;
  v_forn bigint := nullif(p->>'fornecedor', '')::bigint;
  v_de date := nullif(p->>'de', '')::date;
  v_ate date := nullif(p->>'ate', '')::date;
  v_grupo bigint := nullif(p->>'grupo', '')::bigint;
  v_setor text := nullif(p->>'setor', '');
  v_ids bigint[] := coalesce((select array_agg(x::bigint) from jsonb_array_elements_text(coalesce(p->'ids', '[]'::jsonb)) x), '{}');
  v_saldo boolean := coalesce((p->>'so_com_saldo')::boolean, false);
  v_por_entrada boolean := v_nota is not null or v_forn is not null or v_de is not null or v_ate is not null;
begin
  if coalesce(trim(p->>'titulo'), '') = '' then raise exception 'Dê um nome para a conferência.'; end if;
  if not v_por_entrada and v_grupo is null and v_setor is null and cardinality(v_ids) = 0 then
    raise exception 'Escolha uma nota, um fornecedor, um período de entrada, uma categoria ou produtos.';
  end if;

  insert into public.cf_conferencia (titulo, origem, criado_por) values (trim(p->>'titulo'), p - 'titulo', p_quem) returning id into v_id;

  with entradas as (
    select c.idmercadoriavariacao, c.iddocumento, c.datahora, c.idfornecedor, sum(c.qtdestoque) as qtd
      from public.vw_compra_item c
     where v_por_entrada
       and (v_nota is null or c.iddocumento = v_nota)
       and (v_forn is null or c.idfornecedor = v_forn)
       and (v_de is null or c.data >= v_de)
       and (v_ate is null or c.data <= v_ate)
     group by 1, 2, 3, 4
  ), escolhidos as (
    select distinct on (e.idmercadoriavariacao) e.idmercadoriavariacao, e.iddocumento, e.datahora, e.idfornecedor, e.qtd
      from entradas e order by e.idmercadoriavariacao, e.datahora desc
  ), alvo as (
    select idmercadoriavariacao from escolhidos
    union
    select unnest(v_ids)
    union
    select v._idmercadoriavariacao
      from public.erp_mercadoria_variacao v join public.erp_mercadoria m on m._idmercadoria = v.idmercadoria
      left join public.cad_setor_comercial sc on sc.idmercadoriavariacao = v._idmercadoriavariacao
     where not v_por_entrada and v.sync_deleted_at is null and (v_grupo is not null or v_setor is not null)
       and (v_grupo is null or m.idgrupo = v_grupo) and (v_setor is null or sc.setor = v_setor)
  ), ultima as ( -- última entrada de cada produto (para quem não veio de uma entrada filtrada)
    select distinct on (c.idmercadoriavariacao) c.idmercadoriavariacao, c.iddocumento, c.datahora, c.idfornecedor, c.qtdestoque as qtd
      from public.vw_compra_item c join alvo a using (idmercadoriavariacao)
     order by c.idmercadoriavariacao, c.datahora desc
  ), linhas as (
    select a.idmercadoriavariacao, coalesce(e.iddocumento, u.iddocumento) as iddoc, coalesce(e.datahora, u.datahora) as data_entrada,
           coalesce(e.idfornecedor, u.idfornecedor) as idforn, coalesce(e.qtd, u.qtd) as qtd
      from alvo a left join escolhidos e using (idmercadoriavariacao) left join ultima u using (idmercadoriavariacao)
  )
  insert into public.cf_item (conferencia_id, idmercadoriavariacao, descricao, codigobarras, grupo, setor, idfornecedor, fornecedor,
                              iddocumento_entrada, nota, data_entrada, qtd_recebida)
  select v_id, l.idmercadoriavariacao, coalesce(nullif(trim(v.descricao), ''), m.descricao), v.codigobarras, g.descricao, sc.setor, l.idforn,
         nullif(trim(concat_ws(' ', pe.nome, pe.sobrenome)), ''), l.iddoc, d.numero, l.data_entrada, l.qtd
    from linhas l
    join public.erp_mercadoria_variacao v on v._idmercadoriavariacao = l.idmercadoriavariacao
    left join public.erp_mercadoria m on m._idmercadoria = v.idmercadoria
    left join public.erp_mercadoria_grupo g on g._idgrupo = m.idgrupo
    left join public.cad_setor_comercial sc on sc.idmercadoriavariacao = l.idmercadoriavariacao
    left join public.erp_pessoa pe on pe._idpessoa = l.idforn
    left join public.erp_documento d on d._iddocumento = l.iddoc
   where not v_saldo or exists (select 1 from public.erp_mercadoria_estoque e where e._idmercadoriavariacao = l.idmercadoriavariacao
                                   and e._idlocalestoque = 1 and e._idempresa = 1 and e.sync_deleted_at is null and e.qtdsaldo > 0)
  on conflict (conferencia_id, idmercadoriavariacao) do nothing;

  get diagnostics v_n = row_count;
  if v_n = 0 then
    delete from public.cf_conferencia where id = v_id;
    raise exception 'Nenhum produto encontrado com esses filtros.';
  end if;
  if v_n > 3000 then
    delete from public.cf_conferencia where id = v_id;
    raise exception 'São % produtos: divida em conferências menores (até 3.000).', v_n;
  end if;
  insert into public.cf_alteracao (conferencia_id, campo, novo, por) values (v_id, 'criacao', v_n || ' produtos', p_quem);
  return jsonb_build_object('id', v_id, 'itens', v_n);
end $$;

update public.cf_item i
   set descricao = m.descricao
  from public.erp_mercadoria_variacao v
  join public.erp_mercadoria m on m._idmercadoria = v.idmercadoria
 where v._idmercadoriavariacao = i.idmercadoriavariacao
   and nullif(trim(i.descricao), '') is null
   and nullif(trim(m.descricao), '') is not null;

do $$
begin
  revoke execute on function public.cf_criar(jsonb, text) from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke execute on function public.cf_criar(jsonb, text) from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke execute on function public.cf_criar(jsonb, text) from authenticated; end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then grant execute on function public.cf_criar(jsonb, text) to service_role; end if;
end $$;
