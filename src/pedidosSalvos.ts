// Sugestivo de pedido salvo: cada pedido é de um único fornecedor e fica guardado no banco para a equipe abrir,
// alterar, marcar como enviado, cancelar ou excluir. Só um pedido em aberto por fornecedor.
// Ao salvar, quem abriu uma versão antiga é avisado (não sobrescreve o que outra pessoa salvou depois).
import type { Supabase } from './supabase/client'
import { SupabaseError } from './supabase/client'
import { DashError } from './dash'

export type ItemSalvo = { id: number; descricao: string; qtd: number; custo?: number; manual?: boolean }
type Linha = {
  id: number; idfornecedor: number; status: 'aberto' | 'enviado' | 'cancelado'; obs: string; itens?: ItemSalvo[]
  qtd_itens: number; unidades: number | string; total: number | string
  criado_por: string | null; criado_em: string; alterado_por: string | null; alterado_em: string
}
const STATUS = ['aberto', 'enviado', 'cancelado'] as const
const CAMPOS = 'id,idfornecedor,status,obs,qtd_itens,unidades,total,criado_por,criado_em,alterado_por,alterado_em'
const MAX_ITENS = 1000
const nomePessoa = (p?: { nome: string | null; sobrenome: string | null }) => p ? [p.nome, p.sobrenome].map(x => String(x ?? '').trim()).filter(Boolean).join(' ') || null : null
const texto = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const idValido = (v: unknown) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null }

/** Erro do banco por falta da tabela (SQL ainda não rodado) ou por já haver pedido aberto: vira mensagem para a tela. */
async function banco<T>(f: () => Promise<T>): Promise<T> {
  try { return await f() } catch (e) {
    if (e instanceof SupabaseError) {
      if (/pedido_sugestivo/.test(e.message) && /PGRST205|42P01|does not exist|Could not find/i.test(e.message)) throw new DashError('Os pedidos salvos ainda não estão ativos no banco: falta rodar o SQL da tabela pedido_sugestivo no Supabase.')
      if (/23505|pedido_sugestivo_um_aberto/.test(e.message)) throw new DashError('Já existe um pedido em aberto para esse fornecedor. Abra esse pedido na lista "Pedidos salvos" para continuar nele.')
    }
    throw e
  }
}

async function nomes(db: Supabase, ids: number[]) {
  const u = [...new Set(ids)].filter(x => x > 0)
  if (!u.length) return new Map<number, string>()
  const ps = await db.select<{ _idpessoa: number; nome: string | null; sobrenome: string | null }>('erp_pessoa', `_idpessoa=in.(${u.join(',')})&select=_idpessoa,nome,sobrenome`)
  return new Map(ps.map(p => [Number(p._idpessoa), nomePessoa(p) ?? `Fornecedor ${p._idpessoa}`]))
}
const saida = (l: Linha, nome: Map<number, string>) => ({ ...l, unidades: Number(l.unidades), total: Number(l.total), fornecedor: nome.get(Number(l.idfornecedor)) ?? `Fornecedor ${l.idfornecedor}` })

/** Lista dos pedidos salvos (sem os itens), do alterado mais recente para o mais antigo. ?status=aberto|enviado|cancelado */
export async function listarPedidos(db: Supabase, q: URLSearchParams) {
  const st = q.get('status')
  const filtro = st && (STATUS as readonly string[]).includes(st) ? `&status=eq.${st}` : ''
  const forn = idValido(q.get('fornecedor'))
  const rows = await banco(() => db.select<Linha>('pedido_sugestivo', `select=${CAMPOS}${filtro}${forn ? `&idfornecedor=eq.${forn}` : ''}&order=alterado_em.desc&limit=300`))
  const nome = await nomes(db, rows.map(r => Number(r.idfornecedor)))
  return { rows: rows.map(r => saida(r, nome)) }
}

/** Um pedido salvo, com os itens. */
export async function lerPedido(db: Supabase, q: URLSearchParams) {
  const id = idValido(q.get('id'))
  if (!id) throw new DashError('Pedido inválido.')
  const [r] = await banco(() => db.select<Linha>('pedido_sugestivo', `select=${CAMPOS},itens&id=eq.${id}`))
  if (!r) throw new DashError('Esse pedido não existe mais (foi excluído).')
  return saida(r, await nomes(db, [Number(r.idfornecedor)]))
}

/** Cria ou altera um pedido em aberto. Corpo: {id?, alterado_em?, idfornecedor, obs, itens: [{id, descricao, qtd, custo?, manual?}]} */
export async function salvarPedido(db: Supabase, b: Record<string, unknown>, quem: string | null) {
  const forn = idValido(b.idfornecedor)
  if (!forn) throw new DashError('Escolha o fornecedor do pedido.')
  const itensIn = Array.isArray(b.itens) ? b.itens as Record<string, unknown>[] : []
  if (itensIn.length > MAX_ITENS) throw new DashError(`No máximo ${MAX_ITENS} itens por pedido.`)
  const vistos = new Set<number>()
  const itens: ItemSalvo[] = []
  for (const [k, i] of itensIn.entries()) {
    const id = idValido(i.id)
    if (!id) throw new DashError(`Item ${k + 1}: código inválido.`)
    if (vistos.has(id)) continue
    vistos.add(id)
    const qtd = Number(i.qtd ?? 0)
    if (!(Number.isFinite(qtd) && qtd >= 0 && qtd < 1e7)) throw new DashError(`Item ${id}: quantidade inválida.`)
    const it: ItemSalvo = { id, descricao: texto(i.descricao, 160) || `Item ${id}`, qtd: Math.round(qtd * 1000) / 1000 }
    if (i.custo !== undefined && i.custo !== null && i.custo !== '') {
      const c = Number(i.custo)
      if (!(Number.isFinite(c) && c >= 0 && c < 1e8)) throw new DashError(`Item ${id}: custo inválido.`)
      it.custo = Math.round(c * 10000) / 10000
    }
    if (i.manual === true) it.manual = true
    itens.push(it)
  }
  const comQtd = itens.filter(i => i.qtd > 0)
  const valores = {
    idfornecedor: forn, obs: texto(b.obs, 2000), itens,
    qtd_itens: comQtd.length,
    unidades: Math.round(comQtd.reduce((a, i) => a + i.qtd, 0) * 1000) / 1000,
    total: Math.round(comQtd.reduce((a, i) => a + i.qtd * (i.custo ?? 0), 0) * 100) / 100,
    alterado_por: quem, alterado_em: new Date().toISOString(),
  }
  const id = b.id === null || b.id === undefined || b.id === '' ? null : idValido(b.id)
  if (b.id !== null && b.id !== undefined && b.id !== '' && !id) throw new DashError('Pedido inválido.')
  const nome = await nomes(db, [forn])
  if (!id) {
    const [r] = await banco(() => db.insert<Linha>('pedido_sugestivo', { ...valores, status: 'aberto', criado_por: quem }))
    return saida(r, nome)
  }
  const [atual] = await banco(() => db.select<Linha>('pedido_sugestivo', `select=${CAMPOS}&id=eq.${id}`))
  if (!atual) throw new DashError('Esse pedido foi excluído. Clique em Salvar de novo para guardar o que está na tela como um pedido novo.')
  if (atual.status !== 'aberto') throw new DashError(`Esse pedido está ${atual.status === 'enviado' ? 'marcado como enviado' : 'cancelado'}. Reabra o pedido para alterar.`)
  if (Number(atual.idfornecedor) !== forn) throw new DashError('O fornecedor de um pedido salvo não muda. Comece um pedido novo para o outro fornecedor.')
  const versao = typeof b.alterado_em === 'string' ? b.alterado_em : ''
  const [r] = await banco(() => db.update<Linha>('pedido_sugestivo', `id=eq.${id}&status=eq.aberto${versao ? `&alterado_em=eq.${encodeURIComponent(versao)}` : ''}`, valores))
  if (!r) throw new DashError(`Outra pessoa salvou esse pedido depois que você abriu${atual.alterado_por ? ` (${atual.alterado_por})` : ''}. Abra de novo na lista para ver a versão atual.`)
  return saida(r, nome)
}

/** Muda a situação: enviado, cancelado ou de volta para aberto. Corpo: {id, status} */
export async function situacaoPedido(db: Supabase, b: Record<string, unknown>, quem: string | null) {
  const id = idValido(b.id), st = String(b.status ?? '')
  if (!id) throw new DashError('Pedido inválido.')
  if (!(STATUS as readonly string[]).includes(st)) throw new DashError('Situação inválida.')
  const [r] = await banco(() => db.update<Linha>('pedido_sugestivo', `id=eq.${id}`, { status: st, alterado_por: quem, alterado_em: new Date().toISOString() }))
  if (!r) throw new DashError('Esse pedido não existe mais (foi excluído).')
  return saida(r, await nomes(db, [Number(r.idfornecedor)]))
}

/** Exclui de vez. Corpo: {id} */
export async function excluirPedido(db: Supabase, b: Record<string, unknown>) {
  const id = idValido(b.id)
  if (!id) throw new DashError('Pedido inválido.')
  await banco(() => db.deleteWhere('pedido_sugestivo', `id=eq.${id}`))
  return { ok: true }
}
