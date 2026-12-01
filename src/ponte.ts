// Ponte do estoque do mês: estoque inicial + tudo o que entrou − tudo o que saiu = estoque final.
// Cada movimento da linha do tempo do estoque do ERP (mercadoria_estoque_historico) é classificado pelo documento
// que o gerou e avaliado: entradas de compra pelo custo de compra da nota (valcusto, com frete e ST por unidade);
// o resto pelo custo médio gravado no próprio item do documento, senão o custo médio atual do item (assim o resultado
// não depende de como o mês é dividido). A diferença que sobra (reavaliação do custo médio e saldos negativos) aparece à parte.
// Calculada pelo cron em partes de ~3.000 movimentos (limite de requisições do Worker); guardada em sync_runs 'ponte2_parte'.

import type { Supabase } from './supabase/client'

export type Soma = { q: number; v: number; n: number }
const ORDEM = ['Compras NF-e', 'Compras avulsas (1A)', 'Bonificação', 'Devolução de cliente', 'Acerto de estoque (entrada)', 'Lançamento de estoque (entrada)', 'Lançamento de entrada (entrada)',
  'Vendas', 'Lançamento de estoque (saída)', 'Acerto de estoque (saída)', 'Saída para uso/serviço (saída)', 'Devolução a fornecedor']

function tipo(d: Record<string, unknown> | undefined, bon: boolean) {
  if (!d) return 'Sem documento'
  if (d.status === 'C' || d.status === 'X') return 'Cancelamentos (entra e sai)'
  if (d.tipomovimento === 'S' && d.tipomovimentofinanceiro === 'R') return 'Vendas'
  if (d.modelo === 'TM') return 'Devolução de cliente'
  if (d.tipomovimento === 'E' && d.tipomovimentofinanceiro === 'P') return bon ? 'Bonificação' : d.modelo === '55' ? 'Compras NF-e' : 'Compras avulsas (1A)'
  if (d.modelo === '55' && d.tipomovimento === 'S') return 'Devolução a fornecedor'
  const nome: Record<string, string> = { LS: 'Lançamento de estoque', AS: 'Acerto de estoque', LA: 'Lançamento de entrada', SF: 'Saída para uso/serviço' }
  return `${nome[String(d.modelo)] ?? `Documento ${d.modelo}`} (${d.tipomovimento === 'E' ? 'entrada' : 'saída'})`
}

/** Somas por tipo de movimento para uma faixa de _idhistorico [de, ate). */
export async function calcularPonte(db: Supabase, de: number, ate: number): Promise<Record<string, Soma>> {
  const h = await db.selectAll<{ _idhistorico: number; _iddocumento: number; idmercadoriavariacao: number; qtdsaldoatual: number; qtdnovosaldo: number }>('erp_mercadoria_estoque_historico', `_idhistorico=gte.${de}&_idhistorico=lt.${ate}&_idlocalestoque=eq.1&sync_deleted_at=is.null&select=_idhistorico,_iddocumento,idmercadoriavariacao,qtdsaldoatual,qtdnovosaldo&order=_idhistorico.asc`)
  const out: Record<string, Soma> = {}
  if (!h.length) return out
  // Documentos dos movimentos: faixas densas lidas por intervalo; documentos soltos (ex.: cancelamento de um documento
  // antigo) por lista. Ler do menor ao maior número de uma vez podia trazer dezenas de milhares de documentos.
  const docIds = [...new Set(h.map(x => Number(x._iddocumento)).filter(x => x > 0))].sort((a, b) => a - b)
  const faixas: [number, number][] = [], soltos: number[] = []
  for (let i = 0; i < docIds.length;) {
    let j = i
    while (j + 1 < docIds.length && docIds[j + 1] - docIds[j] <= 200) j++
    if (j - i + 1 >= 20) faixas.push([docIds[i], docIds[j]]); else soltos.push(...docIds.slice(i, j + 1))
    i = j + 1
  }
  const itens = [...new Set(h.map(x => Number(x.idmercadoriavariacao)))]
  type Doc = Record<string, unknown> & { _iddocumento: number }
  type Lin = { _iddocumento: number; _idsequencia: number; idmercadoriavariacao: number; flagbonificacao: string | null }
  type Cus = { _iddocumento: number; _idsequencia: number; valcusto: number | null; valcustomedio: number | null }
  const filtros = [...faixas.map(([a, b]) => `_iddocumento=gte.${a}&_iddocumento=lte.${b}`), ...Array.from({ length: Math.ceil(soltos.length / 300) }, (_, i) => `_iddocumento=in.(${soltos.slice(i * 300, i * 300 + 300).join(',')})`)]
  const [docsL, dmL, cuL, atuais] = await Promise.all([
    Promise.all(filtros.map(f => db.selectAll<Doc>('erp_documento', `${f}&select=_iddocumento,modelo,tipomovimento,tipomovimentofinanceiro,status&order=_iddocumento.asc`))),
    Promise.all(filtros.map(f => db.selectAll<Lin>('erp_documento_mercadoria', `${f}&sync_deleted_at=is.null&select=_iddocumento,_idsequencia,idmercadoriavariacao,flagbonificacao&order=_iddocumento.asc,_idsequencia.asc`))),
    Promise.all(filtros.map(f => db.selectAll<Cus>('erp_documento_mercadoria_custo', `${f}&sync_deleted_at=is.null&select=_iddocumento,_idsequencia,valcusto,valcustomedio&order=_iddocumento.asc,_idsequencia.asc`))),
    Promise.all(Array.from({ length: Math.ceil(itens.length / 800) }, (_, i) => db.selectAll<{ _idmercadoriavariacao: number; valcustomedio: number }>('erp_mercadoria_custo', `_idempresa=eq.1&_idmercadoriavariacao=in.(${itens.slice(i * 800, i * 800 + 800).join(',')})&select=_idmercadoriavariacao,valcustomedio&order=_idmercadoriavariacao.asc`))),
  ])
  const docs = docsL.flat(), dm = dmL.flat(), cu = cuL.flat()
  const D = new Map(docs.map(d => [Number(d._iddocumento), d]))
  const C = new Map(cu.map(x => [`${x._iddocumento}|${x._idsequencia}`, x]))
  const L = new Map<string, { bon: boolean; valcusto: number; medio: number }>()
  for (const l of dm) {
    const k = `${l._iddocumento}|${l.idmercadoriavariacao}`
    if (L.has(k)) continue
    const c = C.get(`${l._iddocumento}|${l._idsequencia}`)
    L.set(k, { bon: l.flagbonificacao === 'T', valcusto: Number(c?.valcusto ?? 0), medio: Number(c?.valcustomedio ?? 0) })
  }
  const atual = new Map(atuais.flat().map(x => [Number(x._idmercadoriavariacao), Number(x.valcustomedio ?? 0)]))
  for (const r of h) {
    const id = Number(r.idmercadoriavariacao), l = L.get(`${r._iddocumento}|${id}`)
    const dq = Number(r.qtdnovosaldo ?? 0) - Number(r.qtdsaldoatual ?? 0)
    if (!dq) continue
    const t = tipo(D.get(Number(r._iddocumento)), !!l?.bon)
    const compra = t.startsWith('Compras') || t === 'Bonificação'
    const un = compra ? (l?.valcusto || l?.medio || atual.get(id) || 0) : ((l && l.medio > 0 ? l.medio : 0) || atual.get(id) || 0)
    const s = out[t] ?? (out[t] = { q: 0, v: 0, n: 0 })
    s.q += dq; s.v += Math.round(dq * un * 100); s.n++
  }
  return out
}

// ---------- Cron: uma parte (~3.000 movimentos) por rodada ----------
const TAM_PARTE = 3000

type Parte = { mes: string; parte: number; partes: number; de: number; ate: number; somas: Record<string, Soma> }
type Linha = { id: number; started_at: string; details: Parte }
type Corte = { mes: string; hist: number; doc: number }
export type Tarefa = { mes: string; parte: number; partes: number; de: number; ate: number }

/** Próxima parte a calcular, ou null. Meses fechados: uma vez; mês atual e anterior: de novo a cada 20 h. */
export async function ponteDevida(db: Supabase, agora: Date): Promise<Tarefa | null> {
  if (agora.getUTCMinutes() % 5 === 0) return null
  const [pr] = await db.select<{ details: { cortes?: Corte[] } | null }>('sync_runs', 'dataset=eq.ei2_pronto&select=details&order=started_at.desc&limit=1')
  const ks = (pr?.details?.cortes ?? []).filter(k => k.mes >= '2025-09') // antes disso, acertos da implantação do ERP
  if (!ks.length) return null
  const feitas = await db.select<{ started_at: string; mes: string; parte: string }>('sync_runs', 'dataset=eq.ponte2_parte&select=started_at,mes:details->>mes,parte:details->>parte&order=started_at.desc&limit=1000')
  const hoje = new Date(agora.getTime() - 3 * 3600_000).toISOString().slice(0, 7)
  const [y, m] = hoje.split('-').map(Number), anterior = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7)
  let ultimoHist: number | null = null
  for (let i = 0; i < ks.length; i++) {
    let fim = ks[i + 1]?.hist ?? Number.MAX_SAFE_INTEGER
    if (fim === Number.MAX_SAFE_INTEGER) {
      if (ultimoHist === null) { const [u] = await db.select<{ _idhistorico: number }>('erp_mercadoria_estoque_historico', 'select=_idhistorico&order=_idhistorico.desc&limit=1'); ultimoHist = u?._idhistorico ?? ks[i].hist }
      fim = ultimoHist + 1
    }
    const partes = Math.max(1, Math.ceil((fim - ks[i].hist) / TAM_PARTE))
    const recente = ks[i].mes >= anterior
    for (let parte = 0; parte < partes; parte++) {
      const f = feitas.find(x => x.mes === ks[i].mes && Number(x.parte) === parte)
      if (!f || (recente && agora.getTime() - new Date(f.started_at).getTime() > 20 * 3600_000)) {
        const de = ks[i].hist + parte * TAM_PARTE
        return { mes: ks[i].mes, parte, partes, de, ate: Math.min(fim, de + TAM_PARTE) }
      }
    }
  }
  return null
}

export async function rodadaPonte(db: Supabase, t: Tarefa) {
  const somas = await calcularPonte(db, t.de, t.ate)
  const agora = new Date().toISOString()
  await db.insertMinimal('sync_runs', { dataset: 'ponte2_parte', mode: 'ponte', status: 'ok', started_at: agora, finished_at: new Date().toISOString(), rows_read: 0, rows_written: 0, erp_requests: 0, error: null, details: { ...t, somas } })
  await db.deleteWhere('sync_runs', `dataset=eq.ponte2_parte&details->>mes=eq.${t.mes}&details->>parte=eq.${t.parte}&started_at=lt.${encodeURIComponent(agora)}`).catch(() => undefined)
  return t
}

/** Ponte pronta de um mês, com o estoque inicial e final e a diferença que sobra. */
export async function lerPonte(db: Supabase, mes: string) {
  const [partes, [pronto]] = await Promise.all([
    db.select<Linha>('sync_runs', `dataset=eq.ponte2_parte&details->>mes=eq.${mes}&select=id,started_at,details&order=started_at.desc`),
    db.select<{ details: { meses?: Record<string, { valor: number; valor_negativo?: number }> } | null }>('sync_runs', 'dataset=eq.ei2_pronto&select=details&order=started_at.desc&limit=1'),
  ])
  const total = Math.max(0, ...partes.map(x => Number(x.details?.partes ?? 0)))
  const ult = Array.from({ length: total }, (_, p) => partes.find(x => Number(x.details?.parte) === p)).filter((x): x is Linha => !!x)
  const somas: Record<string, Soma> = {}
  for (const p of ult) for (const [t, s] of Object.entries(p.details.somas ?? {})) { const a = somas[t] ?? (somas[t] = { q: 0, v: 0, n: 0 }); a.q += s.q; a.v += s.v; a.n += s.n }
  const [y, m] = mes.split('-').map(Number), prox = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7)
  const totalMov = Object.values(somas).reduce((a, s) => a + s.v, 0)
  const ei = pronto?.details?.meses?.[mes]?.valor ?? null, ef = pronto?.details?.meses?.[prox]?.valor ?? null
  const negEi = pronto?.details?.meses?.[mes]?.valor_negativo, negEf = pronto?.details?.meses?.[prox]?.valor_negativo
  const difTotal = ei !== null && ef !== null ? ef - ei - totalMov : null
  // Saldos negativos ficam fora do estoque; o que os movimentos zeraram (ou aprofundaram) aparece separado.
  const difNeg = difTotal !== null && negEi !== undefined && negEf !== undefined ? -(negEf - negEi) : null
  const movs = Object.entries(somas).filter(([t]) => t !== 'Cancelamentos (entra e sai)')
    .map(([tipo, s]) => ({ tipo, entrada: s.v > 0, valor: s.v / 100, unidades: Math.round(s.q * 1000) / 1000, movimentos: s.n }))
    .sort((a, b) => { const ia = ORDEM.indexOf(a.tipo), ib = ORDEM.indexOf(b.tipo); return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || b.valor - a.valor })
  return {
    mes, completa: total > 0 && ult.length === total, calculado_em: ult[0]?.started_at ?? null,
    estoque_inicial: ei === null ? null : ei / 100, estoque_final: ef === null ? null : ef / 100,
    movimentos: movs, entradas: movs.filter(x => x.entrada).reduce((a, x) => a + Math.round(x.valor * 100), 0) / 100, saidas: movs.filter(x => !x.entrada).reduce((a, x) => a + Math.round(x.valor * 100), 0) / 100,
    diferenca: difTotal === null ? null : difTotal / 100,
    diferenca_negativos: difNeg === null ? null : difNeg / 100,
    diferenca_custo: difTotal === null || difNeg === null ? null : (difTotal - difNeg) / 100,
  }
}
