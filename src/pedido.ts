// Sugestivo de pedido: para os itens escolhidos (e um fornecedor), junta estoque, venda por dia, sugestão de compra,
// custo (último preço com o fornecedor escolhido; senão a última compra de qualquer um; senão o custo do cadastro),
// código e embalagem do item no fornecedor e preço de venda. A quantidade fica com quem monta o pedido.
import type { Supabase } from './supabase/client'
import { DashError } from './dash'

type Num = number | string | null
const n = (v: Num | undefined) => (v === null || v === undefined || v === '' ? 0 : Number(v))
const nn = (v: Num | undefined) => (v === null || v === undefined || v === '' || !isFinite(Number(v)) ? null : Number(v))
const blocos = (ids: number[], t = 100) => { const out: number[][] = []; for (let i = 0; i < ids.length; i += t) out.push(ids.slice(i, i + t)); return out }
const nomePessoa = (p?: { nome: string | null; sobrenome: string | null }) => p ? [p.nome, p.sobrenome].map(x => String(x ?? '').trim()).filter(Boolean).join(' ') || null : null
const MAX_ITENS = 1000

/** Itens de um fornecedor: os que precisam de compra (pela última compra de cada item) ou tudo o que foi comprado dele em 12 meses. */
async function idsDoFornecedor(db: Supabase, forn: number, modo: 'sugestao' | 'todos', hoje: string) {
  const desde = new Date(Date.parse(`${hoje}T12:00:00Z`) - 365 * 86_400_000).toISOString().slice(0, 10)
  const compras = await db.selectAll<{ idmercadoriavariacao: number }>('vw_compra_item', `idfornecedor=eq.${forn}&data=gte.${desde}&valtotalliquido=gt.0&select=idmercadoriavariacao&order=datahora.desc`)
  const dele = [...new Set(compras.map(c => Number(c.idmercadoriavariacao)).filter(Number.isSafeInteger))]
  if (modo === 'todos' || !dele.length) return dele
  // Só os que chegaram ao ponto de pedido e cuja última compra foi com ele (o mesmo critério das Compras sugeridas).
  const sug = (await Promise.all(blocos(dele).map(b => db.select<{ idmercadoriavariacao: number }>('vw_reposicao', `idmercadoriavariacao=in.(${b.join(',')})&sugestao_compra=gt.0&select=idmercadoriavariacao`)))).flat().map(r => Number(r.idmercadoriavariacao))
  if (!sug.length) return []
  const ultimas = (await Promise.all(blocos(sug, 150).map(b => db.selectAll<{ idmercadoriavariacao: number; idfornecedor: number | null }>('vw_compra_item', `idmercadoriavariacao=in.(${b.join(',')})&valtotalliquido=gt.0&select=idmercadoriavariacao,idfornecedor&order=datahora.desc`)))).flat()
  const ult = new Map<number, number>()
  for (const c of ultimas) { const id = Number(c.idmercadoriavariacao); if (!ult.has(id) && Number(c.idfornecedor) > 0) ult.set(id, Number(c.idfornecedor)) }
  return sug.filter(id => ult.get(id) === forn)
}

export async function pedidoItens(db: Supabase, q: URLSearchParams, hoje: string) {
  const fq = q.get('fornecedor'), forn = fq && /^\d{1,10}$/.test(fq) ? Number(fq) : null
  const trazer = q.get('trazer')
  let ids: number[]
  if (trazer === 'sugestao' || trazer === 'todos') {
    if (forn === null) throw new DashError('Escolha o fornecedor para trazer os itens dele.')
    ids = await idsDoFornecedor(db, forn, trazer, hoje)
  } else {
    ids = [...new Set((q.get('ids') ?? '').split(',').map(x => x.trim()).filter(x => /^\d{1,10}$/.test(x)).map(Number))]
  }
  if (ids.length > MAX_ITENS) ids = ids.slice(0, MAX_ITENS)
  if (!ids.length) return { fornecedor: forn, itens: [] }

  // Cadastros do mesmo fornecedor (fornecedor_unificado): o código do item pode estar em qualquer um deles.
  const cadastros = forn === null ? [] : [forn, ...(await db.select<{ idpessoa: number }>('fornecedor_unificado', `idprincipal=eq.${forn}&select=idpessoa`).catch(() => [])).map(x => Number(x.idpessoa))]
  const [repo, prods, compras, cad, precos] = await Promise.all([
    Promise.all(blocos(ids).map(b => db.select<Record<string, Num | boolean | string>>('vw_reposicao', `idmercadoriavariacao=in.(${b.join(',')})&select=idmercadoriavariacao,classe,venda_media_diaria,ponto_pedido,estoque_maximo,sugestao_compra,em_ruptura,demanda_erratica`))).then(x => x.flat()),
    Promise.all(blocos(ids).map(b => db.select<Record<string, Num | string>>('vw_produto_lista', `idmercadoriavariacao=in.(${b.join(',')})&select=idmercadoriavariacao,descricao,codigobarras,secao,estoque_atual,custo_unitario`))).then(x => x.flat()),
    Promise.all(blocos(ids).map(b => db.selectAll<Record<string, Num | string>>('vw_compra_item', `idmercadoriavariacao=in.(${b.join(',')})&valtotalliquido=gt.0&select=idmercadoriavariacao,data,idfornecedor,qtd,qtdestoque,valtotalliquido&order=datahora.desc`))).then(x => x.flat()),
    cadastros.length ? Promise.all(blocos(ids).map(b => db.select<Record<string, Num | string>>('erp_mercadoria_fornecedor', `_idmercadoriavariacao=in.(${b.join(',')})&_idpessoa=in.(${cadastros.join(',')})&sync_deleted_at=is.null&select=_idmercadoriavariacao,_embalagem,qtdfator,codigoexterno`))).then(x => x.flat()).catch(() => []) : Promise.resolve([]),
    Promise.all(blocos(ids).map(b => db.select<Record<string, Num | string>>('erp_mercadoria_tabela_preco', `_idempresa=eq.1&_idmercadoriavariacao=in.(${b.join(',')})&sync_deleted_at=is.null&select=_idmercadoriavariacao,_idtabela,valpreco,flaginativo&order=_idtabela.asc`))).then(x => x.flat()).catch(() => []),
  ])
  const rep = new Map(repo.map(r => [Number(r.idmercadoriavariacao), r]))
  const prod = new Map(prods.map(p => [Number(p.idmercadoriavariacao), p]))
  const preco = new Map<number, number>()
  for (const p of precos) if (!preco.has(Number(p._idmercadoriavariacao)) && p.flaginativo !== 'T' && n(p.valpreco) > 0) preco.set(Number(p._idmercadoriavariacao), n(p.valpreco))
  const cadItem = new Map<number, Record<string, Num | string>>()
  for (const c of cad) if (!cadItem.has(Number(c._idmercadoriavariacao)) || c.codigoexterno) cadItem.set(Number(c._idmercadoriavariacao), c)
  // Última compra com o fornecedor escolhido e última compra de qualquer fornecedor (já vêm da mais nova para a mais antiga).
  const ultForn = new Map<number, Record<string, Num | string>>(), ultQualquer = new Map<number, Record<string, Num | string>>()
  for (const c of compras) {
    const id = Number(c.idmercadoriavariacao)
    if (!ultQualquer.has(id)) ultQualquer.set(id, c)
    if (forn !== null && Number(c.idfornecedor) === forn && !ultForn.has(id)) ultForn.set(id, c)
  }
  // Comparação entre fornecedores: a última compra de cada fornecedor nos últimos 12 meses (preço mais velho que isso
  // já não vale como referência). Preço por unidade de estoque, para comparar caixa com unidade.
  const corte = new Date(Date.parse(`${hoje}T12:00:00Z`) - 365 * 86_400_000).toISOString().slice(0, 10)
  const porForn = new Map<number, Map<number, Record<string, Num | string>>>()
  for (const c of compras) {
    const id = Number(c.idmercadoriavariacao), f = Number(c.idfornecedor)
    if (!(f > 0) || String(c.data) < corte) continue
    const m = porForn.get(id) ?? new Map<number, Record<string, Num | string>>()
    if (!m.has(f)) m.set(f, c)
    porForn.set(id, m)
  }
  const idsNomes = [...new Set([...[...ultQualquer.values()].map(c => Number(c.idfornecedor)), ...[...porForn.values()].flatMap(m => [...m.keys()])].filter(x => x > 0))]
  const pessoas = idsNomes.length ? await db.select<{ _idpessoa: number; nome: string | null; sobrenome: string | null }>('erp_pessoa', `_idpessoa=in.(${idsNomes.join(',')})&select=_idpessoa,nome,sobrenome`) : []
  const nome = new Map(pessoas.map(p => [Number(p._idpessoa), nomePessoa(p)]))
  const unit = (c?: Record<string, Num | string>) => { if (!c) return null; const un = n(c.qtdestoque as Num) > 0 ? n(c.qtdestoque as Num) : n(c.qtd as Num); return un ? Math.round(n(c.valtotalliquido as Num) / un * 10000) / 10000 : null }

  const itens = ids.filter(id => prod.has(id) || rep.has(id)).map(id => {
    const p = prod.get(id), r = rep.get(id), cf = ultForn.get(id), cq = ultQualquer.get(id), ci = cadItem.get(id)
    const custoForn = unit(cf), custoUlt = unit(cq), custoCad = nn(p?.custo_unitario as Num)
    const custo = custoForn ?? custoUlt ?? (custoCad && custoCad > 0 ? custoCad : null)
    const pv = preco.get(id) ?? null
    const margem = (c: number | null) => (pv && c !== null && c > 0 ? Math.round((pv - c) * 10000 / pv) / 100 : null)
    const fornecedores = [...(porForn.get(id) ?? new Map()).entries()].map(([f, c]) => ({ id: f, nome: nome.get(f) ?? `Fornecedor ${f}`, custo: unit(c), data: c.data as string, margem: margem(unit(c)) }))
      .filter(x => x.custo !== null && x.custo > 0).sort((a, b) => (a.custo as number) - (b.custo as number) || b.data.localeCompare(a.data))
    return {
      id, descricao: (p?.descricao as string | null) ?? `Item ${id}`, codigobarras: (p?.codigobarras as string | null) ?? null, secao: (p?.secao as string | null) ?? null,
      classe: (r?.classe as string | undefined) ?? null, estoque: n(p?.estoque_atual as Num),
      venda_dia: n(r?.venda_media_diaria as Num), ponto_pedido: nn(r?.ponto_pedido as Num), estoque_maximo: nn(r?.estoque_maximo as Num),
      sugestao: n(r?.sugestao_compra as Num), demanda_irregular: r?.demanda_erratica === true,
      custo, custo_origem: custoForn !== null ? 'fornecedor' : custoUlt !== null ? 'ultima_compra' : custo !== null ? 'cadastro' : null,
      custo_fornecedor: custoForn, compra_fornecedor: (cf?.data as string | undefined) ?? null,
      custo_ultima: custoUlt, ultima_compra: (cq?.data as string | undefined) ?? null,
      ultimo_fornecedor: cq ? nome.get(Number(cq.idfornecedor)) ?? `Fornecedor ${cq.idfornecedor}` : null,
      preco_venda: pv, margem: margem(custo),
      // Fornecedores que venderam este item nos últimos 12 meses, do mais barato para o mais caro (o 1º é o melhor preço).
      fornecedores, melhor: fornecedores[0] ?? null,
      codigo_fornecedor: (ci?.codigoexterno as string | null | undefined) || null, embalagem: (ci?._embalagem as string | null | undefined) || null,
      fator: nn(ci?.qtdfator as Num),
    }
  })
  // Os que mais precisam primeiro (maior sugestão em valor); depois por nome.
  if (trazer) itens.sort((a, b) => b.sugestao * (b.custo ?? 0) - a.sugestao * (a.custo ?? 0) || a.descricao.localeCompare(b.descricao, 'pt-BR'))
  return { fornecedor: forn, itens }
}
