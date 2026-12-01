// Estoque inicial de cada mês: saldo de cada item no primeiro instante do mês (Belém) × custo médio do ERP naquele momento.
//
//  Saldo no início do mês: pela linha do tempo do estoque do ERP (mercadoria_estoque_historico), na ordem em que o ERP
//    gravou (_idhistorico). O corte do mês é o primeiro registro com data a partir do dia 1º. Saldo = "saldo anterior"
//    do primeiro movimento do item depois do corte; sem movimento depois, o "novo saldo" do último antes; sem nenhum
//    movimento, o saldo atual.
//  Custo: custo médio gravado pelo ERP no último item de documento antes do corte (venda, compra, ajuste...); sem
//    documento antes, o custo médio atual. Só o custo médio, como no relatório de estoque do ERP (sem cair para o
//    último custo quando o médio é zero).
//  Saldo negativo não entra no valor (é contado à parte). Só a loja (empresa 1, local 1).
//
// Calculado de madrugada em lotes de itens (limite de requisições por rodada do Worker) e guardado em sync_runs:
// 'ei2_parte' (somas de cada lote) e 'ei2_pronto' (ao terminar).

import type { Supabase } from './supabase/client'

export const EI_LOTE = 100
const c = (v: unknown) => Math.round(Number(v ?? 0) * 100)
const SEM_SETOR = 'Sem categoria'

export type Corte = { mes: string; hist: number; doc: number } // primeiro _idhistorico e primeiro _iddocumento do mês
export type SomaMes = { valor: number; unidades: number; itens: number; negativos: number; unidades_negativas: number; valor_negativo?: number; sem_custo: number; setores: Record<string, number> }

/** Meses desde o início da linha do tempo do estoque até o mês atual. */
export async function mesesDesdeInicio(db: Supabase, ate: string): Promise<string[]> {
  const [prim] = await db.select<{ datahora: string }>('erp_mercadoria_estoque_historico', 'select=datahora&order=_idhistorico.asc&limit=1')
  if (!prim) return []
  const out: string[] = []
  const d0 = new Date(new Date(prim.datahora).getTime() - 3 * 3600_000)
  let y = d0.getUTCFullYear(), m = d0.getUTCMonth() + 2 // primeiro mês inteiro depois do início
  for (;;) {
    if (m > 12) { y++; m = 1 }
    const mes = `${y}-${String(m).padStart(2, '0')}`
    if (mes > ate) break
    out.push(mes); m++
  }
  return out
}

/** Corte de cada mês: primeiro _idhistorico e primeiro _iddocumento a partir do dia 1º (Belém). 2 consultas por mês. */
export async function cortesDe(db: Supabase, meses: string[]): Promise<Corte[]> {
  return Promise.all(meses.map(async mes => {
    const [y, m] = mes.split('-').map(Number)
    const ts = encodeURIComponent(new Date(Date.UTC(y, m - 1, 1, 3)).toISOString())
    const [[h], [d]] = await Promise.all([
      db.select<{ _idhistorico: number }>('erp_mercadoria_estoque_historico', `datahora=gte.${ts}&select=_idhistorico&order=_idhistorico.asc&limit=1`),
      db.select<{ _iddocumento: number }>('erp_documento', `datahora=gte.${ts}&select=_iddocumento&order=_iddocumento.asc&limit=1`),
    ])
    return { mes, hist: h?._idhistorico ?? Number.MAX_SAFE_INTEGER, doc: d?._iddocumento ?? Number.MAX_SAFE_INTEGER }
  }))
}

export async function cortes(db: Supabase, ate: string): Promise<Corte[]> {
  return cortesDe(db, await mesesDesdeInicio(db, ate))
}

/** Somas de um lote de itens para todos os meses. */
export async function calcularLote(db: Supabase, ids: number[], meses: Corte[]): Promise<Record<string, SomaMes>> {
  const lista = ids.join(',')
  const [hist, linhas, atual, custoAtual, setores] = await Promise.all([
    db.selectAll<{ _idhistorico: number; idmercadoriavariacao: number; qtdsaldoatual: number; qtdnovosaldo: number }>('erp_mercadoria_estoque_historico', `idmercadoriavariacao=in.(${lista})&_idlocalestoque=eq.1&sync_deleted_at=is.null&select=_idhistorico,idmercadoriavariacao,qtdsaldoatual,qtdnovosaldo&order=_idhistorico.asc`),
    db.selectAll<{ _iddocumento: number; _idsequencia: number; idmercadoriavariacao: number }>('erp_documento_mercadoria', `idmercadoriavariacao=in.(${lista})&sync_deleted_at=is.null&select=_iddocumento,_idsequencia,idmercadoriavariacao&order=_iddocumento.asc,_idsequencia.asc`),
    db.selectAll<{ _idmercadoriavariacao: number; qtdsaldo: number }>('erp_mercadoria_estoque', `_idempresa=eq.1&_idlocalestoque=eq.1&sync_deleted_at=is.null&_idmercadoriavariacao=in.(${lista})&select=_idmercadoriavariacao,qtdsaldo&order=_idmercadoriavariacao.asc`),
    db.selectAll<{ _idmercadoriavariacao: number; valcustomedio: number }>('erp_mercadoria_custo', `_idempresa=eq.1&sync_deleted_at=is.null&_idmercadoriavariacao=in.(${lista})&select=_idmercadoriavariacao,valcustomedio&order=_idmercadoriavariacao.asc`),
    db.selectAll<{ idmercadoriavariacao: number; setor: string }>('cad_setor_comercial', `idmercadoriavariacao=in.(${lista})&select=idmercadoriavariacao,setor&order=idmercadoriavariacao.asc`).catch(() => []),
  ])
  const agrupar = <T extends { idmercadoriavariacao: number }>(rows: T[]) => { const m = new Map<number, T[]>(); for (const r of rows) { const id = Number(r.idmercadoriavariacao); const l = m.get(id); if (l) l.push(r); else m.set(id, [r]) } return m }
  const hPor = agrupar(hist), lPor = agrupar(linhas)
  // Custo de cada item de documento: documento_mercadoria_custo não traz a variação, então liga-se pelo documento e
  // sequência. Só as 3 últimas linhas de cada item antes de cada corte interessam (vale a última com médio > 0).
  const chave = (d: number, q: number) => `${d}|${q}`
  const precisa = new Set<string>(), docs = new Set<number>()
  for (const id of ids) {
    const ls = lPor.get(id) ?? []
    let i = 0
    for (const k of meses) {
      while (i < ls.length && ls[i]._iddocumento < k.doc) i++
      for (let j = Math.max(0, i - 3); j < i; j++) { precisa.add(chave(ls[j]._iddocumento, ls[j]._idsequencia)); docs.add(Number(ls[j]._iddocumento)) }
    }
  }
  const medioLinha = new Map<string, number>()
  const listaDocs = [...docs]
  for (let i = 0; i < listaDocs.length; i += 500) {
    const rows = await db.selectAll<{ _iddocumento: number; _idsequencia: number; valcustomedio: number | null }>('erp_documento_mercadoria_custo', `_iddocumento=in.(${listaDocs.slice(i, i + 500).join(',')})&sync_deleted_at=is.null&select=_iddocumento,_idsequencia,valcustomedio&order=_iddocumento.asc,_idsequencia.asc`)
    for (const r of rows) { const k = chave(r._iddocumento, r._idsequencia); if (precisa.has(k)) medioLinha.set(k, Number(r.valcustomedio ?? 0)) }
  }
  const saldoAtual = new Map(atual.map(x => [Number(x._idmercadoriavariacao), Number(x.qtdsaldo ?? 0)]))
  const medioAtual = new Map(custoAtual.map(x => [Number(x._idmercadoriavariacao), Number(x.valcustomedio ?? 0)]))
  const setor = new Map(setores.map(s => [Number(s.idmercadoriavariacao), s.setor]))

  const out: Record<string, SomaMes> = {}
  for (const k of meses) out[k.mes] = { valor: 0, unidades: 0, itens: 0, negativos: 0, unidades_negativas: 0, sem_custo: 0, setores: {} }
  for (const id of ids) {
    const hs = hPor.get(id) ?? [], ls = lPor.get(id) ?? []
    let ih = 0, il = 0, custo: number | null = null
    for (const k of meses) { // meses em ordem: os ponteiros só andam para frente
      while (ih < hs.length && hs[ih]._idhistorico < k.hist) ih++
      while (il < ls.length && ls[il]._iddocumento < k.doc) { const v = medioLinha.get(chave(ls[il]._iddocumento, ls[il]._idsequencia)); if (v !== undefined && v > 0) custo = v; il++ }
      const q = ih < hs.length ? Number(hs[ih].qtdsaldoatual ?? 0) : ih > 0 ? Number(hs[ih - 1].qtdnovosaldo ?? 0) : (saldoAtual.get(id) ?? 0)
      const s = out[k.mes]
      const un = custo ?? medioAtual.get(id) ?? 0
      if (q < 0) { s.negativos++; s.unidades_negativas += q; s.valor_negativo = (s.valor_negativo ?? 0) + c(q * un); continue }
      if (q === 0) continue
      s.itens++; s.unidades += q
      if (un <= 0) { s.sem_custo++; continue }
      const v = c(q * un)
      s.valor += v
      const st = setor.get(id) ?? SEM_SETOR
      s.setores[st] = (s.setores[st] ?? 0) + v
    }
  }
  return out
}

export function somar(a: Record<string, SomaMes>, b: Record<string, SomaMes>) {
  for (const [mes, x] of Object.entries(b)) {
    const s = a[mes] ?? (a[mes] = { valor: 0, unidades: 0, itens: 0, negativos: 0, unidades_negativas: 0, sem_custo: 0, setores: {} })
    s.valor += x.valor; s.unidades += x.unidades; s.itens += x.itens; s.negativos += x.negativos; s.unidades_negativas += x.unidades_negativas; s.sem_custo += x.sem_custo
    if (x.valor_negativo !== undefined) s.valor_negativo = (s.valor_negativo ?? 0) + x.valor_negativo
    for (const [st, v] of Object.entries(x.setores)) s.setores[st] = (s.setores[st] ?? 0) + v
  }
  return a
}

// ---------- Cálculo em rodadas do cron e leitura pronta ----------

type Run = { id: number; started_at: string; details: Record<string, unknown> | null }
type Parte = { cortes?: Corte[]; meses?: string[]; ate: number; somas: Record<string, SomaMes> }
const CORTES_POR_RODADA = 8 // limite de requisições por execução do Worker

async function estado(db: Supabase) {
  const [pronto] = await db.select<Run>('sync_runs', 'dataset=eq.ei2_pronto&select=id,started_at&order=started_at.desc&limit=1')
  const desde = pronto?.started_at ?? '1970-01-01T00:00:00Z'
  const partes = await db.select<Run>('sync_runs', `dataset=eq.ei2_parte&started_at=gt.${encodeURIComponent(desde)}&select=id,started_at,details&order=started_at.asc`)
  return { pronto, partes }
}

/** Primeira vez: já; depois, uma vez por dia de madrugada. Roda em 4 de cada 5 minutos (o 5º fica para a sincronização). */
export async function estoqueInicialDevido(db: Supabase, agora: Date) {
  if (agora.getUTCMinutes() % 5 === 0) return false
  const { pronto, partes } = await estado(db)
  if (!pronto || partes.length) return true
  const idadeH = (agora.getTime() - new Date(pronto.started_at).getTime()) / 3600_000
  return idadeH >= 20 && agora.getUTCHours() >= 6 && agora.getUTCHours() < 10
}

/** Uma rodada: um lote de itens; no último, soma tudo e grava o resultado pronto. */
export async function rodadaEstoqueInicial(db: Supabase) {
  const { partes } = await estado(db)
  const inicio = new Date().toISOString()
  const hoje = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 7)
  // Começo do ciclo: os cortes dos meses, 8 por rodada (cada rodada grava a lista acumulada).
  const comCortes = [...partes].reverse().find(p => (p.details as Parte | null)?.cortes)
  const det = comCortes?.details as Parte | undefined
  const meses = det?.meses ?? await mesesDesdeInicio(db, hoje)
  const feitos = det?.cortes ?? []
  if (!partes.length) await db.deleteWhere('sync_runs', 'dataset=in.(ei_parte,ei_pronto)').catch(() => undefined) // 1ª versão (custo atual)
  if (feitos.length < meses.length) {
    const novos = await cortesDe(db, meses.slice(feitos.length, feitos.length + CORTES_POR_RODADA))
    await db.insertMinimal('sync_runs', { dataset: 'ei2_parte', mode: 'estoque_inicial', status: 'ok', started_at: inicio, finished_at: new Date().toISOString(), rows_read: 0, rows_written: 0, erp_requests: 0, error: null, details: { meses, cortes: [...feitos, ...novos], ate: 0, somas: {} } })
    return { lote: 0, fim: false }
  }
  const ks = feitos
  const cursor = partes.reduce((a, p) => Math.max(a, Number((p.details as Parte | null)?.ate ?? 0)), 0)
  // Lote travado (nada gravado há mais de 5 min, provavelmente passou do limite de requisições): tenta com menos itens.
  const ultima = partes[partes.length - 1]?.started_at
  const lote = ultima && Date.now() - new Date(ultima).getTime() > 5 * 60_000 ? 25 : EI_LOTE
  const ids = (await db.select<{ _idmercadoriavariacao: number }>('erp_mercadoria_estoque', `_idempresa=eq.1&_idlocalestoque=eq.1&sync_deleted_at=is.null&_idmercadoriavariacao=gt.${cursor}&select=_idmercadoriavariacao&order=_idmercadoriavariacao.asc&limit=${lote}`)).map(x => Number(x._idmercadoriavariacao))
  if (ids.length) {
    const somas = await calcularLote(db, ids, ks)
    await db.insertMinimal('sync_runs', { dataset: 'ei2_parte', mode: 'estoque_inicial', status: 'ok', started_at: inicio, finished_at: new Date().toISOString(), rows_read: ids.length, rows_written: 0, erp_requests: 0, error: null, details: { ate: ids[ids.length - 1], somas } })
  }
  if (ids.length === lote) return { lote: ids.length, fim: false }
  // Fim: soma os lotes (inclusive o desta rodada) e grava o pronto.
  const todas = (await estado(db)).partes
  const total: Record<string, SomaMes> = {}
  for (const p of todas) somar(total, (p.details as Parte | null)?.somas ?? {})
  const [ult] = await db.select<{ datahora: string }>('erp_mercadoria_estoque_historico', 'select=datahora&order=_idhistorico.desc&limit=1')
  const agora = new Date().toISOString()
  await db.insertMinimal('sync_runs', { dataset: 'ei2_pronto', mode: 'estoque_inicial', status: 'ok', started_at: agora, finished_at: agora, rows_read: 0, rows_written: 0, erp_requests: 0, error: null,
    details: { cortes: ks, meses: total, historico_ate: ult?.datahora ?? null, iniciado_em: todas[0]?.started_at ?? inicio } })
  await db.deleteWhere('sync_runs', `dataset=eq.ei2_parte&started_at=lte.${encodeURIComponent(agora)}`).catch(() => undefined)
  await db.deleteWhere('sync_runs', `dataset=eq.ei2_pronto&started_at=lt.${encodeURIComponent(agora)}`).catch(() => undefined)
  return { lote: ids.length, fim: true }
}

/** Resultado pronto para as telas: um registro por mês, com o estoque final (= inicial do mês seguinte). */
export async function lerEstoqueInicial(db: Supabase) {
  const [pronto] = await db.select<Run>('sync_runs', 'dataset=eq.ei2_pronto&select=started_at,details&order=started_at.desc&limit=1')
  const { partes } = await estado(db)
  const det = (pronto?.details ?? {}) as { meses?: Record<string, SomaMes>; historico_ate?: string | null }
  const meses = Object.entries(det.meses ?? {}).sort(([a], [b]) => a.localeCompare(b))
  const lista = meses.map(([mes, s], i) => {
    const prox = meses[i + 1]?.[1]
    const ant = meses[i - 1]?.[1]
    return {
      mes, data: `${mes}-01`, valor: s.valor / 100, unidades: Math.round(s.unidades * 1000) / 1000, itens: s.itens,
      negativos: s.negativos, unidades_negativas: Math.round(s.unidades_negativas * 1000) / 1000, valor_negativo: s.valor_negativo === undefined ? null : s.valor_negativo / 100, sem_custo: s.sem_custo,
      estoque_final: prox ? prox.valor / 100 : null,
      variacao_pct: ant && ant.valor ? Math.round((s.valor / ant.valor - 1) * 10000) / 100 : null,
      setores: Object.entries(s.setores).map(([setor, v]) => ({ setor, valor: v / 100, pct: s.valor ? Math.round(v * 10000 / s.valor) / 100 : null })).sort((a, b) => b.valor - a.valor),
    }
  })
  return { calculado_em: pronto?.started_at ?? null, historico_ate: det.historico_ate ?? null, em_andamento: partes.length > 0, lotes_feitos: Math.max(0, partes.length - 1), meses: lista }
}
