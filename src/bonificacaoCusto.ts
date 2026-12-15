// Custo médio inflado pela bonificação (Auditoria de bonificação → aba Custo inflado).
// Bonificação lançada com custo entra no custo médio do ERP como se a loja tivesse pago. Aqui se refaz, para cada item,
// só a diferença entre o custo médio do ERP e o custo médio que o item teria se a bonificação entrasse com custo zero:
//  - na entrada (bonificação ou nota faturada com brinde rateado): diferença += custo a mais lançado ÷ saldo depois;
//  - em cada compra depois (nota de entrada de fornecedor): a diferença se dilui na proporção saldo antes ÷ saldo depois;
//    sem saldo antes, o custo médio recomeça pela compra e a diferença zera;
//  - saídas, devoluções e ajustes não mexem no custo médio, nem na diferença.
// Custo correto hoje = custo médio do ERP − diferença. Cada saída de estoque desde então (vendas e baixas) levou a
// diferença em vigor naquele momento: é o custo a mais lançado nas saídas, que tirou lucro das vendas. O que sobra está no
// estoque (estoque × diferença). As duas partes somam o custo que entrou com as bonificações, menos o que já se diluiu.
import type { Supabase } from './supabase/client'
import { chaveDe, linhasBonificadas, parear, rateio, un, type Lin } from './bonificacao'

type Num = number | string | null
const n = (v: Num | undefined) => (v === null || v === undefined || v === '' ? 0 : Number(v))
const r2 = (v: number) => Math.round(v * 100) / 100
const r4 = (v: number) => Math.round(v * 10000) / 10000
const DIA = 86_400_000
const diaDe = (iso: string) => new Date(Date.parse(iso) - 3 * 3_600_000).toISOString().slice(0, 10)
const soma = (d: string, k: number) => new Date(Date.parse(`${d}T12:00:00Z`) + k * DIA).toISOString().slice(0, 10)
const blocos = <T,>(xs: T[], t = 150) => { const out: T[][] = []; for (let i = 0; i < xs.length; i += t) out.push(xs.slice(i, i + t)); return out }
const nomePessoa = (p?: { nome: string | null; sobrenome: string | null }) => p ? [p.nome, p.sobrenome].map(x => String(x ?? '').trim()).filter(Boolean).join(' ') || null : null

type Doc = { _iddocumento: number; datahora: string; idpessoa: number | null; modelo: string | null; tipomovimento: string | null; status: string | null }
type Hist = { _iddocumento: number; idmercadoriavariacao: number; datahora: string; qtdsaldoatual: Num; qtdnovosaldo: Num }

export async function custoInfladoBonificacao(db: Supabase, q: URLSearchParams, hoje: string) {
  const desde = soma(hoje, -365)
  const fq = q.get('fornecedor'), fornFiltro = fq && /^\d{1,10}$/.test(fq) ? Number(fq) : null

  const ratear = q.get('ratear') !== '0'
  // Notas de bonificação dos últimos 12 meses, cada uma com a sua nota faturada (mesma regra da auditoria).
  const { doc, porDoc, fat, bon, grupos, fornDe } = await parear(db, desde, hoje, fornFiltro)
  const lin = [...grupos.values()].flatMap(g => [...(g.faturada ? fat(g.faturada) : []), ...linhasBonificadas(g, bon)])
  const custos = (await Promise.all(blocos([...new Set(lin.map(l => Number(l._iddocumento)))]).map(b => db.selectAll<{ _iddocumento: number; _idsequencia: number; valcusto: Num }>('erp_documento_mercadoria_custo', `_iddocumento=in.(${b.join(',')})&select=_iddocumento,_idsequencia,valcusto`)))).flat()
  const custo = new Map(custos.map(c => [`${c._iddocumento}|${c._idsequencia}`, n(c.valcusto)]))
  const cl = (l: Lin) => (custo.get(`${l._iddocumento}|${l._idsequencia}`) ?? 0) * un(l)

  // Custo a mais lançado, por nota e item: o que o ERP lançou menos o custo correto.
  //  - linha faturada: correto = custo lançado × k (k < 1 só quando o brinde é rateado);
  //  - bonificado do mesmo produto: correto = zero (a diluição acontece no próprio item);
  //  - brinde (não veio faturado): correto = valor na nota × taxa × k com rateio, ou zero sem rateio.
  const aMais = new Map<string, { valor: number; bonif: number; qtd: number }>()
  const fornItem = new Map<number, { dia: string; forn: number }>()
  const somar = (l: Lin, v: number, bonificado: boolean) => {
    const id = Number(l.idmercadoriavariacao); if (!(id > 0)) return
    const k = `${l._iddocumento}|${id}`, a = aMais.get(k) ?? { valor: 0, bonif: 0, qtd: 0 }
    a.valor += v; if (bonificado) { a.bonif += cl(l); a.qtd += un(l) }
    aMais.set(k, a)
    const d = doc.get(Number(l._iddocumento))!, dia = diaDe(d.datahora)
    if (bonificado && (!fornItem.has(id) || fornItem.get(id)!.dia < dia)) fornItem.set(id, { dia, forn: fornDe(d) })
  }
  for (const g of grupos.values()) {
    const lf = g.faturada ? fat(g.faturada) : [], lb = linhasBonificadas(g, bon)
    const { k, taxa, noFat } = rateio(lf, lb, custo, ratear)
    if (k < 1) for (const l of lf) somar(l, cl(l) * (1 - k), false)
    for (const l of lb) somar(l, cl(l) - (noFat.has(chaveDe(l)) ? 0 : n(l.valtotalliquido) * taxa * (k < 1 ? k : 0)), true)
  }
  const itens = [...new Set([...aMais.entries()].filter(([, a]) => Math.abs(a.valor) > 0.005).map(([k]) => Number(k.split('|')[1])))]
  if (!itens.length) return { desde, ratear, itens: [], total: total([]) }
  const primeira = new Map<number, string>()
  for (const [k, a] of aMais) if (Math.abs(a.valor) > 0.005) { const [d, i] = k.split('|').map(Number), dt = doc.get(d)!.datahora; if (!primeira.has(i) || dt < primeira.get(i)!) primeira.set(i, dt) }
  const inicio = [...primeira.values()].sort()[0]
  void porDoc

  // Movimento de estoque de cada item desde a primeira bonificação, custo médio atual, estoque e vendas.
  const [hist, medio, prods] = await Promise.all([
    Promise.all(blocos(itens, 60).map(b => db.selectAll<Hist>('erp_mercadoria_estoque_historico', `idmercadoriavariacao=in.(${b.join(',')})&_idlocalestoque=eq.1&sync_deleted_at=is.null&datahora=gte.${encodeURIComponent(inicio)}&select=_iddocumento,idmercadoriavariacao,datahora,qtdsaldoatual,qtdnovosaldo&order=_idhistorico.asc`))).then(x => x.flat()),
    Promise.all(blocos(itens).map(b => db.select<{ _idmercadoriavariacao: number; valcustomedio: Num }>('erp_mercadoria_custo', `_idempresa=eq.1&_idmercadoriavariacao=in.(${b.join(',')})&select=_idmercadoriavariacao,valcustomedio`))).then(x => x.flat()),
    Promise.all(blocos(itens).map(b => db.select<{ idmercadoriavariacao: number; descricao: string | null; estoque_atual: Num; preco_venda?: Num }>('vw_produto_lista', `idmercadoriavariacao=in.(${b.join(',')})&select=idmercadoriavariacao,descricao,estoque_atual`))).then(x => x.flat()),
  ])
  const med = new Map(medio.map(m => [Number(m._idmercadoriavariacao), n(m.valcustomedio)]))
  const prod = new Map(prods.map(p => [Number(p.idmercadoriavariacao), p]))
  const porItem = new Map<number, Hist[]>()
  for (const h of hist) { const k = Number(h.idmercadoriavariacao); porItem.set(k, [...(porItem.get(k) ?? []), h]) }
  const fornecedores = new Map<number, number>()

  const linhas = itens.map(id => {
    const hs = porItem.get(id) ?? []
    // Agrupa as linhas do histórico por documento (o mesmo item pode aparecer mais de uma vez na nota).
    const movs: { doc: number; datahora: string; antes: number; depois: number }[] = []
    for (const h of hs) {
      const ult = movs[movs.length - 1]
      if (ult && ult.doc === Number(h._iddocumento)) ult.depois = n(h.qtdnovosaldo)
      else movs.push({ doc: Number(h._iddocumento), datahora: h.datahora, antes: n(h.qtdsaldoatual), depois: n(h.qtdnovosaldo) })
    }
    const atual = med.get(id) ?? null, p = prod.get(id), est = n(p?.estoque_atual)
    let dif = 0, bonificado = 0, aMaisTotal = 0, unidades = 0, ultima = '', saidas = 0, custoSaidas = 0
    const forn = fornItem.get(id)?.forn ?? 0
    for (const m of movs) {
      const b = aMais.get(`${m.doc}|${id}`), d = doc.get(m.doc), entrou = m.depois - m.antes
      // Só saem com a diferença as unidades que existiam (saldo positivo); venda com estoque negativo não leva.
      const saiu = entrou < 0 ? Math.min(-entrou, Math.max(m.antes, 0)) : 0
      if (saiu > 0 && dif !== 0) { saidas += saiu; custoSaidas += saiu * dif }
      if (!d || entrou <= 0) continue
      if (fornDe(d) > 1) {
        // Compra de fornecedor: o custo médio se refaz com a entrada.
        const base = m.antes > 0 ? m.depois : entrou
        dif = base > 0 ? ((m.antes > 0 ? dif * m.antes : 0) + (b?.valor ?? 0)) / base : 0
      }
      if (b) { aMaisTotal += b.valor; bonificado += b.bonif; unidades += b.qtd; if (b.qtd > 0) ultima = diaDe(d.datahora) }
    }
    const correto = atual === null ? null : Math.max(0, atual - dif)
    // O que saiu a mais não passa do custo que entrou com as bonificações menos o que ainda está no estoque.
    const resto = aMaisTotal - dif * Math.max(est, 0)
    custoSaidas = resto >= 0 ? Math.min(custoSaidas, resto) : Math.max(custoSaidas, resto)
    if (forn) fornecedores.set(id, forn)
    return {
      id, descricao: p?.descricao ?? `Item ${id}`, idfornecedor: forn || null, fornecedor: '' as string,
      bonificacoes_custo: r2(bonificado), custo_a_mais_lancado: r2(aMaisTotal), unidades_bonificadas: unidades, ultima_bonificacao: ultima || null,
      custo_medio_erp: atual === null ? null : r4(atual), custo_medio_correto: correto === null ? null : r4(correto),
      inflado_unidade: r4(dif), inflado_pct: atual && correto !== null && correto >= 0.01 ? r2(dif * 100 / correto) : null,
      estoque: est, valor_inflado_estoque: r2(dif * Math.max(est, 0)), saidas_desde: saidas, lucro_nao_mostrado: r2(custoSaidas),
    }
  }).filter(l => Math.abs(l.custo_a_mais_lancado) > 0.005)

  const pessoas = [...new Set(fornecedores.values())]
  const nomes = pessoas.length ? await db.select<{ _idpessoa: number; nome: string | null; sobrenome: string | null }>('erp_pessoa', `_idpessoa=in.(${pessoas.join(',')})&select=_idpessoa,nome,sobrenome`) : []
  const nome = new Map(nomes.map(p => [Number(p._idpessoa), nomePessoa(p) ?? `Fornecedor ${p._idpessoa}`]))
  for (const l of linhas) l.fornecedor = l.idfornecedor ? nome.get(l.idfornecedor) ?? `Fornecedor ${l.idfornecedor}` : ''
  linhas.sort((a, b) => b.valor_inflado_estoque - a.valor_inflado_estoque || b.inflado_unidade - a.inflado_unidade)
  return { desde, ratear, itens: linhas, total: total(linhas) }
}

function total(ls: { inflado_unidade: number; valor_inflado_estoque: number; lucro_nao_mostrado: number; bonificacoes_custo: number; custo_a_mais_lancado: number }[]) {
  return {
    itens: ls.length, ainda_inflados: ls.filter(l => l.inflado_unidade >= 0.01).length, abaixo: ls.filter(l => l.inflado_unidade <= -0.01).length,
    custo_lancado_bonificacoes: r2(ls.reduce((a, l) => a + l.bonificacoes_custo, 0)),
    custo_a_mais_lancado: r2(ls.reduce((a, l) => a + l.custo_a_mais_lancado, 0)),
    valor_inflado_estoque: r2(ls.reduce((a, l) => a + l.valor_inflado_estoque, 0)),
    lucro_nao_mostrado: r2(ls.reduce((a, l) => a + l.lucro_nao_mostrado, 0)),
  }
}
