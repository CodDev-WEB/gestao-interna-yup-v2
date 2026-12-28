// Controle de avaria (Estoque → Controle de avaria).
// Produtos avariados/vencidos que voltam ao fornecedor: registro, formulário de devolução, coleta e desfecho.
// Só LÊ o espelho do ERP (erp_*, vw_compra_item) e a conferência de recebimento (rec_*); grava apenas nas tabelas av_*.

import { SupabaseError, type Supabase } from './supabase/client'

export class AvErro extends Error {}

const FALTA = 'O controle de avaria ainda não foi instalado no banco. Rode no SQL Editor do Supabase o arquivo 20270101000000_avaria.sql.'
const STATUS = ['aberta', 'aguardando_coleta', 'enviada', 'resolvida', 'cancelada'] as const
const RESOLUCOES = ['credito', 'troca', 'abatimento', 'reembolso', 'recusada', 'parcial'] as const
const ISO = /^\d{4}-\d{2}-\d{2}$/

function traduz(e: unknown): never {
  if (e instanceof SupabaseError) {
    if (/av_|PGRST20[25]|42P01/.test(e.message) && /does not exist|Could not find|PGRST20[25]|42P01/.test(e.message)) throw new AvErro(FALTA)
    if (e.status === 400 || e.status === 409) throw new AvErro(e.message.replace(/^Supabase \d+: /, ''))
  }
  throw e
}
const db_ = <T>(p: Promise<T>) => p.catch(traduz)
const num = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v))
const idOk = (v: unknown) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null }
const txt = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const r2 = (n: number) => Math.round(n * 100) / 100

type Dev = {
  id: number; idfornecedor: number | null; fornecedor: string; status: typeof STATUS[number]; estoquista: string; motorista: string; coletado_em: string | null
  nf_devolucao: string; resolucao: string | null; valor_resolvido: number | null; resolvido_em: string | null; observacao: string; criado_por: string | null; criado_em: string; atualizado_em: string
}
type It = {
  id: number; devolucao_id: number; data: string; idmercadoriavariacao: number | null; descricao: string; codigobarras: string | null; iddocumento_entrada: number | null
  nota: string; data_entrada: string | null; quantidade: number; motivo: string; custo_unitario: number | null; lote: string; validade: string | null; observacao: string
  origem: string; origem_ref: string | null; registrado_por: string | null; registrado_em: string
}
const normItem = (r: Record<string, unknown>) => ({ ...r, id: Number(r.id), devolucao_id: Number(r.devolucao_id), quantidade: Number(r.quantidade), custo_unitario: num(r.custo_unitario), idmercadoriavariacao: num(r.idmercadoriavariacao), iddocumento_entrada: num(r.iddocumento_entrada) }) as It
const normDev = (r: Record<string, unknown>) => ({ ...r, id: Number(r.id), idfornecedor: num(r.idfornecedor), valor_resolvido: num(r.valor_resolvido) }) as Dev
const valorItem = (i: It) => (i.custo_unitario === null ? null : r2(i.quantidade * i.custo_unitario))

function resumo(itens: It[]) {
  const semCusto = itens.filter(i => i.custo_unitario === null).length
  return {
    itens: itens.length,
    unidades: itens.reduce((a, i) => a + i.quantidade, 0),
    valor: r2(itens.reduce((a, i) => a + (valorItem(i) ?? 0), 0)),
    sem_custo: semCusto,
    primeira: itens.reduce<string | null>((a, i) => (!a || i.data < a ? i.data : a), null),
  }
}

async function nomesPessoas(db: Supabase, ids: number[]) {
  if (!ids.length) return new Map<number, string>()
  const ps = await db.select<{ _idpessoa: number; nome: string | null; sobrenome: string | null }>('erp_pessoa', `select=_idpessoa,nome,sobrenome&_idpessoa=in.(${ids.join(',')})`)
  return new Map(ps.map(p => [Number(p._idpessoa), [p.nome, p.sobrenome].filter(Boolean).join(' ').trim() || `Fornecedor ${p._idpessoa}`]))
}

export async function avConfig(db: Supabase) {
  const [c] = await db_(db.select<Record<string, unknown>>('av_config', 'select=empresa,fantasia,cnpj,endereco,email,telefone,motivos&limit=1'))
  return c ?? { empresa: '', fantasia: '', cnpj: '', endereco: '', email: '', telefone: '', motivos: ['Avaria'] }
}

/** Lista de devoluções com o resumo de cada uma, mais os totais do painel. */
export async function avLista(db: Supabase, q: URLSearchParams) {
  const st = q.get('status')
  const de = q.get('de'), ate = q.get('ate')
  let filtro = st && (STATUS as readonly string[]).includes(st) ? `&status=eq.${st}` : st === 'pendentes' ? '&status=in.(aberta,aguardando_coleta,enviada)' : ''
  if (de && ISO.test(de)) filtro += `&criado_em=gte.${de}`
  if (ate && ISO.test(ate)) filtro += `&criado_em=lt.${new Date(Date.parse(ate) + 86400_000).toISOString().slice(0, 10)}`
  const devs = (await db_(db.select<Record<string, unknown>>('av_devolucao', `select=*${filtro}&order=id.desc&limit=500`))).map(normDev)
  const itens = devs.length ? (await db_(db.selectAll<Record<string, unknown>>('av_item', `select=*&devolucao_id=in.(${devs.map(d => d.id).join(',')})`))).map(normItem) : []
  const porDev = new Map<number, It[]>()
  for (const i of itens) porDev.set(i.devolucao_id, [...(porDev.get(i.devolucao_id) ?? []), i])
  const rows = devs.map(d => ({ ...d, ...resumo(porDev.get(d.id) ?? []) }))

  // Painel: valor por situação, por fornecedor e por motivo; produtos que mais voltam.
  const ativos = rows.filter(r => r.status !== 'cancelada')
  const soma = (rs: typeof rows) => ({ devolucoes: rs.length, unidades: rs.reduce((a, r) => a + r.unidades, 0), valor: r2(rs.reduce((a, r) => a + r.valor, 0)) })
  const pendentes = ativos.filter(r => r.status !== 'resolvida')
  const resolvidas = ativos.filter(r => r.status === 'resolvida')
  const recuperado = r2(resolvidas.reduce((a, r) => a + (r.valor_resolvido ?? 0), 0))
  const itensAtivos = itens.filter(i => ativos.some(r => r.id === i.devolucao_id))
  const agrupa = (chave: (i: It) => string) => {
    const m = new Map<string, { nome: string; itens: number; unidades: number; valor: number }>()
    for (const i of itensAtivos) { const k = chave(i); const g = m.get(k) ?? { nome: k, itens: 0, unidades: 0, valor: 0 }; g.itens++; g.unidades += i.quantidade; g.valor = r2(g.valor + (valorItem(i) ?? 0)); m.set(k, g) }
    return [...m.values()].sort((a, b) => b.valor - a.valor || b.unidades - a.unidades)
  }
  const fornDe = new Map(devs.map(d => [d.id, d.fornecedor]))
  const hoje = Date.now()
  return {
    rows,
    painel: {
      total: soma(ativos), pendentes: soma(pendentes), resolvidas: { ...soma(resolvidas), recuperado, perda: r2(soma(resolvidas).valor - recuperado) },
      aguardando_coleta: soma(ativos.filter(r => r.status === 'aguardando_coleta' || r.status === 'aberta')),
      enviadas_sem_desfecho: soma(ativos.filter(r => r.status === 'enviada')),
      mais_antiga_pendente_dias: pendentes.length ? Math.floor((hoje - Math.min(...pendentes.map(p => Date.parse(p.criado_em)))) / 86400_000) : null,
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
  const its = itens.map(normItem).map(i => ({ ...i, valor: valorItem(i) }))
  return { devolucao: { ...normDev(d), ...resumo(its) }, itens: its, historico, config }
}

/** Entradas recentes de um produto (para escolher a NF e o custo) e o fornecedor de cada uma. */
export async function avEntradas(db: Supabase, idvar: number) {
  const rows = await db.select<{ iddocumento: number; datahora: string; idfornecedor: number | null; qtdestoque: number | null; custo_unitario: number | null; valunitarioliquido: number | null; lote: string | null; dtvalidade: string | null }>('vw_compra_item',
    `select=iddocumento,datahora,idfornecedor,qtdestoque,custo_unitario,valunitarioliquido,lote,dtvalidade&idmercadoriavariacao=eq.${idvar}&order=datahora.desc&limit=8`)
  const docs = [...new Set(rows.map(r => Number(r.iddocumento)))]
  const [nums, nomes] = await Promise.all([
    docs.length ? db.select<{ _iddocumento: number; numero: string | null }>('erp_documento', `select=_iddocumento,numero&_iddocumento=in.(${docs.join(',')})`) : Promise.resolve([]),
    nomesPessoas(db, [...new Set(rows.map(r => Number(r.idfornecedor)).filter(n => n > 0))]),
  ])
  const numero = new Map(nums.map(n => [Number(n._iddocumento), n.numero]))
  return {
    entradas: rows.map(r => ({
      iddocumento: Number(r.iddocumento), numero: numero.get(Number(r.iddocumento)) ?? null, datahora: r.datahora,
      idfornecedor: num(r.idfornecedor), fornecedor: r.idfornecedor ? nomes.get(Number(r.idfornecedor)) ?? null : null,
      qtd: num(r.qtdestoque), custo: num(r.custo_unitario) ?? num(r.valunitarioliquido), lote: r.lote ?? '', validade: r.dtvalidade ? String(r.dtvalidade).slice(0, 10) : null,
    })),
  }
}

/** Avarias anotadas nas conferências de recebimento que ainda não entraram no controle. */
export async function avDoRecebimento(db: Supabase) {
  const conts = await db.select<{ auditoria_id: number; chave_item: string; idmercadoriavariacao: number | null; avariado: number; observacao: string; contado_por: string | null; contado_em: string }>('rec_contagem',
    'select=auditoria_id,chave_item,idmercadoriavariacao,avariado,observacao,contado_por,contado_em&avariado=gt.0&order=contado_em.desc&limit=500').catch(() => [])
  if (!conts.length) return { pendentes: [] }
  const refs = conts.map(c => `${c.auditoria_id}:${c.chave_item}`)
  const ja = new Set<string>()
  for (let k = 0; k < refs.length; k += 100) {
    const lote = refs.slice(k, k + 100).map(r => `"${r.replace(/"/g, '')}"`).join(',')
    for (const x of await db_(db.select<{ origem_ref: string }>('av_item', `select=origem_ref&origem_ref=in.(${encodeURIComponent(lote)})`))) ja.add(x.origem_ref)
  }
  const novos = conts.filter(c => !ja.has(`${c.auditoria_id}:${c.chave_item}`))
  if (!novos.length) return { pendentes: [] }
  const auds = [...new Set(novos.map(c => Number(c.auditoria_id)))]
  const ids = [...new Set(novos.map(c => Number(c.idmercadoriavariacao)).filter(n => n > 0))]
  const [notas, titulos, vars] = await Promise.all([
    db.select<{ auditoria_id: number; numero: string | null; emit_nome: string | null; emissao: string | null; dados: { itens?: { cprod?: string; ean?: string | null; descricao?: string; lotes?: { lote: string; validade: string | null }[] }[] } }>('rec_nota', `select=auditoria_id,numero,emit_nome,emissao,dados&auditoria_id=in.(${auds.join(',')})`),
    db.select<{ id: number; titulo: string }>('rec_auditoria', `select=id,titulo&id=in.(${auds.join(',')})`),
    ids.length ? db.select<{ _idmercadoriavariacao: number; idmercadoria: number | null; codigobarras: string | null }>('erp_mercadoria_variacao', `select=_idmercadoriavariacao,idmercadoria,codigobarras&_idmercadoriavariacao=in.(${ids.join(',')})`) : Promise.resolve([]),
  ])
  const mercs = [...new Set(vars.map(v => Number(v.idmercadoria)).filter(n => n > 0))]
  const ms = mercs.length ? await db.select<{ _idmercadoria: number; descricao: string | null }>('erp_mercadoria', `select=_idmercadoria,descricao&_idmercadoria=in.(${mercs.join(',')})`) : []
  const nomeM = new Map(ms.map(m => [Number(m._idmercadoria), m.descricao]))
  const varInfo = new Map(vars.map(v => [Number(v._idmercadoriavariacao), { nome: nomeM.get(Number(v.idmercadoria)) ?? null, ean: v.codigobarras }]))
  const tit = new Map(titulos.map(t => [Number(t.id), t.titulo]))
  return {
    pendentes: novos.map(c => {
      const ns = notas.filter(n => Number(n.auditoria_id) === Number(c.auditoria_id))
      const cprod = c.chave_item.split('|').pop() ?? ''
      const doXml = ns.flatMap(n => n.dados?.itens ?? []).find(i => i.cprod === cprod)
      const v = c.idmercadoriavariacao ? varInfo.get(Number(c.idmercadoriavariacao)) : undefined
      return {
        ref: `${c.auditoria_id}:${c.chave_item}`, auditoria_id: Number(c.auditoria_id), conferencia: tit.get(Number(c.auditoria_id)) ?? `Conferência ${c.auditoria_id}`,
        idmercadoriavariacao: num(c.idmercadoriavariacao), descricao: v?.nome ?? doXml?.descricao ?? c.chave_item, codigobarras: v?.ean ?? doXml?.ean ?? null,
        quantidade: Number(c.avariado), observacao: c.observacao, contado_por: c.contado_por, contado_em: c.contado_em,
        lote: doXml?.lotes?.[0]?.lote ?? '', validade: doXml?.lotes?.[0]?.validade?.slice(0, 10) ?? null,
        nota: ns.map(n => n.numero).filter(Boolean).join(', '), fornecedor: ns.find(n => n.emit_nome)?.emit_nome ?? null, data_entrada: ns[0]?.emissao ?? null,
      }
    }),
  }
}

async function historico(db: Supabase, devolucao_id: number, acao: string, detalhe: string, por: string) {
  await db_(db.insert('av_historico', { devolucao_id, acao, detalhe: detalhe.slice(0, 1000), por }))
}
async function devolucao(db: Supabase, id: number) {
  const [d] = await db_(db.select<Record<string, unknown>>('av_devolucao', `select=*&id=eq.${id}`))
  if (!d) throw new AvErro('Devolução não encontrada.')
  return normDev(d)
}
const editavel = (d: Dev) => { if (d.status !== 'aberta' && d.status !== 'aguardando_coleta') throw new AvErro('Esta devolução já foi enviada ao fornecedor: os produtos não podem mais ser alterados. Reabra se precisar corrigir.') }
const qtdOk = (v: unknown) => { const n = Number(String(v ?? '').replace(',', '.')); if (!Number.isFinite(n) || n <= 0) throw new AvErro('Quantidade precisa ser maior que zero.'); return Math.round(n * 1000) / 1000 }
const custoOk = (v: unknown) => { if (v === null || v === undefined || v === '') return null; const n = Number(String(v).replace(',', '.')); if (!Number.isFinite(n) || n < 0) throw new AvErro('Custo inválido.'); return n }
const dataOk = (v: unknown) => (typeof v === 'string' && ISO.test(v) ? v : new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10))

function camposItem(b: Record<string, unknown>) {
  const descricao = txt(b.descricao, 300); if (!descricao) throw new AvErro('Informe o produto.')
  const motivo = txt(b.motivo, 80); if (!motivo) throw new AvErro('Informe o motivo.')
  return {
    data: dataOk(b.data), idmercadoriavariacao: idOk(b.idmercadoriavariacao), descricao, codigobarras: txt(b.codigobarras, 20) || null,
    iddocumento_entrada: idOk(b.iddocumento_entrada), nota: txt(b.nota, 60), data_entrada: typeof b.data_entrada === 'string' && b.data_entrada ? b.data_entrada : null,
    quantidade: qtdOk(b.quantidade), motivo, custo_unitario: custoOk(b.custo_unitario), lote: txt(b.lote, 60),
    validade: typeof b.validade === 'string' && ISO.test(b.validade) ? b.validade : null, observacao: txt(b.observacao, 500),
  }
}

/** Devolução aberta do fornecedor (ou uma nova). */
async function abertaDo(db: Supabase, fornecedor: string, idfornecedor: number | null, por: string) {
  const filtro = idfornecedor ? `idfornecedor=eq.${idfornecedor}` : `fornecedor=eq.${encodeURIComponent(fornecedor)}`
  const [d] = await db_(db.select<{ id: number }>('av_devolucao', `select=id&${filtro}&status=eq.aberta&order=id.desc&limit=1`))
  if (d) return Number(d.id)
  const [n] = await db_(db.insert<{ id: number }>('av_devolucao', { fornecedor: fornecedor.slice(0, 200), idfornecedor, criado_por: por }))
  await historico(db, Number(n.id), 'criada', `Devolução para ${fornecedor}`, por)
  return Number(n.id)
}

/** Ações (POST /api/dash/av/{acao}). Só gravam nas tabelas av_*. */
export async function avAcao(db: Supabase, acao: string, b: Record<string, unknown>, quem: string | null) {
  const por = (quem ?? 'desconhecido').slice(0, 120)
  switch (acao) {
    case 'config': {
      const motivos = Array.isArray(b.motivos) ? [...new Set(b.motivos.map(m => txt(m, 80)).filter(Boolean))].slice(0, 30) : undefined
      if (motivos && !motivos.length) throw new AvErro('Deixe pelo menos um motivo.')
      await db_(db.upsert('av_config', [{
        id: true, empresa: txt(b.empresa, 200), fantasia: txt(b.fantasia, 200), cnpj: txt(b.cnpj, 30), endereco: txt(b.endereco, 300),
        email: txt(b.email, 200), telefone: txt(b.telefone, 60), ...(motivos ? { motivos } : {}), atualizado_por: por, atualizado_em: new Date().toISOString(),
      }], 'id'))
      return { ok: true }
    }
    case 'criar': {
      const fornecedor = txt(b.fornecedor, 200); if (!fornecedor) throw new AvErro('Informe o fornecedor.')
      const idf = idOk(b.idfornecedor)
      const [n] = await db_(db.insert<{ id: number }>('av_devolucao', { fornecedor, idfornecedor: idf, estoquista: txt(b.estoquista, 120), criado_por: por, observacao: txt(b.observacao, 1000) }))
      await historico(db, Number(n.id), 'criada', `Devolução para ${fornecedor}`, por)
      return { ok: true, id: Number(n.id) }
    }
    case 'item': {
      // Novo produto: numa devolução indicada ou na devolução aberta do fornecedor (cria se não houver).
      const c = camposItem(b)
      let id = idOk(b.devolucao_id)
      if (!id) {
        const forn = txt(b.fornecedor, 200); if (!forn) throw new AvErro('Informe o fornecedor.')
        id = await abertaDo(db, forn, idOk(b.idfornecedor), por)
      }
      editavel(await devolucao(db, id))
      const [n] = await db_(db.insert<{ id: number }>('av_item', { ...c, devolucao_id: id, origem: 'manual', registrado_por: por }))
      await historico(db, id, 'produto incluído', `${c.descricao}: ${c.quantidade} (${c.motivo})`, por)
      await db_(db.patch('av_devolucao', `id=eq.${id}`, { atualizado_em: new Date().toISOString() }))
      return { ok: true, id: Number(n.id), devolucao_id: id }
    }
    case 'item-editar': {
      const item = idOk(b.id); if (!item) throw new AvErro('Produto inválido.')
      const [it] = await db_(db.select<Record<string, unknown>>('av_item', `select=*&id=eq.${item}`)); if (!it) throw new AvErro('Produto não encontrado.')
      const ant = normItem(it); editavel(await devolucao(db, ant.devolucao_id))
      const c = camposItem({ ...ant, ...b })
      await db_(db.patch('av_item', `id=eq.${item}`, c))
      const mud = (['quantidade', 'motivo', 'nota', 'custo_unitario', 'data', 'lote', 'validade', 'observacao'] as const).filter(k => String(ant[k] ?? '') !== String(c[k] ?? '')).map(k => `${k}: ${ant[k] ?? '—'} → ${c[k] ?? '—'}`)
      if (mud.length) await historico(db, ant.devolucao_id, 'produto alterado', `${ant.descricao}: ${mud.join('; ')}`, por)
      return { ok: true }
    }
    case 'item-excluir': {
      const item = idOk(b.id); if (!item) throw new AvErro('Produto inválido.')
      const [it] = await db_(db.select<Record<string, unknown>>('av_item', `select=*&id=eq.${item}`)); if (!it) throw new AvErro('Produto não encontrado.')
      const ant = normItem(it); editavel(await devolucao(db, ant.devolucao_id))
      await db_(db.deleteWhere('av_item', `id=eq.${item}`))
      await historico(db, ant.devolucao_id, 'produto retirado', `${ant.descricao}: ${ant.quantidade} (${ant.motivo})`, por)
      return { ok: true }
    }
    case 'importar': {
      // Avarias das conferências de recebimento → devolução aberta do fornecedor de cada nota.
      const refs = Array.isArray(b.refs) ? new Set(b.refs.map(String)) : null
      const motivo = txt(b.motivo, 80) || 'Avaria'
      const { pendentes } = await avDoRecebimento(db)
      const escolhidos = pendentes.filter(p => !refs || refs.has(p.ref))
      if (!escolhidos.length) throw new AvErro('Nenhuma avaria nova nas conferências de recebimento.')
      // Custo: o da última entrada do produto no ERP (a mesma nota, quando já lançada).
      let n = 0
      for (const p of escolhidos) {
        let custo: number | null = null, iddoc: number | null = null, idf: number | null = null, fornecedor = p.fornecedor ?? 'Fornecedor não identificado'
        if (p.idmercadoriavariacao) {
          const { entradas } = await avEntradas(db, p.idmercadoriavariacao)
          const e = entradas.find(x => p.nota && x.numero && p.nota.split(', ').includes(String(x.numero))) ?? entradas[0]
          if (e) { custo = e.custo; iddoc = p.nota && e.numero && p.nota.split(', ').includes(String(e.numero)) ? e.iddocumento : null; idf = e.idfornecedor; if (!p.fornecedor && e.fornecedor) fornecedor = e.fornecedor }
        }
        const dev = await abertaDo(db, fornecedor, idf, por)
        try {
          await db_(db.insert('av_item', {
            devolucao_id: dev, data: (p.contado_em ?? '').slice(0, 10) || dataOk(null), idmercadoriavariacao: p.idmercadoriavariacao, descricao: String(p.descricao).slice(0, 300),
            codigobarras: p.codigobarras, iddocumento_entrada: iddoc, nota: p.nota.slice(0, 60), data_entrada: p.data_entrada, quantidade: p.quantidade, motivo,
            custo_unitario: custo, lote: String(p.lote).slice(0, 60), validade: p.validade && ISO.test(p.validade) ? p.validade : null, observacao: (p.observacao ?? '').slice(0, 500), origem: 'recebimento', origem_ref: p.ref, registrado_por: p.contado_por ?? por,
          }))
          await historico(db, dev, 'produto incluído', `${p.descricao}: ${p.quantidade} (da conferência de recebimento #${p.auditoria_id})`, por)
          n++
        } catch (e) { if (!(e instanceof AvErro && /duplicate|unique/i.test(e.message))) throw e }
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
      // Estoquista, motorista, NF de devolução e observação (sem mudar a situação).
      const id = idOk(b.id); if (!id) throw new AvErro('Devolução inválida.')
      const d = await devolucao(db, id)
      const novo = { estoquista: txt(b.estoquista ?? d.estoquista, 120), motorista: txt(b.motorista ?? d.motorista, 120), nf_devolucao: txt(b.nf_devolucao ?? d.nf_devolucao, 60), observacao: txt(b.observacao ?? d.observacao, 1000) }
      const mud = (Object.keys(novo) as (keyof typeof novo)[]).filter(k => novo[k] !== d[k])
      if (!mud.length) return { ok: true, sem_mudanca: true }
      await db_(db.patch('av_devolucao', `id=eq.${id}`, { ...novo, atualizado_em: new Date().toISOString() }))
      await historico(db, id, 'dados alterados', mud.map(k => `${k}: ${d[k] || '—'} → ${novo[k] || '—'}`).join('; '), por)
      return { ok: true }
    }
    case 'excluir': {
      const id = idOk(b.id); if (!id) throw new AvErro('Devolução inválida.')
      const d = await devolucao(db, id)
      if (d.status === 'enviada' || d.status === 'resolvida') {
        if (txt(b.confirmacao, 20).toUpperCase() !== 'EXCLUIR') throw new AvErro('Esta devolução já foi enviada ao fornecedor. Para excluir, digite EXCLUIR na confirmação.')
      }
      await db_(db.deleteWhere('av_devolucao', `id=eq.${id}`))
      return { ok: true }
    }
    default: throw new AvErro('Ação desconhecida.')
  }
}
