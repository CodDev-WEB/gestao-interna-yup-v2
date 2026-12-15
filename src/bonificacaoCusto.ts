// Custo médio inflado pela bonificação (Auditoria de bonificação → aba Custo inflado).
// Bonificação lançada com custo entra no custo médio do ERP como se a loja tivesse pago. Aqui se refaz, para cada item,
// só a diferença entre o custo médio do ERP e o custo médio que o item teria se a bonificação entrasse com custo zero:
//  - na entrada da bonificação: diferença += custo lançado nela ÷ saldo depois da entrada;
//  - em cada compra depois (nota de entrada de fornecedor): a diferença se dilui na proporção saldo antes ÷ saldo depois;
//    sem saldo antes, o custo médio recomeça pela compra e a diferença zera;
//  - saídas, devoluções e ajustes não mexem no custo médio, nem na diferença.
// Custo correto hoje = custo médio do ERP − diferença. Cada saída de estoque desde então (vendas e baixas) levou a
// diferença em vigor naquele momento: é o custo a mais lançado nas saídas, que tirou lucro das vendas. O que sobra está no
// estoque (estoque × diferença). As duas partes somam o custo que entrou com as bonificações, menos o que já se diluiu.
import type { Supabase } from './supabase/client'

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

  // Notas de entrada de fornecedor nos últimos 12 meses (são as que mexem no custo médio).
  const [docs, unif] = await Promise.all([
    db.selectAll<Doc>('erp_documento', `idempresa=eq.1&tipomovimento=eq.E&modelo=in.(55,1A)&status=not.in.(C,X)&sync_deleted_at=is.null&datahora=gte.${desde}T03:00:00Z&select=_iddocumento,datahora,idpessoa,modelo,tipomovimento,status`),
    db.select<{ idpessoa: number; idprincipal: number }>('fornecedor_unificado', 'select=idpessoa,idprincipal').catch(() => []),
  ])
  const principal = new Map(unif.map(u => [Number(u.idpessoa), Number(u.idprincipal)]))
  const fornDe = (d: Doc) => { const p = Number(d.idpessoa ?? 0); return principal.get(p) ?? p }
  const compra = new Map(docs.map(d => [Number(d._iddocumento), d]))

  // Linhas bonificadas com produto e o custo que o ERP deu a elas.
  type Lin = { _iddocumento: number; _idsequencia: number; idmercadoriavariacao: number; qtd: Num; qtdestoque: Num }
  const bonLin = (await Promise.all(blocos(docs.map(d => Number(d._iddocumento))).map(b => db.selectAll<Lin>('erp_documento_mercadoria', `_iddocumento=in.(${b.join(',')})&flagbonificacao=eq.T&idmercadoriavariacao=gt.0&sync_deleted_at=is.null&select=_iddocumento,_idsequencia,idmercadoriavariacao,qtd,qtdestoque`)))).flat()
    .filter(l => fornFiltro === null || fornDe(compra.get(Number(l._iddocumento))!) === fornFiltro)
  const bdocs = [...new Set(bonLin.map(l => Number(l._iddocumento)))]
  const custos = (await Promise.all(blocos(bdocs).map(b => db.selectAll<{ _iddocumento: number; _idsequencia: number; valcusto: Num }>('erp_documento_mercadoria_custo', `_iddocumento=in.(${b.join(',')})&select=_iddocumento,_idsequencia,valcusto`)))).flat()
  const custo = new Map(custos.map(c => [`${c._iddocumento}|${c._idsequencia}`, n(c.valcusto)]))
  // Custo lançado nas bonificações, por documento e item.
  const bonus = new Map<string, { valor: number; qtd: number }>()
  for (const l of bonLin) {
    const un = n(l.qtdestoque) > 0 ? n(l.qtdestoque) : n(l.qtd), v = (custo.get(`${l._iddocumento}|${l._idsequencia}`) ?? 0) * un
    const k = `${l._iddocumento}|${l.idmercadoriavariacao}`, a = bonus.get(k) ?? { valor: 0, qtd: 0 }
    a.valor += v; a.qtd += un; bonus.set(k, a)
  }
  const itens = [...new Set([...bonus.entries()].filter(([, b]) => b.valor > 0.005).map(([k]) => Number(k.split('|')[1])))]
  if (!itens.length) return { desde, itens: [], total: total([]) }
  const primeira = new Map<number, string>()
  for (const [k, b] of bonus) if (b.valor > 0.005) { const [d, i] = k.split('|').map(Number), dt = compra.get(d)!.datahora; if (!primeira.has(i) || dt < primeira.get(i)!) primeira.set(i, dt) }
  const inicio = [...primeira.values()].sort()[0]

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
    let dif = 0, bonificado = 0, unidades = 0, ultima = '', forn = 0, saidas = 0, custoSaidas = 0
    for (const m of movs) {
      const b = bonus.get(`${m.doc}|${id}`), d = compra.get(m.doc), entrou = m.depois - m.antes
      // Só saem com a diferença as unidades que existiam (saldo positivo); venda com estoque negativo não leva.
      const saiu = entrou < 0 ? Math.min(-entrou, Math.max(m.antes, 0)) : 0
      if (saiu > 0 && dif > 0) { saidas += saiu; custoSaidas += saiu * dif }
      if (!d || entrou <= 0) continue
      if (fornDe(d) > 1) {
        // Compra de fornecedor: o custo médio se refaz com a entrada.
        const base = m.antes > 0 ? m.depois : entrou
        dif = base > 0 ? ((m.antes > 0 ? dif * m.antes : 0) + (b?.valor ?? 0)) / base : 0
      }
      if (b && b.valor > 0.005) { bonificado += b.valor; unidades += b.qtd; ultima = diaDe(d.datahora); forn = fornDe(d) }
    }
    const correto = atual === null ? null : Math.max(0, atual - dif)
    // O que saiu a mais não passa do custo que entrou com as bonificações menos o que ainda está no estoque.
    custoSaidas = Math.min(custoSaidas, Math.max(0, bonificado - dif * Math.max(est, 0)))
    if (forn) fornecedores.set(id, forn)
    return {
      id, descricao: p?.descricao ?? `Item ${id}`, idfornecedor: forn || null, fornecedor: '' as string,
      bonificacoes_custo: r2(bonificado), unidades_bonificadas: unidades, ultima_bonificacao: ultima || null,
      custo_medio_erp: atual === null ? null : r4(atual), custo_medio_correto: correto === null ? null : r4(correto),
      inflado_unidade: r4(dif), inflado_pct: atual && correto !== null && correto >= 0.01 ? r2(dif * 100 / correto) : null,
      estoque: est, valor_inflado_estoque: r2(dif * Math.max(est, 0)), saidas_desde: saidas, lucro_nao_mostrado: r2(custoSaidas),
    }
  }).filter(l => l.bonificacoes_custo > 0)

  const pessoas = [...new Set(fornecedores.values())]
  const nomes = pessoas.length ? await db.select<{ _idpessoa: number; nome: string | null; sobrenome: string | null }>('erp_pessoa', `_idpessoa=in.(${pessoas.join(',')})&select=_idpessoa,nome,sobrenome`) : []
  const nome = new Map(nomes.map(p => [Number(p._idpessoa), nomePessoa(p) ?? `Fornecedor ${p._idpessoa}`]))
  for (const l of linhas) l.fornecedor = l.idfornecedor ? nome.get(l.idfornecedor) ?? `Fornecedor ${l.idfornecedor}` : ''
  linhas.sort((a, b) => b.valor_inflado_estoque - a.valor_inflado_estoque || b.inflado_unidade - a.inflado_unidade)
  return { desde, itens: linhas, total: total(linhas) }
}

function total(ls: { inflado_unidade: number; valor_inflado_estoque: number; lucro_nao_mostrado: number; bonificacoes_custo: number }[]) {
  return {
    itens: ls.length, ainda_inflados: ls.filter(l => l.inflado_unidade >= 0.01).length,
    custo_lancado_bonificacoes: r2(ls.reduce((a, l) => a + l.bonificacoes_custo, 0)),
    valor_inflado_estoque: r2(ls.reduce((a, l) => a + l.valor_inflado_estoque, 0)),
    lucro_nao_mostrado: r2(ls.reduce((a, l) => a + l.lucro_nao_mostrado, 0)),
  }
}
