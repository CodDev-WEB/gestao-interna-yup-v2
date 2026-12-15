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
async function mixDoFornecedor(db: Supabase, forn: number, hoje: string) {
  const desde = new Date(Date.parse(`${hoje}T12:00:00Z`) - 365 * 86_400_000).toISOString().slice(0, 10)
  const compras = await db.selectAll<{ idmercadoriavariacao: number }>('vw_compra_item', `idfornecedor=eq.${forn}&data=gte.${desde}&valtotalliquido=gt.0&select=idmercadoriavariacao&order=datahora.desc`)
  return [...new Set(compras.map(c => Number(c.idmercadoriavariacao)).filter(Number.isSafeInteger))]
}
async function idsDoFornecedor(db: Supabase, forn: number, modo: 'sugestao' | 'todos', dele: number[]) {
  if (modo === 'todos' || !dele.length) return dele
  // Só os que chegaram ao ponto de pedido e cuja última compra foi com ele (o mesmo critério das Compras sugeridas).
  const sug = (await Promise.all(blocos(dele).map(b => db.select<{ idmercadoriavariacao: number }>('vw_reposicao', `idmercadoriavariacao=in.(${b.join(',')})&sugestao_compra=gt.0&select=idmercadoriavariacao`)))).flat().map(r => Number(r.idmercadoriavariacao))
  if (!sug.length) return []
  const ultimas = (await Promise.all(blocos(sug, 150).map(b => db.selectAll<{ idmercadoriavariacao: number; idfornecedor: number | null }>('vw_compra_item', `idmercadoriavariacao=in.(${b.join(',')})&valtotalliquido=gt.0&select=idmercadoriavariacao,idfornecedor&order=datahora.desc`)))).flat()
  const ult = new Map<number, number>()
  for (const c of ultimas) { const id = Number(c.idmercadoriavariacao); if (!ult.has(id) && Number(c.idfornecedor) > 0) ult.set(id, Number(c.idfornecedor)) }
  return sug.filter(id => ult.get(id) === forn)
}

export type CurvaPor = 'faturamento' | 'unidades' | 'lucro'
type Abc = { idmercadoriavariacao: number; faturamento: Num; qtd: Num; vendas: Num; lucro: Num }
/** Curva ABC dentro do fornecedor: os itens comprados dele em 12 meses (mais os do pedido), ordenados pelo faturamento,
 *  pelas unidades vendidas ou pelo lucro da loja nos últimos 12 meses. A = os que somam 80%; B = os próximos 15%; C = o resto. */
async function curvaFornecedor(db: Supabase, mix: number[], por: CurvaPor) {
  const abc = new Map<number, Abc>()
  for (const r of (await Promise.all(blocos(mix, 150).map(b => db.select<Abc>('mv_produto_abc', `idmercadoriavariacao=in.(${b.join(',')})&select=idmercadoriavariacao,faturamento,qtd,vendas,lucro`)))).flat()) abc.set(Number(r.idmercadoriavariacao), r)
  const val = (a?: Abc) => Math.max(0, n(por === 'unidades' ? a?.qtd : por === 'lucro' ? a?.lucro : a?.faturamento))
  const ord = mix.map(id => ({ id, v: val(abc.get(id)) })).sort((a, b) => b.v - a.v || a.id - b.id)
  const total = ord.reduce((s, x) => s + x.v, 0)
  const out = new Map<number, { curva: 'A' | 'B' | 'C'; posicao: number; participacao: number; faturamento_12m: number; unidades_12m: number; vendas_12m: number; lucro_12m: number | null }>()
  let acum = 0
  ord.forEach((x, k) => {
    const antes = total > 0 ? acum / total : 1
    acum += x.v
    const a = abc.get(x.id)
    out.set(x.id, { curva: x.v <= 0 ? 'C' : antes < 0.8 ? 'A' : antes < 0.95 ? 'B' : 'C', posicao: k + 1, participacao: total > 0 ? Math.round(x.v * 10000 / total) / 100 : 0,
      faturamento_12m: n(a?.faturamento), unidades_12m: n(a?.qtd), vendas_12m: n(a?.vendas), lucro_12m: a?.lucro === null || a?.lucro === undefined ? null : n(a.lucro) })
  })
  return { curva: out, total_itens: mix.length }
}

export async function pedidoItens(db: Supabase, q: URLSearchParams, hoje: string) {
  const fq = q.get('fornecedor'), forn = fq && /^\d{1,10}$/.test(fq) ? Number(fq) : null
  const trazer = q.get('trazer')
  const cp = q.get('curva'), curvaPor: CurvaPor = cp === 'unidades' || cp === 'lucro' ? cp : 'faturamento'
  const mix = forn === null ? [] : await mixDoFornecedor(db, forn, hoje)
  let ids: number[]
  if (trazer === 'sugestao' || trazer === 'todos') {
    if (forn === null) throw new DashError('Escolha o fornecedor para trazer os itens dele.')
    ids = await idsDoFornecedor(db, forn, trazer, mix)
  } else {
    ids = [...new Set((q.get('ids') ?? '').split(',').map(x => x.trim()).filter(x => /^\d{1,10}$/.test(x)).map(Number))]
  }
  if (ids.length > MAX_ITENS) ids = ids.slice(0, MAX_ITENS)
  if (!ids.length) return { fornecedor: forn, itens: [] }

  // Cadastros do mesmo fornecedor (fornecedor_unificado): o código do item pode estar em qualquer um deles.
  const cadastros = forn === null ? [] : [forn, ...(await db.select<{ idpessoa: number }>('fornecedor_unificado', `idprincipal=eq.${forn}&select=idpessoa`).catch(() => [])).map(x => Number(x.idpessoa))]
  const [repo, prods, compras, cad, precos, cadTodos, unif, abcForn] = await Promise.all([
    Promise.all(blocos(ids).map(b => db.select<Record<string, Num | boolean | string>>('vw_reposicao', `idmercadoriavariacao=in.(${b.join(',')})&select=idmercadoriavariacao,classe,venda_media_diaria,ponto_pedido,estoque_maximo,sugestao_compra,em_ruptura,demanda_erratica`))).then(x => x.flat()),
    Promise.all(blocos(ids).map(b => db.select<Record<string, Num | string>>('vw_produto_lista', `idmercadoriavariacao=in.(${b.join(',')})&select=idmercadoriavariacao,descricao,codigobarras,secao,estoque_atual,custo_unitario`))).then(x => x.flat()),
    Promise.all(blocos(ids).map(b => db.selectAll<Record<string, Num | string>>('vw_compra_item', `idmercadoriavariacao=in.(${b.join(',')})&valtotalliquido=gt.0&select=idmercadoriavariacao,data,idfornecedor,qtd,qtdestoque,valtotalliquido&order=datahora.desc`))).then(x => x.flat()),
    cadastros.length ? Promise.all(blocos(ids).map(b => db.select<Record<string, Num | string>>('erp_mercadoria_fornecedor', `_idmercadoriavariacao=in.(${b.join(',')})&_idpessoa=in.(${cadastros.join(',')})&sync_deleted_at=is.null&select=_idmercadoriavariacao,_embalagem,qtdfator,codigoexterno`))).then(x => x.flat()).catch(() => []) : Promise.resolve([]),
    Promise.all(blocos(ids).map(b => db.select<Record<string, Num | string>>('erp_mercadoria_tabela_preco', `_idempresa=eq.1&_idmercadoriavariacao=in.(${b.join(',')})&sync_deleted_at=is.null&select=_idmercadoriavariacao,_idtabela,valpreco,flaginativo&order=_idtabela.asc`))).then(x => x.flat()).catch(() => []),
    // Todos os fornecedores cadastrados para o item no ERP (mesmo os que nunca venderam): aparecem como "sem preço".
    Promise.all(blocos(ids).map(b => db.select<{ _idmercadoriavariacao: number; _idpessoa: number }>('erp_mercadoria_fornecedor', `_idmercadoriavariacao=in.(${b.join(',')})&sync_deleted_at=is.null&select=_idmercadoriavariacao,_idpessoa`))).then(x => x.flat()).catch(() => []),
    db.select<{ idpessoa: number; idprincipal: number }>('fornecedor_unificado', 'select=idpessoa,idprincipal').catch(() => []),
    forn === null ? Promise.resolve(null) : curvaFornecedor(db, [...new Set([...mix, ...ids])], curvaPor),
  ])
  const principal = new Map(unif.map(u => [Number(u.idpessoa), Number(u.idprincipal)]))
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
  // Comparação entre fornecedores: a última compra de cada fornecedor que já vendeu o item (preço por unidade de estoque,
  // para comparar caixa com unidade) e o que foi comprado de cada um nos últimos 12 meses (para a média de compra).
  // Preço com mais de 12 meses aparece, marcado como antigo, mas não entra na indicação de onde comprar.
  const corte = new Date(Date.parse(`${hoje}T12:00:00Z`) - 365 * 86_400_000).toISOString().slice(0, 10)
  type Acum = { ult: Record<string, Num | string>; un12: number; val12: number; compras12: number }
  const porForn = new Map<number, Map<number, Acum>>()
  const unDe = (c: Record<string, Num | string>) => (n(c.qtdestoque as Num) > 0 ? n(c.qtdestoque as Num) : n(c.qtd as Num))
  for (const c of compras) {
    const id = Number(c.idmercadoriavariacao), f = Number(c.idfornecedor)
    if (!(f > 0)) continue
    const m = porForn.get(id) ?? new Map<number, Acum>()
    const a = m.get(f) ?? { ult: c, un12: 0, val12: 0, compras12: 0 }
    if (String(c.data) >= corte) { a.un12 += unDe(c); a.val12 += n(c.valtotalliquido as Num); a.compras12++ }
    m.set(f, a); porForn.set(id, m)
  }
  const cadPor = new Map<number, Set<number>>()
  for (const c of cadTodos) { const id = Number(c._idmercadoriavariacao), f = principal.get(Number(c._idpessoa)) ?? Number(c._idpessoa); if (f > 0) cadPor.set(id, (cadPor.get(id) ?? new Set()).add(f)) }
  const idsNomes = [...new Set([...[...ultQualquer.values()].map(c => Number(c.idfornecedor)), ...[...porForn.values()].flatMap(m => [...m.keys()]), ...[...cadPor.values()].flatMap(x => [...x])].filter(x => x > 0))]
  const pessoas = idsNomes.length ? await db.select<{ _idpessoa: number; nome: string | null; sobrenome: string | null }>('erp_pessoa', `_idpessoa=in.(${idsNomes.join(',')})&select=_idpessoa,nome,sobrenome`) : []
  const nome = new Map(pessoas.map(p => [Number(p._idpessoa), nomePessoa(p)]))
  const unit = (c?: Record<string, Num | string>) => { if (!c) return null; const un = n(c.qtdestoque as Num) > 0 ? n(c.qtdestoque as Num) : n(c.qtd as Num); return un ? Math.round(n(c.valtotalliquido as Num) / un * 10000) / 10000 : null }

  const itens = ids.filter(id => prod.has(id) || rep.has(id)).map(id => {
    const p = prod.get(id), r = rep.get(id), cf = ultForn.get(id), cq = ultQualquer.get(id), ci = cadItem.get(id)
    const custoForn = unit(cf), custoUlt = unit(cq), custoCad = nn(p?.custo_unitario as Num)
    const custo = custoForn ?? custoUlt ?? (custoCad && custoCad > 0 ? custoCad : null)
    const pv = preco.get(id) ?? null
    const margem = (c: number | null) => (pv && c !== null && c > 0 ? Math.round((pv - c) * 10000 / pv) / 100 : null)
    const pf = porForn.get(id) ?? new Map<number, Acum>()
    const fornecedores = [...pf.entries()].map(([f, a]) => {
      const c = unit(a.ult), media = a.un12 > 0 ? Math.round(a.val12 / a.un12 * 10000) / 10000 : null
      return { id: f, nome: nome.get(f) ?? `Fornecedor ${f}`, custo: c as number, data: a.ult.data as string, margem: margem(c), antigo: String(a.ult.data) < corte, compras_12m: a.compras12, unidades_12m: a.un12, media_12m: media }
    }).filter(x => x.custo !== null && x.custo > 0)
      .sort((a, b) => Number(a.antigo) - Number(b.antigo) || a.custo - b.custo || b.data.localeCompare(a.data))
    // Média de compra dos últimos 12 meses, somando todos os fornecedores (ponderada pelas unidades).
    const un12 = [...pf.values()].reduce((s, a) => s + a.un12, 0), val12 = [...pf.values()].reduce((s, a) => s + a.val12, 0)
    const mediaCompra = un12 > 0 ? Math.round(val12 / un12 * 10000) / 10000 : null
    const semPreco = [...(cadPor.get(id) ?? [])].filter(f => !pf.has(f)).map(f => ({ id: f, nome: nome.get(f) ?? `Fornecedor ${f}` }))
    return {
      id, descricao: (p?.descricao as string | null) ?? `Item ${id}`, codigobarras: (p?.codigobarras as string | null) ?? null, secao: (p?.secao as string | null) ?? null,
      classe: (r?.classe as string | undefined) ?? null,
      // Curva dentro do fornecedor (com fornecedor escolhido); sem fornecedor, vale a curva da loja (classe).
      curva_forn: abcForn?.curva.get(id)?.curva ?? null, abc_forn: abcForn?.curva.get(id) ?? null, no_mix: mix.includes(id), estoque: n(p?.estoque_atual as Num),
      venda_dia: n(r?.venda_media_diaria as Num), ponto_pedido: nn(r?.ponto_pedido as Num), estoque_maximo: nn(r?.estoque_maximo as Num),
      sugestao: n(r?.sugestao_compra as Num), demanda_irregular: r?.demanda_erratica === true,
      custo, custo_origem: custoForn !== null ? 'fornecedor' : custoUlt !== null ? 'ultima_compra' : custo !== null ? 'cadastro' : null,
      custo_fornecedor: custoForn, compra_fornecedor: (cf?.data as string | undefined) ?? null,
      custo_ultima: custoUlt, ultima_compra: (cq?.data as string | undefined) ?? null,
      ultimo_fornecedor: cq ? nome.get(Number(cq.idfornecedor)) ?? `Fornecedor ${cq.idfornecedor}` : null,
      preco_venda: pv, margem: margem(custo),
      // Fornecedores que já venderam o item: primeiro os de preço recente (12 meses), do mais barato para o mais caro.
      // melhor: o mais barato com preço recente (onde é mais viável comprar).
      fornecedores, melhor: fornecedores.find(f => !f.antigo) ?? null, media_compra: mediaCompra, media_margem: margem(mediaCompra),
      sem_preco: semPreco,
      codigo_fornecedor: (ci?.codigoexterno as string | null | undefined) || null, embalagem: (ci?._embalagem as string | null | undefined) || null,
      fator: nn(ci?.qtdfator as Num),
    }
  })
  // Os mais vantajosos primeiro: curva A do fornecedor, e dentro da curva os que mais vendem por dia (giram mais rápido).
  const ordemCurva = (c: string | null) => (c === 'A' ? 0 : c === 'B' ? 1 : 2)
  if (trazer) itens.sort((a, b) => ordemCurva(a.curva_forn) - ordemCurva(b.curva_forn) || b.venda_dia - a.venda_dia || (a.abc_forn?.posicao ?? 1e9) - (b.abc_forn?.posicao ?? 1e9) || a.descricao.localeCompare(b.descricao, 'pt-BR'))
  return { fornecedor: forn, curva_por: curvaPor, mix_itens: abcForn?.total_itens ?? 0, itens }
}
