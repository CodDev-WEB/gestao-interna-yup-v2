// Custos do mês por setor comercial: CMV, CMA e CMC (CGM).
//
//  CMV (Custo da Mercadoria Vendida)
//    Demais setores: custo das vendas pelo custo médio do ERP no momento da venda (inventário permanente),
//      menos o custo do que voltou em devolução.
//    Farmácia / Medicamentos: inventário periódico — Estoque inicial + Compras (CMC) + Ajustes de entrada
//      − Estoque final − CMA.
//      Medicamento é vendido fracionado (comprimido, ampola, ml), tem amostra, troca e vencimento, então o custo
//      lançado venda a venda não fecha com o estoque; pela fórmula do inventário tudo o que saiu é custo.
//      O custo pelo método permanente também aparece, para comparar.
//  CMA (Custo do Material Aplicado): mercadoria que saiu do estoque sem ser vendida — uso e consumo, aplicação
//    em serviço (banho e tosa, clínica), perda e ajuste de saída — pelo custo médio.
//  CMC / CGM (Custo da Mercadoria Comprada / Custo Global): tudo o que se pagou para trazer a mercadoria —
//    valor dos produtos na nota + frete + IPI + ICMS-ST + outros custos, de cada nota de entrada do mês.
//
// Valores ao centavo (somas em centavos inteiros). Lê só dados já sincronizados (sem acesso ao ERP).

import type { Supabase } from './supabase/client'

const FARMACIA = 'Farmácia / Medicamentos'
const SEM_SETOR = 'Sem categoria'
const c = (v: unknown) => Math.round(Number(v ?? 0) * 100) // centavos
const r$ = (centavos: number) => centavos / 100

type Rel = { linhas: Record<string, unknown>[]; limitado?: boolean }

function emBlocos<T>(lista: T[], tam: number) { const out: T[][] = []; for (let i = 0; i < lista.length; i += tam) out.push(lista.slice(i, i + tam)); return out }

export async function custosMes(db: Supabase, mes: string) {
  const [y, m] = mes.split('-').map(Number)
  const de = `${mes}-01`, ate = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
  const inicioTs = `${de}T00:00:00-03:00`, fimTs = new Date(Date.UTC(y, m, 1, 3)).toISOString() // primeiro instante do mês seguinte em Belém
  const rel = (p: Record<string, unknown>) => db.rpc<Rel>('relatorio', { p: { de, ate, limite: 5000, ...p } })

  const [setores, lista, vendas, devol, compras] = await Promise.all([
    db.selectAll<{ idmercadoriavariacao: number; setor: string }>('cad_setor_comercial', 'select=idmercadoriavariacao,setor'),
    db.select<{ nome: string; ordem: number; mercadoria: boolean }>('cad_setor_comercial_lista', 'select=nome,ordem,mercadoria&order=ordem'),
    rel({ fonte: 'vendas', grupos: ['item'], metricas: ['qtd', 'liquido', 'custo'] }),
    rel({ fonte: 'devolucoes', grupos: ['item'], metricas: ['qtd', 'liquido'] }),
    db.selectAll<{ iddocumento: number; idsequencia: number; idmercadoriavariacao: number; qtdestoque: number | null; qtd: number; valtotalliquido: number }>('vw_compra_item', `data=gte.${de}&data=lte.${ate}&select=iddocumento,idsequencia,idmercadoriavariacao,qtd,qtdestoque,valtotalliquido`),
  ])
  const setorDe = new Map(setores.map(s => [Number(s.idmercadoriavariacao), s.setor]))
  const sDe = (id: number) => setorDe.get(id) ?? SEM_SETOR
  const ehMercadoria = new Map(lista.map(l => [l.nome, l.mercadoria]))

  // Custos de aquisição de cada linha das notas (frete, IPI, ICMS-ST e outros vêm por linha).
  const docs = [...new Set(compras.map(x => Number(x.iddocumento)))]
  const custosNota = new Map<string, { valcusto: number; valfrete: number; valipi: number; valicmsst: number; valoutroscustos: number }>()
  for (const bloco of emBlocos(docs, 300)) {
    const rows = await db.selectAll<{ _iddocumento: number; _idsequencia: number; valcusto: number; valfrete: number; valipi: number; valicmsst: number; valoutroscustos: number }>('erp_documento_mercadoria_custo', `_iddocumento=in.(${bloco.join(',')})&select=_iddocumento,_idsequencia,valcusto,valfrete,valipi,valicmsst,valoutroscustos`)
    for (const x of rows) custosNota.set(`${x._iddocumento}|${x._idsequencia}`, x)
  }

  // Saídas sem venda (CMA) e entradas de ajuste: pelo log de movimentos (já junta cada bipe num documento só).
  const movs: { id: number; q: number; tipo: string }[] = []
  for (const tipo of ['ajuste', 'outra_saida', 'outra_entrada', 'implantacao']) {
    for (let off = 0; off < 20000; off += 500) {
      const r = await db.rpc<{ linhas: { idmercadoriavariacao: number; quantidade: number; cancelado: boolean | null }[]; total: number }>('log_movimentos', { p: { tipo, de, ate, limite: 500, offset: off } })
      for (const l of r.linhas) if (!l.cancelado) movs.push({ id: Number(l.idmercadoriavariacao), q: Number(l.quantidade ?? 0), tipo })
      if (off + 500 >= r.total) break
    }
  }

  // Farmácia: estoque inicial e final do mês (saldo de hoje desfazendo os movimentos depois de cada data).
  const farmacia = setores.filter(s => s.setor === FARMACIA).map(s => Number(s.idmercadoriavariacao))
  const saldo = new Map<number, number>(), depoisFim = new Map<number, number>(), noMes = new Map<number, number>()
  for (const bloco of emBlocos(farmacia, 400)) {
    const [est, hist] = await Promise.all([
      db.selectAll<{ _idmercadoriavariacao: number; qtdsaldo: number }>('erp_mercadoria_estoque', `_idempresa=eq.1&sync_deleted_at=is.null&_idmercadoriavariacao=in.(${bloco.join(',')})&select=_idmercadoriavariacao,qtdsaldo`),
      db.selectAll<{ idmercadoriavariacao: number; qtdsaldoatual: number; qtdnovosaldo: number; datahora: string }>('erp_mercadoria_estoque_historico', `idmercadoriavariacao=in.(${bloco.join(',')})&datahora=gte.${encodeURIComponent(inicioTs)}&select=idmercadoriavariacao,qtdsaldoatual,qtdnovosaldo,datahora`),
    ])
    for (const e of est) saldo.set(Number(e._idmercadoriavariacao), (saldo.get(Number(e._idmercadoriavariacao)) ?? 0) + Number(e.qtdsaldo ?? 0))
    for (const h of hist) {
      const id = Number(h.idmercadoriavariacao), d = Number(h.qtdnovosaldo ?? 0) - Number(h.qtdsaldoatual ?? 0)
      if (new Date(h.datahora) >= new Date(fimTs)) depoisFim.set(id, (depoisFim.get(id) ?? 0) + d); else noMes.set(id, (noMes.get(id) ?? 0) + d)
    }
  }

  // Custo médio atual (para CMA, devoluções sem venda no mês e estoque da farmácia).
  const precisaCusto = [...new Set([...movs.map(x => x.id), ...devol.linhas.map(l => Number(l.variacao)), ...farmacia])]
  const custoMedio = new Map<number, number>()
  for (const bloco of emBlocos(precisaCusto, 400)) {
    const rows = await db.selectAll<{ _idmercadoriavariacao: number; valcusto: number; valcustomedio: number }>('erp_mercadoria_custo', `_idempresa=eq.1&sync_deleted_at=is.null&_idmercadoriavariacao=in.(${bloco.join(',')})&select=_idmercadoriavariacao,valcusto,valcustomedio`)
    for (const x of rows) custoMedio.set(Number(x._idmercadoriavariacao), Number(x.valcustomedio) > 0 ? Number(x.valcustomedio) : Number(x.valcusto ?? 0))
  }

  // ---------- Somas por setor (em centavos) ----------
  type S = { receita: number; devolucoes: number; cmv_vendas: number; cmv_devol: number; itens_sem_custo: number; cma: number; cma_itens: number; ajuste_entrada: number
    cmc_produtos: number; cmc_frete: number; cmc_ipi: number; cmc_st: number; cmc_outros: number; cmc_total: number; notas: Set<number>; ei: number; ef: number }
  const novo = (): S => ({ receita: 0, devolucoes: 0, cmv_vendas: 0, cmv_devol: 0, itens_sem_custo: 0, cma: 0, cma_itens: 0, ajuste_entrada: 0, cmc_produtos: 0, cmc_frete: 0, cmc_ipi: 0, cmc_st: 0, cmc_outros: 0, cmc_total: 0, notas: new Set(), ei: 0, ef: 0 })
  const por = new Map<string, S>()
  const de_ = (setor: string) => { if (!por.has(setor)) por.set(setor, novo()); return por.get(setor)! }

  const custoUnitVenda = new Map<number, number>()
  for (const l of vendas.linhas) {
    const id = Number(l.variacao), s = de_(sDe(id))
    s.receita += c(l.liquido); s.cmv_vendas += c(l.custo)
    if (l.custo === null || l.custo === undefined) s.itens_sem_custo++
    if (Number(l.qtd) > 0 && l.custo != null) custoUnitVenda.set(id, Number(l.custo) / Number(l.qtd))
  }
  for (const l of devol.linhas) {
    const id = Number(l.variacao), s = de_(sDe(id))
    s.devolucoes += c(l.liquido)
    s.cmv_devol += c(Number(l.qtd) * (custoUnitVenda.get(id) ?? custoMedio.get(id) ?? 0))
  }
  for (const x of compras) {
    const id = Number(x.idmercadoriavariacao), s = de_(sDe(id)), k = custosNota.get(`${x.iddocumento}|${x.idsequencia}`)
    s.cmc_produtos += c(x.valtotalliquido)
    s.cmc_frete += c(k?.valfrete); s.cmc_ipi += c(k?.valipi); s.cmc_st += c(k?.valicmsst); s.cmc_outros += c(k?.valoutroscustos)
    s.notas.add(Number(x.iddocumento))
  }
  for (const s of por.values()) s.cmc_total = s.cmc_produtos + s.cmc_frete + s.cmc_ipi + s.cmc_st + s.cmc_outros
  for (const mv of movs) {
    const s = de_(sDe(mv.id)), valor = c(Math.abs(mv.q) * (custoMedio.get(mv.id) ?? 0))
    if (mv.q < 0) { s.cma += valor; s.cma_itens++ } else if (mv.q > 0) s.ajuste_entrada += valor
  }
  const f = de_(FARMACIA)
  for (const id of farmacia) {
    const cm = custoMedio.get(id) ?? 0
    const ef = (saldo.get(id) ?? 0) - (depoisFim.get(id) ?? 0)
    const ei = ef - (noMes.get(id) ?? 0)
    if (ef > 0) f.ef += c(ef * cm)
    if (ei > 0) f.ei += c(ei * cm)
  }

  const linhas = [...por.entries()].map(([setor, s]) => {
    const permanente = s.cmv_vendas - s.cmv_devol
    // Inventário periódico: tudo que entrou (estoque inicial + compras + ajustes de entrada) menos o que ficou e o aplicado.
    const periodico = setor === FARMACIA ? s.ei + s.cmc_total + s.ajuste_entrada - s.ef - s.cma : null
    const cmv = periodico ?? permanente
    const receitaLiquida = s.receita - s.devolucoes
    return {
      setor, mercadoria: ehMercadoria.get(setor) ?? true, metodo: setor === FARMACIA ? 'periodico' : 'permanente',
      receita: r$(s.receita), devolucoes: r$(s.devolucoes), receita_liquida: r$(receitaLiquida),
      cmv: r$(cmv), cmv_permanente: r$(permanente), cmv_periodico: periodico === null ? null : r$(periodico),
      estoque_inicial: setor === FARMACIA ? r$(s.ei) : null, estoque_final: setor === FARMACIA ? r$(s.ef) : null,
      lucro_bruto: r$(receitaLiquida - cmv), margem_pct: receitaLiquida ? Math.round((receitaLiquida - cmv) * 10000 / receitaLiquida) / 100 : null,
      cmv_sobre_receita_pct: receitaLiquida ? Math.round(cmv * 10000 / receitaLiquida) / 100 : null,
      cma: r$(s.cma), cma_movimentos: s.cma_itens, ajuste_entrada: r$(s.ajuste_entrada),
      cmc: r$(s.cmc_total), cmc_produtos: r$(s.cmc_produtos), cmc_frete: r$(s.cmc_frete), cmc_ipi: r$(s.cmc_ipi), cmc_st: r$(s.cmc_st), cmc_outros: r$(s.cmc_outros), notas: s.notas.size,
      itens_sem_custo: s.itens_sem_custo,
    }
  }).filter(l => l.receita || l.cmc || l.cma || l.devolucoes)
  const ordem = new Map(lista.map(l => [l.nome, l.ordem]))
  linhas.sort((a, b) => (ordem.get(a.setor) ?? 99) - (ordem.get(b.setor) ?? 99))
  const soma = (k: keyof typeof linhas[number]) => r$(linhas.filter(l => l.mercadoria).reduce((a, l) => a + c(l[k]), 0))
  const totRec = soma('receita_liquida'), totCmv = soma('cmv')
  return {
    mes, de, ate, limitado: !!vendas.limitado, setores: linhas,
    total: { receita: soma('receita'), devolucoes: soma('devolucoes'), receita_liquida: totRec, cmv: totCmv, lucro_bruto: r$(c(totRec) - c(totCmv)),
      margem_pct: totRec ? Math.round((totRec - totCmv) * 10000 / totRec) / 100 : null, cma: soma('cma'), ajuste_entrada: soma('ajuste_entrada'),
      cmc: soma('cmc'), cmc_produtos: soma('cmc_produtos'), cmc_frete: soma('cmc_frete'), cmc_ipi: soma('cmc_ipi'), cmc_st: soma('cmc_st'), cmc_outros: soma('cmc_outros'),
      notas: new Set(compras.map(x => Number(x.iddocumento))).size },
  }
}
