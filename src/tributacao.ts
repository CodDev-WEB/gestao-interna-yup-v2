// Tributação de ICMS dos produtos: o perfil tributário estadual de cada variação (Tributada, Isenta,
// Substituída/ST), lido do ERP uma vez por dia em partes (limite do ERP: 20 consultas por minuto), e as
// regras do perfil para venda dentro do Pará (CST, alíquota, redução de base, MVA).
// Guardado em sync_runs (dataset 'trib_parte' com as linhas de cada parte e 'trib_pronto' ao terminar),
// sem precisar de tabela nova no banco.
//
// Precedência no ERP: o perfil da variação na empresa vence o da variação, que vence o da mercadoria
// (0 ou vazio = herda do nível de cima).

import type { ErpClient } from './erp/client'
import type { Supabase } from './supabase/client'
import { assertReadOnly } from './sync/sql'
import { EMPRESA_YUP } from './sync/datasets'

export const UF_LOJA = 'PA'
const PAGINAS_POR_RODADA = 14
const n = (v: unknown) => (v === null || v === undefined || v === '' ? 0 : Number(v))

/** Perfil efetivo: empresa > variação > mercadoria (0 = herda). Devolve também de onde veio. */
export function perfilEfetivo(pe: number, pv: number, pm: number): { perfil: number; origem: 'empresa' | 'variacao' | 'mercadoria' | 'nenhum' } {
  if (pe > 0) return { perfil: pe, origem: 'empresa' }
  if (pv > 0) return { perfil: pv, origem: 'variacao' }
  if (pm > 0) return { perfil: pm, origem: 'mercadoria' }
  return { perfil: 0, origem: 'nenhum' }
}

type Linha = [number, number, number, number] // [variação, perfil na empresa, na variação, na mercadoria]

async function pagina(erp: ErpClient, cursor: number, comEmpresa: boolean): Promise<Linha[]> {
  const sql = comEmpresa
    ? `SELECT v._idmercadoriavariacao AS id, COALESCE(ve.idperfiltributarioestadual, 0) AS pe, COALESCE(v.idperfiltributarioestadual, 0) AS pv, COALESCE(m.idperfiltributarioestadual, 0) AS pm FROM mercadoria_variacao v JOIN mercadoria m ON m._idmercadoria = v.idmercadoria LEFT JOIN mercadoria_variacao_empresa ve ON ve._idmercadoriavariacao = v._idmercadoriavariacao AND ve._idempresa = ${EMPRESA_YUP} WHERE v._idmercadoriavariacao > ${cursor} ORDER BY v._idmercadoriavariacao`
    : `SELECT v._idmercadoriavariacao AS id, 0 AS pe, COALESCE(v.idperfiltributarioestadual, 0) AS pv, COALESCE(m.idperfiltributarioestadual, 0) AS pm FROM mercadoria_variacao v JOIN mercadoria m ON m._idmercadoria = v.idmercadoria WHERE v._idmercadoriavariacao > ${cursor} ORDER BY v._idmercadoriavariacao`
  assertReadOnly(sql)
  const { rows } = await erp.page(sql, 0, 100)
  return rows.map(r => [n(r.id ?? r._id ?? r.idmercadoriavariacao), n(r.pe), n(r.pv), n(r.pm)] as Linha).filter(l => l[0] > 0)
}

async function regras(erp: ErpClient) {
  const r: Record<string, unknown> = {}
  const tentar = async (nome: string, sql: string) => {
    try { assertReadOnly(sql); r[nome] = (await erp.page(sql, 0, 100)).rows } catch (e) { r[nome] = { erro: String(e instanceof Error ? e.message : e).slice(0, 200) } }
  }
  await tentar('perfis', 'SELECT t._idperfil AS id, t.descricao, t.tipo, t.flaginativo FROM perfil_tributario t ORDER BY 1')
  await tentar('regras', `SELECT t._idperfil AS perfil, t._idnaturezaoperacao AS natureza, t._idclassificacaotributaria AS classificacao, t.cst, t.pericms, t.pericmsst, t.permva, t.perreducaoicms, t.perreducaoicmsst, t.perfcep FROM perfil_tributario_estadual t WHERE t._uforigem = '${UF_LOJA}' AND t._ufdestino = '${UF_LOJA}' ORDER BY 1, 2, 3`)
  await tentar('classificacoes', 'SELECT t._idclassificacao AS id, t.descricao, t.flagconsumidorfinal, t.flagcontribuinte FROM classificacao_tributaria t ORDER BY 1')
  return r
}

type Run = { id: number; started_at: string; details: Record<string, unknown> | null }

/** Estado da leitura: último pronto, partes depois dele e o cursor de onde continuar. */
async function estado(db: Supabase) {
  const [pronto] = await db.select<Run>('sync_runs', 'dataset=eq.trib_pronto&select=id,started_at,details&order=started_at.desc&limit=1')
  const desde = pronto?.started_at ?? '1970-01-01T00:00:00Z'
  const partes = await db.select<Run>('sync_runs', `dataset=eq.trib_parte&started_at=gt.${encodeURIComponent(desde)}&select=id,started_at,details&order=started_at.asc`)
  const cursor = partes.reduce((a, p) => Math.max(a, n((p.details as { ate?: number } | null)?.ate)), 0)
  return { pronto, partes, cursor }
}

/** Deve rodar nesta rodada do cron? Primeira vez: já. Depois: uma vez por dia, de madrugada (3h–7h em Belém). */
export async function tributacaoDevida(db: Supabase, agora: Date) {
  const { pronto, partes } = await estado(db)
  if (!pronto) return true
  if (partes.length) return true // leitura em andamento: continua
  const idadeH = (agora.getTime() - new Date(pronto.started_at).getTime()) / 3600_000
  const horaUtc = agora.getUTCHours()
  return idadeH >= 20 && horaUtc >= 6 && horaUtc < 10
}

/** Uma rodada: lê até 14 páginas a partir do cursor; ao chegar ao fim, lê as regras e marca como pronto. */
export async function lerTributacao(erp: ErpClient, db: Supabase) {
  const { cursor: inicioCursor, partes } = await estado(db)
  const inicio = new Date().toISOString()
  let cursor = inicioCursor, fim = false
  const linhas: Linha[] = []
  let comEmpresa = !partes.some(p => (p.details as { sem_empresa?: boolean } | null)?.sem_empresa)
  for (let i = 0; i < PAGINAS_POR_RODADA; i++) {
    let pg: Linha[]
    try { pg = await pagina(erp, cursor, comEmpresa) }
    catch (e) { if (!comEmpresa) throw e; comEmpresa = false; pg = await pagina(erp, cursor, false) }
    if (!pg.length) { fim = true; break }
    linhas.push(...pg); cursor = pg[pg.length - 1][0]
  }
  if (linhas.length) await db.insertMinimal('sync_runs', { dataset: 'trib_parte', mode: 'tributacao', status: 'ok', started_at: inicio, finished_at: new Date().toISOString(), rows_read: linhas.length, rows_written: 0, erp_requests: erp.requests, error: null, details: { de: inicioCursor, ate: cursor, sem_empresa: !comEmpresa, linhas } })
  if (fim) {
    const r = await regras(erp)
    const agora = new Date().toISOString()
    await db.insertMinimal('sync_runs', { dataset: 'trib_pronto', mode: 'tributacao', status: 'ok', started_at: agora, finished_at: agora, rows_read: 0, rows_written: 0, erp_requests: erp.requests, error: null, details: { ...r, iniciado_em: partes[0]?.started_at ?? inicio } })
    // Guarda só o conjunto atual: apaga partes e prontos de leituras anteriores.
    const comeco = partes[0]?.started_at ?? inicio
    await db.deleteWhere('sync_runs', `dataset=eq.trib_parte&started_at=lt.${encodeURIComponent(comeco)}`).catch(() => undefined)
    await db.deleteWhere('sync_runs', `dataset=eq.trib_pronto&started_at=lt.${encodeURIComponent(agora)}`).catch(() => undefined)
  }
  return { linhas: linhas.length, fim }
}

type Regra = { perfil: number; natureza: number; classificacao: number; cst: number; pericms: number; pericmsst: number; permva: number; perreducaoicms: number; perreducaoicmsst: number; perfcep: number }

/** Mapa variação → perfis, do último conjunto completo (ou do que já foi lido, se for a primeira vez). */
export async function carregarTributacao(db: Supabase) {
  const prontos = await db.select<Run>('sync_runs', 'dataset=eq.trib_pronto&select=id,started_at,details&order=started_at.desc&limit=2')
  const atual = prontos[0]
  const anterior = prontos[1]?.started_at ?? '1970-01-01T00:00:00Z'
  // Partes do conjunto pronto mais recente (entre o pronto anterior e ele); sem nenhum pronto, o que houver.
  const filtro = atual ? `&started_at=gt.${encodeURIComponent(anterior)}&started_at=lte.${encodeURIComponent(atual.started_at)}` : ''
  const partes = await db.select<Run>('sync_runs', `dataset=eq.trib_parte${filtro}&select=id,started_at,details&order=started_at.asc`)
  const mapa = new Map<number, { pe: number; pv: number; pm: number }>()
  for (const p of partes) for (const l of ((p.details as { linhas?: Linha[] } | null)?.linhas ?? [])) mapa.set(l[0], { pe: l[1], pv: l[2], pm: l[3] })
  const det = (atual?.details ?? {}) as { perfis?: { id: number; descricao: string; tipo: string }[]; regras?: Regra[]; classificacoes?: { id: number; descricao: string; flagconsumidorfinal?: string }[] }
  return {
    completo: !!atual, lido_em: atual?.started_at ?? partes[partes.length - 1]?.started_at ?? null, produtos_lidos: mapa.size, mapa,
    perfis: Array.isArray(det.perfis) ? det.perfis : [], regras: Array.isArray(det.regras) ? det.regras : [], classificacoes: Array.isArray(det.classificacoes) ? det.classificacoes : [],
  }
}
