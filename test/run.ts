// Teste ponta a ponta, sem rede:
//  - "ERP": Postgres local (PGlite) com as tabelas do ERP; a API simulada executa o SQL que o Worker envia,
//    aplica offset/limit, corta páginas (devolve menos que o limit) e serializa como JSON.
//  - "Supabase": outro PGlite com as migrações reais de supabase/migrations.
//  - Roda o motor de sincronização até estabilizar, altera o ERP, sincroniza de novo e confere as views.
// Uso: npm test

import { PGlite } from '@electric-sql/pglite'
import { diagnosticar, lerErro } from '../src/sync/diagnostico'
import { readFileSync, readdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import { columnType, DATASETS, mirrorTables, type ColType } from '../src/sync/datasets'
import { convertValue, toTimestamp } from '../src/sync/convert'
import { assertReadOnly, buildSelect, literal } from '../src/sync/sql'
import { isDue, runSync, emptyState, type ErpLike } from '../src/sync/engine'
import type { JobState, RunRecord, Settings, Store } from '../src/sync/store'
import type { Aviso, TypedRow } from '../src/sync/convert'
import { mirrorSql } from '../scripts/mirror-sql'
import { auditar, comparar, texto, unidades } from '../src/auditoria'
import { perfilEfetivo } from '../src/tributacao'
import { aliquotaEfetiva } from '../src/simples'

let passed = 0
async function test(name: string, fn: () => unknown | Promise<unknown>) {
  try { await fn(); passed++; console.log('  ok  ', name) }
  catch (e) { console.error('  FALHOU', name); throw e }
}

const root = new URL('../', import.meta.url)
const iso = (d: Date) => d.toISOString()

// ---------- Unidades ----------
console.log('Unidades')
await test('toTimestamp: hora local sem fuso vira instante com -03:00', () => {
  assert.equal(toTimestamp('2026-11-10 14:22:33', '-03:00'), '2026-11-10T17:22:33.000Z')
  assert.equal(toTimestamp('2026-11-10T14:22:33.5', '-03:00'), '2026-11-10T17:22:33.500Z')
  assert.equal(toTimestamp('10/11/2026 14:22', '-03:00'), '2026-11-10T17:22:00.000Z')
  assert.equal(toTimestamp('2026-11-10', '-03:00'), '2026-11-10T03:00:00.000Z')
  assert.equal(toTimestamp('2026-11-10T17:22:33Z', '-03:00'), '2026-11-10T17:22:33.000Z')
  assert.throws(() => toTimestamp('2026-02-30 10:00', '-03:00'))
  assert.throws(() => toTimestamp('ontem', '-03:00'))
})
await test('tributação: perfil da variação na empresa vence o da variação, que vence o da mercadoria (0 = herda)', () => {
  assert.deepEqual(perfilEfetivo(3, 1, 1), { perfil: 3, origem: 'empresa' })
  assert.deepEqual(perfilEfetivo(0, 2, 1), { perfil: 2, origem: 'variacao' })
  assert.deepEqual(perfilEfetivo(0, 0, 1), { perfil: 1, origem: 'mercadoria' })
  assert.deepEqual(perfilEfetivo(0, 0, 0), { perfil: 0, origem: 'nenhum' })
})
await test('auditoria: valores em centavos sem erro de ponto flutuante', () => {
  assert.equal(unidades('7686108.75', 2), 768610875n)
  assert.equal(unidades(0.1 + 0.2, 2), 30n)
  assert.equal(unidades('-1.005', 2), -101n)
  assert.equal(unidades('12.3456', 3), 12346n)
  assert.equal(unidades(null, 2), 0n)
  assert.equal(texto(-5n, 2), '-0.05'); assert.equal(texto(123456n, 2), '1234.56'); assert.equal(texto(7n, 0), '7')
  const r = comparar([{ mes: '2026-10', valor: '10.00' }, { mes: '2026-09', valor: 5 }], [{ mes: '2026-10', valor: 10.01 }], ['mes'], ['valor'], () => 'vendas')
  assert.deepEqual(r.map(l => [l.mes, l.ok, l.diferenca.valor]), [['2026-10', false, '0.01'], ['2026-09', false, '-5.00']])
})
await test('convertValue: números BR, inteiros, datas, vazio', () => {
  assert.equal(convertValue('num', '1.234,56', '-03:00'), 1234.56)
  assert.equal(convertValue('int', '42', '-03:00'), 42)
  assert.equal(convertValue('int', 42.0, '-03:00'), 42)
  assert.throws(() => convertValue('int', 4.5, '-03:00'))
  assert.equal(convertValue('date', '2026-11-10T00:00:00', '-03:00'), '2026-11-10')
  assert.equal(convertValue('num', '', '-03:00'), null)
  assert.equal(convertValue('text', '', '-03:00'), '')
  // "Data zero" do ERP = data vazia (visto no ERP real: pessoa.datacadastro = "1899-12-31T00:00:00").
  assert.equal(convertValue('ts', '1899-12-31T00:00:00', '-03:00'), null)
  assert.equal(convertValue('date', '1899-12-30', '-03:00'), null)
  assert.equal(convertValue('date', '0001-01-01', '-03:00'), null)
  assert.equal(convertValue('date', '1900-01-01', '-03:00'), '1900-01-01')
})
await test('literal: escapa texto e recusa valores perigosos', () => {
  assert.equal(literal('text', "L'1"), "'L''1'")
  assert.throws(() => literal('text', 'a\\b'))
  assert.throws(() => literal('int', 1.5))
  assert.throws(() => literal('date', "2026-01-01' OR 1=1"))
})
await test('assertReadOnly: só SELECT, sem ; ou comentário', () => {
  assertReadOnly("SELECT t.a FROM x t WHERE t.b > 'DELETE; --'")
  assert.throws(() => assertReadOnly('SELECT 1; DROP TABLE x'))
  assert.throws(() => assertReadOnly('DELETE FROM x'))
  assert.throws(() => assertReadOnly('SELECT 1 -- x'))
})
await test('buildSelect: keyset composto e janela', () => {
  const d = DATASETS.find(x => x.name === 'documento_mercadoria_recente')!
  const sql = buildSelect(d, [10, 2], '2026-11-01')
  assert.match(sql, /WHERE t\._iddocumento IN \(SELECT d\._iddocumento FROM documento d WHERE d\.datahora >= '2026-11-01' AND d\.idempresa = 1\) AND \(t\._iddocumento, t\._idsequencia\) > \(10, 2\) ORDER BY t\._iddocumento, t\._idsequencia$/)
})
await test('isDue: intervalo, ciclo em andamento e espera após erro', () => {
  const d = DATASETS.find(x => x.name === 'mercadoria_estoque')!
  const now = new Date('2026-11-17T12:00:00Z')
  const s = emptyState(d)
  assert.equal(isDue(d, s, now), true)
  assert.equal(isDue(d, { ...s, last_completed_at: '2026-11-17T11:50:00Z' }, now), false)
  assert.equal(isDue(d, { ...s, last_completed_at: '2026-11-17T11:50:00Z', cycle_started_at: '2026-11-17T11:55:00Z' }, now), true)
  assert.equal(isDue(d, { ...s, status: 'error', last_synced_at: '2026-11-17T11:55:00Z', cycle_started_at: 'x' }, now), false)
  assert.equal(isDue(d, { ...s, enabled: false }, now), false)
})
await test('migração do espelho está atualizada com datasets.ts', () => {
  const file = readFileSync(new URL('supabase/migrations/20261117010000_erp_mirror.sql', root), 'utf8').replace(/\r\n/g, '\n')
  assert.equal(file, mirrorSql(), 'Rode `npm run gen:sql`.')
})

// ---------- Bancos ----------
console.log('Integração')
const sb = new PGlite()
const migrations = readdirSync(new URL('supabase/migrations/', root)).filter(f => f.endsWith('.sql')).sort()
await test(`migrações aplicam do zero (${migrations.length}) e de novo (idempotentes)`, async () => {
  for (let pass = 0; pass < 2; pass++)
    for (const f of migrations) await sb.exec(readFileSync(new URL(`supabase/migrations/${f}`, root), 'utf8'))
})

const ERP_PG: Record<ColType, string> = { int: 'bigint', num: 'numeric', text: 'text', date: 'date', ts: 'timestamp' }
const erp = new PGlite()
for (const d of mirrorTables())
  await erp.exec(`create table ${d.table} (${d.columns.map(c => `${c} ${ERP_PG[columnType(c)]}`).join(', ')}, primary key (${d.keys.join(', ')}))`)

// Datas relativas ao dia de hoje em Belém.
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Belem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const day = (n: number) => { const [y, m, d] = today.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10) }
const at = (n: number, h = '10:00:00') => `${day(n)} ${h}`

async function ins(table: string, rows: Record<string, unknown>[]) {
  for (const r of rows) {
    const cols = Object.keys(r)
    await erp.query(`insert into ${table} (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, cols.map(c => r[c]))
  }
}

// Cenário
await ins('mercadoria_secao', [{ _idsecao: 1, descricao: 'RAÇÕES', flaginativo: 'N' }, { _idsecao: 2, descricao: 'FARMÁCIA', flaginativo: 'N' }])
await ins('mercadoria_grupo', [{ _idgrupo: 1, descricao: 'CÃES', flaginativo: 'N' }])
await ins('mercadoria_subgrupo', [{ _idsubgrupo: 1, descricao: 'SECA', flaginativo: 'N' }])
await ins('mercadoria_marca', [{ _idmarca: 1, descricao: 'MARCA', flaginativo: 'N' }])
await ins('natureza_operacao', [{ _idempresa: 1, _idnatureza: 1, descricao: 'VENDA', tipomovimento: 'S', flagmovimentarestoque: 'S' }])
await ins('local_estoque', [{ _idempresa: 1, _idlocal: 1, descricao: 'LOJA', flaginativo: 'N' }])
const produtos: [number, number, number, string][] = [[10, 100, 1, 'RAÇÃO 10KG'], [11, 110, 2, 'VERMÍFUGO'], [12, 120, 1, 'PETISCO PARADO'], [13, 130, 1, 'AREIA'], [99, 999, 1, 'ITEM VOLUME']]
const NCM: Record<number, string> = { 10: '23091000', 11: '30049099', 12: '23091000', 13: '25081000', 99: '95030099' }
await ins('mercadoria', produtos.map(([m, , s, desc]) => ({ _idmercadoria: m, descricao: desc, idsecao: s, idgrupo: 1, idsubgrupo: 1, dtalteracao: at(-200), ncm: NCM[m] })))
await ins('ncm', [{ _ncm: '23091000', descricao: 'ALIMENTOS PARA CAES E GATOS' }, { _ncm: '30049099', descricao: 'OUTROS MEDICAMENTOS' }, { _ncm: '25081000', descricao: 'BENTONITA' }, { _ncm: '95030099', descricao: 'OUTROS BRINQUEDOS' }, { _ncm: '01012100', descricao: 'NAO USADO' }])
await ins('mercadoria_variacao', produtos.map(([m, v, , desc]) => ({ _idmercadoriavariacao: v, idmercadoria: m, descricao: desc, codigobarras: `789${v}`, embalagem: 'UN' })))
await ins('pessoa', [
  { _idpessoa: 500, nome: "DISTRIBUIDORA D'OESTE", tipo: 'J', datacadastro: at(-400) },
  { _idpessoa: 600, nome: 'CLIENTE X', tipo: 'F', datacadastro: at(-300) },
  { _idpessoa: 700, nome: 'VENDEDORA', tipo: 'F', datacadastro: at(-300) },
])
await ins('mercadoria_fornecedor', [{ _idmercadoriavariacao: 100, _idpessoa: 500, _embalagem: 'UN', qtdfator: 1 }])
await ins('mercadoria_estoque', [[100, 26], [110, 4], [120, 10], [130, 5], [999, 100]].map(([v, q]) => ({ _idempresa: 1, _idlocalestoque: 1, _idmercadoriavariacao: v, qtdsaldo: q, datahora: at(0) })))
await ins('mercadoria_custo', [[100, 10.5], [110, 8], [120, 5], [130, 8], [999, 1]].map(([v, c]) => ({ _idempresa: 1, _idmercadoriavariacao: v, valcusto: c, valcustomedio: c, datahora: at(0) })))
await ins('mercadoria_estoque_lote', [
  { _idempresa: 1, _idlocalestoque: 1, _idmercadoriavariacao: 110, _lote: "L'1", _dtvalidade: day(5), _dtentrada: day(-60), qtdsaldo: 4, datahora: at(0) },
  { _idempresa: 1, _idlocalestoque: 1, _idmercadoriavariacao: 100, _lote: 'L2', _dtvalidade: day(200), _dtentrada: day(-30), qtdsaldo: 26, datahora: at(0) },
])
await ins('mercadoria_tabela_preco', [{ _idempresa: 1, _idmercadoriavariacao: 100, _idtabela: 1, valpreco: 15, valcusto: 10.5, flaginativo: 'N' }])

type Doc = { id: number; empresa?: number; pessoa: number; dia: number; tm: string; tf: string; status: string; modelo: string; itens: [number, number, number, number, number?][] } // [seq, variacao, qtd, total, custo]
const doc = async (x: Doc) => {
  await ins('documento', [{ _iddocumento: x.id, idempresa: x.empresa ?? 1, idpessoa: x.pessoa, datahora: at(x.dia), numero: String(x.id), modelo: x.modelo, tipomovimento: x.tm, tipomovimentofinanceiro: x.tf, status: x.status }])
  for (const [seq, v, qtd, total, custo] of x.itens) {
    const merc = Math.floor(v / 10)
    await ins('documento_mercadoria', [{ _iddocumento: x.id, _idsequencia: seq, idmercadoria: merc, idmercadoriavariacao: v, descricao: `ITEM ${v}`, qtd, valtotalliquido: total, valtotalbruto: total, valdesconto: 0, valunitarioliquido: total / qtd, idsecao: produtos.find(p => p[1] === v)![2], idpessoafuncionario: 700 }])
    if (custo !== undefined) await ins('documento_mercadoria_custo', [{ _iddocumento: x.id, _idsequencia: seq, idmercadoriavariacao: v, valcusto: custo, valcustomedio: custo }])
  }
}
const compra = { tm: 'E', tf: 'P', status: 'E', modelo: '55', pessoa: 500 }
const venda = { tm: 'S', tf: 'R', status: 'E', modelo: '65', pessoa: 600 }
await doc({ id: 1, ...compra, dia: -120, itens: [[1, 100, 20, 200, 10], [2, 120, 10, 50, 5], [3, 130, 10, 80, 8]] })
await doc({ id: 2, ...compra, dia: -30, itens: [[1, 100, 10, 110, 11]] })
await doc({ id: 10, ...venda, dia: -10, itens: [[1, 100, 2, 30, 10]] })
await doc({ id: 11, ...venda, dia: -5, itens: [[1, 100, 1, 15, 10], [2, 110, 1, 20, 8]] })
await doc({ id: 12, ...venda, dia: -100, itens: [[1, 130, 5, 60, 8]] })
await doc({ id: 13, ...venda, status: 'C', dia: -3, itens: [[1, 100, 50, 750, 10]] })
await doc({ id: 20, tm: 'E', tf: 'P', status: 'E', modelo: 'TM', pessoa: 600, dia: -4, itens: [[1, 100, 1, 15]] })
// Volume para paginação (item próprio): 230 documentos × 2 itens.
// Dias sem os documentos de teste (3, 4, 5, 10 e 30 dias atrás), para não mudar os totais conferidos abaixo.
const diasVolume = Array.from({ length: 60 }, (_, d) => d).filter(d => ![3, 4, 5, 10, 30].includes(d))
for (let i = 0; i < 230; i++) await doc({ id: 1000 + i, empresa: 1, ...venda, pessoa: 0, dia: -diasVolume[i % diasVolume.length], itens: [[1, 999, 1, 2, 1], [2, 999, 2, 4, 1]] })
// Empresa 2: está no mesmo ERP, mas não faz parte do sistema da Yup e não pode ser lida.
await doc({ id: 5001, empresa: 2, ...venda, dia: -3, itens: [[1, 100, 7, 700, 10]] })
await ins('mercadoria_estoque', [{ _idempresa: 2, _idlocalestoque: 1, _idmercadoriavariacao: 100, qtdsaldo: 500, qtdsaldoreserva: 0, datahora: at(-1) }])
await ins('mercadoria_estoque_historico', Array.from({ length: 140 }, (_, i) => ({ _idhistorico: i + 1, _iddocumento: 1000 + (i % 230), _idlocalestoque: 1, idmercadoriavariacao: 999, datahora: at(-(i % 60)), qtdsaldoatual: i, qtdnovosaldo: i - 1 })))
await ins('mercadoria_tabela_preco_historico', [{ _idhistorico: 1, _idempresa: 1, _idmercadoriavariacao: 100, _idtabela: 1, datahora: at(-20), valprecotual: 14, valpreconovo: 15 }])
await ins('inventario', [{ _idinventario: 1, idempresa: 1, descricao: 'GERAL', idlocalestoque: 1, status: 'F', datahora: at(-15) }])
await ins('inventario_mercadoria', [{ _idinventario: 1, _idsequencia: 1, idmercadoriavariacao: 100, datahora: at(-15), qtdcontada: 25, qtdanterior: 26, valcusto: 10 }])
await ins('documento_cancelamento_historico', [{ _iddocumento: 13, datahora: at(-3, '11:00:00'), motivo: 'DESISTÊNCIA' }])
await sb.exec(`insert into cfg_secao_setor (idsecao, setor) values (1, 'Alimentação'), (2, 'Farmácia')`)

// ---------- API do ERP simulada ----------
class FakeErp implements ErpLike {
  requests = 0
  constructor(readonly pageSize: number, private cap: number) {}
  async page(sql: string, offset: number, limit = this.pageSize) {
    this.requests++
    assertReadOnly(sql)
    const res = await erp.query<Record<string, unknown>>(`SELECT * FROM (${sql}) q LIMIT ${Math.min(limit, this.cap)} OFFSET ${offset}`)
    const types = new Map(res.fields.map(f => [f.name, f.dataTypeID]))
    // O PGlite lê date como meia-noite UTC e timestamp sem fuso no fuso desta máquina: formata cada um
    // com os componentes correspondentes, devolvendo o texto exatamente como está gravado no "ERP".
    const p2 = (n: number) => String(n).padStart(2, '0')
    const localText = (v: Date) => `${v.getFullYear()}-${p2(v.getMonth() + 1)}-${p2(v.getDate())} ${p2(v.getHours())}:${p2(v.getMinutes())}:${p2(v.getSeconds())}`
    const rows = res.rows.map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => {
      if (v instanceof Date) return [k, types.get(k) === 1082 ? v.toISOString().slice(0, 10) : localText(v)]
      return [k, v]
    })))
    return { rows: JSON.parse(JSON.stringify(rows, (_k, v) => typeof v === 'bigint' ? Number(v) : v)) as Record<string, unknown>[] }
  }
}

// ---------- Store em Postgres local ----------
const str = (v: unknown) => v instanceof Date ? v.toISOString() : (v as string | null)
class PgStore implements Store {
  async tryLock(owner: string, ttl: number) { return (await sb.query<{ ok: boolean }>('select sync_try_lock($1, $2, $3) as ok', ['erp_sync', owner, ttl])).rows[0].ok }
  async releaseLock(owner: string) { await sb.query('select sync_release_lock($1, $2)', ['erp_sync', owner]) }
  async getSettings() { return (await sb.query<Settings>('select auto_enabled, recent_days from sync_settings where id = 1')).rows[0] }
  async getStates(): Promise<JobState[]> {
    const rows = (await sb.query<Record<string, unknown>>('select * from sync_state')).rows
    return rows.map(r => ({
      dataset: r.dataset as string, enabled: r.enabled as boolean, kind: r.kind as string, cursor: r.cursor as JobState['cursor'],
      window_from: r.window_from instanceof Date ? r.window_from.toISOString().slice(0, 10) : r.window_from as string | null,
      cycle_started_at: str(r.cycle_started_at), last_completed_at: str(r.last_completed_at), last_synced_at: str(r.last_synced_at),
      status: r.status as string, last_error: r.last_error as string | null, rows_cycle: Number(r.rows_cycle), rows_total: Number(r.rows_total),
    }))
  }
  async saveState(s: JobState) {
    const cols = Object.keys(s) as (keyof JobState)[]
    await sb.query(`insert into sync_state (${cols.join(', ')}, updated_at) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}, now())
      on conflict (dataset) do update set ${cols.map(c => `${c} = excluded.${c}`).join(', ')}, updated_at = now()`,
      cols.map(c => c === 'cursor' ? (s.cursor === null ? null : JSON.stringify(s.cursor)) : s[c]))
  }
  async upsert(table: string, rows: TypedRow[], keys: string[]) {
    for (const r of rows) {
      const cols = Object.keys(r)
      await sb.query(`insert into ${table} (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')})
        on conflict (${keys.join(', ')}) do update set ${cols.filter(c => !keys.includes(c)).map(c => `${c} = excluded.${c}`).join(', ')}`, cols.map(c => r[c]))
    }
  }
  async markStale(table: string, before: string, now: string) {
    await sb.query(`update ${table} set sync_deleted_at = $1 where sync_seen_at < $2 and sync_deleted_at is null`, [now, before])
  }
  async saveWarnings(avisos: Aviso[]) {
    for (const a of avisos) await sb.query(`insert into sync_avisos (chave, dataset, tabela, coluna, valor, motivo, acao, registro, ultima_vez, resolvido_em) values ($1,$2,$3,$4,$5,$6,$7,$8, now(), null)
      on conflict (chave) do update set valor = excluded.valor, ultima_vez = now(), resolvido_em = null`, [a.chave, a.dataset ?? null, a.tabela, a.coluna, String(a.valor), a.motivo, a.acao, JSON.stringify(a.registro)])
  }
  async insertRun(r: RunRecord) {
    await sb.query('insert into sync_runs (dataset, mode, status, started_at, finished_at, rows_read, rows_written, erp_requests, error, details) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
      ['*', r.trigger, r.status, r.started_at, r.finished_at, r.rows_read, r.rows_written, r.erp_requests, r.error, JSON.stringify(r.details)])
  }
}
const store = new PgStore()
const opts = { maxSubrequests: 45, utcOffset: '-03:00', timeZone: 'America/Belem' }

/** Roda execuções até não haver mais nada devido. */
async function settle(clock: Date, label: string) {
  const api = new FakeErp(25, 17) // pede 25, a API devolve no máximo 17
  let runs = 0
  for (;;) {
    runs++
    const r = await runSync({ erp: api, store }, { ...opts, trigger: 'manual', now: () => clock })
    assert.notEqual(r.status, 'error', `${label}: ${r.message}`)
    if (r.message === 'Nada a sincronizar agora.') break
    assert.ok(runs < 200, `${label}: não estabilizou`)
  }
  await sb.query('select alinhar_espelho()')
  await sb.query('select atualizar_gestao()') // como o cron do Worker faz depois da sincronização
  return { runs, requests: api.requests }
}

const count = async (db: PGlite, sql: string) => Number((await db.query<{ n: number }>(sql)).rows[0].n)
const one = async <T = Record<string, unknown>>(sql: string) => (await sb.query<T>(sql)).rows[0]

const t0 = new Date()
let first = { runs: 0, requests: 0 }
await test('carga inicial completa (páginas curtas, orçamento de 45 subrequests)', async () => {
  first = await settle(t0, 'carga inicial')
  for (const d of mirrorTables()) {
    const a = await count(erp, `select count(*) as n from ${d.table} t${d.filter ? ` where ${d.filter}` : ''}`)
    const b = await count(sb, `select count(*) as n from erp_${d.table} where sync_deleted_at is null`)
    assert.equal(b, a, `erp_${d.table}: ${b} no Supabase, ${a} no ERP`)
  }
  console.log(`        ${first.runs} execuções, ${first.requests} requisições ao ERP`)
})
await test('cron com sincronização automática desligada não faz nada', async () => {
  const r = await runSync({ erp: new FakeErp(25, 25), store }, { ...opts, trigger: 'cron', now: () => t0 })
  assert.equal(r.status, 'skipped')
})
await test('trava impede execução simultânea', async () => {
  assert.equal(await store.tryLock('outro', 60), true)
  const r = await runSync({ erp: new FakeErp(25, 25), store }, { ...opts, trigger: 'manual', now: () => t0 })
  assert.equal(r.status, 'skipped')
  await store.releaseLock('outro')
})
await test('valores convertidos com fidelidade (hora local → UTC, texto com aspas, decimais)', async () => {
  const d = await one<{ datahora: Date }>('select datahora from erp_documento where _iddocumento = 10')
  assert.equal(d.datahora.toISOString(), `${day(-10)}T13:00:00.000Z`)
  const l = await one<{ _lote: string; qtdsaldo: string }>(`select _lote, qtdsaldo from erp_mercadoria_estoque_lote where _idmercadoriavariacao = 110`)
  assert.equal(l._lote, "L'1")
  assert.equal(Number(l.qtdsaldo), 4)
  const p = await one<{ nome: string }>('select nome from erp_pessoa where _idpessoa = 500')
  assert.equal(p.nome, "DISTRIBUIDORA D'OESTE")
})
await test('só a empresa 1 (Yup): documentos, itens e saldo da empresa 2 não entram', async () => {
  assert.equal(await count(sb, 'select count(*) as n from erp_documento where idempresa <> 1'), 0)
  assert.equal(await count(sb, 'select count(*) as n from erp_documento_mercadoria where _iddocumento = 5001'), 0)
  assert.equal(await count(sb, 'select count(*) as n from erp_mercadoria_estoque where _idempresa <> 1'), 0)
})
await test('views: vendas, cancelada fora, lucro, devolução, margem', async () => {
  assert.equal(await count(sb, 'select count(*) as n from vw_venda_item where iddocumento = 13'), 0)
  const dia = await one<Record<string, string>>(`select * from vw_venda_diaria where idempresa = 1 and data = '${day(-10)}'`)
  assert.equal(Number(dia.faturamento_bruto), 30); assert.equal(Number(dia.lucro_bruto), 10); assert.equal(Number(dia.margem_pct), 33.33); assert.equal(Number(dia.ticket_medio), 30)
  const dev = await one<Record<string, string>>(`select * from vw_venda_diaria where idempresa = 1 and data = '${day(-4)}'`)
  assert.equal(Number(dev.devolucoes), 15); assert.equal(Number(dev.faturamento_liquido), -15)
})
await test('views: situação dos produtos (sem saída, parado, excesso, saudável)', async () => {
  const sit = Object.fromEntries((await sb.query<{ idmercadoriavariacao: string; situacao: string }>('select idmercadoriavariacao, situacao from vw_produto_desempenho')).rows.map(r => [Number(r.idmercadoriavariacao), r.situacao]))
  assert.equal(sit[120], 'sem_saida_historica')
  assert.equal(sit[130], 'parado')
  assert.equal(sit[100], 'excesso_estoque') // 26 em estoque, 3 vendidos em 90 dias: ~780 dias de cobertura
  assert.equal(sit[999], 'saudavel') // 100 em estoque, ~7,7/dia: ~13 dias de cobertura
  const p = await one<Record<string, string>>('select * from vw_produto_desempenho where idmercadoriavariacao = 120')
  assert.equal(Number(p.valor_estoque), 50)
  // Nome vem da mercadoria quando a descrição da variação é vazia (como no ERP real).
  await sb.exec(`update erp_mercadoria_variacao set descricao = '' where _idmercadoriavariacao = 120`)
  assert.equal((await one<{ descricao: string }>('select descricao from vw_produto_desempenho where idmercadoriavariacao = 120')).descricao, 'PETISCO PARADO')
  assert.equal(p.setor, 'Alimentação')
})
await test('views: lote crítico com risco de perda; preço do fornecedor +10%', async () => {
  const l = await one<Record<string, unknown>>(`select * from vw_lote_validade where idmercadoriavariacao = 110`)
  assert.equal(l.faixa, 'critico_7d'); assert.equal(l.risco_perda, true); assert.equal(Number(l.valor_em_risco), 32)
  const f = await one<Record<string, string>>('select * from vw_fornecedor_preco_item where idfornecedor = 500 and idmercadoriavariacao = 100')
  assert.equal(Number(f.ultimo_preco), 11); assert.equal(Number(f.penultimo_preco), 10); assert.equal(Number(f.variacao_ultima_pct), 10)
  const r = await one<Record<string, string>>('select * from vw_fornecedor_resumo where idfornecedor = 500')
  assert.equal(Number(r.total_comprado), 440); assert.equal(Number(r.compras), 2)
})
await test('views: clientes, setores, declínio e resumo executam', async () => {
  const c = await one<Record<string, string>>('select * from vw_cliente_rfm where idcliente = 600')
  assert.equal(Number(c.compras), 3)
  assert.ok(await count(sb, `select count(*) as n from vw_setor_mensal where setor = 'Alimentação'`) > 0)
  await sb.query('select * from vw_produto_declinio')
  const resumo = await one<Record<string, string>>('select * from vw_resumo_gestao')
  assert.equal(Number(resumo.produtos_sem_saida), 1); assert.equal(Number(resumo.lotes_criticos), 1); assert.equal(Number(resumo.itens_aumento_custo_10pct), 1)
})
await test('gestão do estoque: curva ABC, reposição, qualidade, contagem e custo-serviço', async () => {
  await sb.query('select atualizar_gestao()')
  const mv = await count(sb, 'select count(*) as n from mv_produto_abc')
  assert.equal(mv, await count(sb, 'select count(*) as n from vw_produto_abc'))
  const abc = (await sb.query<{ idmercadoriavariacao: string; classe: string; posicao: string; acumulado_pct: string }>('select * from vw_produto_abc order by posicao')).rows
  assert.ok(abc.length > 0)
  assert.equal(abc[0].classe, 'A')
  assert.equal(Number(abc.at(-1)!.acumulado_pct), 100)
  for (const r of (await sb.query<Record<string, string>>('select * from vw_reposicao')).rows) {
    assert.ok(Number(r.ponto_pedido) >= Number(r.estoque_seguranca))
    assert.ok(Number(r.estoque_maximo) >= Number(r.ponto_pedido))
    assert.ok(Number(r.sugestao_compra) >= 0)
  }
  await sb.query('select * from vw_qualidade_dados')
  assert.ok((await sb.query('select * from vw_qualidade_resumo')).rows.some(r => (r as { problema: string }).problema === 'venda_sem_custo'))
  assert.ok(await count(sb, 'select count(*) as n from vw_custo_servico_mensal') > 0)
  // Contagem: item contado sai da lista do dia; contagem igual ao sistema = 100% de acurácia.
  const id = Number(abc[0].idmercadoriavariacao)
  assert.ok(await count(sb, `select count(*) as n from vw_contagem_pendente where idmercadoriavariacao = ${id}`) === 1)
  await sb.query(`insert into cnt_contagem (idmercadoriavariacao, qtd_contada, qtd_sistema, custo_unitario, classe) values (${id}, 5, 5, 10, 'A')`)
  assert.ok(await count(sb, `select count(*) as n from vw_contagem_pendente where idmercadoriavariacao = ${id}`) === 0)
  assert.ok(await count(sb, `select coalesce(sum(pendentes), 0) as n from vw_contagem_resumo`) > 0)
  const ac = await one<Record<string, string>>(`select * from vw_contagem_acuracia where classe = 'A'`)
  assert.equal(Number(ac.acuracia_pct), 100); assert.equal(Number(ac.contados), 1)
  await sb.query('delete from cnt_contagem')
})

await test('classificação por NCM: regra do NCM (prefixo mais longo) > seção > Diversos; árvore de categorias', async () => {
  const c = Object.fromEntries((await sb.query<Record<string, string>>('select idmercadoriavariacao, ncm, capitulo, posicao, setor, origem_setor, ncm_descricao from vw_produto_classe')).rows.map(r => [Number(r.idmercadoriavariacao), r]))
  assert.equal(c[100].ncm, '23091000'); assert.equal(c[100].capitulo, '23'); assert.equal(c[100].posicao, '2309')
  assert.equal(c[100].setor, 'Alimentação'); assert.equal(c[100].origem_setor, 'ncm'); assert.equal(c[100].ncm_descricao, 'ALIMENTOS PARA CAES E GATOS')
  assert.equal(c[110].setor, 'Farmácia'); assert.equal(c[110].origem_setor, 'ncm')
  // Regra mais específica vence a do capítulo.
  await sb.exec(`insert into cfg_ncm_setor (prefixo, setor) values ('230910', 'Diversos')`); await sb.query('select atualizar_classe()')
  assert.equal((await one<{ setor: string }>('select setor from vw_produto_classe where idmercadoriavariacao = 100')).setor, 'Diversos')
  await sb.exec(`delete from cfg_ncm_setor where prefixo = '230910'`); await sb.query('select atualizar_classe()')
  // Sem regra de NCM: vale a seção; sem regra de seção: Diversos (tem NCM).
  const semRegra = c[130]
  assert.ok(['secao', 'padrao'].includes(semRegra.origem_setor)); assert.equal(semRegra.posicao, '2508')
  const arv = (await sb.query<Record<string, string>>('select * from vw_categoria_ncm')).rows
  assert.ok(arv.some(r => r.ncm === '23091000' && Number(r.produtos) === 2))
  assert.equal((await one<{ setor: string }>('select setor from vw_produto_desempenho where idmercadoriavariacao = 110')).setor, 'Farmácia')
  assert.ok(await count(sb, `select count(*) as n from vw_setor_mensal where setor = 'Farmácia'`) > 0)
})
await test('resumo do mês: vendas, compras, rankings e histórico batem com as views', async () => {
  const ref = day(-10)
  const ini = ref.slice(0, 8) + '01'
  const r = (await sb.query<{ r: Record<string, any> }>(`select resumo_mes('${ref}') as r`)).rows[0].r
  const soma = async (view: string) => Number((await one<{ s: string }>(`select coalesce(sum(valtotalliquido), 0) as s from ${view} where data >= '${ini}' and data < (date '${ini}' + interval '1 month')`)).s)
  const fat = await soma('vw_venda_item'), comp = await soma('vw_compra_item'), dev = await soma('vw_devolucao_item')
  assert.equal(r.mes, ref.slice(0, 7))
  assert.equal(Number(r.kpis.faturamento), fat)
  assert.equal(Number(r.kpis.compras), comp)
  assert.equal(Number(r.kpis.faturamento_liquido), Math.round((fat - dev) * 100) / 100)
  assert.equal(r.historico.length, 12)
  assert.equal(r.historico[11].mes, r.mes)
  assert.equal(r.por_dia.length, r.dias_no_mes)
  assert.equal(r.por_dia.reduce((a: number, d: any) => a + Number(d.faturamento), 0), fat)
  if (fat > 0) {
    assert.ok(r.top_faturamento.length > 0)
    const pct = r.setores.reduce((a: number, x: any) => a + Number(x.pct), 0)
    assert.ok(Math.abs(pct - 100) < 0.1, `setores somam ${pct}%`)
  }
  if (comp > 0) assert.ok(Math.abs(r.fornecedores_compra.reduce((a: number, x: any) => a + Number(x.pct), 0) - 100) < 0.1)
  // Mês do pedido de compra de 30 dias atrás: fornecedor 500, 10 un. a 11.
  const rc = (await sb.query<{ r: Record<string, any> }>(`select resumo_mes('${day(-30)}') as r`)).rows[0].r
  const f = rc.fornecedores_compra.find((x: any) => Number(x.id) === 500)
  assert.ok(f, 'fornecedor 500 deveria aparecer nas compras do mês')
  assert.equal(f.nome, "DISTRIBUIDORA D'OESTE")
  assert.ok(Number(f.valor) >= 110)
})

await test('auditoria ERP × sistema: tudo bate; um centavo a mais no sistema aparece na hora', async () => {
  const api = new FakeErp(25, 17)
  const erpAll = {
    get requests() { return api.requests },
    async all(sql: string) {
      const rows: Record<string, unknown>[] = []
      for (;;) { const { rows: p } = await api.page(sql, rows.length); if (!p.length) return { rows, pages: 0, complete: true }; rows.push(...p) }
    },
  }
  const db = { rpc: async (fn: string, a: Record<string, unknown>) => (await sb.query<{ r: unknown }>(`select ${fn}(${Object.keys(a).map((_, i) => `$${i + 1}`).join(', ')}) as r`, Object.values(a))).rows[0].r }
  const rodar = () => auditar(erpAll as never, db as never, t0)
  const a = await rodar()
  assert.ok(a.classes.length > 0)
  assert.deepEqual(a.classes.filter(l => !l.ok), [], 'classes divergentes')
  assert.equal(a.ok, true, JSON.stringify({ estoque: a.estoque, orfaos: a.orfaos, vend: a.vendedoras.filter(l => !l.ok) }))
  const vendas = a.grupos.find(g => g.grupo === 'vendas')!
  const vw = await one<{ s: string }>(`select coalesce(sum(valtotalliquido), 0)::text as s from vw_venda_item where datahora < '${a.periodo_ate}T00:00:00-03:00'`)
  assert.equal(unidades(vendas.sistema.valor, 2), unidades(vw.s, 2), 'auditoria e telas usam a mesma base de vendas')
  await sb.exec(`update erp_documento_mercadoria set valtotalliquido = valtotalliquido + 0.01 where _iddocumento = 10 and _idsequencia = 1`)
  try {
    const b = await rodar()
    assert.equal(b.ok, false)
    const g = b.grupos.find(x => x.grupo === 'vendas')!
    assert.equal(g.diferenca.valor, '0.01')
    assert.equal(b.classes.filter(l => !l.ok).length, 1)
    assert.equal(b.vendedoras.filter(l => !l.ok).length, 1)
  } finally { await sb.exec(`update erp_documento_mercadoria set valtotalliquido = valtotalliquido - 0.01 where _iddocumento = 10 and _idsequencia = 1`) }
  const ini = day(-120), fim = day(0)
  const total = await one<{ s: string }>(`select coalesce(sum(valtotalliquido), 0)::text as s from vw_venda_item where data between '${ini}' and '${fim}'`)
  const resumo = (await sb.query<{ r: { vendedoras: { liquido: string }[]; totais: { vendas: number; liquido: string } } }>(`select vendedoras_painel('${ini}', '${fim}') as r`)).rows[0].r
  const vend = resumo.vendedoras
  assert.equal(unidades(resumo.totais.liquido, 2), unidades(total.s, 2))
  assert.equal(Number(resumo.totais.vendas), await count(sb, `select count(distinct iddocumento) as n from vw_venda_item where data between '${ini}' and '${fim}'`))
  const loja1 = (await sb.query<{ r: { totais: { liquido: string } } }>(`select vendedoras_painel('${ini}', '${fim}', 1) as r`)).rows[0].r
  assert.equal(unidades(loja1.totais.liquido, 2), unidades((await one<{ s: string }>(`select coalesce(sum(valtotalliquido), 0)::text as s from vw_venda_item where idempresa = 1 and data between '${ini}' and '${fim}'`)).s, 2))
  assert.equal(vend.reduce((x, v) => x + unidades(v.liquido, 2), 0n), unidades(total.s, 2), 'soma das vendedoras = total vendido')
  const det = (await sb.query<{ r: { vendidos: unknown[]; meses: unknown[] } }>(`select vendedora_detalhe(0, '${ini}', '${fim}') as r`)).rows[0].r
  assert.ok(Array.isArray(det.vendidos) && Array.isArray(det.meses))
})

await test('validade pelo disponível: estoque repartido entre os lotes, o que vence primeiro saiu primeiro', async () => {
  // Item 777: 5 unidades em estoque; lotes registrados com 10 (vence em 10 dias), 3 (vence em 100 dias) e 4 (vencido).
  await sb.exec(`insert into erp_mercadoria_estoque (_idempresa, _idlocalestoque, _idmercadoriavariacao, qtdsaldo) values (1, 1, 777, 5)`)
  await sb.exec(`insert into erp_mercadoria_estoque_lote (_idempresa, _idlocalestoque, _idmercadoriavariacao, _lote, _dtvalidade, _dtentrada, qtdsaldo) values
    (1, 1, 777, 'A', '${day(10)}', '${day(-30)}', 10), (1, 1, 777, 'B', '${day(100)}', '${day(-5)}', 3), (1, 1, 777, 'V', '${day(-2)}', '${day(-90)}', 4)`)
  try {
    const rows = (await sb.query<{ lote: string; qtdsaldo: string; qtd_lote: string; qtd_ja_saiu: string }>(`select lote, qtdsaldo::text, qtd_lote::text, qtd_ja_saiu::text from vw_lote_disponivel where idmercadoriavariacao = 777 order by lote`)).rows
    assert.deepEqual(rows.map(r => [r.lote, Number(r.qtdsaldo), Number(r.qtd_ja_saiu)]), [['A', 2, 8], ['B', 3, 0]], 'lote vencido já saiu; o de validade mais longa fica inteiro')
    assert.equal(await count(sb, `select count(*) as n from vw_lote_validade where idmercadoriavariacao = 777`), 2)
    assert.deepEqual((await sb.query<{ lote: string }>(`select lote from vw_lote_disponivel where idmercadoriavariacao = 777 order by vencido, dias_para_vencer`)).rows.map(r => r.lote), ['A', 'B'])
    const soma = await one<{ s: string }>(`select sum(qtdsaldo)::text as s from vw_lote_validade where idmercadoriavariacao = 777`)
    assert.equal(Number(soma.s), 5, 'nunca mais que o estoque')
    await sb.exec(`update erp_mercadoria_estoque set qtdsaldo = 0 where _idmercadoriavariacao = 777`)
    assert.equal(await count(sb, `select count(*) as n from vw_lote_validade where idmercadoriavariacao = 777`), 0, 'sem estoque, nada a conferir')
  } finally {
    await sb.exec(`delete from erp_mercadoria_estoque_lote where _idmercadoriavariacao = 777`)
    await sb.exec(`delete from erp_mercadoria_estoque where _idmercadoriavariacao = 777`)
  }
})

await test('relatório montado: agrupa, soma ao centavo, filtra e recusa o que não está na lista', async () => {
  const rel = async (p: Record<string, unknown>) => (await sb.query<{ r: any }>('select relatorio($1) as r', [JSON.stringify(p)])).rows[0].r
  const ini = day(-120), fim = day(0)
  const total = await one<{ s: string; n: string }>(`select coalesce(sum(valtotalliquido), 0)::text as s, count(distinct iddocumento)::text as n from vw_venda_item where data between '${ini}' and '${fim}'`)
  const porMes = await rel({ fonte: 'vendas', de: ini, ate: fim, grupos: ['mes'], metricas: ['liquido', 'documentos', 'margem'] })
  assert.equal(porMes.linhas.reduce((a: bigint, l: any) => a + unidades(l.liquido, 2), 0n), unidades(total.s, 2), 'soma das linhas = total')
  assert.equal(unidades(porMes.totais.liquido, 2), unidades(total.s, 2))
  assert.equal(Number(porMes.totais.documentos), Number(total.n))
  assert.ok(porMes.linhas.every((l: any, i: number, a: any[]) => i === 0 || a[i - 1].mes <= l.mes), 'meses em ordem')
  const itens = await rel({ fonte: 'vendas', de: ini, ate: fim, grupos: ['item'], metricas: ['qtd', 'liquido'], limite: 2 })
  assert.ok(itens.linhas.length <= 2 && 'produto' in itens.linhas[0] && 'codigo' in itens.linhas[0])
  const filtrado = await rel({ fonte: 'vendas', de: ini, ate: fim, grupos: ['empresa'], metricas: ['liquido'], filtros: { empresa: 1 } })
  assert.ok(filtrado.linhas.every((l: any) => Number(l.empresa) === 1))
  for (const fonte of ['compras', 'devolucoes', 'estoque', 'validades']) await rel({ fonte, de: day(-400), ate: day(400), grupos: ['setor'], metricas: ['qtd', 'custo'] })
  const val = await rel({ fonte: 'validades', de: day(-400), ate: day(400), grupos: ['item'], metricas: ['qtd'] })
  const chaves = val.linhas.map((l: any) => [l.proxima_validade < today ? 1 : 0, l.proxima_validade])
  assert.deepEqual(chaves, [...chaves].sort((a: any, b: any) => a[0] - b[0] || String(a[1]).localeCompare(String(b[1]))), 'validades: vence primeiro no topo, vencidos no fim')
  await assert.rejects(rel({ fonte: 'vendas', grupos: ['x; drop table erp_documento'], metricas: ['liquido'] }), /Agrupamento inválido/)
  await assert.rejects(rel({ fonte: 'vendas', metricas: ['sum(1)'] }), /Métrica inválida/)
  const busca = await rel({ fonte: 'vendas', de: ini, ate: fim, grupos: ['item'], metricas: ['liquido'], filtros: { produto: "a'; select 1 --" } })
  assert.ok(Array.isArray(busca.linhas))
})

await test('setores comerciais: relatório por setor soma o total; perda por volume fecha as contas; conferência com o ERP', async () => {
  const rel = async (p: Record<string, unknown>) => (await sb.query<{ r: any }>('select relatorio($1) as r', [JSON.stringify(p)])).rows[0].r
  const ini = day(-400), fim = day(0)
  const vendidos = (await sb.query<{ id: string }>(`select distinct idmercadoriavariacao::text as id from vw_venda_item where data between '${ini}' and '${fim}' order by 1 limit 4`)).rows.map(r => Number(r.id))
  assert.ok(vendidos.length > 0, 'precisa de vendas no teste')
  await sb.exec(`insert into cad_setor_comercial (idmercadoriavariacao, setor, origem) values ${vendidos.map((id, i) => `(${id}, '${i % 2 ? 'Petiscos' : 'Rações / Alimentação'}', 'teste')`).join(', ')} on conflict (idmercadoriavariacao) do update set setor = excluded.setor`)
  try {
    const total = await rel({ fonte: 'vendas', de: ini, ate: fim, metricas: ['liquido'] })
    const porSetor = await rel({ fonte: 'vendas', de: ini, ate: fim, grupos: ['setor_comercial'], metricas: ['liquido'] })
    assert.equal(porSetor.linhas.reduce((a: bigint, l: any) => a + unidades(l.liquido, 2), 0n), unidades(total.totais.liquido, 2), 'setores somam o total')
    assert.ok(porSetor.linhas.some((l: any) => l.setor_comercial === 'Rações / Alimentação'))
    const filtrado = await rel({ fonte: 'vendas', de: ini, ate: fim, grupos: ['item'], metricas: ['liquido'], filtros: { setor_comercial: 'Petiscos' } })
    assert.ok(filtrado.linhas.every((l: any) => vendidos.includes(Number(l.variacao))))
    for (const fonte of ['compras', 'devolucoes', 'estoque', 'validades']) await rel({ fonte, de: day(-400), ate: day(400), grupos: ['setor_comercial'], metricas: ['qtd'] })
    const pv = (await sb.query<{ r: any }>(`select perda_volume('{}'::jsonb) as r`)).rows[0].r
    assert.ok(Array.isArray(pv.setores) && Array.isArray(pv.serie) && Array.isArray(pv.produtos))
    for (const x of pv.setores) {
      assert.ok(Math.abs(Number(x.impacto) - (Number(x.ganho) - Number(x.perda))) < 0.02, `impacto = ganho - perda (${x.setor})`)
      assert.ok(Math.abs(Number(x.efeito_preco) - (Number(x.variacao) - Number(x.impacto))) < 0.02, `efeito = variação - impacto (${x.setor})`)
      assert.ok(Number(x.perda) >= 0 && Number(x.ganho) >= 0)
    }
    const conf = (await sb.query<{ r: any }>('select conferencia_erp() as r')).rows[0].r
    assert.equal(conf.length, 11)
    assert.ok('faturamento' in conf[0].sistema && 'faturamento' in conf[0].erp)
    assert.equal(Number(conf[0].erp.faturamento), 528272.6)
  } finally {
    await sb.exec(`delete from cad_setor_comercial where origem = 'teste'`)
  }
})

await test('prevenção de perdas: troca na bipagem pareia sobra barata com falta cara; demais sinais respondem', async () => {
  await sb.exec(`insert into erp_mercadoria_variacao (_idmercadoriavariacao, idmercadoria, idmarca) values (99901, 99901, 777), (99902, 99902, 777) on conflict do nothing`)
  await sb.exec(`insert into erp_mercadoria_tabela_preco (_idempresa, _idmercadoriavariacao, _idtabela, valpreco) values (1, 99901, 1, 2), (1, 99902, 1, 10) on conflict do nothing`)
  await sb.exec(`insert into cnt_contagem (idmercadoriavariacao, qtd_contada, qtd_sistema, contado_por) values (99901, 18, 10, 'teste'), (99902, 2, 10, 'teste')`)
  try {
    const trocas = (await sb.query<{ r: any }>(`select pp_trocas('{}'::jsonb) as r`)).rows[0].r
    const par = trocas.find((t: any) => Number(t.id_barato) === 99901 && Number(t.id_caro) === 99902)
    assert.ok(par, 'par sobra barata x falta cara')
    assert.equal(Number(par.qtd_par), 8)
    assert.equal(Number(par.valor), 64)
    assert.equal(par.mesma_marca, true)
    const p = JSON.stringify({ de: day(-400), ate: day(0) })
    for (const f of ['pp_sem_saldo', 'pp_preco_abaixo', 'pp_saidas']) {
      const r = (await sb.query<{ r: any }>(`select ${f}($1::jsonb) as r`, [p])).rows[0].r
      assert.ok(r.total && Array.isArray(r.linhas ?? r.produtos), f)
    }
    const v = (await sb.query<{ r: any }>(`select pp_vendedoras($1::jsonb) as r`, [p])).rows[0].r
    assert.ok(Array.isArray(v) && v.length > 0 && 'desconto_pct' in v[0])
  } finally {
    await sb.exec(`delete from cnt_contagem where contado_por = 'teste'`)
    await sb.exec(`delete from erp_mercadoria_tabela_preco where _idmercadoriavariacao in (99901, 99902)`)
    await sb.exec(`delete from erp_mercadoria_variacao where _idmercadoriavariacao in (99901, 99902)`)
  }
})

await test('alinhamento: venda que chegou depois da leitura do saldo já baixa o estoque; preço e cancelamento também', async () => {
  await sb.exec(`insert into erp_mercadoria_estoque (_idempresa, _idlocalestoque, _idmercadoriavariacao, qtdsaldo, datahora) values (1, 1, 778, 10, now() - interval '2 hours')`)
  await sb.exec(`insert into erp_documento (_iddocumento, idempresa, datahora, tipomovimento, tipomovimentofinanceiro, status, modelo, sync_seen_at) values (9778, 1, now() - interval '1 hour', 'S', 'R', 'E', 'PV', now() - interval '50 minutes')`)
  await sb.exec(`insert into erp_mercadoria_estoque_historico (_idhistorico, _iddocumento, _idlocalestoque, idmercadoriavariacao, datahora, qtdsaldoatual, qtdnovosaldo) values (99778, 9778, 1, 778, now() - interval '1 hour', 10, 7)`)
  await sb.exec(`insert into erp_mercadoria_tabela_preco (_idempresa, _idmercadoriavariacao, _idtabela, valpreco, dtalteracao) values (1, 778, 1, 20, now() - interval '1 day')`)
  await sb.exec(`insert into erp_mercadoria_tabela_preco_historico (_idhistorico, _idempresa, _idmercadoriavariacao, _idtabela, datahora, valprecotual, valpreconovo) values (99778, 1, 778, 1, now() - interval '30 minutes', 20, 22.5)`)
  await sb.exec(`insert into erp_documento_cancelamento_historico (_iddocumento, datahora, motivo) values (9778, now() - interval '10 minutes', 'TESTE')`)
  try {
    const r = (await sb.query<{ r: Record<string, number> }>('select alinhar_espelho() as r')).rows[0].r
    assert.ok(r.estoque >= 1 && r.precos >= 1 && r.cancelamentos >= 1, JSON.stringify(r))
    assert.equal(Number((await one<{ q: string }>(`select qtdsaldo::text as q from erp_mercadoria_estoque where _idmercadoriavariacao = 778`)).q), 7)
    assert.equal(Number((await one<{ q: string }>(`select valpreco::text as q from erp_mercadoria_tabela_preco where _idmercadoriavariacao = 778`)).q), 22.5)
    assert.equal((await one<{ s: string }>(`select status as s from erp_documento where _iddocumento = 9778`)).s, 'C')
    // Saldo lido depois do movimento não é sobrescrito por movimento mais antigo.
    await sb.exec(`update erp_mercadoria_estoque set qtdsaldo = 5, datahora = now() where _idmercadoriavariacao = 778`)
    await sb.query('select alinhar_espelho()')
    assert.equal(Number((await one<{ q: string }>(`select qtdsaldo::text as q from erp_mercadoria_estoque where _idmercadoriavariacao = 778`)).q), 5)
  } finally {
    await sb.exec(`delete from erp_documento_cancelamento_historico where _iddocumento = 9778`)
    await sb.exec(`delete from erp_mercadoria_tabela_preco_historico where _idhistorico = 99778`)
    await sb.exec(`delete from erp_mercadoria_tabela_preco where _idmercadoriavariacao = 778`)
    await sb.exec(`delete from erp_mercadoria_estoque_historico where _idhistorico = 99778`)
    await sb.exec(`delete from erp_documento where _iddocumento = 9778`)
    await sb.exec(`delete from erp_mercadoria_estoque where _idmercadoriavariacao = 778`)
  }
})

await test('log do item: cada mudança de saldo com operação, documento, quem lançou e saldo antes/depois', async () => {
  const r = (await sb.query<{ r: { linhas: any[]; total: number } }>(`select log_movimentos('{"variacao": 999, "limite": 5}') as r`)).rows[0].r
  assert.ok(r.total > 0 && r.linhas.length === 5)
  const l = r.linhas[0]
  assert.equal(l.tipo, 'venda'); assert.equal(Number(l.quantidade), Number(l.depois) - Number(l.antes))
  assert.ok(r.linhas.every((x: any, i: number, a: any[]) => i === 0 || a[i - 1].datahora >= x.datahora), 'mais recente primeiro')
  const vendas = (await sb.query<{ r: { total: number } }>(`select log_movimentos('{"tipo": "entrada"}') as r`)).rows[0].r
  assert.ok(vendas.total >= 0)
  await sb.query(`select log_usuarios()`)
})

// ---------- Mudanças no ERP ----------
await erp.exec(`update documento set status = 'C' where _iddocumento = 11`)
await erp.exec(`delete from mercadoria_estoque_lote where _lote = 'L2'`)
await erp.exec(`update mercadoria_estoque set qtdsaldo = 9 where _idmercadoriavariacao = 120`)
await doc({ id: 14, ...venda, dia: 0, itens: [[1, 120, 1, 9, 5]] })
const t1 = new Date(t0.getTime() + 25 * 3600 * 1000)

await test('nova rodada pega cancelamento (releitura), item novo (append), saldo novo e lote removido', async () => {
  const r = await settle(t1, 'segunda rodada')
  assert.ok(r.requests < first.requests, 'segunda rodada deveria ser incremental')
  assert.equal((await one<{ status: string }>('select status from erp_documento where _iddocumento = 11')).status, 'C')
  assert.equal(await count(sb, 'select count(*) as n from erp_documento where _iddocumento = 14'), 1)
  assert.equal(Number((await one<{ q: string }>('select qtdsaldo as q from erp_mercadoria_estoque where _idmercadoriavariacao = 120')).q), 9)
  assert.ok((await one<{ sync_deleted_at: Date | null }>(`select sync_deleted_at from erp_mercadoria_estoque_lote where _lote = 'L2'`)).sync_deleted_at, 'L2 deveria estar marcado como removido')
  assert.equal(await count(sb, 'select count(*) as n from vw_venda_item where iddocumento = 11'), 0)
  const p = await one<{ situacao: string }>('select situacao from vw_produto_desempenho where idmercadoriavariacao = 120')
  assert.equal(p.situacao, 'excesso_estoque')
})
await test('erro de dados num job não para os outros e fica registrado', async () => {
  await erp.exec(`insert into mercadoria_marca (_idmarca, descricao) values (2, 'NOVA')`)
  await erp.exec(`alter table mercadoria_grupo rename column descricao to descricao_x`)
  const clock = new Date(t1.getTime() + 25 * 3600 * 1000)
  const r = await runSync({ erp: new FakeErp(25, 25), store }, { ...opts, trigger: 'manual', now: () => clock })
  assert.equal(r.status, 'partial')
  const g = (await store.getStates()).find(s => s.dataset === 'mercadoria_grupo')!
  assert.equal(g.status, 'error'); assert.match(g.last_error!, /descricao/)
  assert.equal(await count(sb, 'select count(*) as n from erp_mercadoria_marca where _idmarca = 2'), 1)
})

await test('data impossível em campo secundário não para a leitura: fica em branco ou o lote é pulado, e vira aviso', async () => {
  await erp.exec(`alter table mercadoria_grupo rename column descricao_x to descricao`)
  // Lote com validade no ano 0206 (a validade é chave do lote) e um lote válido depois dele na ordem da chave.
  await erp.exec(`insert into mercadoria_estoque_lote (_idempresa, _idlocalestoque, _idmercadoriavariacao, _lote, _dtvalidade, _dtentrada, qtdsaldo, datahora) values
    (1, 1, 110, 'LX9', '0206-01-30', '${day(-15)}', 7, '${at(0)}'), (1, 1, 110, 'LX8', '0001-01-01', '${day(-15)}', 2, '${at(0)}'), (1, 1, 120, 'LZ', '${day(90)}', '${day(-15)}', 3, '${at(0)}')`)
  // Item de nota com validade digitada no ano 0026 (campo secundário).
  await doc({ id: 2000, ...compra, dia: 0, itens: [[1, 120, 5, 25, 5]] })
  await erp.exec(`update documento_mercadoria set dtvalidade = '0026-12-01', lote = 'W1' where _iddocumento = 2000`)
  const clock = new Date(t1.getTime() + 50 * 3600 * 1000)
  for (let i = 0; i < 6; i++) {
    const r = await runSync({ erp: new FakeErp(25, 25), store }, { ...opts, trigger: 'manual', only: ['mercadoria_estoque_lote', 'documento', 'documento_mercadoria'], now: () => new Date(clock.getTime() + i * 60_000) })
    assert.notEqual(r.status, 'error')
  }
  const states = await store.getStates()
  for (const ds of ['mercadoria_estoque_lote', 'documento_mercadoria']) assert.notEqual(states.find(x => x.dataset === ds)!.status, 'error', `${ds} não deveria parar`)
  assert.equal(await count(sb, `select count(*) as n from erp_mercadoria_estoque_lote where _lote = 'LZ' and sync_deleted_at is null`), 1, 'lote depois do inválido deveria entrar')
  assert.equal(await count(sb, `select count(*) as n from erp_mercadoria_estoque_lote where _lote = 'LX9'`), 0)
  const item = await one<{ dtvalidade: Date | null; lote: string }>('select dtvalidade, lote from erp_documento_mercadoria where _iddocumento = 2000')
  assert.equal(item.dtvalidade, null); assert.equal(item.lote, 'W1')
  const av = (await sb.query<{ tabela: string; coluna: string; acao: string; valor: string; registro: Record<string, unknown> }>('select tabela, coluna, acao, valor, registro from sync_avisos where resolvido_em is null order by tabela')).rows
  const lote = av.find(a => a.tabela === 'mercadoria_estoque_lote' && a.registro._lote === 'LX9')!, nota = av.find(a => a.tabela === 'documento_mercadoria')!
  assert.equal(lote.acao, 'ignorado'); assert.equal(Number(lote.registro._idmercadoriavariacao), 110); assert.equal(lote.registro._lote, 'LX9')
  const vazio = av.find(a => a.tabela === 'mercadoria_estoque_lote' && a.registro._lote === 'LX8')
  assert.ok(vazio, 'lote com data zero deveria virar aviso'); assert.equal(vazio!.acao, 'ignorado')
  assert.equal(await count(sb, `select count(*) as n from erp_mercadoria_estoque_lote where _lote = 'LX8'`), 0)
  const dv = await diagnosticar({ ...vazio!, motivo: 'vazio' }, '', { select: async () => [] } as never, 'ignorado')
  assert.match(dv.problema, /vazio/)
  assert.equal(nota.acao, 'em_branco'); assert.equal(nota.coluna, 'dtvalidade'); assert.equal(Number(nota.registro._iddocumento), 2000)
  // O diagnóstico do aviso diz que a leitura não parou e onde corrigir.
  const fakeDb = { select: async (t: string, q: string) => (await sb.query(t === 'vw_produto_desempenho' ? `select descricao, codigobarras, secao, setor, estoque_atual from vw_produto_desempenho where idmercadoriavariacao = ${q.match(/eq\.(\d+)/)![1]}` : 'select 1 where false')).rows }
  const dg = await diagnosticar({ ...lote, valor: lote.valor, motivo: 'não é data' }, '', fakeDb as never, lote.acao as 'ignorado')
  assert.equal(dg.valor_recebido, '30/01/0206'); assert.match(dg.problema, /ano 0206/); assert.match(dg.impacto, /não foi copiado/)
  assert.ok(dg.passos.some(p => p.includes('LX9')))
})

await test('data impossível em campo essencial (data do documento) ainda para a leitura, com diagnóstico', async () => {
  await erp.exec(`insert into documento (_iddocumento, idempresa, idpessoa, datahora, numero, modelo, tipomovimento, tipomovimentofinanceiro, status) values (2001, 1, 600, '0026-05-01 10:00', '2001', '65', 'S', 'R', 'E')`)
  const clock = new Date(t1.getTime() + 60 * 3600 * 1000)
  await runSync({ erp: new FakeErp(25, 25), store }, { ...opts, trigger: 'manual', only: ['documento'], now: () => clock })
  const st = (await store.getStates()).find(x => x.dataset === 'documento')!
  assert.equal(st.status, 'error')
  const { mensagem, info } = lerErro(st.last_error)
  assert.match(mensagem, /datahora/); assert.equal(Number(info!.registro._iddocumento), 2001)
  const dg = await diagnosticar(info!, mensagem, { select: async () => [] } as never)
  assert.match(dg.impacto, /parada/); assert.ok(dg.passos.some(p => p.includes('2001')))
  await erp.exec(`delete from documento where _iddocumento = 2001`)
})

await test('prateleiras: reposição, venda pela principal e depois pelas outras, venda sem saldo, sem baixa dupla, contagem', async () => {
  await sb.exec(`update map_controle set valor = now() - interval '1 day' where nome = 'vendas_desde'`)
  await sb.exec(`insert into map_prateleira (id, codigo, gondola, letra, lado, nivel, tipo) values (90001, 'T1-F1', 'T1', 'T', 'frente', 1, 'nivel'), (90002, 'Q1-U', 'Q1', 'Q', 'unico', null, 'unico')`)
  await sb.exec(`insert into map_produto_prateleira (prateleira_id, idmercadoriavariacao, principal, ordem) values (90001, 990001, true, 1), (90002, 990001, false, 2)`)
  const mover = (p: object) => sb.query(`select map_mover($1::jsonb) as r`, [JSON.stringify(p)])
  const saldo = async (id: number) => Number((await one<{ s: string }>(`select saldo::text as s from map_produto_prateleira where prateleira_id = ${id} and idmercadoriavariacao = 990001`)).s)
  const venda = (doc: number, qtd: number) => sb.exec(`insert into cache_venda_item (iddocumento, idsequencia, idempresa, datahora, data, idmercadoriavariacao, qtd, valtotalbruto, valdesconto, valtotalliquido) values (${doc}, 1, 1, now(), current_date, 990001, ${qtd}, 10, 0, 10)`)
  try {
    await mover({ prateleira_id: 90001, idmercadoriavariacao: 990001, tipo: 'reposicao', qtd: 3, quem: 'teste' })
    await mover({ prateleira_id: 90002, idmercadoriavariacao: 990001, tipo: 'reposicao', qtd: 5, quem: 'teste' })
    await venda(990101, 4)
    assert.equal(Number((await one<{ n: number }>('select map_processar_vendas() as n')).n), 1)
    assert.equal(await saldo(90001), 0); assert.equal(await saldo(90002), 4)
    await venda(990102, 10)
    await sb.query('select map_processar_vendas()')
    assert.equal(await saldo(90002), 0)
    const sem = await one<{ q: string }>(`select sum(qtd)::text as q from map_movimento where tipo = 'venda_sem_saldo' and idmercadoriavariacao = 990001`)
    assert.equal(Number(sem.q), -6)
    assert.equal(Number((await one<{ n: number }>('select map_processar_vendas() as n')).n), 0) // não baixa de novo
    await mover({ prateleira_id: 90001, idmercadoriavariacao: 990001, tipo: 'contagem', qtd: 2, quem: 'teste' })
    assert.equal(await saldo(90001), 2)
    const tot = await one<{ v: string; r: string }>(`select sum(qtd) filter (where tipo = 'venda')::text as v, sum(qtd) filter (where tipo = 'reposicao')::text as r from map_movimento where idmercadoriavariacao = 990001`)
    assert.equal(Number(tot.v), -8); assert.equal(Number(tot.r), 8)
    await assert.rejects(mover({ prateleira_id: 90001, idmercadoriavariacao: 123, tipo: 'reposicao', qtd: 1 }))
  } finally {
    await sb.exec(`delete from cache_venda_item where iddocumento in (990101, 990102)`)
    await sb.exec(`delete from map_venda_processada where iddocumento in (990101, 990102)`)
    await sb.exec(`delete from map_movimento where idmercadoriavariacao = 990001`)
    await sb.exec(`delete from map_prateleira where id in (90001, 90002)`)
  }
})

await test('móveis do mapa: criar, trocar para ganchos e misto, tirar módulo e desmontar devolvem o saldo ao depósito; parede e checkout', async () => {
  const acao = async (p: object) => (await sb.query<{ r: { prateleiras_ativas: number; retirado: number } }>(`select map_movel_acao($1::jsonb) as r`, [JSON.stringify(p)])).rows[0].r
  const prat = async (cod: string) => one<{ tipo: string; ativo: boolean; id: number }>(`select tipo, ativo, id from map_prateleira where codigo = '${cod}'`)
  const mods = (l: { a: string; b: string }[]) => ({ comprimento: 3300, altura: 1650, alturaTampo: 1380, profundidade: 880, prateleiras: 3, pontaInicio: true, pontaFim: false, modulos: l })
  const base = { codigo: 'Z', tipo: 'gondola', x: 1, z: 2, rotacao: 90, quem: 'teste' }
  try {
    // Criar: 3 módulos x módulo 1: 3+3+topo; módulos 2 e 3: 4+3+topo; + ponta do início
    let r = await acao({ ...base, acao: 'montar', config: mods([{ a: 'prateleiras', b: 'prateleiras' }, { a: 'ganchos', b: 'prateleiras' }, { a: 'misto', b: 'prateleiras' }]) })
    assert.equal(r.prateleiras_ativas, 7 + 8 + 8 + 1)
    assert.deepEqual([(await prat('Z1-F3')).tipo, (await prat('Z1-F4')).ativo], ['nivel', false])
    assert.deepEqual([(await prat('Z2-F1')).tipo, (await prat('Z2-F4')).tipo, (await prat('Z2-F4')).ativo], ['gancheira', 'gancheira', true])
    assert.deepEqual([(await prat('Z3-F2')).tipo, (await prat('Z3-F3')).tipo], ['nivel', 'gancheira'])
    assert.equal((await prat('Z1-LE')).ativo, true); assert.equal((await prat('Z3-LD')).ativo, false)
    // Produto com saldo no módulo 3; tirar o módulo 3 devolve o saldo ao depósito (retirada)
    const p3 = (await prat('Z3-C1')).id
    await sb.exec(`insert into map_produto_prateleira (prateleira_id, idmercadoriavariacao, principal, saldo) values (${p3}, 990002, true, 7)`)
    r = await acao({ ...base, acao: 'montar', config: mods([{ a: 'prateleiras', b: 'prateleiras' }, { a: 'ganchos', b: 'prateleiras' }]) })
    assert.equal(Number(r.retirado), 7); assert.equal((await prat('Z3-C1')).ativo, false)
    const mov = await one<{ q: string; tipo: string }>(`select qtd::text as q, tipo from map_movimento where idmercadoriavariacao = 990002`)
    assert.deepEqual([Number(mov.q), mov.tipo], [-7, 'retirada'])
    // Desmontar: tudo inativo; montar de novo reativa os mesmos códigos (produto continua ligado)
    r = await acao({ ...base, acao: 'desmontar', config: mods([{ a: 'prateleiras', b: 'prateleiras' }]) })
    assert.equal(r.prateleiras_ativas, 0)
    assert.equal((await one<{ ativa: boolean }>(`select ativa from map_movel where codigo = 'Z'`)).ativa, false)
    r = await acao({ ...base, acao: 'montar', config: mods([{ a: 'prateleiras', b: 'prateleiras' }, { a: 'prateleiras', b: 'prateleiras' }, { a: 'prateleiras', b: 'prateleiras' }]) })
    assert.equal((await prat('Z3-C1')).ativo, true)
    assert.equal(Number((await one<{ n: string }>(`select count(*)::text as n from map_produto_prateleira where prateleira_id = ${p3}`)).n), 1)
    const hist = await sb.query<{ acao: string }>(`select acao from map_movel_historico where codigo = 'Z' order by id`)
    assert.deepEqual(hist.rows.map(h => h.acao), ['criar', 'montar', 'desmontar', 'montar'])
    await assert.rejects(acao({ ...base, acao: 'montar', config: mods([]) }))
    // Parede: só frente e topo; checkout: posição única; letra de gôndola não serve para posição única
    r = await acao({ codigo: 'Y', tipo: 'parede', x: 0, z: 0, rotacao: 0, quem: 'teste', acao: 'montar', config: mods([{ a: 'prateleiras', b: 'ganchos' }, { a: 'ganchos', b: 'ganchos' }]) })
    assert.equal(r.prateleiras_ativas, 4 + 5)
    assert.equal(Number((await one<{ n: string }>(`select count(*)::text as n from map_prateleira where letra = 'Y' and lado = 'costas'`)).n), 0)
    r = await acao({ codigo: 'X3', tipo: 'checkout', x: 0, z: 0, rotacao: 0, quem: 'teste', acao: 'montar', config: { comprimento: 1200, profundidade: 600, altura: 1000 } })
    assert.equal(r.prateleiras_ativas, 1); assert.equal((await prat('X3-U')).tipo, 'unico')
    await assert.rejects(acao({ codigo: 'Z4', tipo: 'balcao', x: 0, z: 0, rotacao: 0, quem: 'teste', acao: 'montar', config: { comprimento: 1200, profundidade: 600, altura: 1000 } }), /em uso/)
    await assert.rejects(acao({ codigo: 'X', tipo: 'gondola', x: 0, z: 0, rotacao: 0, quem: 'teste', acao: 'montar', config: mods([{ a: 'prateleiras', b: 'prateleiras' }]) }), /em uso/)
  } finally {
    await sb.exec(`delete from map_movimento where idmercadoriavariacao = 990002`)
    await sb.exec(`delete from map_prateleira where letra in ('Z', 'Y', 'X')`)
    await sb.exec(`delete from map_movel_historico where codigo in ('Z', 'Y', 'X3'); delete from map_movel where codigo in ('Z', 'Y', 'X3')`)
  }
})

await test('Simples Nacional: faixa e alíquota efetiva do Anexo I', () => {
  assert.deepEqual(aliquotaEfetiva(150_000), { faixa: 1, nominal: 4, deduzir: 0, efetiva: 4 })
  assert.equal(aliquotaEfetiva(200_000).efetiva, 4.33)
  assert.equal(aliquotaEfetiva(1_000_000).efetiva, 8.45)
  assert.equal(aliquotaEfetiva(1_000_000).faixa, 4)
  assert.equal(aliquotaEfetiva(3_600_000).faixa, 5)
  assert.equal(aliquotaEfetiva(4_800_000).efetiva, 11.125)
  assert.equal(aliquotaEfetiva(5_000_000).faixa, null)
})

await test('conferência física: esperada pela linha do tempo, recontagem, finalização, correção registrada, ERP intocado', async () => {
  // Produto fictício: entrou 100 (nota fictícia), vendeu 30 depois. Esperada no instante da contagem = 70.
  await sb.exec(`insert into erp_mercadoria (_idmercadoria, descricao, idgrupo) values (88801, 'RACAO TESTE 1KG', 1) on conflict do nothing`)
  await sb.exec(`insert into erp_mercadoria_variacao (_idmercadoriavariacao, idmercadoria, descricao, codigobarras) values (88801, 88801, '', '7890000088801') on conflict do nothing`)
  await sb.exec(`insert into erp_mercadoria_estoque (_idempresa, _idlocalestoque, _idmercadoriavariacao, qtdsaldo) values (1, 1, 88801, 70) on conflict do nothing`)
  await sb.exec(`insert into erp_mercadoria_custo (_idempresa, _idmercadoriavariacao, valcusto, valcustomedio) values (1, 88801, 10, 12) on conflict do nothing`)
  await sb.exec(`insert into erp_documento (_iddocumento, idempresa, idpessoa, datahora, numero, tipomovimento, tipomovimentofinanceiro, status, modelo) values
    (88801, 1, 88801, now() - interval '3 days', '123', 'E', 'P', 'E', '55'), (88802, 1, null, now() - interval '2 days', '1', 'S', 'R', 'E', '65')`)
  await sb.exec(`insert into erp_documento_mercadoria (_iddocumento, _idsequencia, idmercadoriavariacao, qtd, qtdestoque, valtotalliquido) values (88801, 1, 88801, 100, 100, 1000), (88802, 1, 88801, 30, 30, 600)`)
  await sb.exec(`insert into erp_mercadoria_estoque_historico (_idhistorico, _iddocumento, _idlocalestoque, idmercadoriavariacao, datahora, qtdsaldoatual, qtdnovosaldo) values
    (888011, 88801, 1, 88801, now() - interval '3 days', 0, 100), (888012, 88802, 1, 88801, now() - interval '2 days', 100, 70)`)
  await sb.exec(`insert into sync_state (dataset, kind, last_synced_at) values ('mercadoria_estoque_historico', 'append', now() + interval '1 hour')
    on conflict (dataset) do update set last_synced_at = excluded.last_synced_at`)
  const erpAntes = await one<{ n: string }>(`select md5(string_agg(t::text, '|' order by t::text)) as n from (select * from erp_mercadoria_estoque union all select * from erp_mercadoria_estoque) t`)
  try {
    await assert.rejects(sb.query(`select cf_criar('{"titulo":"x"}'::jsonb, 'teste')`), /Escolha uma nota/)
    const c = (await one<{ r: { id: number; itens: number } }>(`select cf_criar('{"titulo":"Nota 123","nota":"88801"}'::jsonb, 'teste') as r`)).r
    assert.equal(c.itens, 1)
    const it = await one<{ id: string; nota: string; qtd_recebida: string; codigobarras: string; descricao: string }>(`select id::text, nota, qtd_recebida::text, codigobarras, descricao from cf_item where conferencia_id = ${c.id}`)
    assert.equal(it.descricao, 'RACAO TESTE 1KG', 'nome vem da mercadoria quando a variação está em branco')
    assert.equal(it.nota, '123'); assert.equal(Number(it.qtd_recebida), 100); assert.equal(it.codigobarras, '7890000088801')
    await assert.rejects(sb.query(`select cf_contar(${it.id}, -1, 'teste')`), /negativa/)
    await assert.rejects(sb.query(`select cf_finalizar(${c.id}, 'teste')`), /pendentes/)
    await sb.query(`select cf_contar(${it.id}, 65, 'teste')`)
    let v = await one<{ qtd_esperada: string; situacao: string; diferenca: string; valor_diferenca: string; status: string }>(`select qtd_esperada::text, situacao, diferenca::text, valor_diferenca::text, status from cf_item_v where id = ${it.id}`)
    assert.equal(Number(v.qtd_esperada), 70); assert.equal(v.situacao, 'falta'); assert.equal(Number(v.diferenca), -5); assert.equal(Number(v.valor_diferenca), -60); assert.equal(v.status, 'em_andamento')
    // Recontagem com a conferência aberta: guarda o valor anterior.
    await sb.query(`select cf_contar(${it.id}, 70, 'teste')`)
    v = await one(`select qtd_esperada::text, situacao, diferenca::text, valor_diferenca::text, status from cf_item_v where id = ${it.id}`)
    assert.equal(v.situacao, 'conforme')
    assert.equal(Number((await one<{ n: string }>(`select count(*)::text n from cf_alteracao where item_id = ${it.id} and anterior = '65' and novo = '70'`)).n), 1)
    // Venda depois da contagem não muda a esperada (mesmo instante de referência).
    await sb.exec(`insert into erp_mercadoria_estoque_historico (_idhistorico, _iddocumento, _idlocalestoque, idmercadoriavariacao, datahora, qtdsaldoatual, qtdnovosaldo) values (888013, 88802, 1, 88801, now() + interval '10 minutes', 70, 68)`)
    await sb.query(`select cf_recalcular(${c.id})`)
    assert.equal(Number((await one<{ q: string }>(`select qtd_esperada::text q from cf_item where id = ${it.id}`)).q), 70)
    const f = (await one<{ r: { divergencias: number } }>(`select cf_finalizar(${c.id}, 'teste') as r`)).r
    assert.equal(f.divergencias, 0)
    assert.equal((await one<{ s: string }>(`select status s from cf_conferencia where id = ${c.id}`)).s, 'finalizada')
    assert.equal(Number((await one<{ n: string }>(`select count(*)::text n from cnt_contagem where observacao like 'Conferência física nº ${c.id}:%' and qtd_sistema = 70`)).n), 1)
    // Correção depois de finalizada: exige motivo, registra e marca divergência; a esperada fica congelada.
    await assert.rejects(sb.query(`select cf_contar(${it.id}, 69, 'teste')`), /motivo/)
    await sb.query(`select cf_contar(${it.id}, 69, 'teste', 'recontagem do gerente')`)
    v = await one(`select qtd_esperada::text, situacao, diferenca::text, valor_diferenca::text, status from cf_item_v where id = ${it.id}`)
    assert.equal(Number(v.qtd_esperada), 70); assert.equal(v.status, 'finalizada_divergencias')
    assert.equal(Number((await one<{ n: string }>(`select count(*)::text n from cf_alteracao where item_id = ${it.id} and motivo = 'recontagem do gerente'`)).n), 1)
    await assert.rejects(sb.query(`select cf_finalizar(${c.id}, 'teste')`), /já foi finalizada/)
    // Contagem feita depois da última leitura do estoque do ERP não pode ser finalizada.
    await sb.exec(`update sync_state set last_synced_at = now() - interval '1 hour' where dataset = 'mercadoria_estoque_historico'`)
    const c2 = (await one<{ r: { id: number } }>(`select cf_criar('{"titulo":"Avulso","ids":[88801]}'::jsonb, 'teste') as r`)).r
    const it2 = await one<{ id: string }>(`select id::text from cf_item where conferencia_id = ${c2.id}`)
    await sb.query(`select cf_contar(${it2.id}, 68, 'teste')`)
    assert.equal((await one<{ p: boolean }>(`select saldo_provisorio p from cf_item where id = ${it2.id}`)).p, true)
    await assert.rejects(sb.query(`select cf_finalizar(${c2.id}, 'teste')`), /sincronização/)
    // Nada do ERP foi alterado.
    const erpDepois = await one<{ n: string }>(`select md5(string_agg(t::text, '|' order by t::text)) as n from (select * from erp_mercadoria_estoque union all select * from erp_mercadoria_estoque) t`)
    assert.equal(erpDepois.n, erpAntes.n)
    // As funções do módulo não gravam em tabelas do ERP.
    const sql = readFileSync(new URL('supabase/migrations/20261230000000_conferencia_fisica.sql', root), 'utf8')
    assert.ok(!/(insert\s+into|update|delete\s+from)\s+public\.erp_/i.test(sql), 'a migração da conferência física grava no espelho do ERP')
    const ts = readFileSync(new URL('src/conferenciaFisica.ts', root), 'utf8')
    assert.ok(!/ErpClient|erp\/client|\.insert\(\s*'erp_|\.patch\(\s*'erp_|\.upsert\(\s*'erp_|deleteWhere\(\s*'erp_/.test(ts), 'o módulo usa a API do ERP ou grava no espelho')
  } finally {
    await sb.exec(`delete from cnt_contagem where contado_por = 'teste'`)
    await sb.exec(`delete from cf_conferencia where criado_por = 'teste'`)
    await sb.exec(`delete from erp_mercadoria_estoque_historico where _idhistorico in (888011, 888012, 888013)`)
    await sb.exec(`delete from erp_documento_mercadoria where _iddocumento in (88801, 88802)`)
    await sb.exec(`delete from erp_documento where _iddocumento in (88801, 88802)`)
    await sb.exec(`delete from erp_mercadoria_custo where _idmercadoriavariacao = 88801`)
    await sb.exec(`delete from erp_mercadoria_estoque where _idmercadoriavariacao = 88801`)
    await sb.exec(`delete from erp_mercadoria_variacao where _idmercadoriavariacao = 88801`)
    await sb.exec(`delete from erp_mercadoria where _idmercadoria = 88801`)
  }
})

await test('controle de avaria: devolução, produtos, regras das tabelas e exclusão em cascata', async () => {
  const cfg = await one<{ n: string; m: string[] }>(`select count(*)::text as n, (select motivos from av_config) as m from av_config`)
  assert.equal(cfg.n, '1'); assert.ok(cfg.m.includes('Avaria'))
  const d = await one<{ id: number }>(`insert into av_devolucao (fornecedor, criado_por) values ('Distribuidora Exemplo', 'teste') returning id`)
  await sb.exec(`insert into av_item (devolucao_id, descricao, quantidade, motivo, custo_unitario, origem, origem_ref) values (${d.id}, 'RACAO EXEMPLO 15KG', 2, 'Avaria', 50, 'recebimento', '1:00000000000000|A1')`)
  await assert.rejects(sb.query(`insert into av_item (devolucao_id, descricao, quantidade, motivo) values (${d.id}, 'X', 0, 'Avaria')`), /check/)
  await assert.rejects(sb.query(`insert into av_item (devolucao_id, descricao, quantidade, motivo, origem_ref) values (${d.id}, 'X', 1, 'Avaria', '1:00000000000000|A1')`), /unique|duplicate/)
  await assert.rejects(sb.query(`update av_devolucao set status = 'perdida' where id = ${d.id}`), /check/)
  await assert.rejects(sb.query(`update av_devolucao set resolucao = 'credito', valor_resolvido = -1 where id = ${d.id}`), /check/)
  await sb.exec(`insert into av_historico (devolucao_id, acao, por) values (${d.id}, 'criada', 'teste')`)
  await sb.exec(`delete from av_devolucao where id = ${d.id}`)
  const resto = await one<{ i: string; h: string }>(`select (select count(*) from av_item where devolucao_id = ${d.id})::text as i, (select count(*) from av_historico where devolucao_id = ${d.id})::text as h`)
  assert.deepEqual(resto, { i: '0', h: '0' })
})

console.log(`\n${passed} testes passaram.`)
