// Giro e tempo de prateleira por fornecedor, produto a produto, num período (3, 6 ou 12 meses):
//  - Comprado deste fornecedor: unidades, valor, nº de compras, última compra e intervalo médio entre compras.
//  - Vendido no período (o produto inteiro, de qualquer fornecedor): unidades, venda líquida, custo (CMV), lucro, margem.
//  - Estoque atual (unidades e valor a custo), venda média por dia e cobertura (dias de estoque no ritmo atual).
//  - Giro = CMV do período ÷ estoque médio a custo; dias para girar = dias do período ÷ giro.
//  - Tempo de prateleira (PEPS): cada unidade vendida sai do lote mais antigo; média dos dias entre a entrada do lote
//    e a venda. O estoque que já havia no início conta como entrado no 1º dia do período (prateleira "ao menos").
//  - Idade do estoque atual: há quantos dias, em média, as unidades que ainda estão na prateleira entraram.
//  - Renovar a cada: lote médio comprado ÷ venda por dia.
//  - Situação e viabilidade pela cobertura, pelos dias sem venda e pela margem.
// Só a loja (empresa 1).

import type { Supabase } from './supabase/client'

const c = (v: unknown) => Math.round(Number(v ?? 0) * 100)
const n = (v: unknown) => (v === null || v === undefined || v === '' ? 0 : Number(v))
const dias = (a: string, b: string) => Math.round((new Date(`${b}T12:00:00Z`).getTime() - new Date(`${a}T12:00:00Z`).getTime()) / 86400_000)
function blocos<T>(l: T[], t: number) { const o: T[][] = []; for (let i = 0; i < l.length; i += t) o.push(l.slice(i, i + t)); return o }

type Compra = { iddocumento: number; data: string; idfornecedor: number; idmercadoriavariacao: number; descricao: string | null; qtdestoque: number | null; qtd: number; valtotalliquido: number; custo_unitario: number | null }
type Venda = { data: string; idmercadoriavariacao: number; qtd: number; valtotalliquido: number; custo_total: number | null }

export async function giroFornecedor(db: Supabase, idfornecedor: number, meses: number, hoje: string) {
  const [y, m, d] = hoje.split('-').map(Number)
  const de = new Date(Date.UTC(y, m - 1 - meses, d)).toISOString().slice(0, 10)
  const periodo = dias(de, hoje) + 1
  const [forn] = await db.select<{ nome: string | null }>('erp_pessoa', `_idpessoa=eq.${idfornecedor}&select=nome`).catch(() => [])

  // Compras deste fornecedor no período: definem a lista de produtos.
  const doForn = await db.selectAll<Compra>('vw_compra_item', `idfornecedor=eq.${idfornecedor}&data=gte.${de}&data=lte.${hoje}&select=iddocumento,data,idfornecedor,idmercadoriavariacao,descricao,qtdestoque,qtd,valtotalliquido,custo_unitario&order=data.asc,iddocumento.asc,idsequencia.asc`)
  const ids = [...new Set(doForn.map(x => Number(x.idmercadoriavariacao)))]
  if (!ids.length) return { fornecedor: { id: idfornecedor, nome: forn?.nome ?? null }, de, ate: hoje, dias: periodo, produtos: [], total: null }

  const todasCompras: Compra[] = [], vendas: Venda[] = [], estoque: { idmercadoriavariacao: number; descricao: string | null; estoque_atual: number; custo_unitario: number; valor_estoque: number; ultima_venda: string | null; dias_sem_venda: number | null; setor: string | null }[] = [], setores: { idmercadoriavariacao: number; setor: string }[] = []
  for (const b of blocos(ids, 150)) {
    const l = b.join(',')
    const [cp, vd, es, st] = await Promise.all([
      db.selectAll<Compra>('vw_compra_item', `idmercadoriavariacao=in.(${l})&data=gte.${de}&data=lte.${hoje}&select=iddocumento,data,idfornecedor,idmercadoriavariacao,descricao,qtdestoque,qtd,valtotalliquido,custo_unitario&order=data.asc,iddocumento.asc,idsequencia.asc`),
      db.selectAll<Venda>('vw_venda_item', `idempresa=eq.1&idmercadoriavariacao=in.(${l})&data=gte.${de}&data=lte.${hoje}&select=data,idmercadoriavariacao,qtd,valtotalliquido,custo_total&order=data.asc,iddocumento.asc,idsequencia.asc`),
      db.selectAll<typeof estoque[number]>('vw_produto_desempenho', `idmercadoriavariacao=in.(${l})&select=idmercadoriavariacao,descricao,estoque_atual,custo_unitario,valor_estoque,ultima_venda,dias_sem_venda,setor&order=idmercadoriavariacao.asc`),
      db.selectAll<{ idmercadoriavariacao: number; setor: string }>('cad_setor_comercial', `idmercadoriavariacao=in.(${l})&select=idmercadoriavariacao,setor&order=idmercadoriavariacao.asc`).catch(() => []),
    ])
    todasCompras.push(...cp); vendas.push(...vd); estoque.push(...es); setores.push(...st)
  }
  const agrupa = <T extends { idmercadoriavariacao: number }>(l: T[]) => { const mm = new Map<number, T[]>(); for (const x of l) { const k = Number(x.idmercadoriavariacao); const a = mm.get(k); if (a) a.push(x); else mm.set(k, [x]) } return mm }
  const fPor = agrupa(doForn), cPor = agrupa(todasCompras), vPor = agrupa(vendas)
  const ePor = new Map(estoque.map(e => [Number(e.idmercadoriavariacao), e])), sPor = new Map(setores.map(s => [Number(s.idmercadoriavariacao), s.setor]))
  const un = (x: Compra) => n(x.qtdestoque ?? x.qtd)

  const produtos = ids.map(id => {
    const fc = fPor.get(id) ?? [], tc = cPor.get(id) ?? [], vs = vPor.get(id) ?? [], e = ePor.get(id)
    const descricao = e?.descricao ?? fc[0]?.descricao ?? null
    // Comprado deste fornecedor
    const docs = [...new Map(fc.map(x => [x.iddocumento, x.data])).values()].sort()
    const qtdForn = fc.reduce((a, x) => a + un(x), 0), valorForn = fc.reduce((a, x) => a + c(x.valtotalliquido), 0)
    const intervalos = docs.slice(1).map((dt, i) => dias(docs[i], dt))
    const intervalo = intervalos.length ? Math.round(intervalos.reduce((a, x) => a + x, 0) / intervalos.length) : null
    const qtdTodas = tc.reduce((a, x) => a + un(x), 0)
    // Vendido
    const qtdV = vs.reduce((a, x) => a + n(x.qtd), 0), liq = vs.reduce((a, x) => a + c(x.valtotalliquido), 0), cmv = vs.reduce((a, x) => a + c(x.custo_total), 0)
    const diasVenda = new Set(vs.map(x => x.data)).size
    const vmd = qtdV / periodo
    // Estoque
    const est = n(e?.estoque_atual), custoUn = n(e?.custo_unitario), valorEst = Math.max(0, Math.round(est * custoUn * 100))
    const estInicio = Math.max(0, est - qtdTodas + qtdV)
    const estMedioValor = Math.round(((Math.max(0, est) + estInicio) / 2) * custoUn * 100)
    const giro = estMedioValor > 0 ? cmv / estMedioValor : null
    const cobertura = vmd > 0 && est > 0 ? Math.round(est / vmd) : null
    // PEPS: lotes = estoque inicial (no 1º dia) + compras de todos os fornecedores; vendas consomem o lote mais antigo.
    const lotes: { data: string; q: number }[] = []
    if (estInicio > 0) lotes.push({ data: de, q: estInicio })
    for (const x of tc) if (un(x) > 0) lotes.push({ data: x.data, q: un(x) })
    let li = 0, somaDias = 0, somaQtd = 0
    for (const v of vs) {
      let q = n(v.qtd)
      while (q > 0 && li < lotes.length) {
        if (lotes[li].data > v.data) break // venda antes de qualquer entrada registrada: fica fora da média
        const t = Math.min(q, lotes[li].q)
        somaDias += t * Math.max(0, dias(lotes[li].data, v.data)); somaQtd += t
        lotes[li].q -= t; q -= t
        if (lotes[li].q <= 1e-9) li++
      }
    }
    const prateleira = somaQtd > 0 ? Math.round(somaDias / somaQtd) : null
    const restantes = lotes.slice(li).filter(l => l.q > 0)
    const qRest = restantes.reduce((a, l) => a + l.q, 0)
    const idade = qRest > 0 && est > 0 ? Math.round(restantes.reduce((a, l) => a + l.q * dias(l.data, hoje), 0) / qRest) : null
    const loteMedio = docs.length ? qtdForn / docs.length : 0
    const renovar = vmd > 0 && loteMedio > 0 ? Math.round(loteMedio / vmd) : null
    const margem = liq > 0 ? Math.round((liq - cmv) * 10000 / liq) / 100 : null
    const diasSemVenda = e?.dias_sem_venda ?? (vs.length ? dias(vs[vs.length - 1].data, hoje) : null)

    // Situação e viabilidade
    let situacao: string, viab: 'manter' | 'rever' | 'tirar', motivo: string
    if (qtdV <= 0 && est > 0) { situacao = 'parado'; viab = 'tirar'; motivo = `Não vendeu em ${periodo} dias e tem ${est} un. na prateleira` }
    else if (qtdV <= 0) { situacao = 'inativo'; viab = 'rever'; motivo = 'Sem venda e sem estoque no período' }
    else if (est <= 0 && (diasSemVenda ?? 0) > 90) { situacao = 'inativo'; viab = 'rever'; motivo = `Sem estoque e ${diasSemVenda} dias sem venda` }
    else if (est <= 0) { situacao = 'em_falta'; viab = diasVenda >= 6 ? 'manter' : 'rever'; motivo = diasVenda >= 6 ? `Vende ${vmd.toFixed(2).replace('.', ',')} un./dia e está sem estoque` : `Sem estoque; vendeu em só ${diasVenda} ${diasVenda === 1 ? 'dia' : 'dias'} no período` }
    else if ((cobertura ?? 0) > 180 || (diasSemVenda ?? 0) >= 90) { situacao = 'encalhado'; viab = 'tirar'; motivo = (diasSemVenda ?? 0) >= 90 ? `${diasSemVenda} dias sem venda` : `Estoque para ${cobertura} dias` }
    else if ((cobertura ?? 0) > 90) { situacao = 'lento'; viab = 'rever'; motivo = `Estoque para ${cobertura} dias no ritmo atual` }
    else if ((cobertura ?? 0) < 30) { situacao = 'rapido'; viab = 'manter'; motivo = `Estoque acaba em ${cobertura} dias` }
    else { situacao = 'normal'; viab = 'manter'; motivo = `Estoque para ${cobertura} dias` }
    if (viab === 'manter' && margem !== null && margem < 15) { viab = 'rever'; motivo += `; margem baixa (${margem.toFixed(1).replace('.', ',')}%)` }

    return {
      id, descricao, setor: sPor.get(id) ?? e?.setor ?? null,
      fornecedor: { qtd: qtdForn, valor: valorForn / 100, compras: docs.length, ultima: docs[docs.length - 1] ?? null, intervalo_dias: intervalo, lote_medio: Math.round(loteMedio * 100) / 100, custo_unitario: qtdForn ? Math.round(valorForn / qtdForn) / 100 : null },
      outros_fornecedores_qtd: Math.max(0, qtdTodas - qtdForn),
      vendido: { qtd: qtdV, liquido: liq / 100, cmv: cmv / 100, lucro: (liq - cmv) / 100, margem_pct: margem, dias_com_venda: diasVenda },
      venda_dia: Math.round(vmd * 1000) / 1000,
      estoque: { qtd: est, valor: valorEst / 100, inicio_qtd: Math.round(estInicio * 1000) / 1000 },
      cobertura_dias: cobertura, giro: giro === null ? null : Math.round(giro * 100) / 100, giro_anual: giro === null ? null : Math.round(giro * 365 / periodo * 100) / 100,
      dias_para_girar: giro && giro > 0 ? Math.round(periodo / giro) : null,
      prateleira_dias: prateleira, idade_estoque_dias: idade, renovar_a_cada_dias: renovar, dias_sem_venda: diasSemVenda,
      situacao, viabilidade: viab, motivo,
    }
  }).sort((a, b) => b.vendido.liquido - a.vendido.liquido)

  const soma = (f: (p: typeof produtos[number]) => number) => Math.round(produtos.reduce((a, p) => a + f(p) * 100, 0)) / 100
  const cmvT = soma(p => p.vendido.cmv), liqT = soma(p => p.vendido.liquido), estT = soma(p => p.estoque.valor)
  const estMedioT = produtos.reduce((a, p) => a + ((Math.max(0, p.estoque.qtd) + p.estoque.inicio_qtd) / 2) * (p.estoque.qtd ? p.estoque.valor / Math.max(p.estoque.qtd, 1e-9) : 0), 0)
  const prat = produtos.filter(p => p.prateleira_dias !== null)
  const pesoPrat = prat.reduce((a, p) => a + p.vendido.qtd, 0)
  const contagem: Record<string, number> = {}
  for (const p of produtos) contagem[p.situacao] = (contagem[p.situacao] ?? 0) + 1
  const viab: Record<string, number> = {}
  for (const p of produtos) viab[p.viabilidade] = (viab[p.viabilidade] ?? 0) + 1
  return {
    fornecedor: { id: idfornecedor, nome: forn?.nome ?? null }, de, ate: hoje, dias: periodo, produtos,
    total: {
      produtos: produtos.length, comprado: soma(p => p.fornecedor.valor), compras: new Set(doForn.map(x => x.iddocumento)).size,
      vendido_liquido: liqT, cmv: cmvT, lucro: Math.round((liqT - cmvT) * 100) / 100, margem_pct: liqT ? Math.round((liqT - cmvT) * 10000 / liqT) / 100 : null,
      estoque_valor: estT, giro: estMedioT > 0 ? Math.round(cmvT / estMedioT * 100) / 100 : null,
      prateleira_dias: pesoPrat ? Math.round(prat.reduce((a, p) => a + (p.prateleira_dias ?? 0) * p.vendido.qtd, 0) / pesoPrat) : null,
      situacoes: contagem, viabilidade: viab,
      parado_valor: soma(p => (p.situacao === 'parado' || p.situacao === 'encalhado' ? p.estoque.valor : 0)),
    },
  }
}
