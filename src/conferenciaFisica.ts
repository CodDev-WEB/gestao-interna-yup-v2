// Conferência física de estoque (Estoque → Conferência física).
// Compara a contagem feita na loja com o saldo do ERP no mesmo instante. Só LÊ o espelho do ERP no Supabase (a mesma
// cópia que o resto do sistema usa) e grava apenas nas tabelas próprias do módulo (cf_conferencia, cf_item, cf_alteracao).
// Não usa a API do ERP e não grava nada no ERP nem nas tabelas do espelho (erp_*).
// As regras de cálculo, recontagem, finalização e correção ficam nas funções SQL da migração 20261230000000.

import { SupabaseError, type Supabase } from './supabase/client'

export class CfErro extends Error {}

const FALTA = 'A conferência física ainda não foi instalada no banco. Rode no SQL Editor do Supabase o arquivo 20261230000000_conferencia_fisica.sql.'
const ISO = /^\d{4}-\d{2}-\d{2}$/
const SITUACOES = ['conforme', 'falta', 'sobra', 'pendente', 'sem_saldo'] as const
const STATUS = ['nao_iniciada', 'em_andamento', 'finalizada', 'finalizada_divergencias'] as const

/** Erros do banco: tabela/função ausente vira o aviso de instalação; recusa das regras (RAISE) vira mensagem limpa. */
function traduz(e: unknown): never {
  if (e instanceof SupabaseError) {
    if (/cf_|PGRST20[25]|42P01|42883/.test(e.message) && /does not exist|Could not find|PGRST20[25]|42P01|42883/.test(e.message)) throw new CfErro(FALTA)
    if (e.status === 400) throw new CfErro(e.message.replace(/^Supabase \d+: /, ''))
  }
  throw e
}
const db_ = <T>(p: Promise<T>) => p.catch(traduz)

const num = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v))
const idOk = (v: unknown) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null }
const lista = (v: unknown) => (Array.isArray(v) ? v.map(idOk).filter((x): x is number => x !== null).slice(0, 3000) : [])

type Item = {
  id: number; conferencia_id: number; idmercadoriavariacao: number; descricao: string | null; codigobarras: string | null; grupo: string | null; setor: string | null
  idfornecedor: number | null; fornecedor: string | null; iddocumento_entrada: number | null; nota: string | null; data_entrada: string | null; qtd_recebida: number | null
  qtd_fisica: number | null; contado_em: string | null; contado_por: string | null; qtd_esperada: number | null; saldo_fonte: string | null; saldo_provisorio: boolean
  custo_unitario: number | null; titulo: string; status: string; conferencia_criada_em: string; finalizado_em: string | null
  vendido_qtd?: number | null; vendido_valor?: number | null; devolvido_qtd?: number | null; vendas_qtd_docs?: number | null
  saldo_antes_entrada?: number | null; deveria_ter?: number | null; outras_mov?: number | null; entrada_anterior_em?: string | null; entrada_anterior_qtd?: number | null
  saldo_antes_anterior?: number | null; vendido_entre_entradas?: number | null; entradas_12m?: number | null; qtd_entrada_12m?: number | null
  situacao: typeof SITUACOES[number]; diferenca: number | null; valor_diferenca: number | null
}
const normaliza = (r: Record<string, unknown>) => ({
  ...r, qtd_recebida: num(r.qtd_recebida), qtd_fisica: num(r.qtd_fisica), qtd_esperada: num(r.qtd_esperada), custo_unitario: num(r.custo_unitario),
  diferenca: num(r.diferenca), valor_diferenca: num(r.valor_diferenca),
  vendido_qtd: num(r.vendido_qtd), vendido_valor: num(r.vendido_valor), devolvido_qtd: num(r.devolvido_qtd), vendas_qtd_docs: num(r.vendas_qtd_docs),
  saldo_antes_entrada: num(r.saldo_antes_entrada), deveria_ter: num(r.deveria_ter), outras_mov: num(r.outras_mov), entrada_anterior_qtd: num(r.entrada_anterior_qtd),
  saldo_antes_anterior: num(r.saldo_antes_anterior), vendido_entre_entradas: num(r.vendido_entre_entradas), entradas_12m: num(r.entradas_12m), qtd_entrada_12m: num(r.qtd_entrada_12m),
}) as Item

/** Opções para criar uma conferência: notas de entrada recentes, fornecedores, grupos e setores. */
export async function cfOpcoes(db: Supabase, hoje: string) {
  const desde = new Date(Date.parse(hoje + 'T12:00:00Z') - 180 * 86400_000).toISOString().slice(0, 10)
  const docs = await db.selectAll<{ _iddocumento: number; numero: string | null; datahora: string; idpessoa: number | null }>('erp_documento',
    `select=_iddocumento,numero,datahora,idpessoa&tipomovimento=eq.E&tipomovimentofinanceiro=eq.P&status=eq.E&modelo=neq.TM&sync_deleted_at=is.null&datahora=gte.${desde}&order=datahora.desc`)
  const pessoas = [...new Set(docs.map(d => d.idpessoa).filter((x): x is number => !!x))]
  const [unif, grupos, setores] = await Promise.all([
    pessoas.length ? db.select<{ idpessoa: number; idprincipal: number }>('fornecedor_unificado', `select=idpessoa,idprincipal&idpessoa=in.(${pessoas.join(',')})`).catch(() => []) : [],
    db.select<{ _idgrupo: number; descricao: string }>('erp_mercadoria_grupo', 'select=_idgrupo,descricao&sync_deleted_at=is.null&order=descricao.asc'),
    db.select<{ nome: string }>('cad_setor_comercial_lista', 'select=nome&order=nome.asc').catch(() => []),
  ])
  const principal = new Map(unif.map(u => [Number(u.idpessoa), Number(u.idprincipal)]))
  const ids = [...new Set([...pessoas, ...principal.values()])]
  const nomes = ids.length ? await db.select<{ _idpessoa: number; nome: string | null; sobrenome: string | null }>('erp_pessoa', `select=_idpessoa,nome,sobrenome&_idpessoa=in.(${ids.join(',')})`) : []
  const nome = new Map(nomes.map(p => [Number(p._idpessoa), [p.nome, p.sobrenome].filter(Boolean).join(' ').trim() || `Fornecedor ${p._idpessoa}`]))
  const forn = (id: number | null) => (id ? principal.get(id) ?? id : null)
  const fornecedores = new Map<number, string>()
  for (const d of docs) { const f = forn(d.idpessoa); if (f) fornecedores.set(f, nome.get(f) ?? `Fornecedor ${f}`) }
  return {
    notas: docs.slice(0, 400).map(d => ({ id: Number(d._iddocumento), numero: d.numero, datahora: d.datahora, fornecedor: nome.get(forn(d.idpessoa) ?? 0) ?? null, idfornecedor: forn(d.idpessoa) })),
    fornecedores: [...fornecedores].map(([id, n]) => ({ id, nome: n })).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')),
    grupos: grupos.map(g => ({ id: Number(g._idgrupo), nome: g.descricao })),
    setores: setores.map(s => s.nome),
  }
}

/** Lista de conferências com o resumo de cada uma. */
export async function cfLista(db: Supabase, q: URLSearchParams) {
  const st = q.get('status')
  const filtro = st && (STATUS as readonly string[]).includes(st) ? `&status=eq.${st}` : ''
  const rows = await db_(db.select<Record<string, unknown>>('cf_conferencia_v', `select=*${filtro}&order=id.desc&limit=300`))
  return { rows }
}

/** Itens sem nome (a variação do ERP vem com descrição em branco): busca o nome no cadastro da mercadoria e grava no
 *  próprio item da conferência (tabela cf_item, do módulo). Independe da versão da função cf_criar no banco. */
async function completarNomes(db: Supabase, itens: Record<string, unknown>[]) {
  const faltam = [...new Set(itens.filter(i => !String(i.descricao ?? '').trim()).map(i => Number(i.idmercadoriavariacao)))].slice(0, 3000)
  if (!faltam.length) return itens
  const vars: { _idmercadoriavariacao: number; idmercadoria: number | null }[] = []
  for (let k = 0; k < faltam.length; k += 300) vars.push(...await db.select<{ _idmercadoriavariacao: number; idmercadoria: number | null }>('erp_mercadoria_variacao', `select=_idmercadoriavariacao,idmercadoria&_idmercadoriavariacao=in.(${faltam.slice(k, k + 300).join(',')})`))
  const mercs = [...new Set(vars.map(v => Number(v.idmercadoria)).filter(n => Number.isSafeInteger(n) && n > 0))]
  const ms: { _idmercadoria: number; descricao: string | null }[] = []
  for (let k = 0; k < mercs.length; k += 300) ms.push(...await db.select<{ _idmercadoria: number; descricao: string | null }>('erp_mercadoria', `select=_idmercadoria,descricao&_idmercadoria=in.(${mercs.slice(k, k + 300).join(',')})`))
  const porMerc = new Map(ms.map(m => [Number(m._idmercadoria), m.descricao?.trim() || null]))
  const nome = new Map(vars.map(v => [Number(v._idmercadoriavariacao), porMerc.get(Number(v.idmercadoria)) ?? null]))
  const ids = itens.filter(i => !String(i.descricao ?? '').trim() && nome.get(Number(i.idmercadoriavariacao))).map(i => Number(i.id))
  for (let k = 0; k < ids.length; k += 8) {
    await Promise.all(ids.slice(k, k + 8).map(id => {
      const it = itens.find(i => Number(i.id) === id)!
      return db.patch('cf_item', `id=eq.${id}`, { descricao: nome.get(Number(it.idmercadoriavariacao)) }).catch(() => undefined)
    }))
  }
  return itens.map(i => String(i.descricao ?? '').trim() ? i : { ...i, descricao: nome.get(Number(i.idmercadoriavariacao)) ?? i.descricao })
}

/** Uma conferência: recalcula as esperadas (se aberta) e devolve itens, histórico e a última leitura do estoque do ERP. */
/** Análise de entrada e venda de cada item (só leitura do espelho do ERP):
 *  - saldo antes da entrada mais recente: o "saldo anterior" do movimento de estoque que aquela nota gerou (o que restou
 *    das entradas anteriores quando a mercadoria chegou);
 *  - entrada anterior: data, quantidade, saldo antes dela e quanto foi vendido até a entrada mais recente;
 *  - vendido no período: da entrada mais recente até a contagem (ou até agora), menos devoluções de clientes;
 *  - deveria ter = saldo antes da entrada + recebido − vendido; outras movimentações = esperada (ERP) − deveria ter
 *    (ajustes, perdas, transferências, trocas: tudo o que mexeu no estoque e não é compra nem venda). */
async function comAnalise(db: Supabase, itens: Record<string, unknown>[]) {
  const comEntrada = itens.filter(i => i.data_entrada)
  if (!comEntrada.length) return { itens, vendas_ate: null as string | null }
  const ids = [...new Set(comEntrada.map(i => Number(i.idmercadoriavariacao)))]
  const t = (s: string) => Date.parse(s), r3 = (n: number) => Math.round(n * 1000) / 1000
  const maisRecente = comEntrada.map(i => String(i.data_entrada)).sort().at(-1)!
  const umAnoAntes = new Date(t(comEntrada.map(i => String(i.data_entrada)).sort()[0]) - 400 * 86400_000).toISOString()

  // Entradas de cada produto (para achar a anterior).
  type E = { iddocumento: number; idmercadoriavariacao: number; datahora: string; qtdestoque: number }
  const entradas: E[] = []
  for (let k = 0; k < ids.length; k += 150) entradas.push(...await db.selectAll<E>('vw_compra_item',
    `select=iddocumento,idmercadoriavariacao,datahora,qtdestoque&idmercadoriavariacao=in.(${ids.slice(k, k + 150).join(',')})&datahora=gte.${encodeURIComponent(umAnoAntes)}&datahora=lte.${encodeURIComponent(maisRecente)}`).catch(() => [] as E[]))
  const porProdEnt = new Map<number, Map<number, { doc: number; datahora: string; qtd: number }>>()
  for (const e of entradas) {
    const k = Number(e.idmercadoriavariacao), m = porProdEnt.get(k) ?? porProdEnt.set(k, new Map()).get(k)!
    const x = m.get(Number(e.iddocumento)) ?? { doc: Number(e.iddocumento), datahora: e.datahora, qtd: 0 }
    x.qtd += Number(e.qtdestoque ?? 0); m.set(Number(e.iddocumento), x)
  }
  const anterior = new Map<number, { doc: number; datahora: string; qtd: number; qtd_12m: number; entradas_12m: number }>()
  for (const i of comEntrada) {
    const lista = [...(porProdEnt.get(Number(i.idmercadoriavariacao))?.values() ?? [])]
    const atual = t(String(i.data_entrada)), doc = Number(i.iddocumento_entrada)
    const antes = lista.filter(e => e.doc !== doc && t(e.datahora) < atual).sort((a, b) => t(b.datahora) - t(a.datahora))
    const ano = lista.filter(e => t(e.datahora) >= atual - 365 * 86400_000)
    if (antes[0]) anterior.set(Number(i.id), { ...antes[0], qtd_12m: r3(ano.reduce((a, e) => a + e.qtd, 0)), entradas_12m: ano.length })
    else anterior.set(Number(i.id), { doc: 0, datahora: '', qtd: 0, qtd_12m: r3(ano.reduce((a, e) => a + e.qtd, 0)), entradas_12m: ano.length })
  }

  // Saldo antes de cada nota (entrada mais recente e anterior), pelo movimento de estoque que a nota gerou.
  const docs = [...new Set([...comEntrada.map(i => Number(i.iddocumento_entrada)), ...[...anterior.values()].map(a => a.doc)].filter(d => d > 0))]
  type H = { _iddocumento: number; idmercadoriavariacao: number; _idhistorico: number; qtdsaldoatual: number }
  const hist: H[] = []
  for (let k = 0; k < docs.length; k += 150) hist.push(...await db.selectAll<H>('erp_mercadoria_estoque_historico',
    `select=_iddocumento,idmercadoriavariacao,_idhistorico,qtdsaldoatual&_iddocumento=in.(${docs.slice(k, k + 150).join(',')})&idmercadoriavariacao=in.(${ids.join(',')})&_idlocalestoque=eq.1&sync_deleted_at=is.null`).catch(() => [] as H[]))
  const saldoAntes = new Map<string, { h: number; s: number }>()
  for (const h of hist) {
    const k = `${h._iddocumento}:${h.idmercadoriavariacao}`, cur = saldoAntes.get(k)
    if (!cur || Number(h._idhistorico) < cur.h) saldoAntes.set(k, { h: Number(h._idhistorico), s: Number(h.qtdsaldoatual) })
  }
  const sa = (doc: number, id: number) => saldoAntes.get(`${doc}:${id}`)?.s ?? null

  // Vendas e devoluções desde a entrada anterior mais antiga.
  const inicio = [...comEntrada.map(i => String(i.data_entrada)), ...[...anterior.values()].map(a => a.datahora).filter(Boolean)].sort()[0]
  type V = { iddocumento: number; idmercadoriavariacao: number; datahora: string; qtd: number; valtotalliquido: number }
  const vendas: V[] = [], devol: V[] = []
  for (let k = 0; k < ids.length; k += 150) {
    const f = `idmercadoriavariacao=in.(${ids.slice(k, k + 150).join(',')})&datahora=gte.${encodeURIComponent(inicio)}`
    const [v, d] = await Promise.all([
      db.selectAll<V>('vw_venda_item', `select=iddocumento,idmercadoriavariacao,datahora,qtd,valtotalliquido&${f}`),
      db.selectAll<V>('vw_devolucao_item', `select=iddocumento,idmercadoriavariacao,datahora,qtd,valtotalliquido&${f}`).catch(() => [] as V[]),
    ])
    vendas.push(...v); devol.push(...d)
  }
  const [ult] = await db.select<{ datahora: string }>('vw_venda_item', 'select=datahora&order=datahora.desc&limit=1').catch(() => [])
  const porId = (lista: V[]) => { const m = new Map<number, V[]>(); for (const x of lista) { const k = Number(x.idmercadoriavariacao); (m.get(k) ?? m.set(k, []).get(k)!).push(x) } return m }
  const pv = porId(vendas), pd = porId(devol), agora = new Date().toISOString()
  const janela = (id: number, de: number, ate: number, fimAberto: boolean) => {
    const dentro = (x: V) => { const h = t(x.datahora); return h >= de && (fimAberto ? h <= ate : h < ate) }
    const v = (pv.get(id) ?? []).filter(dentro), d = (pd.get(id) ?? []).filter(dentro)
    const soma = (l: V[], c: 'qtd' | 'valtotalliquido') => l.reduce((a, x) => a + Number(x[c] ?? 0), 0)
    return { qtd: r3(soma(v, 'qtd') - soma(d, 'qtd')), valor: Math.round((soma(v, 'valtotalliquido') - soma(d, 'valtotalliquido')) * 100) / 100, docs: new Set(v.map(x => x.iddocumento)).size, devolvido: r3(soma(d, 'qtd')) }
  }
  return {
    vendas_ate: ult?.datahora ?? null,
    itens: itens.map(i => {
      if (!i.data_entrada) return { ...i, vendido_qtd: null, vendido_valor: null, vendas_qtd_docs: null, devolvido_qtd: null }
      const id = Number(i.idmercadoriavariacao), ini = t(String(i.data_entrada)), fim = t(String(i.contado_em ?? agora))
      const per = janela(id, ini, fim, true)
      const antesEnt = sa(Number(i.iddocumento_entrada), id)
      const recebido = i.qtd_recebida === null || i.qtd_recebida === undefined ? null : Number(i.qtd_recebida)
      const deveria = antesEnt === null || recebido === null ? null : r3(antesEnt + recebido - per.qtd)
      const esperada = i.qtd_esperada === null || i.qtd_esperada === undefined || i.qtd_fisica === null || i.qtd_fisica === undefined ? null : Number(i.qtd_esperada)
      const ant = anterior.get(Number(i.id))
      const antInfo = ant && ant.doc ? (() => {
        const v = janela(id, t(ant.datahora), ini, false)
        return { entrada_anterior_em: ant.datahora, entrada_anterior_qtd: r3(ant.qtd), saldo_antes_anterior: sa(ant.doc, id), vendido_entre_entradas: v.qtd }
      })() : { entrada_anterior_em: null, entrada_anterior_qtd: null, saldo_antes_anterior: null, vendido_entre_entradas: null }
      return {
        ...i, vendido_qtd: per.qtd, vendido_valor: per.valor, vendas_qtd_docs: per.docs, devolvido_qtd: per.devolvido,
        saldo_antes_entrada: antesEnt, deveria_ter: deveria, outras_mov: deveria === null || esperada === null ? null : r3(esperada - deveria),
        entradas_12m: ant?.entradas_12m ?? null, qtd_entrada_12m: ant?.qtd_12m ?? null, ...antInfo,
      }
    }),
  }
}

/** Observação (justificativa) do colaborador em cada item: a última registrada em cf_alteracao (campo observacao_item).
 *  Cada mudança fica no histórico com quem escreveu e quando; texto vazio apaga a observação. */
async function comObservacoes(db: Supabase, itens: Record<string, unknown>[]) {
  const ids = itens.map(i => Number(i.id)).filter(n => n > 0)
  if (!ids.length) return itens
  type O = { item_id: number; novo: string | null; por: string | null; em: string }
  const obs: O[] = []
  for (let k = 0; k < ids.length; k += 200) obs.push(...await db.selectAll<O>('cf_alteracao',
    `select=item_id,novo,por,em&campo=eq.observacao_item&item_id=in.(${ids.slice(k, k + 200).join(',')})&order=em.desc,id.desc`).catch(() => [] as O[]))
  const ultima = new Map<number, O>()
  for (const o of obs) if (!ultima.has(Number(o.item_id))) ultima.set(Number(o.item_id), o)
  return itens.map(i => {
    const o = ultima.get(Number(i.id))
    return o && o.novo ? { ...i, observacao: o.novo, observacao_por: o.por, observacao_em: o.em } : { ...i, observacao: null, observacao_por: null, observacao_em: null }
  })
}

export async function cfDetalhe(db: Supabase, id: number) {
  await db_(db.rpc('cf_recalcular', { p_conf: id }))
  const [[conf], itens, alteracoes, sync] = await Promise.all([
    db_(db.select<Record<string, unknown>>('cf_conferencia_v', `select=*&id=eq.${id}`)),
    db_(db.selectAll<Record<string, unknown>>('cf_item_v', `select=*&conferencia_id=eq.${id}&order=descricao.asc,id.asc`)),
    db_(db.select<Record<string, unknown>>('cf_alteracao', `select=*&conferencia_id=eq.${id}&order=em.desc&limit=500`)),
    db.select<{ last_synced_at: string | null }>('sync_state', 'select=last_synced_at&dataset=eq.mercadoria_estoque_historico').catch(() => []),
  ])
  if (!conf) throw new CfErro('Conferência não encontrada.')
  const cv = await comAnalise(db, await comObservacoes(db, await completarNomes(db, itens)))
  return { conferencia: conf, itens: cv.itens.map(normaliza), alteracoes, estoque_lido_em: sync[0]?.last_synced_at ?? null, vendas_ate: cv.vendas_ate }
}

export async function cfMovimentos(db: Supabase, item: number) {
  return db_(db.rpc('cf_movimentos', { p_item: item }))
}

type Grupo = { chave: string; conferidos: number; conformes: number; faltas: number; sobras: number; unidades_falta: number; unidades_sobra: number; valor: number }
const novoGrupo = (chave: string): Grupo => ({ chave, conferidos: 0, conformes: 0, faltas: 0, sobras: 0, unidades_falta: 0, unidades_sobra: 0, valor: 0 })
function soma(g: Grupo, i: Item) {
  if (i.situacao === 'pendente' || i.situacao === 'sem_saldo') return
  g.conferidos++
  if (i.situacao === 'conforme') g.conformes++
  if (i.situacao === 'falta') { g.faltas++; g.unidades_falta += -(i.diferenca ?? 0) }
  if (i.situacao === 'sobra') { g.sobras++; g.unidades_sobra += i.diferenca ?? 0 }
  g.valor += i.valor_diferenca ?? 0
}
const r2 = (n: number) => Math.round(n * 100) / 100
const fecha = (g: Grupo) => ({ ...g, unidades_falta: r2(g.unidades_falta), unidades_sobra: r2(g.unidades_sobra), valor: r2(g.valor), conformidade: g.conferidos ? r2(g.conformes / g.conferidos * 100) : null })

/** Relatório: itens contados no período (data da contagem), com filtros, indicadores, evolução, rankings e detalhe. */
export async function cfRelatorio(db: Supabase, q: URLSearchParams) {
  const de = ISO.test(q.get('de') ?? '') ? q.get('de')! : null, ate = ISO.test(q.get('ate') ?? '') ? q.get('ate')! : null
  if (!de || !ate) throw new CfErro('Informe o período (de e até).')
  if (de > ate) throw new CfErro('A data inicial é depois da final.')
  const ini = `${de}T00:00:00-03:00`, fim = new Date(Date.parse(`${ate}T00:00:00-03:00`) + 86400_000).toISOString()
  const f: string[] = []
  const forn = idOk(q.get('fornecedor')); if (forn) f.push(`idfornecedor=eq.${forn}`)
  const prod = idOk(q.get('produto')); if (prod) f.push(`idmercadoriavariacao=eq.${prod}`)
  const grupo = (q.get('grupo') ?? '').trim(); if (grupo) f.push(`grupo=eq.${encodeURIComponent(grupo)}`)
  const setor = (q.get('setor') ?? '').trim(); if (setor) f.push(`setor=eq.${encodeURIComponent(setor)}`)
  const resp = (q.get('responsavel') ?? '').trim(); if (resp) f.push(`contado_por=eq.${encodeURIComponent(resp)}`)
  const st = q.get('status'); if (st && (STATUS as readonly string[]).includes(st)) f.push(`status=eq.${st}`)
  const conf = idOk(q.get('conferencia')); if (conf) f.push(`conferencia_id=eq.${conf}`)
  const extra = f.length ? '&' + f.join('&') : ''
  const [contados, pendentes] = await Promise.all([
    db_(db.selectAll<Record<string, unknown>>('cf_item_v', `select=*&contado_em=gte.${encodeURIComponent(ini)}&contado_em=lt.${encodeURIComponent(fim)}${extra}&order=contado_em.desc`)),
    db_(db.selectAll<Record<string, unknown>>('cf_item_v', `select=*&qtd_fisica=is.null&conferencia_criada_em=gte.${encodeURIComponent(ini)}&conferencia_criada_em=lt.${encodeURIComponent(fim)}${extra}`)),
  ])
  const cvRel = await comAnalise(db, await comObservacoes(db, await completarNomes(db, contados)))
  let itens = cvRel.itens.map(normaliza)
  const pend = (await comObservacoes(db, await completarNomes(db, pendentes))).map(normaliza)
  const sit = q.get('situacao')
  const total = novoGrupo('total'); itens.forEach(i => soma(total, i))
  const porDia = new Map<string, Grupo>(), porForn = new Map<string, Grupo>(), porGrupo = new Map<string, Grupo>(), porResp = new Map<string, Grupo>()
  const porProd = new Map<number, { id: number; descricao: string | null; codigobarras: string | null; vezes: number; divergencias: number; unidades_falta: number; unidades_sobra: number; valor: number; ultima_divergencia: string | null }>()
  const dia = (s: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Belem' }).format(new Date(s))
  for (const i of itens) {
    const add = (m: Map<string, Grupo>, k: string) => { const g = m.get(k) ?? novoGrupo(k); soma(g, i); m.set(k, g) }
    add(porDia, dia(i.contado_em!)); add(porForn, i.fornecedor ?? 'Sem fornecedor'); add(porGrupo, i.grupo ?? 'Sem grupo'); add(porResp, i.contado_por ?? '—')
    if (i.situacao === 'pendente' || i.situacao === 'sem_saldo') continue
    const p = porProd.get(i.idmercadoriavariacao) ?? { id: i.idmercadoriavariacao, descricao: i.descricao, codigobarras: i.codigobarras, vezes: 0, divergencias: 0, unidades_falta: 0, unidades_sobra: 0, valor: 0, ultima_divergencia: null }
    p.vezes++
    if (i.situacao !== 'conforme') {
      p.divergencias++
      if (i.situacao === 'falta') p.unidades_falta += -(i.diferenca ?? 0); else p.unidades_sobra += i.diferenca ?? 0
      p.valor += i.valor_diferenca ?? 0
      if (!p.ultima_divergencia || i.contado_em! > p.ultima_divergencia) p.ultima_divergencia = i.contado_em
    }
    porProd.set(i.idmercadoriavariacao, p)
  }
  if (sit && (SITUACOES as readonly string[]).includes(sit)) itens = sit === 'pendente' ? pend : itens.filter(i => i.situacao === sit)
  else if (sit === 'divergencia') itens = itens.filter(i => i.situacao === 'falta' || i.situacao === 'sobra')
  else if (sit === 'observacao') itens = itens.filter(i => !!(i as Item & { observacao?: string | null }).observacao)
  const ordena = (m: Map<string, Grupo>) => [...m.values()].map(fecha).sort((a, b) => (b.faltas + b.sobras) - (a.faltas + a.sobras) || a.chave.localeCompare(b.chave))
  const responsaveis = [...new Set(contados.map(c => String(c.contado_por ?? '')).filter(Boolean))].sort()
  return {
    de, ate,
    indicadores: { ...fecha(total), pendentes: pend.length },
    evolucao: [...porDia.values()].map(fecha).sort((a, b) => a.chave.localeCompare(b.chave)),
    fornecedores: ordena(porForn).slice(0, 30),
    grupos: ordena(porGrupo).slice(0, 30),
    responsaveis_resumo: ordena(porResp),
    ranking: [...porProd.values()].filter(p => p.divergencias > 0)
      .map(p => ({ ...p, unidades_falta: r2(p.unidades_falta), unidades_sobra: r2(p.unidades_sobra), valor: r2(p.valor), pct_divergencia: r2(p.divergencias / p.vezes * 100) }))
      .sort((a, b) => b.divergencias - a.divergencias || Math.abs(b.valor) - Math.abs(a.valor)).slice(0, 100),
    itens: itens.slice(0, 5000), itens_total: itens.length, vendas_ate: cvRel.vendas_ate,
    responsaveis,
  }
}

/** Variações do mesmo código de barras: com e sem zeros à esquerda (EAN-13 lido como 13 ou gravado como GTIN-14). */
export function variantesCodigo(codigo: string) {
  const base = codigo.replace(/^0+/, '')
  const v = new Set<string>([codigo])
  if (base) for (let n = base.length; n <= 14; n++) v.add(base.padStart(n, '0'))
  return [...v]
}

/** Bipe fora de uma conferência: acha o produto no espelho do ERP e as conferências abertas que já o têm. */
export async function cfBipe(db: Supabase, codigo: string) {
  const c = codigo.trim()
  if (!/^\d{1,14}$/.test(c)) throw new CfErro('Código inválido.')
  const filtro = `or=(codigobarras.in.(${variantesCodigo(c).join(',')})${c.length <= 9 ? `,_idmercadoriavariacao.eq.${c}` : ''})`
  const vars = await db.select<{ _idmercadoriavariacao: number; idmercadoria: number | null; descricao: string | null; codigobarras: string | null }>('erp_mercadoria_variacao',
    `select=_idmercadoriavariacao,idmercadoria,descricao,codigobarras&sync_deleted_at=is.null&${filtro}&limit=10`)
  if (!vars.length) return { produtos: [], conferencias: [] }
  const ids = vars.map(v => Number(v._idmercadoriavariacao))
  // O nome do produto fica no cadastro da mercadoria; a variação (que tem o código de barras) vem sem descrição.
  const mercs = [...new Set(vars.map(v => Number(v.idmercadoria)).filter(n => Number.isSafeInteger(n) && n > 0))]
  const [saldos, abertas, nomes] = await Promise.all([
    db.select<{ _idmercadoriavariacao: number; qtdsaldo: number }>('erp_mercadoria_estoque', `select=_idmercadoriavariacao,qtdsaldo&_idempresa=eq.1&_idlocalestoque=eq.1&sync_deleted_at=is.null&_idmercadoriavariacao=in.(${ids.join(',')})`),
    db_(db.select<{ conferencia_id: number; titulo: string; status: string; idmercadoriavariacao: number; qtd_fisica: number | null }>('cf_item_v',
      `select=conferencia_id,titulo,status,idmercadoriavariacao,qtd_fisica&status=in.(nao_iniciada,em_andamento)&idmercadoriavariacao=in.(${ids.join(',')})&order=conferencia_id.desc&limit=20`)),
    mercs.length ? db.select<{ _idmercadoria: number; descricao: string | null }>('erp_mercadoria', `select=_idmercadoria,descricao&_idmercadoria=in.(${mercs.join(',')})`) : Promise.resolve([]),
  ])
  const nome = new Map(nomes.map(m => [Number(m._idmercadoria), m.descricao]))
  const saldo = new Map(saldos.map(x => [Number(x._idmercadoriavariacao), num(x.qtdsaldo)]))
  return {
    produtos: vars.map(v => ({ idmercadoriavariacao: Number(v._idmercadoriavariacao), descricao: (v.descricao?.trim() || nome.get(Number(v.idmercadoria))?.trim()) ?? null, codigobarras: v.codigobarras, estoque_atual: saldo.get(Number(v._idmercadoriavariacao)) ?? null })),
    conferencias: abertas.map(a => ({ id: Number(a.conferencia_id), titulo: a.titulo, status: a.status, idmercadoriavariacao: Number(a.idmercadoriavariacao), contado: a.qtd_fisica !== null })),
  }
}

/** Ações (POST /api/dash/cf/{acao}). Todas gravam só nas tabelas cf_*. */
export async function cfAcao(db: Supabase, acao: string, b: Record<string, unknown>, quem: string | null) {
  const por = (quem ?? 'desconhecido').slice(0, 120)
  switch (acao) {
    case 'criar': {
      const p: Record<string, unknown> = { titulo: String(b.titulo ?? '').trim().slice(0, 120) }
      const nota = idOk(b.nota), forn = idOk(b.fornecedor), grupo = idOk(b.grupo)
      if (nota) p.nota = nota
      if (forn) p.fornecedor = forn
      if (grupo) p.grupo = grupo
      if (typeof b.setor === 'string' && b.setor.trim()) p.setor = b.setor.trim().slice(0, 60)
      if (typeof b.de === 'string' && ISO.test(b.de)) p.de = b.de
      if (typeof b.ate === 'string' && ISO.test(b.ate)) p.ate = b.ate
      const ids = lista(b.ids); if (ids.length) p.ids = ids
      if (b.so_com_saldo === true) p.so_com_saldo = true
      return db_(db.rpc('cf_criar', { p, p_quem: por }))
    }
    case 'contar': {
      const item = idOk(b.item); if (!item) throw new CfErro('Item inválido.')
      const qtd = b.qtd === null || b.qtd === '' || b.qtd === undefined ? null : Number(b.qtd)
      if (qtd !== null && (!Number.isFinite(qtd) || qtd < 0 || qtd > 1_000_000)) throw new CfErro('A quantidade física precisa ser um número de 0 a 1.000.000.')
      const motivo = typeof b.motivo === 'string' ? b.motivo.trim().slice(0, 300) : null
      return db_(db.rpc('cf_contar', { p_item: item, p_qtd: qtd, p_quem: por, p_motivo: motivo || null }))
    }
    case 'finalizar': {
      const id = idOk(b.id); if (!id) throw new CfErro('Conferência inválida.')
      return db_(db.rpc('cf_finalizar', { p_conf: id, p_quem: por }))
    }
    case 'observacao-item': {
      // Justificativa do colaborador para o produto. Vale também depois de finalizada: não muda quantidades, e fica no histórico.
      const item = idOk(b.item); if (!item) throw new CfErro('Item inválido.')
      const texto = typeof b.texto === 'string' ? b.texto.trim().slice(0, 500) : ''
      const [it] = await db_(db.select<{ conferencia_id: number }>('cf_item', `select=conferencia_id&id=eq.${item}`))
      if (!it) throw new CfErro('Item não encontrado.')
      const [ant] = await db_(db.select<{ novo: string | null }>('cf_alteracao', `select=novo&campo=eq.observacao_item&item_id=eq.${item}&order=em.desc,id.desc&limit=1`))
      if ((ant?.novo ?? '') === texto) return { ok: true, sem_mudanca: true }
      await db_(db.insert('cf_alteracao', { conferencia_id: Number(it.conferencia_id), item_id: item, campo: 'observacao_item', anterior: ant?.novo ?? null, novo: texto || null, por }))
      return { ok: true }
    }
    case 'observacao': {
      const id = idOk(b.id); if (!id) throw new CfErro('Conferência inválida.')
      const obs = typeof b.observacao === 'string' ? b.observacao.trim().slice(0, 1000) : ''
      const [c] = await db_(db.select<{ observacao: string | null }>('cf_conferencia', `select=observacao&id=eq.${id}`))
      if (!c) throw new CfErro('Conferência não encontrada.')
      await db_(db.patch('cf_conferencia', `id=eq.${id}`, { observacao: obs || null }))
      await db_(db.insert('cf_alteracao', { conferencia_id: id, campo: 'observacao', anterior: c.observacao, novo: obs || null, por }))
      return { ok: true }
    }
    case 'excluir': {
      // Exclui a conferência com os itens e o histórico dela (só tabelas cf_*; nada no ERP).
      // Com produtos já contados, exige a confirmação digitada "EXCLUIR". As contagens de conferências finalizadas que já
      // foram para a Conciliação continuam lá.
      const id = idOk(b.id); if (!id) throw new CfErro('Conferência inválida.')
      const [c] = await db_(db.select<{ status: string }>('cf_conferencia', `select=status&id=eq.${id}`))
      if (!c) throw new CfErro('Conferência não encontrada.')
      const contados = await db_(db.select<{ id: number }>('cf_item', `select=id&conferencia_id=eq.${id}&qtd_fisica=not.is.null&limit=1`))
      if (contados.length && String(b.confirmacao ?? '').trim().toUpperCase() !== 'EXCLUIR') throw new CfErro('Esta conferência já tem produtos contados. Para excluir, digite EXCLUIR na confirmação.')
      await db_(db.deleteWhere('cf_conferencia', `id=eq.${id}`))
      return { ok: true }
    }
    default: throw new CfErro('Ação desconhecida.')
  }
}
