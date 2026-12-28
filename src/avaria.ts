// Controle de avaria (Estoque → Controle de avaria).
// Produtos avariados/vencidos que voltam ao fornecedor: registro, formulário de devolução, coleta e desfecho.
// A avaria anotada na Conferência de recebimento e a registrada aqui são UM registro só (av_item.origem_ref =
// "<conferência>:<item>"): o que se lança numa tela aparece na outra, sem digitar duas vezes.
// Só LÊ o espelho do ERP (erp_*, vw_compra_item); grava nas tabelas av_* e no campo "avariado" da contagem do
// recebimento (rec_contagem). Não grava nada no ERP.

import { SupabaseError, type Supabase } from './supabase/client'
import { detalheRecebimento, salvarContagemRecebimento } from './recebimento'
import { cfOpcoes } from './conferenciaFisica'

export class AvErro extends Error {}

export const AV_FALTA = 'O controle de avaria ainda não foi instalado no banco. Rode no SQL Editor do Supabase o arquivo 20270101000000_avaria.sql.'
const STATUS = ['aberta', 'aguardando_coleta', 'enviada', 'resolvida', 'cancelada'] as const
const RESOLUCOES = ['credito', 'troca', 'abatimento', 'reembolso', 'recusada', 'parcial'] as const
const ISO = /^\d{4}-\d{2}-\d{2}$/

function traduz(e: unknown): never {
  if (e instanceof SupabaseError) {
    if (/av_|PGRST20[0-5]|42P01|42703/.test(e.message) && /does not exist|Could not find|PGRST20[0-5]|42P01|42703/.test(e.message)) throw new AvErro(AV_FALTA)
    if (e.status === 400 || e.status === 409) throw new AvErro(e.message.replace(/^Supabase \d+: /, ''))
  }
  throw e
}
const db_ = <T>(p: Promise<T>) => p.catch(traduz)
const num = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v))
const idOk = (v: unknown) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null }
const txt = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : typeof v === 'number' ? String(v).slice(0, max) : '')
const r2 = (n: number) => Math.round(n * 100) / 100
const r3 = (n: number) => Math.round(n * 1000) / 1000
/** Quantidade como a contagem grava (aceita zero). */
const qtdOuZero = (v: unknown) => { if (v === undefined || v === null || v === '') return null; const n = Number(String(v).replace(',', '.')); return Number.isFinite(n) && n >= 0 ? r3(n) : null }
const qtdOuNull = (v: unknown) => { if (v === undefined || v === null || v === '') return null; const n = Number(String(v).replace(',', '.')); return Number.isFinite(n) && n > 0 ? r3(n) : null }
/** Número da NF sem zeros à esquerda (o XML e o ERP às vezes diferem). */
const nNota = (s: unknown) => { const t = String(s ?? '').trim(); return /^\d+$/.test(t) ? String(Number(t)) : t }
const hoje = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10)

type Dev = {
  id: number; idfornecedor: number | null; fornecedor: string; cnpj_fornecedor: string; status: typeof STATUS[number]; estoquista: string; motorista: string; coletado_em: string | null
  nf_devolucao: string; forma_credito: 'bonificacao' | 'boleto' | null; resolucao: string | null; valor_resolvido: number | null; resolvido_em: string | null; observacao: string; criado_por: string | null; criado_em: string; atualizado_em: string
}
type It = {
  id: number; devolucao_id: number; data: string; idmercadoriavariacao: number | null; descricao: string; codigobarras: string | null; codigo_fornecedor: string; iddocumento_entrada: number | null
  nota: string; data_entrada: string | null; quantidade: number; motivo: string; custo_unitario: number | null; lote: string; validade: string | null; observacao: string
  origem: string; origem_ref: string | null; registrado_por: string | null; registrado_em: string
}
const normItem = (r: Record<string, unknown>) => ({ ...r, id: Number(r.id), devolucao_id: Number(r.devolucao_id), quantidade: Number(r.quantidade), custo_unitario: num(r.custo_unitario), idmercadoriavariacao: num(r.idmercadoriavariacao), iddocumento_entrada: num(r.iddocumento_entrada), codigo_fornecedor: String(r.codigo_fornecedor ?? '') }) as It
const normDev = (r: Record<string, unknown>) => ({ ...r, id: Number(r.id), idfornecedor: num(r.idfornecedor), valor_resolvido: num(r.valor_resolvido), cnpj_fornecedor: String(r.cnpj_fornecedor ?? '') }) as Dev
const valorItem = (i: It) => (i.custo_unitario === null ? null : r2(i.quantidade * i.custo_unitario))
const podeEditar = (d: Dev) => d.status === 'aberta' || d.status === 'aguardando_coleta'
const editavel = (d: Dev) => { if (!podeEditar(d)) throw new AvErro(`A devolução #${d.id} já foi ${d.status === 'cancelada' ? 'cancelada' : 'enviada ao fornecedor'}: os produtos dela não podem mais ser alterados. Reabra a devolução no Controle de avaria se precisar corrigir.`) }

function resumo(itens: It[]) {
  return {
    itens: itens.length,
    unidades: r3(itens.reduce((a, i) => a + i.quantidade, 0)),
    valor: r2(itens.reduce((a, i) => a + (valorItem(i) ?? 0), 0)),
    sem_custo: itens.filter(i => i.custo_unitario === null).length,
    primeira: itens.reduce<string | null>((a, i) => (!a || i.data < a ? i.data : a), null),
  }
}

async function nomesPessoas(db: Supabase, ids: number[]) {
  if (!ids.length) return new Map<number, string>()
  const ps = await db.select<{ _idpessoa: number; nome: string | null; sobrenome: string | null }>('erp_pessoa', `select=_idpessoa,nome,sobrenome&_idpessoa=in.(${ids.join(',')})`)
  return new Map(ps.map(p => [Number(p._idpessoa), [p.nome, p.sobrenome].filter(Boolean).join(' ').trim() || `Fornecedor ${p._idpessoa}`]))
}
/** Fornecedor (já unificado) de um documento do ERP. */
async function fornecedorDoDoc(db: Supabase, iddoc: number | null) {
  if (!iddoc) return null
  const [d] = await db.select<{ idpessoa: number | null }>('erp_documento', `select=idpessoa&_iddocumento=eq.${iddoc}`)
  const p = Number(d?.idpessoa); if (!p) return null
  const [u] = await db.select<{ idprincipal: number }>('fornecedor_unificado', `select=idprincipal&idpessoa=eq.${p}`).catch(() => [])
  return u ? Number(u.idprincipal) : p
}
/** Código do produto no cadastro do fornecedor (o "cód. interno" da nota dele), pelo cadastro de fornecedores do ERP. */
async function codigosFornecedor(db: Supabase, idvar: number) {
  const rows = await db.select<{ _idpessoa: number; codigoexterno: string | null }>('erp_mercadoria_fornecedor', `select=_idpessoa,codigoexterno&_idmercadoriavariacao=eq.${idvar}&sync_deleted_at=is.null`).catch(() => [])
  const com = rows.filter(r => r.codigoexterno?.trim())
  if (!com.length) return { de: (_: number | null) => '' }
  const un = await db.select<{ idpessoa: number; idprincipal: number }>('fornecedor_unificado', `select=idpessoa,idprincipal&idpessoa=in.(${com.map(r => Number(r._idpessoa)).join(',')})`).catch(() => [])
  const principal = new Map(un.map(u => [Number(u.idpessoa), Number(u.idprincipal)]))
  const porForn = new Map(com.map(r => [principal.get(Number(r._idpessoa)) ?? Number(r._idpessoa), r.codigoexterno!.trim()]))
  return { de: (idf: number | null) => (idf && porForn.get(idf)) || (porForn.size === 1 ? [...porForn.values()][0] : '') }
}

type DestXml = { cnpj: string; empresa: string; endereco: string; email: string; telefone: string }
const fmtCnpj = (c: string) => { const d = c.replace(/\D/g, ''); return d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : d.length === 11 ? d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4') : c }
const fmtFone = (f: string) => { const d = f.replace(/\D/g, ''); return d.length === 11 ? d.replace(/^(\d{2})(\d{5})(\d{4})$/, '($1) $2-$3') : d.length === 10 ? d.replace(/^(\d{2})(\d{4})(\d{4})$/, '($1) $2-$3') : f }
/** Dados da loja como DESTINATÁRIA da NF-e (razão social, CNPJ, endereço, e-mail, telefone), lidos do XML da nota. */
export function destDoXml(dados: unknown): DestXml | null {
  const x = dados as { dest?: { cnpj?: string | null; nome?: string | null }; danfe?: { dest?: { email?: string | null; end?: Record<string, string | null> } } } | null
  if (!x?.dest?.cnpj && !x?.dest?.nome) return null
  const e = x.danfe?.dest?.end ?? {}
  const cep = (e.cep ?? '').replace(/\D/g, '')
  const endereco = [[e.lgr, e.nro].filter(Boolean).join(', '), e.cpl, e.bairro, [e.mun, e.uf].filter(Boolean).join('/'), cep.length === 8 ? `CEP ${cep.slice(0, 5)}-${cep.slice(5)}` : cep].filter(Boolean).join(' - ')
  return { cnpj: x.dest.cnpj ? fmtCnpj(x.dest.cnpj) : '', empresa: x.dest.nome?.trim() ?? '', endereco, email: x.danfe?.dest?.email?.trim() ?? '', telefone: e.fone ? fmtFone(e.fone) : '' }
}
/** Completa com o XML o que não foi preenchido em "Dados do formulário". Com "prefereXml", o XML da nota vale mais
 *  (é o destinatário daquela nota, o que vai na devolução). */
function comXml(c: Record<string, unknown>, x: DestXml | null, prefereXml: boolean) {
  if (!x) return { ...c, origem_xml: false }
  const out: Record<string, unknown> = { ...c }
  let usou = false
  for (const k of ['empresa', 'cnpj', 'endereco', 'email', 'telefone'] as const) {
    if (x[k] && (prefereXml || !String(c[k] ?? '').trim())) { if (out[k] !== x[k]) usou = true; out[k] = x[k] }
  }
  return { ...out, origem_xml: usou }
}
type EmitXml = { empresa: string; fantasia: string; cnpj: string; ie: string; endereco: string; telefone: string; email: string }
const semAcento = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
const enderecoTxt = (e: Record<string, string | null>) => {
  const cep = (e.cep ?? '').replace(/\D/g, '')
  return [[e.lgr, e.nro].filter(Boolean).join(', '), e.cpl, e.bairro, [e.mun, e.uf].filter(Boolean).join('/'), cep.length === 8 ? `CEP ${cep.slice(0, 5)}-${cep.slice(5)}` : cep].filter(Boolean).join(' - ')
}
/** Dados do fornecedor como EMITENTE da NF-e (razão social, fantasia, CNPJ, IE, endereço, telefone). */
export function emitDoXml(dados: unknown): EmitXml | null {
  const x = dados as { emit?: { cnpj?: string | null; nome?: string | null }; danfe?: { emit?: { fantasia?: string | null; ie?: string | null; end?: Record<string, string | null> } } } | null
  if (!x?.emit?.cnpj && !x?.emit?.nome) return null
  const e = x.danfe?.emit?.end ?? {}
  return { empresa: x.emit.nome?.trim() ?? '', fantasia: x.danfe?.emit?.fantasia?.trim() ?? '', cnpj: x.emit.cnpj ? fmtCnpj(x.emit.cnpj) : '', ie: x.danfe?.emit?.ie?.trim() ?? '', endereco: enderecoTxt(e), telefone: e.fone ? fmtFone(e.fone) : '', email: '' }
}
async function ultimoDest(db: Supabase) {
  const [n] = await db.select<{ dados: unknown }>('rec_nota', 'select=dados&order=id.desc&limit=1').catch(() => [])
  return n ? destDoXml(n.dados) : null
}

export async function avConfig(db: Supabase) {
  const [c] = await db_(db.select<Record<string, unknown>>('av_config', 'select=empresa,fantasia,cnpj,endereco,email,telefone,motivos,resp_bonificacao_setor,resp_bonificacao_nome,resp_boleto_setor,resp_boleto_nome&limit=1'))
  return c ?? { empresa: '', fantasia: '', cnpj: '', endereco: '', email: '', telefone: '', motivos: ['Avaria'], resp_bonificacao_setor: 'Compras', resp_bonificacao_nome: '', resp_boleto_setor: 'Financeiro', resp_boleto_nome: '' }
}
/** Dados da empresa para o formulário: o preenchido em "Dados do formulário" e, no que faltar, o XML da última nota recebida. */
export async function avConfigComXml(db: Supabase) {
  const c = await avConfig(db)
  return { ...comXml(c, await ultimoDest(db), false), xml: await ultimoDest(db) }
}

/** Lista de devoluções com o resumo de cada uma, mais os totais do painel. */
export async function avLista(db: Supabase, q: URLSearchParams) {
  const st = q.get('status')
  const de = q.get('de'), ate = q.get('ate')
  let filtro = st && (STATUS as readonly string[]).includes(st) ? `&status=eq.${st}` : st === 'pendentes' ? '&status=in.(aberta,aguardando_coleta,enviada)' : ''
  if (de && ISO.test(de)) filtro += `&criado_em=gte.${de}`
  if (ate && ISO.test(ate)) filtro += `&criado_em=lt.${new Date(Date.parse(ate) + 86400_000).toISOString().slice(0, 10)}`
  const devs = (await db_(db.select<Record<string, unknown>>('av_devolucao', `select=*${filtro}&order=id.desc&limit=500`))).map(normDev)
  // O painel considera todas as devoluções (não só o filtro da lista).
  const todas = filtro ? (await db_(db.select<Record<string, unknown>>('av_devolucao', 'select=*&order=id.desc&limit=2000'))).map(normDev) : devs
  const itens = todas.length ? (await db_(db.selectAll<Record<string, unknown>>('av_item', `select=*&devolucao_id=in.(${todas.map(d => d.id).join(',')})`))).map(normItem) : []
  const porDev = new Map<number, It[]>()
  for (const i of itens) porDev.set(i.devolucao_id, [...(porDev.get(i.devolucao_id) ?? []), i])
  const comResumo = (d: Dev) => ({ ...d, ...resumo(porDev.get(d.id) ?? []) })
  const rows = devs.map(comResumo)
  const ativos = todas.map(comResumo).filter(r => r.status !== 'cancelada')
  const soma = (rs: typeof rows) => ({ devolucoes: rs.length, unidades: r3(rs.reduce((a, r) => a + r.unidades, 0)), valor: r2(rs.reduce((a, r) => a + r.valor, 0)) })
  const pendentes = ativos.filter(r => r.status !== 'resolvida')
  const resolvidas = ativos.filter(r => r.status === 'resolvida')
  const recuperado = r2(resolvidas.reduce((a, r) => a + (r.valor_resolvido ?? 0), 0))
  const idsAtivos = new Set(ativos.map(r => r.id))
  const itensAtivos = itens.filter(i => idsAtivos.has(i.devolucao_id))
  const agrupa = (chave: (i: It) => string) => {
    const m = new Map<string, { nome: string; itens: number; unidades: number; valor: number }>()
    for (const i of itensAtivos) { const k = chave(i); const g = m.get(k) ?? { nome: k, itens: 0, unidades: 0, valor: 0 }; g.itens++; g.unidades = r3(g.unidades + i.quantidade); g.valor = r2(g.valor + (valorItem(i) ?? 0)); m.set(k, g) }
    return [...m.values()].sort((a, b) => b.valor - a.valor || b.unidades - a.unidades)
  }
  const fornDe = new Map(todas.map(d => [d.id, d.fornecedor]))
  return {
    rows,
    painel: {
      total: soma(ativos), pendentes: soma(pendentes), resolvidas: { ...soma(resolvidas), recuperado, perda: r2(soma(resolvidas).valor - recuperado) },
      aguardando_coleta: soma(ativos.filter(r => r.status === 'aguardando_coleta' || r.status === 'aberta')),
      enviadas_sem_desfecho: soma(ativos.filter(r => r.status === 'enviada')),
      mais_antiga_pendente_dias: pendentes.length ? Math.floor((Date.now() - Math.min(...pendentes.map(p => Date.parse(p.criado_em)))) / 86400_000) : null,
      por_fornecedor: agrupa(i => fornDe.get(i.devolucao_id) ?? '—').slice(0, 15),
      por_motivo: agrupa(i => i.motivo),
      por_produto: agrupa(i => i.descricao).slice(0, 15),
    },
  }
}

/** Uma devolução: itens, histórico e os dados da empresa (cabeçalho do formulário). */
export async function avDetalhe(db: Supabase, id: number) {
  const [d] = await db_(db.select<Record<string, unknown>>('av_devolucao', `select=*&id=eq.${id}`))
  if (!d) throw new AvErro('Devolução não encontrada.')
  const [itens, historico, config] = await Promise.all([
    db_(db.select<Record<string, unknown>>('av_item', `select=*&devolucao_id=eq.${id}&order=data.asc,id.asc`)),
    db_(db.select<Record<string, unknown>>('av_historico', `select=*&devolucao_id=eq.${id}&order=em.desc,id.desc&limit=200`)),
    avConfig(db),
  ])
  // Dados da empresa: do XML da nota que está sendo devolvida (a loja é a destinatária dela).
  const its0 = itens.map(normItem)
  const auds = [...new Set(its0.map(i => Number(i.origem_ref?.split(':')[0])).filter(n => n > 0))]
  const nums = [...new Set(its0.map(i => nNota(i.nota)).filter(n => /^\d+$/.test(n)))]
  // Fornecedor: do mesmo XML (emitente), pelo CNPJ da devolução quando houver.
  const dv = normDev(d)
  const cnpjF = dv.cnpj_fornecedor.replace(/\D/g, '')
  let xmlDest: DestXml | null = null, xmlEmit: EmitXml | null = null
  const filtros = [
    auds.length && cnpjF ? `auditoria_id=in.(${auds.join(',')})&emit_cnpj=eq.${cnpjF}` : '', nums.length && cnpjF ? `numero=in.(${nums.map(n => `"${n}"`).join(',')})&emit_cnpj=eq.${cnpjF}` : '',
    auds.length ? `auditoria_id=in.(${auds.join(',')})` : '', nums.length ? `numero=in.(${nums.map(n => `"${n}"`).join(',')})` : '', cnpjF ? `emit_cnpj=eq.${cnpjF}` : '',
  ].filter(Boolean)
  for (const filtro of filtros) {
    const [n] = await db.select<{ dados: unknown }>('rec_nota', `select=dados&${filtro}&order=id.desc&limit=1`).catch(() => [])
    if (!n) continue
    xmlDest ??= destDoXml(n.dados)
    const em = emitDoXml(n.dados)
    // Só vale o emitente se for o fornecedor desta devolução (CNPJ igual, ou devolução sem CNPJ e nome parecido).
    if (em && !xmlEmit && (cnpjF ? em.cnpj.replace(/\D/g, '') === cnpjF : semAcento(em.empresa).includes(semAcento(dv.fornecedor).split(' ')[0] ?? ''))) xmlEmit = em
    if (xmlDest && xmlEmit) break
  }
  const empresa = xmlDest ? comXml(config, xmlDest, true) : comXml(config, await ultimoDest(db), false)
  const fornecedor_dados = xmlEmit ?? { empresa: dv.fornecedor, fantasia: '', cnpj: cnpjF ? fmtCnpj(cnpjF) : '', ie: '', endereco: '', telefone: '', email: '' }
  // Produto sem custo: usa o custo da entrada (a nota informada ou, sem ela, a última compra) e grava, se a devolução ainda pode mudar.
  const semCusto = its0.filter(i => i.custo_unitario === null && i.idmercadoriavariacao)
  if (semCusto.length) {
    const cs = await db.select<{ iddocumento: number; idmercadoriavariacao: number; custo_unitario: number | null; valunitarioliquido: number | null }>('vw_compra_item',
      `select=iddocumento,idmercadoriavariacao,custo_unitario,valunitarioliquido&idmercadoriavariacao=in.(${[...new Set(semCusto.map(i => i.idmercadoriavariacao))].join(',')})&order=datahora.desc&limit=500`).catch(() => [])
    const custoDe = (r: (typeof cs)[number]) => num(r.custo_unitario) ?? num(r.valunitarioliquido)
    for (const i of semCusto) {
      const doProd = cs.filter(r => Number(r.idmercadoriavariacao) === i.idmercadoriavariacao && (custoDe(r) ?? 0) > 0)
      const r = doProd.find(x => i.iddocumento_entrada && Number(x.iddocumento) === i.iddocumento_entrada) ?? doProd[0]
      if (!r) continue
      i.custo_unitario = Math.round(custoDe(r)! * 10000) / 10000
      if (podeEditar(dv)) await db.patch('av_item', `id=eq.${i.id}`, { custo_unitario: i.custo_unitario }).catch(() => undefined)
    }
  }
  const its = its0.map(i => ({ ...i, valor: valorItem(i), recebimento_id: i.origem_ref ? Number(i.origem_ref.split(':')[0]) || null : null }))
  return { devolucao: { ...normDev(d), ...resumo(its) }, itens: its, historico, config: empresa, fornecedor_dados }
}

/** Entradas recentes de um produto (para escolher a NF e o custo), com o código do produto no fornecedor e se a nota
 *  está numa conferência de recebimento (aí a avaria aparece lá também). */
export async function avEntradas(db: Supabase, idvar: number) {
  const rows = await db.select<{ iddocumento: number; datahora: string; idfornecedor: number | null; qtdestoque: number | null; custo_unitario: number | null; valunitarioliquido: number | null; lote: string | null; dtvalidade: string | null }>('vw_compra_item',
    `select=iddocumento,datahora,idfornecedor,qtdestoque,custo_unitario,valunitarioliquido,lote,dtvalidade&idmercadoriavariacao=eq.${idvar}&order=datahora.desc&limit=8`)
  const docs = [...new Set(rows.map(r => Number(r.iddocumento)))]
  const [nums, nomes, cods] = await Promise.all([
    docs.length ? db.select<{ _iddocumento: number; numero: string | null }>('erp_documento', `select=_iddocumento,numero&_iddocumento=in.(${docs.join(',')})`) : Promise.resolve([]),
    nomesPessoas(db, [...new Set(rows.map(r => Number(r.idfornecedor)).filter(n => n > 0))]),
    codigosFornecedor(db, idvar),
  ])
  const numero = new Map(nums.map(n => [Number(n._iddocumento), n.numero]))
  const numeros = [...new Set(nums.map(n => nNota(n.numero)).filter(Boolean))]
  const recs = numeros.length ? await db.select<{ auditoria_id: number; numero: string }>('rec_nota', `select=auditoria_id,numero&numero=in.(${numeros.map(n => `"${n.replace(/"/g, '')}"`).join(',')})&order=auditoria_id.desc`).catch(() => []) : []
  const recDe = new Map<string, number>(); for (const r of recs) if (!recDe.has(nNota(r.numero))) recDe.set(nNota(r.numero), Number(r.auditoria_id))
  return {
    entradas: rows.map(r => {
      const nf = numero.get(Number(r.iddocumento)) ?? null
      return {
        iddocumento: Number(r.iddocumento), numero: nf, datahora: r.datahora,
        idfornecedor: num(r.idfornecedor), fornecedor: r.idfornecedor ? nomes.get(Number(r.idfornecedor)) ?? null : null,
        qtd: num(r.qtdestoque), custo: num(r.custo_unitario) ?? num(r.valunitarioliquido), lote: r.lote ?? '', validade: r.dtvalidade ? String(r.dtvalidade).slice(0, 10) : null,
        codigo_fornecedor: cods.de(num(r.idfornecedor)), recebimento_id: nf ? recDe.get(nNota(nf)) ?? null : null,
      }
    }),
  }
}

// ───────────────────────────── Ligação com a conferência de recebimento ─────────────────────────────

type Det = Awaited<ReturnType<typeof detalheRecebimento>>
type ItemRec = Det['itens'][number]
type AlvoRec = { auditoria_id: number; ref: string; fechada: boolean; titulo: string; item: ItemRec; avariado: number | null; existe: boolean; nota: Det['notas'][number] | undefined }

const carregarRec = (db: Supabase, id: number) => detalheRecebimento(db, new URLSearchParams({ id: String(id), leve: '1' })) as Promise<Det>
function alvoDe(det: Det, achar: (i: ItemRec) => boolean): AlvoRec | null {
  const it = det.itens.find(achar)
  if (!it) return null
  return {
    auditoria_id: Number(det.auditoria.id), ref: `${det.auditoria.id}:${it.chave}`, fechada: det.auditoria.status === 'fechada', titulo: det.auditoria.titulo, item: it,
    avariado: it.contagem?.avariado ?? null, existe: !!it.contagem, nota: det.notas.find(n => it.notas.includes(n.numero)) ?? det.notas[0],
  }
}
/** Conferências de recebimento que têm a nota (pelo número). */
async function recDaNota(db: Supabase, numero: string) {
  const n = nNota(numero); if (!n) return []
  const rs = await db.select<{ auditoria_id: number }>('rec_nota', `select=auditoria_id&numero=eq.${encodeURIComponent(n)}&order=auditoria_id.desc&limit=5`).catch(() => [])
  return [...new Set(rs.map(r => Number(r.auditoria_id)))]
}
async function vinculado(db: Supabase, ref: string) {
  const [r] = await db_(db.select<Record<string, unknown>>('av_item', `select=*&origem_ref=eq.${encodeURIComponent(ref)}`))
  if (!r) return null
  const it = normItem(r)
  const [d] = await db_(db.select<Record<string, unknown>>('av_devolucao', `select=*&id=eq.${it.devolucao_id}`))
  return { item: it, dev: normDev(d) }
}
/** Grava o "avariado" na contagem da conferência de recebimento (a mesma avaria). */
async function gravarAvariadoRec(db: Supabase, alvo: AlvoRec, qtd: number | null, por: string) {
  if (alvo.fechada) throw new AvErro(`A conferência de recebimento #${alvo.auditoria_id} (${alvo.titulo}) está fechada: reabra-a para mudar a avaria de ${alvo.item.produto ?? alvo.item.descricao_nota}.`)
  if ((alvo.avariado ?? null) === qtd) return
  const chave = alvo.ref.slice(String(alvo.auditoria_id).length + 1)
  if (alvo.existe) await db.patch('rec_contagem', `auditoria_id=eq.${alvo.auditoria_id}&chave_item=eq.${encodeURIComponent(chave)}`, { avariado: qtd })
  else await db.insert('rec_contagem', { auditoria_id: alvo.auditoria_id, chave_item: chave, idmercadoriavariacao: alvo.item.idmercadoriavariacao, avariado: qtd, observacao: '', contado_por: por })
  await db.insert('rec_contagem_historico', { auditoria_id: alvo.auditoria_id, chave_item: chave, campo: 'avariado', de: alvo.avariado === null ? null : String(alvo.avariado), para: qtd === null ? null : String(qtd), por: `${por} (Controle de avaria)` }).catch(() => undefined)
  alvo.avariado = qtd; alvo.existe = true
  await db.patch('rec_auditoria', `id=eq.${alvo.auditoria_id}`, { atualizado_em: new Date().toISOString() })
}

/** Devolução aberta do fornecedor (pelo cadastro do ERP, pelo CNPJ da nota ou pelo nome), ou uma nova. */
async function abertaDo(db: Supabase, f: { nome: string; idf: number | null; cnpj: string }, por: string) {
  const conds = [f.idf ? `idfornecedor.eq.${f.idf}` : '', f.cnpj ? `cnpj_fornecedor.eq.${f.cnpj}` : ''].filter(Boolean)
  const filtro = conds.length ? `or=(${conds.join(',')})` : `fornecedor=eq.${encodeURIComponent(f.nome)}`
  const [d] = await db_(db.select<{ id: number; idfornecedor: number | null; cnpj_fornecedor: string }>('av_devolucao', `select=id,idfornecedor,cnpj_fornecedor&${filtro}&status=eq.aberta&order=id.desc&limit=1`))
  if (d) {
    // Completa a identificação que faltava (assim a próxima avaria, venha de onde vier, cai na mesma devolução).
    const falta: Record<string, unknown> = {}
    if (f.idf && !d.idfornecedor) falta.idfornecedor = f.idf
    if (f.cnpj && !d.cnpj_fornecedor) falta.cnpj_fornecedor = f.cnpj
    if (Object.keys(falta).length) await db_(db.patch('av_devolucao', `id=eq.${d.id}`, falta))
    return Number(d.id)
  }
  const [n] = await db_(db.insert<{ id: number }>('av_devolucao', { fornecedor: f.nome.slice(0, 200), idfornecedor: f.idf, cnpj_fornecedor: f.cnpj.slice(0, 20), criado_por: por }))
  await historico(db, Number(n.id), 'criada', `Devolução para ${f.nome}`, por)
  return Number(n.id)
}

/** Deixa a avaria do item da conferência de recebimento igual a "total" no Controle de avaria (cria, altera ou retira). */
async function aplicarNoControle(db: Supabase, alvo: AlvoRec, total: number | null, por: string, o: { motivo?: string; observacao?: string; origem: 'manual' | 'recebimento'; data?: string }) {
  const atual = await vinculado(db, alvo.ref)
  const nome = alvo.item.produto ?? alvo.item.descricao_nota
  if (total && total > 0) {
    if (atual) {
      if (atual.item.quantidade === total && (!o.motivo || o.motivo === atual.item.motivo)) return { devolucao_id: atual.dev.id, acao: 'igual' as const }
      editavel(atual.dev)
      await db_(db.patch('av_item', `id=eq.${atual.item.id}`, { quantidade: total, ...(o.motivo ? { motivo: o.motivo } : {}) }))
      await historico(db, atual.dev.id, 'produto alterado', `${nome}: ${atual.item.quantidade} → ${total}${o.origem === 'recebimento' ? ` (na conferência de recebimento #${alvo.auditoria_id})` : ''}`, por)
      return { devolucao_id: atual.dev.id, acao: 'alterada' as const }
    }
    const nota = alvo.nota
    const iddoc = nota?.erp?.iddocumento ? Number(nota.erp.iddocumento) : null
    const idf = await fornecedorDoDoc(db, iddoc)
    const nomeForn = nota?.emit.nome ?? (idf ? (await nomesPessoas(db, [idf])).get(idf) : null) ?? 'Fornecedor não identificado'
    const dev = await abertaDo(db, { nome: nomeForn, idf, cnpj: (nota?.emit.cnpj ?? '').replace(/\D/g, '') }, por)
    const lote = alvo.item.lotes[0]
    await db_(db.insert('av_item', {
      devolucao_id: dev, data: o.data ?? hoje(), idmercadoriavariacao: alvo.item.idmercadoriavariacao, descricao: nome.slice(0, 300), codigobarras: alvo.item.ean,
      codigo_fornecedor: String(alvo.item.cprod ?? '').slice(0, 60), iddocumento_entrada: iddoc, nota: String(nota?.numero ?? alvo.item.notas.join(', ')).slice(0, 60),
      data_entrada: nota?.emissao ?? null, quantidade: total, motivo: (o.motivo || 'Avaria').slice(0, 80),
      custo_unitario: alvo.item.custo_nota ?? (alvo.item.custo_correto || null), lote: (lote?.lote ?? '').slice(0, 60),
      validade: lote?.validade && ISO.test(String(lote.validade).slice(0, 10)) ? String(lote.validade).slice(0, 10) : null,
      observacao: (o.observacao ?? alvo.item.contagem?.observacao ?? '').slice(0, 500), origem: o.origem, origem_ref: alvo.ref, registrado_por: por,
    }))
    await historico(db, dev, 'produto incluído', `${nome}: ${total} (${o.motivo || 'Avaria'})${o.origem === 'recebimento' ? ` · anotado na conferência de recebimento #${alvo.auditoria_id}` : ` · também na conferência de recebimento #${alvo.auditoria_id}`}`, por)
    await db_(db.patch('av_devolucao', `id=eq.${dev}`, { atualizado_em: new Date().toISOString() }))
    return { devolucao_id: dev, acao: 'incluida' as const }
  }
  if (atual) {
    editavel(atual.dev)
    await db_(db.deleteWhere('av_item', `id=eq.${atual.item.id}`))
    await historico(db, atual.dev.id, 'produto retirado', `${nome}: ${atual.item.quantidade}${o.origem === 'recebimento' ? ` (avaria zerada na conferência de recebimento #${alvo.auditoria_id})` : ''}`, por)
    return { devolucao_id: atual.dev.id, acao: 'retirada' as const }
  }
  return { devolucao_id: null, acao: 'igual' as const }
}

/** Salvar contagem da conferência de recebimento: o "avariado" de cada produto vai junto para o Controle de avaria. */
export async function salvarContagemComAvaria(db: Supabase, b: Record<string, unknown>, quem: string | null) {
  const por = (quem ?? 'desconhecido').slice(0, 120)
  const id = idOk(b.auditoria_id)
  const linhas = Array.isArray(b.itens) ? (b.itens as Record<string, unknown>[]) : []
  if (!id) return salvarContagemRecebimento(db, b, quem)
  // Um detalhe só da conferência (o Worker tem limite de consultas por pedido): serve para salvar e para ligar a avaria.
  const det = await carregarRec(db, id)
  const anteriores = det.itens.filter(i => i.contagem).map(i => ({ chave_item: i.chave, recebido: i.contagem!.recebido, avariado: i.contagem!.avariado, fisico: i.contagem!.fisico, observacao: i.contagem!.observacao }))
  const antes = new Map(anteriores.map(r => [r.chave_item, num(r.avariado)]))
  const antesTudo = new Map(anteriores.map(r => [r.chave_item, r]))
  const mudou = linhas.map(x => ({ chave: String(x?.chave_item ?? ''), novo: qtdOuNull(x?.avariado) })).filter(m => m.chave && (m.novo ?? 0) !== (antes.get(m.chave) ?? 0))
  // Antes de gravar: avaria já enviada ao fornecedor não muda por aqui.
  let instalado = true
  for (const m of mudou) {
    try {
      const v = await vinculado(db, `${id}:${m.chave}`)
      if (v && !podeEditar(v.dev)) throw new AvErro(`${v.item.descricao}: a avaria já está na devolução #${v.dev.id} ao fornecedor (${v.dev.status.replace('_', ' ')}). Para mudar a quantidade avariada, reabra a devolução no Controle de avaria.`)
    } catch (e) { if (e instanceof AvErro && e.message === AV_FALTA) { instalado = false; break } throw e }
  }
  const r = await salvarContagemRecebimento(db, b, quem, det)
  // Histórico: o que mudou em cada produto (de → para), quem e quando. A correção substitui o valor; o erro fica registrado aqui.
  const fmt = (v: unknown) => (v === null || v === undefined || v === '' ? null : String(v))
  const hist: Record<string, unknown>[] = []
  for (const x of linhas) {
    const chave = String(x?.chave_item ?? ''); if (!chave) continue
    const a = antesTudo.get(chave)
    for (const campo of ['recebido', 'avariado', 'fisico', 'observacao'] as const) {
      if (!(campo in (x ?? {}))) continue
      const novo = campo === 'observacao' ? fmt(txt(x[campo], 500)) : fmt(qtdOuZero(x[campo]))
      const velho = campo === 'observacao' ? fmt(a?.observacao?.trim()) : fmt(a?.[campo] === null || a?.[campo] === undefined ? null : r3(Number(a[campo])))
      if (novo !== velho) hist.push({ auditoria_id: id, chave_item: chave, campo, de: velho, para: novo, por })
    }
  }
  if (hist.length) await db.insert('rec_contagem_historico', hist).catch(() => undefined)
  if (!instalado || !mudou.length) return r
  const feito = { incluidas: 0, alteradas: 0, retiradas: 0, devolucoes: new Set<number>() }
  for (const m of mudou) {
    const alvo = alvoDe(det, i => i.chave === m.chave); if (!alvo) continue
    const x = await aplicarNoControle(db, alvo, m.novo, por, { origem: 'recebimento' })
    if (x.devolucao_id) feito.devolucoes.add(x.devolucao_id)
    if (x.acao === 'incluida') feito.incluidas++; else if (x.acao === 'alterada') feito.alteradas++; else if (x.acao === 'retirada') feito.retiradas++
  }
  return { ...r, avarias: { incluidas: feito.incluidas, alteradas: feito.alteradas, retiradas: feito.retiradas, devolucoes: [...feito.devolucoes] } }
}

/** Avarias anotadas em conferências de recebimento ANTES da ligação automática (ainda sem devolução). */
export async function avDoRecebimento(db: Supabase) {
  const conts = await db.select<{ auditoria_id: number; chave_item: string; avariado: number; contado_por: string | null; contado_em: string }>('rec_contagem',
    'select=auditoria_id,chave_item,avariado,contado_por,contado_em&avariado=gt.0&order=contado_em.desc&limit=300').catch(() => [])
  if (!conts.length) return { pendentes: [] }
  const ja = new Set<string>()
  const refs = conts.map(c => `${c.auditoria_id}:${c.chave_item}`)
  for (let k = 0; k < refs.length; k += 80) {
    const lote = refs.slice(k, k + 80).map(r => `"${r.replace(/"/g, '')}"`).join(',')
    for (const x of await db_(db.select<{ origem_ref: string }>('av_item', `select=origem_ref&origem_ref=in.(${encodeURIComponent(lote)})`))) ja.add(x.origem_ref)
  }
  const novos = conts.filter(c => !ja.has(`${c.auditoria_id}:${c.chave_item}`))
  const pendentes = []
  for (const aud of [...new Set(novos.map(c => Number(c.auditoria_id)))].slice(0, 15)) {
    const det = await carregarRec(db, aud).catch(() => null); if (!det) continue
    for (const c of novos.filter(x => Number(x.auditoria_id) === aud)) {
      const a = alvoDe(det, i => i.chave === c.chave_item); if (!a) continue
      pendentes.push({
        ref: a.ref, auditoria_id: aud, conferencia: det.auditoria.titulo, fechada: a.fechada, idmercadoriavariacao: a.item.idmercadoriavariacao, descricao: a.item.produto ?? a.item.descricao_nota,
        codigo_fornecedor: a.item.cprod, quantidade: Number(c.avariado), nota: a.nota?.numero ?? '', fornecedor: a.nota?.emit.nome ?? null, contado_por: c.contado_por, contado_em: c.contado_em, observacao: a.item.contagem?.observacao ?? '',
      })
    }
  }
  return { pendentes }
}

// ───────────────────────────── Registro por nota fiscal ─────────────────────────────

/** Notas para registrar avaria: as das conferências de recebimento (XML) e as entradas recentes do ERP. */
export async function avNotas(db: Supabase, hojeIso: string) {
  const desde = new Date(Date.parse(hojeIso + 'T12:00:00Z') - 90 * 86400_000).toISOString()
  const [recs, op] = await Promise.all([
    db.select<{ auditoria_id: number; numero: string | null; emit_nome: string | null; emissao: string | null; enviado_em: string }>('rec_nota', `select=auditoria_id,numero,emit_nome,emissao,enviado_em&enviado_em=gte.${desde}&order=enviado_em.desc&limit=200`).catch(() => []),
    cfOpcoes(db, hojeIso),
  ])
  const auds = [...new Set(recs.map(r => Number(r.auditoria_id)))]
  const st = auds.length ? await db.select<{ id: number; status: string; titulo: string }>('rec_auditoria', `select=id,status,titulo&id=in.(${auds.join(',')})`).catch(() => []) : []
  const stDe = new Map(st.map(s => [Number(s.id), s]))
  const noRec = new Set(recs.map(r => nNota(r.numero)))
  const limite = Date.parse(hojeIso) - 60 * 86400_000
  return {
    recebimento: recs.map(r => ({ auditoria_id: Number(r.auditoria_id), numero: r.numero, fornecedor: r.emit_nome, emissao: r.emissao, fechada: stDe.get(Number(r.auditoria_id))?.status === 'fechada' })),
    erp: op.notas.filter(n => !noRec.has(nNota(n.numero)) && Date.parse(n.datahora) >= limite).map(n => ({ iddocumento: n.id, numero: n.numero, fornecedor: n.fornecedor, idfornecedor: n.idfornecedor, datahora: n.datahora })),
  }
}

/** Produtos de uma nota, com a avaria já registrada de cada um. */
export async function avNotaItens(db: Supabase, q: URLSearchParams) {
  const aud = idOk(q.get('auditoria')), doc = idOk(q.get('doc'))
  if (aud) {
    const det = await carregarRec(db, aud)
    const refs = det.itens.map(i => `${aud}:${i.chave}`)
    const vinc = refs.length ? (await db_(db.select<Record<string, unknown>>('av_item', `select=*&origem_ref=in.(${encodeURIComponent(refs.map(r => `"${r.replace(/"/g, '')}"`).join(','))})`))).map(normItem) : []
    const devs = vinc.length ? (await db_(db.select<Record<string, unknown>>('av_devolucao', `select=*&id=in.(${[...new Set(vinc.map(v => v.devolucao_id))].join(',')})`))).map(normDev) : []
    const porRef = new Map(vinc.map(v => [v.origem_ref!, v])), devDe = new Map(devs.map(d => [d.id, d]))
    return {
      tipo: 'recebimento' as const, auditoria_id: aud, titulo: det.auditoria.titulo, fechada: det.auditoria.status === 'fechada',
      notas: det.notas.map(n => ({ numero: n.numero, fornecedor: n.emit.nome, emissao: n.emissao, lancada: !!n.erp })),
      itens: det.itens.map(i => {
        const v = porRef.get(`${aud}:${i.chave}`), d = v ? devDe.get(v.devolucao_id) : undefined
        return {
          chave: i.chave, idmercadoriavariacao: i.idmercadoriavariacao, descricao: i.produto ?? i.descricao_nota, codigo_fornecedor: i.cprod, codigobarras: i.ean,
          qtd_nota: i.qtd_total, avariado: v?.quantidade ?? i.contagem?.avariado ?? null, motivo: v?.motivo ?? null, custo: i.custo_nota ?? (i.custo_correto || null), nota: i.notas.join(', '),
          devolucao: d ? { id: d.id, status: d.status, editavel: podeEditar(d) } : null,
        }
      }),
    }
  }
  if (!doc) throw new AvErro('Escolha a nota.')
  const rows = await db.select<{ idmercadoriavariacao: number; descricao: string | null; qtdestoque: number | null; custo_unitario: number | null; valunitarioliquido: number | null; lote: string | null; dtvalidade: string | null; idfornecedor: number | null; datahora: string }>('vw_compra_item',
    `select=idmercadoriavariacao,descricao,qtdestoque,custo_unitario,valunitarioliquido,lote,dtvalidade,idfornecedor,datahora&iddocumento=eq.${doc}`)
  const ids = [...new Set(rows.map(r => Number(r.idmercadoriavariacao)).filter(n => n > 0))]
  const [vars, docRow, ja, codRows] = await Promise.all([
    ids.length ? db.select<{ _idmercadoriavariacao: number; idmercadoria: number | null; codigobarras: string | null }>('erp_mercadoria_variacao', `select=_idmercadoriavariacao,idmercadoria,codigobarras&_idmercadoriavariacao=in.(${ids.join(',')})`) : Promise.resolve([]),
    db.select<{ numero: string | null }>('erp_documento', `select=numero&_iddocumento=eq.${doc}`),
    db_(db.select<Record<string, unknown>>('av_item', `select=*&iddocumento_entrada=eq.${doc}`)).then(x => x.map(normItem)),
    ids.length ? db.select<{ _idmercadoriavariacao: number; _idpessoa: number; codigoexterno: string | null }>('erp_mercadoria_fornecedor', `select=_idmercadoriavariacao,_idpessoa,codigoexterno&_idmercadoriavariacao=in.(${ids.join(',')})&sync_deleted_at=is.null`).catch(() => []) : Promise.resolve([]),
  ])
  const mercs = [...new Set(vars.map(v => Number(v.idmercadoria)).filter(n => n > 0))]
  const ms = mercs.length ? await db.select<{ _idmercadoria: number; descricao: string | null }>('erp_mercadoria', `select=_idmercadoria,descricao&_idmercadoria=in.(${mercs.join(',')})`) : []
  const nomeM = new Map(ms.map(m => [Number(m._idmercadoria), m.descricao])), varDe = new Map(vars.map(v => [Number(v._idmercadoriavariacao), v]))
  const idf = num(rows[0]?.idfornecedor)
  const un = idf ? await db.select<{ idpessoa: number }>('fornecedor_unificado', `select=idpessoa&idprincipal=eq.${idf}`).catch(() => []) : []
  const pessoasForn = new Set([idf, ...un.map(u => Number(u.idpessoa))])
  const codDe = new Map<number, string>()
  for (const c of codRows) if (c.codigoexterno?.trim() && (pessoasForn.has(Number(c._idpessoa)) || !codDe.has(Number(c._idmercadoriavariacao)))) codDe.set(Number(c._idmercadoriavariacao), c.codigoexterno.trim())
  const devs = ja.length ? (await db_(db.select<Record<string, unknown>>('av_devolucao', `select=*&id=in.(${[...new Set(ja.map(v => v.devolucao_id))].join(',')})`))).map(normDev) : []
  const devDe = new Map(devs.map(d => [d.id, d]))
  const nomeForn = idf ? (await nomesPessoas(db, [idf])).get(idf) ?? null : null
  return {
    tipo: 'erp' as const, iddocumento: doc, numero: docRow[0]?.numero ?? null, fornecedor: nomeForn, idfornecedor: idf, datahora: rows[0]?.datahora ?? null,
    itens: rows.map(r => {
      const idv = Number(r.idmercadoriavariacao), v = varDe.get(idv)
      const meus = ja.filter(a => a.idmercadoriavariacao === idv), d = meus[0] ? devDe.get(meus[0].devolucao_id) : undefined
      return {
        chave: String(idv), idmercadoriavariacao: idv, descricao: (r.descricao?.trim() || nomeM.get(Number(v?.idmercadoria))?.trim() || `Produto ${idv}`), codigo_fornecedor: codDe.get(idv) ?? '',
        codigobarras: v?.codigobarras ?? null, qtd_nota: num(r.qtdestoque), avariado: meus.length ? r3(meus.reduce((a, m) => a + m.quantidade, 0)) : null, motivo: meus[0]?.motivo ?? null,
        custo: num(r.custo_unitario) ?? num(r.valunitarioliquido), lote: r.lote ?? '', validade: r.dtvalidade ? String(r.dtvalidade).slice(0, 10) : null,
        devolucao: d ? { id: d.id, status: d.status, editavel: podeEditar(d) } : null,
      }
    }),
  }
}

// ───────────────────────────── Ações ─────────────────────────────

async function historico(db: Supabase, devolucao_id: number, acao: string, detalhe: string, por: string) {
  await db_(db.insert('av_historico', { devolucao_id, acao, detalhe: detalhe.slice(0, 1000), por }))
}
async function devolucao(db: Supabase, id: number) {
  const [d] = await db_(db.select<Record<string, unknown>>('av_devolucao', `select=*&id=eq.${id}`))
  if (!d) throw new AvErro('Devolução não encontrada.')
  return normDev(d)
}
const qtdOk = (v: unknown) => { const n = Number(String(v ?? '').replace(',', '.')); if (!Number.isFinite(n) || n <= 0) throw new AvErro('Quantidade precisa ser maior que zero.'); return r3(n) }
const custoOk = (v: unknown) => { if (v === null || v === undefined || v === '') return null; const n = Number(String(v).replace(',', '.')); if (!Number.isFinite(n) || n < 0) throw new AvErro('Custo inválido.'); return n }
const dataOk = (v: unknown) => (typeof v === 'string' && ISO.test(v) ? v : hoje())

function camposItem(b: Record<string, unknown>) {
  const descricao = txt(b.descricao, 300); if (!descricao) throw new AvErro('Informe o produto.')
  const motivo = txt(b.motivo, 80); if (!motivo) throw new AvErro('Informe o motivo.')
  return {
    data: dataOk(b.data), idmercadoriavariacao: idOk(b.idmercadoriavariacao), descricao, codigobarras: txt(b.codigobarras, 20) || null, codigo_fornecedor: txt(b.codigo_fornecedor, 60),
    iddocumento_entrada: idOk(b.iddocumento_entrada), nota: txt(b.nota, 60), data_entrada: typeof b.data_entrada === 'string' && b.data_entrada ? b.data_entrada : null,
    quantidade: qtdOk(b.quantidade), motivo, custo_unitario: custoOk(b.custo_unitario), lote: txt(b.lote, 60),
    validade: typeof b.validade === 'string' && ISO.test(b.validade) ? b.validade : null, observacao: txt(b.observacao, 500),
  }
}

/** Alvo na conferência de recebimento para um produto de uma nota (se a nota estiver numa conferência). */
async function alvoPorNota(db: Supabase, nota: string, idvar: number | null) {
  if (!idvar || !nota) return null
  for (const aud of await recDaNota(db, nota)) {
    const det = await carregarRec(db, aud).catch(() => null)
    const a = det ? alvoDe(det, i => i.idmercadoriavariacao === idvar) : null
    if (a) return a
  }
  return null
}
async function alvoPorRef(db: Supabase, ref: string | null) {
  if (!ref) return null
  const aud = Number(ref.split(':')[0]); if (!aud) return null
  const det = await carregarRec(db, aud).catch(() => null)
  return det ? alvoDe(det, i => `${aud}:${i.chave}` === ref) : null
}

/** Ações (POST /api/dash/av/{acao}). Gravam nas tabelas av_* e no "avariado" da conferência de recebimento ligada. */
export async function avAcao(db: Supabase, acao: string, b: Record<string, unknown>, quem: string | null) {
  const por = (quem ?? 'desconhecido').slice(0, 120)
  switch (acao) {
    case 'config': {
      const motivos = Array.isArray(b.motivos) ? [...new Set(b.motivos.map(m => txt(m, 80)).filter(Boolean))].slice(0, 30) : undefined
      if (motivos && !motivos.length) throw new AvErro('Deixe pelo menos um motivo.')
      await db_(db.upsert('av_config', [{
        id: true, empresa: txt(b.empresa, 200), fantasia: txt(b.fantasia, 200), cnpj: txt(b.cnpj, 30), endereco: txt(b.endereco, 300),
        email: txt(b.email, 200), telefone: txt(b.telefone, 60),
        resp_bonificacao_setor: txt(b.resp_bonificacao_setor, 80) || 'Compras', resp_bonificacao_nome: txt(b.resp_bonificacao_nome, 120),
        resp_boleto_setor: txt(b.resp_boleto_setor, 80) || 'Financeiro', resp_boleto_nome: txt(b.resp_boleto_nome, 120), ...(motivos ? { motivos } : {}), atualizado_por: por, atualizado_em: new Date().toISOString(),
      }], 'id'))
      return { ok: true }
    }
    case 'criar': {
      const fornecedor = txt(b.fornecedor, 200); if (!fornecedor) throw new AvErro('Informe o fornecedor.')
      const [n] = await db_(db.insert<{ id: number }>('av_devolucao', { fornecedor, idfornecedor: idOk(b.idfornecedor), estoquista: txt(b.estoquista, 120), criado_por: por, observacao: txt(b.observacao, 1000) }))
      await historico(db, Number(n.id), 'criada', `Devolução para ${fornecedor}`, por)
      return { ok: true, id: Number(n.id) }
    }
    case 'item': {
      // Avaria de um produto. Se a nota estiver numa conferência de recebimento, é a MESMA avaria de lá:
      // soma na linha ligada e atualiza o "avariado" da conferência.
      const c = camposItem(b)
      const alvo = await alvoPorNota(db, c.nota, c.idmercadoriavariacao)
      if (alvo) {
        const atual = await vinculado(db, alvo.ref)
        if (atual) editavel(atual.dev)
        const antes = atual?.item.quantidade ?? alvo.avariado ?? 0
        const total = r3(antes + c.quantidade)
        await gravarAvariadoRec(db, alvo, total, por)
        const x = await aplicarNoControle(db, alvo, total, por, { motivo: c.motivo, observacao: c.observacao, origem: 'manual', data: c.data })
        return { ok: true, devolucao_id: x.devolucao_id, recebimento_id: alvo.auditoria_id, total, somado_a: antes || null }
      }
      let id = idOk(b.devolucao_id)
      if (!id) {
        const forn = txt(b.fornecedor, 200); if (!forn) throw new AvErro('Informe o fornecedor.')
        id = await abertaDo(db, { nome: forn, idf: idOk(b.idfornecedor), cnpj: '' }, por)
      }
      editavel(await devolucao(db, id))
      // Mesma nota e mesmo produto na mesma devolução: soma (não cria linha repetida).
      const [igual] = c.idmercadoriavariacao && c.nota ? await db_(db.select<Record<string, unknown>>('av_item', `select=*&devolucao_id=eq.${id}&idmercadoriavariacao=eq.${c.idmercadoriavariacao}&nota=eq.${encodeURIComponent(c.nota)}&origem_ref=is.null&limit=1`)) : []
      if (igual) {
        const it = normItem(igual), total = r3(it.quantidade + c.quantidade)
        await db_(db.patch('av_item', `id=eq.${it.id}`, { quantidade: total, motivo: c.motivo }))
        await historico(db, id, 'produto alterado', `${c.descricao}: ${it.quantidade} → ${total}`, por)
        return { ok: true, id: it.id, devolucao_id: id, total, somado_a: it.quantidade }
      }
      const [n] = await db_(db.insert<{ id: number }>('av_item', { ...c, devolucao_id: id, origem: 'manual', registrado_por: por }))
      await historico(db, id, 'produto incluído', `${c.descricao}: ${c.quantidade} (${c.motivo})`, por)
      await db_(db.patch('av_devolucao', `id=eq.${id}`, { atualizado_em: new Date().toISOString() }))
      return { ok: true, id: Number(n.id), devolucao_id: id, total: c.quantidade }
    }
    case 'nota': {
      // Avaria por nota fiscal: a quantidade avariada de cada produto da nota (valor final, não soma).
      const motivoPadrao = txt(b.motivo, 80) || 'Avaria'
      const itens = Array.isArray(b.itens) ? (b.itens as Record<string, unknown>[]).slice(0, 500) : []
      const aud = idOk(b.auditoria_id), doc = idOk(b.iddocumento)
      const feito = { incluidas: 0, alteradas: 0, retiradas: 0, devolucoes: new Set<number>() }
      const conta = (x: { devolucao_id: number | null; acao: string }) => { if (x.devolucao_id) feito.devolucoes.add(x.devolucao_id); if (x.acao === 'incluida') feito.incluidas++; else if (x.acao === 'alterada') feito.alteradas++; else if (x.acao === 'retirada') feito.retiradas++ }
      if (aud) {
        const det = await carregarRec(db, aud)
        if (det.auditoria.status === 'fechada') throw new AvErro(`A conferência de recebimento #${aud} está fechada: reabra-a para mudar as avarias.`)
        for (const x of itens) {
          const alvo = alvoDe(det, i => i.chave === String(x.chave ?? '')); if (!alvo) continue
          const total = qtdOuNull(x.quantidade)
          const atual = await vinculado(db, alvo.ref)
          if ((atual?.item.quantidade ?? alvo.avariado ?? null) === total && (!total || !x.motivo || x.motivo === atual?.item.motivo)) continue
          if (atual) editavel(atual.dev)
          await gravarAvariadoRec(db, alvo, total, por)
          conta(await aplicarNoControle(db, alvo, total, por, { motivo: txt(x.motivo, 80) || motivoPadrao, origem: 'manual' }))
        }
      } else if (doc) {
        const nota = await avNotaItens(db, new URLSearchParams({ doc: String(doc) })) as Extract<Awaited<ReturnType<typeof avNotaItens>>, { tipo: 'erp' }>
        for (const x of itens) {
          const it = nota.itens.find(i => i.chave === String(x.chave ?? '')); if (!it) continue
          const total = qtdOuNull(x.quantidade), motivo = txt(x.motivo, 80) || motivoPadrao
          const ja = (await db_(db.select<Record<string, unknown>>('av_item', `select=*&iddocumento_entrada=eq.${doc}&idmercadoriavariacao=eq.${it.idmercadoriavariacao}&order=id.asc`))).map(normItem)
          const somaJa = ja.length ? r3(ja.reduce((a, m) => a + m.quantidade, 0)) : null
          if (somaJa === total && (!total || motivo === ja[0]?.motivo)) continue
          // Mantém uma linha só por produto da nota.
          for (const extra of ja.slice(1)) { const d = await devolucao(db, extra.devolucao_id); editavel(d); await db_(db.deleteWhere('av_item', `id=eq.${extra.id}`)) }
          if (ja[0]) {
            const d = await devolucao(db, ja[0].devolucao_id); editavel(d)
            if (total) { await db_(db.patch('av_item', `id=eq.${ja[0].id}`, { quantidade: total, motivo })); await historico(db, d.id, 'produto alterado', `${it.descricao}: ${somaJa} → ${total}`, por); conta({ devolucao_id: d.id, acao: 'alterada' }) }
            else { await db_(db.deleteWhere('av_item', `id=eq.${ja[0].id}`)); await historico(db, d.id, 'produto retirado', `${it.descricao}: ${somaJa}`, por); conta({ devolucao_id: d.id, acao: 'retirada' }) }
            continue
          }
          if (!total) continue
          const dev = await abertaDo(db, { nome: nota.fornecedor ?? 'Fornecedor não identificado', idf: nota.idfornecedor, cnpj: '' }, por)
          await db_(db.insert('av_item', {
            devolucao_id: dev, data: hoje(), idmercadoriavariacao: it.idmercadoriavariacao, descricao: it.descricao.slice(0, 300), codigobarras: it.codigobarras, codigo_fornecedor: it.codigo_fornecedor.slice(0, 60),
            iddocumento_entrada: doc, nota: String(nota.numero ?? '').slice(0, 60), data_entrada: nota.datahora, quantidade: total, motivo, custo_unitario: it.custo,
            lote: (it.lote ?? '').slice(0, 60), validade: it.validade, origem: 'manual', registrado_por: por,
          }))
          await historico(db, dev, 'produto incluído', `${it.descricao}: ${total} (${motivo}) · NF ${nota.numero ?? '—'}`, por)
          conta({ devolucao_id: dev, acao: 'incluida' })
        }
      } else throw new AvErro('Escolha a nota.')
      return { ok: true, incluidas: feito.incluidas, alteradas: feito.alteradas, retiradas: feito.retiradas, devolucoes: [...feito.devolucoes] }
    }
    case 'item-editar': {
      const item = idOk(b.id); if (!item) throw new AvErro('Produto inválido.')
      const [it] = await db_(db.select<Record<string, unknown>>('av_item', `select=*&id=eq.${item}`)); if (!it) throw new AvErro('Produto não encontrado.')
      const ant = normItem(it); editavel(await devolucao(db, ant.devolucao_id))
      const c = camposItem({ ...ant, ...b })
      if (ant.origem_ref && c.quantidade !== ant.quantidade) {
        const alvo = await alvoPorRef(db, ant.origem_ref)
        if (alvo) await gravarAvariadoRec(db, alvo, c.quantidade, por)
      }
      await db_(db.patch('av_item', `id=eq.${item}`, c))
      const mud = (['quantidade', 'motivo', 'nota', 'custo_unitario', 'data', 'lote', 'validade', 'observacao', 'codigo_fornecedor'] as const).filter(k => String(ant[k] ?? '') !== String(c[k] ?? '')).map(k => `${k.replace('_', ' ')}: ${ant[k] ?? '—'} → ${c[k] ?? '—'}`)
      if (mud.length) await historico(db, ant.devolucao_id, 'produto alterado', `${ant.descricao}: ${mud.join('; ')}${ant.origem_ref ? ` (também na conferência de recebimento #${ant.origem_ref.split(':')[0]})` : ''}`, por)
      return { ok: true }
    }
    case 'item-excluir': {
      const item = idOk(b.id); if (!item) throw new AvErro('Produto inválido.')
      const [it] = await db_(db.select<Record<string, unknown>>('av_item', `select=*&id=eq.${item}`)); if (!it) throw new AvErro('Produto não encontrado.')
      const ant = normItem(it); editavel(await devolucao(db, ant.devolucao_id))
      if (ant.origem_ref) { const alvo = await alvoPorRef(db, ant.origem_ref); if (alvo) await gravarAvariadoRec(db, alvo, null, por) }
      await db_(db.deleteWhere('av_item', `id=eq.${item}`))
      await historico(db, ant.devolucao_id, 'produto retirado', `${ant.descricao}: ${ant.quantidade} (${ant.motivo})${ant.origem_ref ? ` · avaria zerada também na conferência de recebimento #${ant.origem_ref.split(':')[0]}` : ''}`, por)
      return { ok: true }
    }
    case 'importar': {
      // Avarias anotadas no recebimento antes da ligação automática → devolução aberta do fornecedor de cada nota.
      const refs = Array.isArray(b.refs) ? new Set(b.refs.map(String)) : null
      const motivo = txt(b.motivo, 80) || 'Avaria'
      const { pendentes } = await avDoRecebimento(db)
      const escolhidos = pendentes.filter(p => !refs || refs.has(p.ref))
      if (!escolhidos.length) throw new AvErro('Nenhuma avaria nova nas conferências de recebimento.')
      let n = 0
      for (const p of escolhidos) {
        const alvo = await alvoPorRef(db, p.ref); if (!alvo) continue
        const x = await aplicarNoControle(db, alvo, p.quantidade, por, { motivo, origem: 'recebimento', data: (p.contado_em ?? '').slice(0, 10) || undefined })
        if (x.acao === 'incluida') n++
      }
      return { ok: true, importados: n }
    }
    case 'status': {
      const id = idOk(b.id); if (!id) throw new AvErro('Devolução inválida.')
      const d = await devolucao(db, id)
      const para = String(b.status ?? '') as typeof STATUS[number]
      if (!(STATUS as readonly string[]).includes(para)) throw new AvErro('Situação inválida.')
      const agora = new Date().toISOString()
      const mud: Record<string, unknown> = { status: para, atualizado_em: agora }
      let detalhe = ''
      if (para === 'aguardando_coleta' || para === 'enviada') {
        const tem = await db_(db.select<{ id: number }>('av_item', `select=id&devolucao_id=eq.${id}&limit=1`))
        if (!tem.length) throw new AvErro('Inclua pelo menos um produto antes.')
      }
      if (para === 'enviada') {
        const motorista = txt(b.motorista, 120) || d.motorista; if (!motorista) throw new AvErro('Informe o motorista que levou a mercadoria.')
        const estoquista = txt(b.estoquista, 120) || d.estoquista; if (!estoquista) throw new AvErro('Informe o estoquista que entregou a mercadoria.')
        mud.motorista = motorista; mud.estoquista = estoquista
        mud.coletado_em = typeof b.coletado_em === 'string' && b.coletado_em ? new Date(b.coletado_em).toISOString() : agora
        mud.nf_devolucao = txt(b.nf_devolucao, 60) || d.nf_devolucao
        detalhe = `Motorista ${motorista}, estoquista ${estoquista}${mud.nf_devolucao ? `, NF de devolução ${mud.nf_devolucao}` : ''}`
      }
      if (para === 'resolvida') {
        if (d.status !== 'enviada') throw new AvErro('Só uma devolução enviada ao fornecedor pode ser resolvida.')
        const res = String(b.resolucao ?? '') as typeof RESOLUCOES[number]
        if (!(RESOLUCOES as readonly string[]).includes(res)) throw new AvErro('Escolha como o fornecedor resolveu.')
        const v = custoOk(b.valor_resolvido)
        if (res !== 'recusada' && v === null) throw new AvErro('Informe o valor recebido (crédito, abatimento, reembolso ou o valor das trocas).')
        mud.resolucao = res; mud.valor_resolvido = res === 'recusada' ? 0 : v; mud.resolvido_em = agora
        detalhe = `${res}${res !== 'recusada' ? `: R$ ${Number(v).toFixed(2).replace('.', ',')}` : ''}`
      }
      if (para === 'aberta') { mud.resolucao = null; mud.valor_resolvido = null; mud.resolvido_em = null }
      if (txt(b.observacao, 1000)) mud.observacao = txt(b.observacao, 1000)
      await db_(db.patch('av_devolucao', `id=eq.${id}`, mud))
      await historico(db, id, `situação: ${para.replace('_', ' ')}`, [detalhe, txt(b.motivo, 300)].filter(Boolean).join(' · '), por)
      return { ok: true }
    }
    case 'dados': {
      const id = idOk(b.id); if (!id) throw new AvErro('Devolução inválida.')
      const d = await devolucao(db, id)
      const forma = b.forma_credito === undefined ? (d.forma_credito ?? '') : b.forma_credito === 'bonificacao' || b.forma_credito === 'boleto' ? b.forma_credito : ''
      const novo = { estoquista: txt(b.estoquista ?? d.estoquista, 120), motorista: txt(b.motorista ?? d.motorista, 120), nf_devolucao: txt(b.nf_devolucao ?? d.nf_devolucao, 60), observacao: txt(b.observacao ?? d.observacao, 1000), forma_credito: forma }
      const mud = (Object.keys(novo) as (keyof typeof novo)[]).filter(k => novo[k] !== (d[k] ?? ''))
      if (!mud.length) return { ok: true, sem_mudanca: true }
      await db_(db.patch('av_devolucao', `id=eq.${id}`, { ...novo, forma_credito: novo.forma_credito || null, atualizado_em: new Date().toISOString() }))
      await historico(db, id, 'dados alterados', mud.map(k => `${k}: ${d[k] || '—'} → ${novo[k] || '—'}`).join('; '), por)
      return { ok: true }
    }
    case 'excluir': {
      const id = idOk(b.id); if (!id) throw new AvErro('Devolução inválida.')
      const d = await devolucao(db, id)
      if (d.status === 'enviada' || d.status === 'resolvida') {
        if (txt(b.confirmacao, 20).toUpperCase() !== 'EXCLUIR') throw new AvErro('Esta devolução já foi enviada ao fornecedor. Para excluir, digite EXCLUIR na confirmação.')
      }
      // Avarias ligadas à conferência de recebimento: zera lá também (conferência aberta), para as duas telas baterem.
      const ligados = (await db_(db.select<Record<string, unknown>>('av_item', `select=*&devolucao_id=eq.${id}&origem_ref=not.is.null`))).map(normItem)
      for (const l of ligados) { const alvo = await alvoPorRef(db, l.origem_ref); if (alvo && !alvo.fechada) await gravarAvariadoRec(db, alvo, null, por) }
      await db_(db.deleteWhere('av_devolucao', `id=eq.${id}`))
      return { ok: true }
    }
    default: throw new AvErro('Ação desconhecida.')
  }
}
