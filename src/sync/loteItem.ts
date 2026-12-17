// Histórico de lotes de um item, lido na hora do ERP quando a sincronização geral ainda não chegou nele.
// A sincronização do histórico de lotes começa do registro mais antigo; até ela alcançar o presente, abrir o
// log de um item busca direto no ERP os registros desse item (os mesmos que o sync gravaria depois, sem duplicar).

import type { Supabase } from '../supabase/client'
import { convertRow, keyOf, SkipRow, type TypedRow, type Value } from './convert'
import { DATASETS, target } from './datasets'
import type { ErpLike } from './engine'
import { buildSelect } from './sql'
import { PostgrestStore } from './store'

const DS = DATASETS.find(d => d.name === 'mercadoria_estoque_lote_historico')!
const MAX_PAGINAS = 8
const LIMITE_MS = 20_000

export async function lotesDoItem(erp: ErpLike, db: Supabase, variacao: number, utcOffset = '-03:00'): Promise<number> {
  if (!Number.isSafeInteger(variacao) || variacao <= 0) return 0
  // Sincronização geral já em dia: nada a fazer.
  const estado = await db.select<{ last_completed_at: string | null }>('sync_state', `dataset=eq.${DS.name}&select=last_completed_at`).catch(() => [])
  if (estado[0]?.last_completed_at) return 0
  const ult = await db.select<{ _idhistorico: number }>(target(DS), `idmercadoriavariacao=eq.${variacao}&select=_idhistorico&order=_idhistorico.desc&limit=1`)
  let cursor: Value[] | null = ult.length ? [ult[0]._idhistorico] : null
  const d = { ...DS, filter: `${DS.filter} AND t.idmercadoriavariacao = ${variacao}` }
  const store = new PostgrestStore(db)
  const t0 = Date.now()
  let gravados = 0
  for (let p = 0; p < MAX_PAGINAS && Date.now() - t0 < LIMITE_MS; p++) {
    const { rows } = await erp.page(buildSelect(d, cursor, null), 0, erp.pageSize)
    if (!rows.length) break
    const seenAt = new Date().toISOString()
    const linhas: TypedRow[] = []
    let last: Value[] | null = null
    for (const raw of rows) {
      try {
        const row = convertRow(d, raw, utcOffset)
        last = keyOf(d, row)
        linhas.push({ ...row, sync_seen_at: seenAt, sync_deleted_at: null })
      } catch (e) { if (!(e instanceof SkipRow)) throw e }
    }
    if (!last) break
    if (linhas.length) await store.upsert(target(d), linhas, d.keys)
    gravados += linhas.length
    cursor = last
    if (rows.length < erp.pageSize) break
  }
  return gravados
}
