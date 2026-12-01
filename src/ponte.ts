// Ponte do estoque do mês: estoque inicial + tudo o que entrou − tudo o que saiu = estoque final.
// Cada movimento da linha do tempo do estoque do ERP (mercadoria_estoque_historico) é classificado pelo documento
// que o gerou e avaliado: entradas de compra pelo custo de compra da nota (valcusto, com frete e ST por unidade);
// o resto pelo custo médio gravado no próprio item do documento, senão o custo médio corrente do item no mês, senão
// o custo médio atual. A diferença que sobra (reavaliação do custo médio e saldos negativos) aparece à parte.
// Calculada pelo cron em duas metades por mês (limite de requisições do Worker); guardada em sync_runs 'ponte_parte'.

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
  const docIds = h.map(x => Number(x._iddocumento)).filter(x => x > 0)
  const mn = Math.min(...docIds), mx = Math.max(...docIds)
  const itens = [...new Set(h.map(x => Number(x.idmercadoriavariacao)))]
  const [docs, dm, cu, ...atuais] = await Promise.all([
    db.selectAll<Record<string, unknown> & { _iddocumento: number }>('erp_documento', `_iddocumento=gte.${mn}&_iddocumento=lte.${mx}&select=_iddocumento,modelo,tipomovimento,tipomovimentofinanceiro,status&order=_iddocumento.asc`),
    db.selectAll<{ _iddocumento: number; _idsequencia: number; idmercadoriavariacao: number; flagbonificacao: string | null }>('erp_documento_mercadoria', `_iddocumento=gte.${mn}&_iddocumento=lte.${mx}&sync_deleted_at=is.null&select=_iddocumento,_idsequencia,idmercadoriavariacao,flagbonificacao&order=_iddocumento.asc,_idsequencia.asc`),
    db.selectAll<{ _iddocumento: number; _idsequencia: number; valcusto: number | null; valcustomedio: number | null }>('erp_documento_mercadoria_custo', `_iddocumento=gte.${mn}&_iddocumento=lte.${mx}&sync_deleted_at=is.null&select=_iddocumento,_idsequencia,valcusto,valcustomedio&order=_iddocumento.asc,_idsequencia.asc`),
    ...Array.from({ length: Math.ceil(itens.length / 500) }, (_, i) => db.selectAll<{ _idmercadoriavariacao: number; valcustomedio: number }>('erp_mercadoria_custo', `_idempresa=eq.1&_idmercadoriavariacao=in.(${itens.slice(i * 500, i * 500 + 500).join(',')})&select=_idmercadoriavariacao,valcustomedio&order=_idmercadoriavariacao.asc`)),
  ])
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
  const corrente = new Map<number, number>()
  for (const r of h) {
    const id = Number(r.idmercadoriavariacao), l = L.get(`${r._iddocumento}|${id}`)
    if (l && l.medio > 0) corrente.set(id, l.medio)
    const dq = Number(r.qtdnovosaldo ?? 0) - Number(r.qtdsaldoatual ?? 0)
    if (!dq) continue
    const t = tipo(D.get(Number(r._iddocumento)), !!l?.bon)
    const compra = t.startsWith('Compras') || t === 'Bonificação'
    const un = compra ? (l?.valcusto || l?.medio || corrente.get(id) || atual.get(id) || 0) : ((l && l.medio > 0 ? l.medio : 0) || corrente.get(id) || atual.get(id) || 0)
    const s = out[t] ?? (out[t] = { q: 0, v: 0, n: 0 })
    s.q += dq; s.v += Math.round(dq * un * 100); s.n++
  }
  return out
}

// ---------- Cron: uma metade de mês por rodada ----------

type Parte = { mes: string; parte: number; de: number; ate: number; somas: Record<string, Soma> }
type Linha = { id: number; started_at: string; details: Parte }
type Corte = { mes: string; hist: number; doc: number }

async function cortesProntos(db: Supabase): Promise<Corte[]> {
  const [p] = await db.select<{ details: { cortes?: Corte[] } | null }>('sync_runs', 'dataset=eq.ei2_pronto&select=details&order=started_at.desc&limit=1')
  return (p?.details?.cortes ?? []).filter(k => k.mes >= '2025-09') // antes disso, acertos da implantação do ERP
}

/** Próxima metade de mês a calcular, ou null. Meses fechados: uma vez; mês atual e anterior: de novo a cada 20 h. */
async function proxima(db: Supabase, agora: Date) {
  const ks = await cortesProntos(db)
  if (!ks.length) return null
  const feitas = await db.select<{ started_at: string; mes: string; parte: string }>('sync_runs', 'dataset=eq.ponte_parte&select=started_at,mes:details->>mes,parte:details->>parte&order=started_at.desc&limit=500')
  const hoje = new Date(agora.getTime() - 3 * 3600_000).toISOString().slice(0, 7)
  const [y, m] = hoje.split('-').map(Number), anterior = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7)
  for (let i = 0; i < ks.length; i++) {
    for (const parte of [0, 1]) {
      const f = feitas.find(x => x.mes === ks[i].mes && Number(x.parte) === parte)
      const recente = ks[i].mes >= anterior
      if (!f || (recente && agora.getTime() - new Date(f.started_at).getTime() > 20 * 3600_000)) return { k: ks[i], prox: ks[i + 1] ?? null, parte }
    }
  }
  return null
}

export async function ponteDevida(db: Supabase, agora: Date) {
  if (agora.getUTCMinutes() % 5 === 0) return false
  return !!(await proxima(db, agora).catch(() => null))
}

export async function rodadaPonte(db: Supabase) {
  const p = await proxima(db, new Date())
  if (!p) return null
  let fim = p.prox?.hist ?? Number.MAX_SAFE_INTEGER
  if (fim === Number.MAX_SAFE_INTEGER) { const [u] = await db.select<{ _idhistorico: number }>('erp_mercadoria_estoque_historico', 'select=_idhistorico&order=_idhistorico.desc&limit=1'); fim = (u?._idhistorico ?? p.k.hist) + 1 }
  const meio = Math.floor((p.k.hist + fim) / 2)
  const [de, ate] = p.parte === 0 ? [p.k.hist, meio] : [meio, fim]
  const somas = await calcularPonte(db, de, ate)
  const agora = new Date().toISOString()
  await db.insertMinimal('sync_runs', { dataset: 'ponte_parte', mode: 'ponte', status: 'ok', started_at: agora, finished_at: new Date().toISOString(), rows_read: 0, rows_written: 0, erp_requests: 0, error: null, details: { mes: p.k.mes, parte: p.parte, de, ate, somas } })
  await db.deleteWhere('sync_runs', `dataset=eq.ponte_parte&details->>mes=eq.${p.k.mes}&details->>parte=eq.${p.parte}&started_at=lt.${encodeURIComponent(agora)}`).catch(() => undefined)
  return { mes: p.k.mes, parte: p.parte }
}

/** Ponte pronta de um mês, com o estoque inicial e final e a diferença que sobra. */
export async function lerPonte(db: Supabase, mes: string) {
  const [partes, [pronto]] = await Promise.all([
    db.select<Linha>('sync_runs', `dataset=eq.ponte_parte&details->>mes=eq.${mes}&select=id,started_at,details&order=started_at.desc`),
    db.select<{ details: { meses?: Record<string, { valor: number }> } | null }>('sync_runs', 'dataset=eq.ei2_pronto&select=details&order=started_at.desc&limit=1'),
  ])
  const ult = [0, 1].map(p => partes.find(x => Number(x.details?.parte) === p)).filter((x): x is Linha => !!x)
  const somas: Record<string, Soma> = {}
  for (const p of ult) for (const [t, s] of Object.entries(p.details.somas ?? {})) { const a = somas[t] ?? (somas[t] = { q: 0, v: 0, n: 0 }); a.q += s.q; a.v += s.v; a.n += s.n }
  const [y, m] = mes.split('-').map(Number), prox = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7)
  const ei = pronto?.details?.meses?.[mes]?.valor ?? null, ef = pronto?.details?.meses?.[prox]?.valor ?? null
  const movs = Object.entries(somas).filter(([t]) => t !== 'Cancelamentos (entra e sai)')
    .map(([tipo, s]) => ({ tipo, entrada: s.v > 0, valor: s.v / 100, unidades: Math.round(s.q * 1000) / 1000, movimentos: s.n }))
    .sort((a, b) => { const ia = ORDEM.indexOf(a.tipo), ib = ORDEM.indexOf(b.tipo); return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || b.valor - a.valor })
  const totalMov = Object.values(somas).reduce((a, s) => a + s.v, 0)
  return {
    mes, completa: ult.length === 2, calculado_em: ult[0]?.started_at ?? null,
    estoque_inicial: ei === null ? null : ei / 100, estoque_final: ef === null ? null : ef / 100,
    movimentos: movs, entradas: movs.filter(x => x.entrada).reduce((a, x) => a + Math.round(x.valor * 100), 0) / 100, saidas: movs.filter(x => !x.entrada).reduce((a, x) => a + Math.round(x.valor * 100), 0) / 100,
    diferenca: ei !== null && ef !== null ? (ef - ei - totalMov) / 100 : null,
  }
}
