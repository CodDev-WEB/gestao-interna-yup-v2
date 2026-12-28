// API de leitura do site (/api/dash/*). Só admin logado chega aqui (checado em index.ts).
// O navegador só envia filtros; cada filtro é validado contra uma lista fechada antes de virar consulta.

import { SupabaseError, type Supabase } from './supabase/client'
import { produtoDetalhe } from './produto'
import { clienteDetalhe, vendasCarregadasAte } from './cliente'
import { mixAno, mixFamilia } from './mix'
import { carregarTributacao } from './tributacao'
import { custosMes } from './custos'
import { devolucoesMes } from './devolucoes'
import { lerEstoqueInicial } from './estoqueInicial'
import { fechamentoMes } from './fechamento'
import { lerPonte } from './ponte'
import { giroFornecedor } from './giro'
import { controleEmpresa, controleNota, lerNota } from './controleNotas'
import { pedidoItens } from './pedido'
import { auditoriaBonificacao } from './bonificacao'
import { custoInfladoBonificacao } from './bonificacaoCusto'
import { detalheRecebimento, listarRecebimentos, notaRecebimento } from './recebimento'
import { lerPedido, listarPedidos } from './pedidosSalvos'
import { mapaLoja } from './mapaLoja'
import { FaltaErro, relatorioFaltas } from './faltas'
import { VetErro, vetConfigAdmin, vetFichas, vetMedicos, vetReceita, vetReceitas, vetTutores } from './veterinario'
import { prateleirasGondola, prateleirasMovel, prateleirasMovimento, prateleirasResumo } from './prateleiras'
import { moveisLista } from './gondolas'
import { SimplesErro, simplesNacional } from './simples'
import { AvErro, avConfig, avConfigComXml, avDetalhe, avDoRecebimento, avEntradas, avLista, avNotaItens, avNotas } from './avaria'
import { CfErro, cfBipe, cfDetalhe, cfLista, cfMovimentos, cfOpcoes, cfRelatorio } from './conferenciaFisica'

export class DashError extends Error {}

const SITUACOES = ['sem_saida_historica', 'parado', 'baixa_movimentacao', 'excesso_estoque', 'ruptura', 'saudavel', 'sem_movimento']
const FAIXAS = ['vencido', 'critico_7d', 'alto_30d', 'atencao_60d', 'monitorar_90d', 'normal']
const SEGMENTOS = ['vip', 'recorrente', 'novo', 'em_risco', 'inativo', 'ocasional']
const SETORES = ['Alimentação', 'Farmácia', 'Diversos']
/** Setor comercial (classificação da loja, tabela cad_setor_comercial): só letras, números, espaço, "/", "-" e ".". */
const setorc = (v: string | null) => (v && /^[\p{L}\p{N} /.-]{1,60}$/u.test(v.trim()) ? v.trim() : null)
function faltaSetores(e: unknown) {
  if (e instanceof SupabaseError && /cad_setor_comercial|perda_volume|conferencia_erp|setor_comercial|ref_relatorio_erp|PGRST202|PGRST205|42P01|42703/.test(e.message))
    return new DashError('Os setores comerciais ainda não foram instalados no banco. Falta aplicar a migração 20261203000000_setores_comerciais.sql (cadastre SUPABASE_DB_URL no GitHub para isso ser automático, ou rode o arquivo no SQL Editor do Supabase).')
  return e
}

const ISO = /^\d{4}-\d{2}-\d{2}$/

function hojeBelem(at = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Belem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at)
}
function addDays(iso: string, n: number) {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

const pick = (v: string | null, allowed: string[]) => (v && allowed.includes(v) ? v : null)
const int = (v: string | null, def: number, min: number, max: number) => {
  const n = Number(v)
  return Number.isInteger(n) && n >= min && n <= max ? n : def
}
/** Texto de busca: só letras, números, espaço e hífen (vira ilike no PostgREST). */
const busca = (v: string | null) => (v ?? '').normalize('NFC').replace(/[^\p{L}\p{N} -]/gu, '').trim().slice(0, 60)
const ilike = (col: string, s: string) => `&${col}=ilike.${encodeURIComponent(`*${s.replace(/ +/g, '*')}*`)}`
const order = (v: string | null, allowed: string[], def: string, dir: string | null) =>
  `&order=${pick(v, allowed) ?? def}.${dir === 'asc' ? 'asc' : 'desc'}.nullslast`

function periodo(q: URLSearchParams, padraoDias: number) {
  const fim = q.get('fim') && ISO.test(q.get('fim')!) ? q.get('fim')! : hojeBelem()
  const inicio = q.get('inicio') && ISO.test(q.get('inicio')!) ? q.get('inicio')! : addDays(fim, -(padraoDias - 1))
  if (inicio > fim) throw new DashError('Data inicial depois da final.')
  return { inicio, fim }
}

/** Tabela/view ainda não criada no Supabase: mensagem que diz o que instalar. */
function faltaMigracao(e: unknown) {
  if (e instanceof SupabaseError && /PGRST205|42P01|Could not find|does not exist/.test(e.message))
    return new DashError('A classificação por NCM ainda não foi instalada no banco. Rode no SQL Editor do Supabase as migrações 20261117010000_erp_mirror.sql, 20261118000000_resumo_mes.sql e 20261120000000_ncm_setores.sql (ou cadastre SUPABASE_DB_URL no GitHub para isso ser automático).')
  return e
}

type Num = number | string | null
const n = (v: Num) => (v === null || v === undefined ? 0 : Number(v))

/** Acrescenta a cada produto o último preço de compra (por unidade de estoque) e de quem foi comprado. */
async function comUltimaCompra(db: Supabase, rows: Record<string, unknown>[]) {
  const ids = [...new Set(rows.map(r => Number(r.idmercadoriavariacao)).filter(Number.isSafeInteger))]
  if (!ids.length) return rows
  // Em blocos de 100 itens: a lista de um fornecedor inteiro pode ter centenas de itens.
  const blocos: number[][] = []
  for (let i = 0; i < ids.length; i += 100) blocos.push(ids.slice(i, i + 100))
  const compras = (await Promise.all(blocos.map(b => db.select<Record<string, Num>>('vw_compra_item', `idmercadoriavariacao=in.(${b.join(',')})&select=idmercadoriavariacao,data,idfornecedor,qtd,qtdestoque,valtotalliquido&order=datahora.desc&limit=2000`)))).flat()
  const ultima = new Map<number, Record<string, Num>>()
  for (const c of compras) if (!ultima.has(Number(c.idmercadoriavariacao)) && n(c.valtotalliquido) > 0) ultima.set(Number(c.idmercadoriavariacao), c)
  const idsForn = [...new Set([...ultima.values()].map(c => Number(c.idfornecedor)).filter(x => x > 0))]
  const pessoas = idsForn.length ? await db.select<Record<string, string | number | null>>('erp_pessoa', `_idpessoa=in.(${idsForn.join(',')})&select=_idpessoa,nome,sobrenome`) : []
  const nome = new Map(pessoas.map(p => [Number(p._idpessoa), [p.nome, p.sobrenome].map(x => String(x ?? '').trim()).filter(Boolean).join(' ')]))
  return rows.map(r => {
    const c = ultima.get(Number(r.idmercadoriavariacao))
    if (!c) return { ...r, ultimo_preco_compra: null, ultimo_fornecedor: null, ultima_compra: null }
    const un = n(c.qtdestoque) > 0 ? n(c.qtdestoque) : n(c.qtd)
    return { ...r, ultimo_preco_compra: un ? n(c.valtotalliquido) / un : null, ultimo_fornecedor: nome.get(Number(c.idfornecedor)) || (c.idfornecedor ? `Fornecedor ${c.idfornecedor}` : null), ultima_compra: c.data }
  })
}

/** Último fornecedor (última compra com valor) de cada item: agrupa a sugestão de compra por fornecedor. 0 = sem compra registrada. */
async function ultimoFornecedorDe(db: Supabase, ids: number[]) {
  const ult = new Map<number, number>()
  const blocos: number[][] = []
  for (let i = 0; i < ids.length; i += 150) blocos.push(ids.slice(i, i + 150))
  const partes = await Promise.all(blocos.map(b => db.selectAll<{ idmercadoriavariacao: number; idfornecedor: number | null }>('vw_compra_item', `idmercadoriavariacao=in.(${b.join(',')})&valtotalliquido=gt.0&select=idmercadoriavariacao,idfornecedor&order=datahora.desc`)))
  for (const cs of partes) for (const c of cs) { const id = Number(c.idmercadoriavariacao); if (!ult.has(id) && Number(c.idfornecedor) > 0) ult.set(id, Number(c.idfornecedor)) }
  return ult
}

async function nomesPessoas(db: Supabase, ids: number[]) {
  const nome = new Map<number, string>()
  for (let i = 0; i < ids.length; i += 150) {
    const ps = await db.select<Record<string, string | number | null>>('erp_pessoa', `_idpessoa=in.(${ids.slice(i, i + 150).join(',')})&select=_idpessoa,nome,sobrenome`)
    for (const p of ps) nome.set(Number(p._idpessoa), [p.nome, p.sobrenome].map(x => String(x ?? '').trim()).filter(Boolean).join(' '))
  }
  return nome
}

/** Filtros comuns da sugestão de compra (classe, só em falta, busca). */
function filtroReposicao(q: URLSearchParams) {
  const cls = pick(q.get('classe'), CLASSES), s = busca(q.get('busca'))
  return (q.get('todos') === '1' ? '' : '&sugestao_compra=gt.0') + (cls ? `&classe=eq.${cls}` : '') + (q.get('ruptura') === '1' ? '&em_ruptura=is.true' : '') + (s ? ilike('descricao', s) : '')
}

const CLASSES = ['A', 'B', 'C']
const PROBLEMAS = ['estoque_negativo', 'sem_custo', 'sem_codigo_barras', 'ncm_invalido', 'lote_vencido']
const MOTIVOS = ['furto', 'avaria', 'erro_entrada', 'erro_venda', 'vencimento', 'outro']

/** Gestão do estoque (migração 20261121000000_gestao_estoque.sql) ainda não instalada: diz o que fazer. */
function faltaGestao(e: unknown) {
  if (e instanceof SupabaseError && /PGRST205|PGRST202|42P01|Could not find|does not exist/.test(e.message))
    return new DashError('A gestão do estoque (curva ABC, reposição, contagem e qualidade do dado) ainda não foi instalada no banco. Falta aplicar a migração 20261121000000_gestao_estoque.sql (automático quando o secret SUPABASE_DB_URL estiver certo no GitHub).')
  return e
}

/** Classe ABC de cada produto da página (itens sem venda no último ano são C). */
async function comClasse(db: Supabase, rows: Record<string, unknown>[]) {
  const ids = [...new Set(rows.map(r => Number(r.idmercadoriavariacao)).filter(Number.isSafeInteger))]
  if (!ids.length) return rows
  const abc = await db.select<{ idmercadoriavariacao: number; classe: string }>('mv_produto_abc', `idmercadoriavariacao=in.(${ids.join(',')})&select=idmercadoriavariacao,classe`).catch(() => null)
  if (!abc) return rows
  const classe = new Map(abc.map(a => [Number(a.idmercadoriavariacao), a.classe]))
  return rows.map(r => ({ ...r, classe: classe.get(Number(r.idmercadoriavariacao)) ?? 'C' }))
}

/** Até onde a carga já trouxe os itens das vendas e os custos desses itens (data do documento no cursor de cada job). */
async function cargaVendas(db: Supabase) {
  const sync = await db.select<{ dataset: string; status: string; cursor: unknown[] | null }>('sync_state', 'dataset=in.(documento_mercadoria,documento_mercadoria_custo)&select=dataset,status,cursor')
  const ate = async (dataset: string) => {
    const s = sync.find(x => x.dataset === dataset)
    const id = Array.isArray(s?.cursor) ? Number(s!.cursor[0]) : null
    if (!id || !Number.isSafeInteger(id)) return { status: s?.status ?? null, ate: null as string | null }
    const [doc] = await db.select<{ datahora: string }>('erp_documento', `_iddocumento=eq.${id}&select=datahora`)
    return { status: s?.status ?? null, ate: doc ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Belem' }).format(new Date(doc.datahora)) : null }
  }
  const [itens, custos] = await Promise.all([ate('documento_mercadoria'), ate('documento_mercadoria_custo')])
  const emDia = (x: { status: string | null; ate: string | null }) => x.status === 'ok' || (x.ate !== null && x.ate >= addDays(hojeBelem(), -2))
  return { vendas_ate: itens.ate, custos_ate: custos.ate, vendas_completa: emDia(itens), custos_completa: emDia(custos) }
}

/** Reduz a curva de Pareto a no máximo `max` pontos (sempre com o primeiro, o último e as viradas de classe). */
function amostra<T extends { posicao: number; classe: string }>(rows: T[], max = 120) {
  if (rows.length <= max) return rows
  const passo = rows.length / max
  return rows.filter((r, i) => i === 0 || i === rows.length - 1 || r.classe !== rows[i - 1].classe || Math.floor(i / passo) !== Math.floor((i - 1) / passo))
}


type RelResp = { linhas: Record<string, unknown>[]; totais: Record<string, unknown>; total_linhas?: number; limitado?: boolean }
const SOMAVEIS = ['qtd', 'bruto', 'desconto', 'liquido', 'custo', 'lucro', 'documentos', 'itens', 'clientes', 'produtos']

/**
 * relatorio() com filtro de um item exato ({ item: código da variação }). O filtro "produto" do banco, com número,
 * aceita o código da variação OU da mercadoria (números que se repetem entre produtos diferentes); aqui o resultado
 * é agrupado também por item e só as linhas do item pedido ficam. Os totais são refeitos a partir dessas linhas.
 */
export async function relatorioExato(db: Supabase, p: Record<string, unknown>): Promise<RelResp> {
  const item = Number(p.item)
  if (!Number.isInteger(item) || item <= 0) return db.rpc<RelResp>('relatorio', { p })
  const grupos = Array.isArray(p.grupos) ? (p.grupos as string[]).filter(g => g !== 'item') : []
  if (grupos.length > 2) throw new DashError('Com um item escolhido, use no máximo 2 agrupamentos.')
  const metricas = Array.isArray(p.metricas) && p.metricas.length ? (p.metricas as string[]) : ['liquido']
  const base = { ...p, item: undefined, grupos: ['item', ...grupos], metricas: [...new Set([...metricas, 'liquido', 'lucro', 'documentos'])], filtros: { ...(p.filtros as object ?? {}), produto: String(item) }, limite: 5000 }
  const r = await db.rpc<RelResp>('relatorio', { p: base })
  const so = r.linhas.filter(l => Number(l.variacao) === item)
  const extras = ['liquido', 'lucro', 'documentos'].filter(k => !metricas.includes(k))
  const linhas = so.map(l => {
    const o: Record<string, unknown> = { ...l }
    if (!grupos.includes('lote')) for (const k of ['variacao', 'codigo', 'produto']) delete o[k]
    for (const k of extras) delete o[k]
    return o
  })
  const soma = (k: string) => so.reduce((a, l) => a + Math.round(Number(l[k] ?? 0) * 1000), 0) / 1000
  const totais: Record<string, unknown> = {}
  for (const m of metricas) if (SOMAVEIS.includes(m)) totais[m] = soma(m)
  const liq = soma('liquido'), luc = soma('lucro'), docs = soma('documentos')
  if (metricas.includes('margem')) totais.margem = liq ? Math.round(luc * 10000 / liq) / 100 : null
  if (metricas.includes('ticket')) totais.ticket = docs ? Math.round(liq * 100 / docs) / 100 : null
  if (metricas.includes('produtos')) totais.produtos = so.length ? 1 : 0
  return { linhas: linhas.slice(0, Number(p.limite) || 5000), totais, total_linhas: linhas.length, limitado: r.limitado }
}

export async function dash(path: string, q: URLSearchParams, db: Supabase): Promise<unknown> {
  switch (path) {
    // Visão executiva: período atual vs anterior, capital por situação e pontos a atacar.
    case 'resumo': {
      const dias = int(q.get('dias'), 30, 7, 365)
      const fim = hojeBelem()
      const inicio = addDays(fim, -(dias - 1))
      const inicioAnt = addDays(inicio, -dias)
      const [diario, capital, lotes, aumentos, risco, declinio, sync] = await Promise.all([
        db.selectAll<Record<string, Num>>('vw_venda_diaria', `data=gte.${inicioAnt}&data=lte.${fim}&select=data,vendas,faturamento_bruto,devolucoes,faturamento_liquido,lucro_bruto,custo,itens_sem_custo&order=data.asc`),
        db.select('vw_capital_situacao', 'select=*'),
        db.select('vw_lote_resumo', 'select=*'),
        db.count('vw_fornecedor_preco_item', 'variacao_ultima_pct=gte.10'),
        db.count('vw_cliente_rfm', 'segmento=eq.em_risco'),
        db.count('vw_produto_declinio', 'queda_consecutiva=is.true&estoque_atual=gt.0'),
        db.select<{ dataset: string; status: string; last_synced_at: string | null; last_completed_at: string | null; cursor: unknown[] | null }>('sync_state', 'select=dataset,status,last_synced_at,last_completed_at,cursor'),
      ])
      // Soma por dia (a view separa por empresa).
      const porDia = new Map<string, { data: string; faturamento: number; lucro: number; vendas: number; devolucoes: number; sem_custo: number }>()
      for (const r of diario) {
        const k = String(r.data)
        const cur = porDia.get(k) ?? { data: k, faturamento: 0, lucro: 0, vendas: 0, devolucoes: 0, sem_custo: 0 }
        cur.faturamento += n(r.faturamento_liquido); cur.lucro += n(r.lucro_bruto); cur.vendas += n(r.vendas); cur.devolucoes += n(r.devolucoes); cur.sem_custo += n(r.itens_sem_custo)
        porDia.set(k, cur)
      }
      const soma = (de: string, ate: string) => {
        const t = { faturamento: 0, lucro: 0, vendas: 0, devolucoes: 0, sem_custo: 0 }
        for (const d of porDia.values()) if (d.data >= de && d.data <= ate) { t.faturamento += d.faturamento; t.lucro += d.lucro; t.vendas += d.vendas; t.devolucoes += d.devolucoes; t.sem_custo += d.sem_custo }
        return { ...t, margem: t.faturamento ? t.lucro / t.faturamento * 100 : null, ticket: t.vendas ? t.faturamento / t.vendas : null }
      }
      const serie: { data: string; faturamento: number; lucro: number; vendas: number }[] = []
      for (let d = inicio; d <= fim; d = addDays(d, 1)) { const v = porDia.get(d); serie.push({ data: d, faturamento: v?.faturamento ?? 0, lucro: v?.lucro ?? 0, vendas: v?.vendas ?? 0 }) }
      const ultima = sync.map(s => s.last_synced_at).filter(Boolean).sort().pop() ?? null
      // Até onde os itens das vendas já foram copiados: data do documento no cursor da carga de itens.
      // Enquanto não chega a hoje, as conclusões que dependem de vendas recentes não são confiáveis.
      const itens = sync.find(x => x.dataset === 'documento_mercadoria')
      const docCursor = Array.isArray(itens?.cursor) ? Number(itens!.cursor[0]) : null
      const [docRef] = docCursor && Number.isSafeInteger(docCursor) ? await db.select<{ datahora: string }>('erp_documento', `_iddocumento=eq.${docCursor}&select=datahora`) : []
      const vendasAte = docRef ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Belem' }).format(new Date(docRef.datahora)) : null
      const completa = itens?.status === 'ok' || (vendasAte !== null && vendasAte >= addDays(hojeBelem(), -2))
      // Último mês inteiro já carregado, para o resumo falar de números reais durante a carga.
      let ultimoMes: { mes: string; kpis: unknown } | null = null
      if (!completa && vendasAte) {
        const ini = addDays(vendasAte.slice(0, 8) + '01', -1).slice(0, 8) + '01'
        const fimMes = vendasAte.slice(0, 8) + '01'
        const kpis = await db.rpc('resumo_kpis', { p_ini: ini, p_fim: fimMes }).catch(() => null)
        if (kpis) ultimoMes = { mes: ini.slice(0, 7), kpis }
      }
      return {
        periodo: { inicio, fim, dias, anterior: { inicio: inicioAnt, fim: addDays(inicio, -1) } },
        atual: soma(inicio, fim), anterior: soma(inicioAnt, addDays(inicio, -1)),
        serie, capital, lotes,
        contagens: { fornecedores_aumento_10pct: aumentos, clientes_em_risco: risco, produtos_em_declinio: declinio },
        carga: { completa, vendas_ate: vendasAte, ultimo_mes: ultimoMes },
        sync: { ultima_atualizacao: ultima, jobs: sync.length, com_erro: sync.filter(s => s.status === 'error').length, em_andamento: sync.filter(s => s.status === 'running').length },
      }
    }

    case 'vendas': {
      const { inicio, fim } = periodo(q, 30)
      return { inicio, fim, dias: await db.selectAll('vw_venda_diaria', `data=gte.${inicio}&data=lte.${fim}&select=*&order=data.asc`) }
    }

    case 'produtos': {
      const limit = int(q.get('limit'), 50, 1, 200), offset = int(q.get('offset'), 0, 0, 1_000_000)
      const sit = pick(q.get('situacao'), SITUACOES), setor = pick(q.get('setor'), [...SETORES, 'Não classificado']), s = busca(q.get('busca'))
      const ncm = q.get('ncm')
      const filtroNcm = ncm === 'sem' ? '&ncm=is.null' : ncm && /^\d{2,8}$/.test(ncm) ? `&ncm=like.${ncm}*` : ''
      const sc = setorc(q.get('setorc'))
      const filtro = (sit ? `&situacao=eq.${sit}` : '') + (setor ? `&setor=eq.${encodeURIComponent(setor)}` : '') + (sc ? `&setor_comercial=eq.${encodeURIComponent(sc)}` : '') + (s ? (/^\d{1,14}$/.test(s) ? `&or=(idmercadoriavariacao.eq.${s.length <= 9 ? s : -1},codigobarras.eq.${s})` : ilike('descricao', s)) : '') + filtroNcm
      const cols = ['valor_estoque', 'estoque_atual', 'dias_sem_venda', 'qtd_90d', 'faturamento_90d', 'lucro_90d', 'margem_90d_pct', 'cobertura_dias', 'descricao', 'ultima_venda', 'situacao', 'custo_unitario', 'ultima_entrada']
      const consulta = `select=*${filtro}${order(q.get('ordem'), cols, 'valor_estoque', q.get('dir'))}`
      // Sem a migração do NCM instalada, cai para a view antiga (o filtro por NCM exige a nova).
      // Com os setores comerciais instalados, lê a lista com o setor; sem eles, a view do NCM; sem ela, a antiga.
      const page = await db.selectPage<Record<string, unknown>>('vw_produto_lista', consulta, limit, offset).catch(e => {
        if (!sc && e instanceof SupabaseError && /vw_produto_lista|PGRST205|42P01/.test(e.message)) return db.selectPage<Record<string, unknown>>('vw_produto_ncm', consulta, limit, offset)
        throw e
      }).catch(e => {
        if (!filtroNcm && !sc && e instanceof SupabaseError && /vw_produto_ncm|PGRST205|42P01/.test(e.message)) return db.selectPage<Record<string, unknown>>('vw_produto_desempenho', consulta, limit, offset)
        throw sc ? faltaSetores(e) : faltaMigracao(e)
      })
      return { ...page, rows: await comClasse(db, await comUltimaCompra(db, page.rows)) }
    }

    case 'lotes': {
      const limit = int(q.get('limit'), 50, 1, 200), offset = int(q.get('offset'), 0, 0, 1_000_000)
      const faixa = pick(q.get('faixa'), FAIXAS), s = busca(q.get('busca'))
      // Período de vencimento (diário, semanal, mensal): de/ate sobre a data de validade. Com período, vale qualquer faixa.
      const dia = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null)
      const pde = dia(q.get('de')), pate = dia(q.get('ate'))
      const periodo = pde && pate ? `&dtvalidade=gte.${pde}&dtvalidade=lte.${pate}` : ''
      const filtro = (faixa ? `&faixa=eq.${faixa}` : periodo ? '' : '&faixa=neq.normal') + periodo + (q.get('risco') === '1' ? '&risco_perda=is.true' : '') + (s ? ilike('descricao', s) : '')
      // Ordem: o que vence primeiro no topo e os vencidos juntos no fim; empate fica agrupado por produto e lote.
      // Ordenando por valor ou unidades, o desempate continua sendo a validade.
      const col = pick(q.get('ordem'), ['dias_para_vencer', 'valor_em_risco', 'qtdsaldo', 'descricao', 'venda_media_diaria', 'dias_para_vender', 'risco_perda']) ?? 'dias_para_vencer'
      const sentido = q.get('dir') === 'desc' ? 'desc' : 'asc'
      const ordem = col === 'dias_para_vencer'
        ? `&order=vencido.${sentido === 'asc' ? 'asc' : 'desc'},dias_para_vencer.${sentido},descricao.asc,lote.asc`
        : `&order=${col}.${q.get('dir') === 'asc' ? 'asc' : 'desc'}.nullslast,vencido.asc,dias_para_vencer.asc,descricao.asc`
      const pagina = await db.selectPage<Record<string, unknown>>('vw_lote_disponivel', `select=*${filtro}${ordem}`, limit, offset)
        .catch(e => { if (e instanceof SupabaseError && /vencido/.test(e.message)) return db.selectPage<Record<string, unknown>>('vw_lote_disponivel', `select=*${filtro}&order=dias_para_vencer.asc,descricao.asc`, limit, offset); throw e })
      if (!periodo) return pagina
      // Totais do período e quanto vence em cada dia (para o semanal e o mensal).
      const todos = await db.selectAll<{ idmercadoriavariacao: number; dtvalidade: string; qtdsaldo: number | string; valor_em_risco: number | string | null; risco_perda: boolean }>('vw_lote_disponivel', `select=idmercadoriavariacao,dtvalidade,qtdsaldo,valor_em_risco,risco_perda${filtro}&order=idlocalestoque.asc,idmercadoriavariacao.asc,lote.asc,dtvalidade.asc,dtentrada.asc`)
      const porDia = new Map<string, { dia: string; lotes: number; unidades: number; valor: number; produtos: Set<number> }>()
      const prods = new Set<number>(), prodsRisco = new Set<number>()
      let unidades = 0, valor = 0, unidadesRisco = 0, valorRisco = 0
      for (const l of todos) {
        const d = String(l.dtvalidade).slice(0, 10), u = Number(l.qtdsaldo ?? 0), v = Math.round(Number(l.valor_em_risco ?? 0) * 100)
        const x = porDia.get(d) ?? { dia: d, lotes: 0, unidades: 0, valor: 0, produtos: new Set<number>() }
        x.lotes++; x.unidades += u; x.valor += v; x.produtos.add(Number(l.idmercadoriavariacao)); porDia.set(d, x)
        prods.add(Number(l.idmercadoriavariacao)); unidades += u; valor += v
        if (l.risco_perda) { prodsRisco.add(Number(l.idmercadoriavariacao)); unidadesRisco += u; valorRisco += v }
      }
      return { ...pagina, resumo: { de: pde, ate: pate, lotes: todos.length, produtos: prods.size, unidades: Math.round(unidades * 1000) / 1000, valor: valor / 100,
        produtos_em_risco: prodsRisco.size, unidades_em_risco: Math.round(unidadesRisco * 1000) / 1000, valor_em_risco: valorRisco / 100,
        por_dia: [...porDia.values()].sort((a, b) => a.dia.localeCompare(b.dia)).map(x => ({ dia: x.dia, lotes: x.lotes, produtos: x.produtos.size, unidades: Math.round(x.unidades * 1000) / 1000, valor: x.valor / 100 })) } }
    }

    case 'lotes-resumo':
      return db.select('vw_validade_resumo', 'select=*').catch(() => db.select('vw_lote_resumo', 'select=*'))

    case 'fornecedores': {
      const limit = int(q.get('limit'), 50, 1, 200), offset = int(q.get('offset'), 0, 0, 1_000_000), s = busca(q.get('busca'))
      return db.selectPage('vw_fornecedor_resumo', `select=*${s ? ilike('nome', s) : ''}${order(q.get('ordem'), ['total_comprado', 'compras', 'ticket_medio', 'skus', 'ultima_compra', 'participacao_pct', 'nome', 'primeira_compra'], 'total_comprado', q.get('dir'))}`, limit, offset)
    }

    case 'precos': {
      const limit = int(q.get('limit'), 50, 1, 200), offset = int(q.get('offset'), 0, 0, 1_000_000)
      const forn = q.get('fornecedor') && /^\d{1,12}$/.test(q.get('fornecedor')!) ? `&idfornecedor=eq.${q.get('fornecedor')}` : ''
      const min = q.get('min') && /^-?\d{1,3}$/.test(q.get('min')!) ? `&variacao_ultima_pct=gte.${q.get('min')}` : ''
      return db.selectPage('vw_fornecedor_preco_item', `select=*${forn}${min}${order(q.get('ordem'), ['variacao_ultima_pct', 'ultimo_preco', 'ultima_compra', 'compras', 'descricao', 'penultimo_preco', 'menor_preco', 'maior_preco', 'preco_medio_ponderado'], 'variacao_ultima_pct', q.get('dir'))}`, limit, offset)
    }

    case 'setores': {
      const desde = addDays(hojeBelem(), -400).slice(0, 7) + '-01'
      return db.selectAll('vw_setor_mensal', `mes=gte.${desde}&select=*&order=mes.asc`)
    }

    case 'clientes': {
      // exportar=1: a exportação busca a lista completa do filtro em blocos de até 1000.
      const limit = int(q.get('limit'), 50, 1, q.get('exportar') === '1' ? 1000 : 200), offset = int(q.get('offset'), 0, 0, 1_000_000)
      const seg = pick(q.get('segmento'), SEGMENTOS), s = busca(q.get('busca'))
      // Filtros: recompra atrasada, tempo desde a última compra, valor total e número de compras mínimos.
      const ultima = pick(q.get('ultima'), ['30', '90', '180', '180+'])
      const faixa = ultima === '30' ? '&recencia_dias=lte.30' : ultima === '90' ? '&recencia_dias=gt.30&recencia_dias=lte.90'
        : ultima === '180' ? '&recencia_dias=gt.90&recencia_dias=lte.180' : ultima === '180+' ? '&recencia_dias=gt.180' : ''
      const minValor = int(q.get('min_valor'), 0, 0, 10_000_000), minCompras = int(q.get('min_compras'), 0, 0, 100_000)
      const recompra = pick(q.get('recompra'), ['atrasada', 'em_dia'])
      // Folga de 3 dias: quem compra quase todo dia não conta como atrasado por um dia de diferença.
      const ref = recompra ? (await vendasCarregadasAte(db)).ate : null
      const limite = ref ? new Date(Date.parse(ref + 'T00:00:00Z') - 3 * 86_400_000).toISOString().slice(0, 10) : null
      const filtro = (seg ? `&segmento=eq.${seg}` : '') + (s ? ilike('nome', s) : '') + faixa
        + (minValor ? `&valor_total=gte.${minValor}` : '') + (minCompras ? `&compras=gte.${minCompras}` : '')
        + (recompra === 'atrasada' ? `&proxima_compra_prevista=lt.${limite}&recencia_dias=lte.180` : recompra === 'em_dia' ? `&proxima_compra_prevista=gte.${limite}` : '')
      return db.selectPage('vw_cliente_rfm', `select=*${filtro}${order(q.get('ordem'), ['valor_total', 'compras', 'recencia_dias', 'ticket_medio', 'ultima_compra', 'proxima_compra_prevista', 'nome', 'segmento', 'intervalo_medio_dias', 'primeira_compra'], 'valor_total', q.get('dir'))}`, limit, offset)
    }

    // Ficha do cliente (painel que abre ao clicar no nome).
    case 'cliente': {
      const id = q.get('id')
      if (!id || !/^\d{1,12}$/.test(id)) throw new DashError('Informe o id do cliente.')
      const r = await clienteDetalhe(Number(id), db)
      if (!r) throw new DashError('Cliente não encontrado.')
      return r
    }

    // Ficha do mês de um cliente: cada produto que ele comprou no mês, com quantidade, valores e os dias da compra.
    case 'cliente-mes': {
      const id = q.get('id'), mes = q.get('mes')
      if (!id || !/^\d{1,12}$/.test(id)) throw new DashError('Informe o id do cliente.')
      if (!mes || !/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) throw new DashError('Informe o mês (AAAA-MM).')
      const [y, m] = mes.split('-').map(Number)
      const ate = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
      const r = await db.rpc<{ linhas: Record<string, unknown>[]; totais: Record<string, unknown>; limitado?: boolean }>('relatorio', { p: {
        fonte: 'vendas', de: `${mes}-01`, ate, grupos: ['item', 'dia'], metricas: ['qtd', 'bruto', 'desconto', 'liquido', 'lucro', 'documentos'], filtros: { cliente: Number(id) }, ordem: 'liquido', limite: 5000 } })
      type P = { id: number; nome: string; qtd: number; bruto: number; desconto: number; liquido: number; lucro: number; compras: number; dias: string[] }
      const itens = new Map<number, P>()
      for (const l of r.linhas) {
        const k = Number(l.variacao)
        const it = itens.get(k) ?? { id: k, nome: String(l.produto ?? `Item ${k}`), qtd: 0, bruto: 0, desconto: 0, liquido: 0, lucro: 0, compras: 0, dias: [] }
        it.qtd += n(l.qtd as Num); it.bruto += n(l.bruto as Num); it.desconto += n(l.desconto as Num); it.liquido += n(l.liquido as Num); it.lucro += n(l.lucro as Num); it.compras += n(l.documentos as Num)
        if (!it.dias.includes(String(l.dia))) it.dias.push(String(l.dia))
        itens.set(k, it)
      }
      const c2 = (x: number) => Math.round(x * 100) / 100
      const produtos = [...itens.values()].map(i => ({ ...i, qtd: Math.round(i.qtd * 1000) / 1000, bruto: c2(i.bruto), desconto: c2(i.desconto), liquido: c2(i.liquido), lucro: c2(i.lucro), dias: i.dias.sort() }))
        .sort((a, b) => b.liquido - a.liquido)
      return { mes, de: `${mes}-01`, ate, totais: r.totais, produtos }
    }
    // Prevenção de perdas: troca na bipagem, venda sem saldo, preço abaixo da tabela, saída sem venda e o quadro por vendedora.
    case 'prevencao': {
      const fim = q.get('ate') && ISO.test(q.get('ate')!) ? q.get('ate')! : hojeBelem()
      const dias = int(q.get('dias'), 30, 1, 120)
      const p = { de: q.get('de') && ISO.test(q.get('de')!) ? q.get('de')! : addDays(fim, -(dias - 1)), ate: fim }
      const falta = (e: unknown) => {
        if (e instanceof SupabaseError && /pp_|PGRST202|vw_preco_tabela/.test(e.message)) return new DashError('A prevenção de perdas ainda não foi instalada no banco. Falta aplicar a migração 20261204000000_prevencao_perdas.sql (cadastre SUPABASE_DB_URL no GitHub para isso ser automático, ou rode o arquivo no SQL Editor do Supabase).')
        return e
      }
      type PV = { id: number | null; vendedora: string; linhas: number; valor?: number; diferenca?: number }
      type Bloco = { total: Record<string, number>; por_vendedora?: PV[]; linhas?: unknown[] }
      const [vendedoras, semSaldo, precoAbaixo, saidas, trocas] = await Promise.all([
        db.rpc<Record<string, unknown>[]>('pp_vendedoras', { p }), db.rpc<Bloco>('pp_sem_saldo', { p }), db.rpc<Bloco>('pp_preco_abaixo', { p }),
        db.rpc<Record<string, unknown>>('pp_saidas', { p }), db.rpc<unknown[]>('pp_trocas', { p }),
      ]).catch(e => { throw falta(e) })
      const de = (b: Bloco, id: unknown) => b.por_vendedora?.find(x => (x.id ?? null) === (id ?? null))
      const quadro = vendedoras.map(v => ({ ...v,
        sem_saldo: de(semSaldo, v.id)?.linhas ?? 0, valor_sem_saldo: de(semSaldo, v.id)?.valor ?? 0,
        abaixo_tabela: de(precoAbaixo, v.id)?.linhas ?? 0, diferenca_tabela: de(precoAbaixo, v.id)?.diferenca ?? 0 }))
      return { periodo: p, vendedoras: quadro, sem_saldo: semSaldo, preco_abaixo: precoAbaixo, saidas, trocas }
    }
    // O que a descoberta achou no ERP sobre caixa e formas de pagamento (base da conferência de caixa).
    case 'erp-caixa': {
      const [run] = await db.select<Record<string, unknown>>('sync_runs', 'dataset=eq.erp_caixa&select=started_at,details&order=started_at.desc&limit=1')
      return run ?? null
    }

    case 'clientes-segmentos': {
      const contagens = await Promise.all(SEGMENTOS.map(async sgm => [sgm, await db.count('vw_cliente_rfm', `segmento=eq.${sgm}`)] as const))
      return Object.fromEntries(contagens)
    }

    case 'declinio': {
      const limit = int(q.get('limit'), 50, 1, 200), offset = int(q.get('offset'), 0, 0, 1_000_000)
      return db.selectPage('vw_produto_declinio', `select=*&queda_consecutiva=is.true&order=qtd_3_meses_atras.desc`, limit, offset)
    }

    case 'secoes':
      return db.select('vw_secao_setor', 'select=*&order=descricao.asc')

    // Árvore setor → grupo (capítulo NCM) → subgrupo (posição) → NCM, com números de estoque e venda.
    case 'categorias':
      return db.selectAll('vw_categoria_ncm', 'select=*&order=setor.asc,capitulo.asc.nullslast,posicao.asc,ncm.asc').catch(e => { throw faltaMigracao(e) })

    case 'ncm-regras':
      return db.select('cfg_ncm_setor', 'select=prefixo,setor&order=prefixo.asc').catch(e => { throw faltaMigracao(e) })

    // Resumo do mês: calculado no banco (função resumo_mes), uma chamada só.
    case 'mes': {
      const m = q.get('mes')
      const mes = m && /^\d{4}-(0[1-9]|1[0-2])$/.test(m) ? m : hojeBelem().slice(0, 7)
      try { return await db.rpc('resumo_mes', { p_mes: `${mes}-01` }) }
      catch (e) {
        if (e instanceof SupabaseError && (e.status === 404 || /resumo_mes|PGRST202/.test(e.message))) throw new DashError('O resumo do mês ainda não foi instalado no banco. Falta aplicar a migração 20261118000000_resumo_mes.sql (ver Sincronização).')
        throw e
      }
    }

    // ---------- Auditoria e vendedoras ----------
    // Última auditoria ERP × sistema (ao centavo) e o histórico das últimas rodadas.
    case 'auditoria': {
      const [ultima] = await db.select('sync_runs', 'dataset=eq.auditoria&status=neq.error&select=started_at,finished_at,status,details&order=started_at.desc&limit=1')
      const historico = await db.select('sync_runs', 'dataset=eq.auditoria&select=started_at,finished_at,status,error&order=started_at.desc&limit=10')
      return { ultima: ultima ?? null, historico }
    }

    // Por vendedora no período: vendido, devoluções e o que ela comprou como cliente.
    case 'vendedoras':
    case 'vendedora': {
      const fim = hojeBelem()
      const de = ISO.test(q.get('de') ?? '') ? q.get('de')! : fim.slice(0, 8) + '01'
      const ate = ISO.test(q.get('ate') ?? '') ? q.get('ate')! : fim
      if (de > ate) throw new DashError('A data inicial é depois da final.')
      try {
        if (path === 'vendedoras') {
          const e = q.get('empresa'), empresa = e && /^\d{1,6}$/.test(e) ? Number(e) : null
          try { return { de, ate, empresa, ...(await db.rpc<Record<string, unknown>>('vendedoras_painel', { p_de: de, p_ate: ate, p_empresa: empresa })) } }
          catch (e) {
            // Banco ainda com a versão anterior da função (sem filtro de loja): mostra o que ela tem.
            if (!(e instanceof SupabaseError && /PGRST202|vendedoras_painel/.test(e.message))) throw e
            const lista = await db.rpc<{ vendas: number; liquido: number; devolvido: number; devolucoes: number }[]>('vendedoras_resumo', { p_de: de, p_ate: ate })
            const s = (f: (x: typeof lista[number]) => number) => lista.reduce((a, x) => a + Math.round(Number(f(x)) * 100), 0) / 100
            const porVend = lista.reduce((a, x) => a + Number(x.vendas), 0)
            return { de, ate, empresa: null, vendedoras: lista, empresas: [], totais: { vendas: porVend, vendas_por_vendedora: porVend, vendas_por_vendedora_dia: porVend, liquido: s(x => x.liquido), devolvido: s(x => x.devolvido), devolucoes: s(x => x.devolucoes) } }
          }
        }
        const id = int(q.get('id'), -1, 0, 2_000_000_000)
        if (id < 0) throw new DashError('Vendedora inválida.')
        return { de, ate, ...(await db.rpc<Record<string, unknown>>('vendedora_detalhe', { p_id: id, p_de: de, p_ate: ate })) }
      } catch (e) {
        if (e instanceof SupabaseError && (e.status === 404 || /vendedora|PGRST202/.test(e.message))) throw new DashError('O painel de vendedoras ainda não foi instalado no banco (migração 20261124000000_auditoria_vendedoras.sql).')
        throw e
      }
    }

    // Relatório montado pelo usuário: a configuração vai inteira para a função relatorio(), que só aceita
    // fontes, agrupamentos, métricas e filtros de listas fechadas.
    case 'relatorio': {
      let p: Record<string, unknown>
      try { p = JSON.parse(q.get('p') ?? '{}') } catch { throw new DashError('Configuração do relatório inválida.') }
      if (!p || typeof p !== 'object' || Array.isArray(p)) throw new DashError('Configuração do relatório inválida.')
      for (const k of ['de', 'ate']) if (p[k] != null && !ISO.test(String(p[k]))) throw new DashError('Data inválida no relatório.')
      try {
        // Custo e lucro vêm do custo médio (frações de centavo): arredonda ao centavo, como o resto do relatório.
        const r = await relatorioExato(db, p)
        const cent = (o: Record<string, unknown>) => { for (const k of ['custo', 'lucro']) if (typeof o[k] === 'number') o[k] = Math.round((o[k] as number) * 100) / 100; return o }
        r.linhas.forEach(cent); if (r.totais) cent(r.totais)
        return r
      }
      catch (e) {
        if (e instanceof SupabaseError && /PGRST202|function public\.relatorio/.test(e.message)) throw new DashError('O módulo de relatórios ainda não foi instalado no banco (migração 20261127000000_relatorio.sql).')
        if (e instanceof SupabaseError && e.status < 500) throw new DashError(e.message.replace(/^Supabase \d+: /, ''))
        throw e
      }
    }

    // Log de modificações dos itens (saldo, preço): quem, quando, operação, documento, antes e depois.
    case 'log': {
      const v = q.get('variacao'), tipo = pick(q.get('tipo'), ['venda', 'devolucao', 'entrada', 'implantacao', 'ajuste', 'ajuste_lote', 'outra_entrada', 'outra_saida', 'preco', 'entradas', 'saidas', 'manuais', 'suspeitos', 'outro'])
      const u = q.get('usuario'), s = busca(q.get('busca'))
      const de = ISO.test(q.get('de') ?? '') ? q.get('de') : null, ate = ISO.test(q.get('ate') ?? '') ? q.get('ate') : null
      const p = { variacao: v && /^\d{1,12}$/.test(v) ? Number(v) : null, tipo, usuario: u && /^\d{1,12}$/.test(u) ? Number(u) : null, busca: s || null, de, ate,
        limite: int(q.get('limit'), 50, 1, 500), offset: int(q.get('offset'), 0, 0, 10_000_000) }
      try { return await db.rpc('log_movimentos', { p }) }
      catch (e) { if (e instanceof SupabaseError && /PGRST202|log_movimentos/.test(e.message)) throw new DashError('O log de modificações ainda não foi instalado no banco (migração 20261201000000_log_movimentos.sql).'); throw e }
    }
    case 'log-usuarios':
      return db.rpc('log_usuarios', {}).catch(() => [])

    // Amostra aleatória de produtos para o relatório do produto.
    case 'produtos-amostra': {
      const n = int(q.get('n'), 5, 1, 50), situacao = pick(q.get('situacao'), SITUACOES), setor = pick(q.get('setor'), [...SETORES, 'Não classificado'])
      try { return await db.rpc('produtos_amostra', { p_n: n, p_situacao: situacao, p_setor: setor }) }
      catch (e) {
        if (!(e instanceof SupabaseError && /PGRST202|produtos_amostra/.test(e.message))) throw e
        // Sem a função no banco: sorteia posições e busca só código e nome de cada uma.
        const filtro = (situacao ? `&situacao=eq.${situacao}` : '') + (setor ? `&setor=eq.${encodeURIComponent(setor)}` : '')
        const total = await db.count('vw_produto_ncm', `select=idmercadoriavariacao${filtro}`)
        const posicoes = new Set<number>()
        while (posicoes.size < Math.min(n, total)) posicoes.add(Math.floor(Math.random() * total))
        const rows = await Promise.all([...posicoes].map(o => db.select('vw_produto_ncm', `select=idmercadoriavariacao,descricao${filtro}&order=idmercadoriavariacao.asc&limit=1&offset=${o}`)))
        return rows.flat()
      }
    }

    // Mix e demanda: cada produto mês a mês no ano (com fornecedor principal) e troca de embalagem numa linha de produto.
    case 'mix': {
      const ano = int(q.get('ano'), Number(hojeBelem().slice(0, 4)), 2020, 2100)
      const setor = pick(q.get('setor'), [...SETORES, 'Não classificado'])
      return mixAno(db, ano, setor, hojeBelem(), setorc(q.get('setorc'))).catch(e => { throw faltaSetores(e) })
    }
    case 'mix-familia': {
      const ids = (q.get('ids') ?? '').split(',').map(Number).filter(x => Number.isInteger(x) && x > 0)
      if (!ids.length) throw new DashError('Informe os itens da linha de produto.')
      return mixFamilia(db, ids, hojeBelem(), relatorioExato)
    }

    // ---------- Setores comerciais (classificação da loja) ----------
    case 'setores-comerciais':
      return db.select('cad_setor_comercial_lista', 'select=nome,ordem,mercadoria&order=ordem.asc,nome.asc').catch(e => { throw faltaSetores(e) })
    // Setor x mês no ano: faturamento, lucro, margem e quantidade (base da aba Setores no Mix).
    case 'setores-mes': {
      const ano = int(q.get('ano'), Number(hojeBelem().slice(0, 4)), 2020, 2100)
      return relatorioExato(db, { fonte: 'vendas', de: `${ano}-01-01`, ate: `${ano}-12-31`, grupos: ['setor_comercial', 'mes'], metricas: ['qtd', 'liquido', 'lucro', 'documentos'], limite: 5000 })
        .catch(e => { throw faltaSetores(e) })
    }
    // Perda por volume: cada setor contra o seu mês de maior quantidade; produtos do setor escolhido com estoque e entradas.
    case 'perda-volume': {
      const mes = q.get('mes') && /^\d{4}-\d{2}$/.test(q.get('mes')!) ? `${q.get('mes')}-01` : null
      return db.rpc('perda_volume', { p: { mes, setor: setorc(q.get('setor')) } }).catch(e => { throw faltaSetores(e) })
    }
    // Conferência com os totais do relatório do ERP (gabarito por mês).
    case 'conferencia-erp':
      return db.rpc('conferencia_erp', {}).catch(e => { throw faltaSetores(e) })
    // Produtos vendidos no ano que ainda não têm setor comercial (para classificar).
    case 'sem-setor': {
      const ano = int(q.get('ano'), Number(hojeBelem().slice(0, 4)), 2020, 2100)
      return relatorioExato(db, { fonte: 'vendas', de: `${ano}-01-01`, ate: `${ano}-12-31`, grupos: ['item'], metricas: ['liquido', 'qtd', 'documentos'], filtros: { setor_comercial: 'Sem setor' }, ordem: 'liquido', limite: 500 })
        .catch(e => { throw faltaSetores(e) })
    }

    // Conferência física: só lê o espelho do ERP; grava apenas nas tabelas cf_* (ações em index.ts).
    case 'av-lista': case 'av-devolucao': case 'av-entradas': case 'av-recebimento': case 'av-opcoes': case 'av-notas': case 'av-nota-itens': {
      try {
        if (path === 'av-notas') return await avNotas(db, hojeBelem())
        if (path === 'av-nota-itens') return await avNotaItens(db, q)
        if (path === 'av-lista') return await avLista(db, q)
        if (path === 'av-recebimento') return await avDoRecebimento(db)
        if (path === 'av-opcoes') {
          const [config, op, cx] = await Promise.all([avConfig(db), cfOpcoes(db, hojeBelem()), avConfigComXml(db)])
          return { config, xml: cx.xml, fornecedores: op.fornecedores }
        }
        const id = Number(q.get('id'))
        if (!Number.isSafeInteger(id) || id <= 0) throw new DashError('"id" inválido.')
        return path === 'av-devolucao' ? await avDetalhe(db, id) : await avEntradas(db, id)
      } catch (e) { if (e instanceof AvErro) throw new DashError(e.message); throw e }
    }
    case 'cf-bipe': case 'cf-opcoes': case 'cf-lista': case 'cf-conferencia': case 'cf-movimentos': case 'cf-relatorio': {
      try {
        if (path === 'cf-bipe') return await cfBipe(db, q.get('codigo') ?? '')
        if (path === 'cf-opcoes') return await cfOpcoes(db, hojeBelem())
        if (path === 'cf-lista') return await cfLista(db, q)
        if (path === 'cf-relatorio') return await cfRelatorio(db, q)
        const id = Number(q.get('id'))
        if (!Number.isSafeInteger(id) || id <= 0) throw new DashError('"id" inválido.')
        return path === 'cf-conferencia' ? await cfDetalhe(db, id) : await cfMovimentos(db, id)
      } catch (e) { if (e instanceof CfErro) throw new DashError(e.message); throw e }
    }

    // Simples Nacional: notas emitidas por mês e ano, RBT12 e alíquota efetiva estimada (Anexo I).
    case 'simples': {
      const hoje = hojeBelem(), anoQ = Number(q.get('ano'))
      const ano = Number.isInteger(anoQ) && anoQ >= 2000 && anoQ <= Number(hoje.slice(0, 4)) ? anoQ : Number(hoje.slice(0, 4))
      try { return await simplesNacional(db, ano, hoje) } catch (e) { if (e instanceof SimplesErro) throw new DashError(e.message); throw e }
    }

    // Tributação de ICMS: perfil de cada produto vendido no período (Tributada, Isenta, Substituída) e as regras do PA.
    case 'tributacao': {
      const fim = hojeBelem()
      const de = ISO.test(q.get('de') ?? '') ? q.get('de')! : fim.slice(0, 8) + '01'
      const ate = ISO.test(q.get('ate') ?? '') ? q.get('ate')! : fim
      if (de > ate) throw new DashError('A data inicial é depois da final.')
      const [t, vendas, ncm] = await Promise.all([
        carregarTributacao(db),
        db.rpc<{ linhas: Record<string, unknown>[]; limitado?: boolean }>('relatorio', { p: { fonte: 'vendas', de, ate, grupos: ['item'], metricas: ['qtd', 'liquido', 'documentos'], limite: 5000, ordem: 'liquido' } }),
        db.selectAll<{ idmercadoriavariacao: number; ncm: string | null }>('vw_produto_classe', 'select=idmercadoriavariacao,ncm&order=idmercadoriavariacao.asc').catch(() => []),
      ])
      const ncmDe = new Map(ncm.map(x => [Number(x.idmercadoriavariacao), x.ncm]))
      return {
        de, ate, completo: t.completo, lido_em: t.lido_em, produtos_lidos: t.produtos_lidos, perfis: t.perfis, regras: t.regras, classificacoes: t.classificacoes, limitado: !!vendas.limitado,
        // [variação, produto, NCM, perfil na empresa, na variação, na mercadoria (null = ainda não lido), qtd, valor, nº de vendas]
        itens: vendas.linhas.map(l => { const id = Number(l.variacao), p = t.mapa.get(id); return [id, l.produto, ncmDe.get(id) ?? null, p?.pe ?? null, p?.pv ?? null, p?.pm ?? null, Number(l.qtd ?? 0), Number(l.liquido ?? 0), Number(l.documentos ?? 0)] }),
      }
    }

    // Custos do mês por setor comercial: CMV, CMA e CMC (farmácia pelo custo da última compra).
    case 'custos-mes': {
      const m = q.get('mes')
      const mes = m && /^\d{4}-(0[1-9]|1[0-2])$/.test(m) ? m : hojeBelem().slice(0, 7)
      return custosMes(db, mes)
    }

    // Devoluções do mês, uma a uma (cliente, quem lançou, vendedora, venda de origem, itens).
    case 'devolucoes-mes': {
      const m = q.get('mes')
      return devolucoesMes(db, m && /^\d{4}-(0[1-9]|1[0-2])$/.test(m) ? m : hojeBelem().slice(0, 7))
    }

    // Estoque inicial de cada mês (calculado de madrugada pelo cron).
    case 'estoque-inicial':
      return lerEstoqueInicial(db)

    // Fechamento do mês no formato da planilha da loja (semanas, notas, CMV custo efetivo, ano anterior, meta).
    case 'fechamento': {
      const m = q.get('mes')
      return fechamentoMes(db, m && /^\d{4}-(0[1-9]|1[0-2])$/.test(m) ? m : hojeBelem().slice(0, 7))
    }

    // Ponte do estoque do mês (EI + entradas − saídas = EF), calculada pelo cron.
    case 'ponte': {
      const m = q.get('mes')
      return lerPonte(db, m && /^\d{4}-(0[1-9]|1[0-2])$/.test(m) ? m : hojeBelem().slice(0, 7))
    }

    // Giro e tempo de prateleira dos produtos de um fornecedor.
    case 'giro-fornecedor': {
      const f = q.get('fornecedor')
      if (!f || !/^\d{1,12}$/.test(f)) throw new DashError('Escolha um fornecedor.')
      const meses = [3, 6, 12].includes(Number(q.get('meses'))) ? Number(q.get('meses')) : 12
      return giroFornecedor(db, Number(f), meses, hojeBelem())
    }

    // Controle de saída por nota de entrada (parcerias / giro de capital com o fornecedor).
    case 'controle-nota':
      return controleNota(db, String(q.get('nota') ?? ''), hojeBelem())
    case 'controle-notas':
      return controleEmpresa(db, String(q.get('empresa') ?? ''), hojeBelem())
    case 'controle-nota-cadastro':
      return lerNota(db, String(q.get('nota') ?? ''))
    // Sugestivo de pedido: dados dos itens escolhidos (ou dos itens de um fornecedor) para montar o pedido.
    case 'pedido-itens':
      return pedidoItens(db, q, hojeBelem())
    // Auditoria de bonificação: nota de bonificação × nota faturada, diluição, lançamento, validade e saída.
    case 'bonificacao':
      return auditoriaBonificacao(db, q, hojeBelem())
    // Conferência de recebimento: XML da NF-e × contagem × sistema × lançamento no ERP.
    case 'recebimentos':
      return listarRecebimentos(db)
    case 'recebimento':
      return detalheRecebimento(db, q)
    case 'recebimento-nota':
      return notaRecebimento(db, q)
    case 'vet-receitas': case 'vet-receita': case 'vet-medicos': case 'vet-config': case 'vet-tutores': case 'vet-fichas':
      try {
        return await (path === 'vet-receitas' ? vetReceitas(db, q) : path === 'vet-receita' ? vetReceita(db, q) : path === 'vet-medicos' ? vetMedicos(db) : path === 'vet-tutores' ? vetTutores(db, q) : path === 'vet-fichas' ? vetFichas(db, q) : vetConfigAdmin(db))
      } catch (e) { if (e instanceof VetErro) throw new DashError(e.message); throw e }
    case 'bonificacao-custo':
      return custoInfladoBonificacao(db, q, hojeBelem())
    case 'pedidos':
      return listarPedidos(db, q)
    case 'pedido':
      return lerPedido(db, q)

    // Números por setor comercial para o mapa 3D da loja (venda, margem, estoque, parado, falta, validade).
    case 'mapa-loja': {
      const dias = [7, 30, 90, 365].includes(Number(q.get('dias'))) ? Number(q.get('dias')) : 30
      const ate = hojeBelem()
      return mapaLoja(db, addDays(ate, -(dias - 1)), ate, dias)
    }

    // Prateleiras do mapa da loja: de uma gôndola, resumo por gôndola e entradas/saídas no período.
    case 'prateleiras': {
      const g = q.get('gondola') ?? ''
      if (!/^[A-Z][0-9]{1,2}$/.test(g)) throw new DashError('Gôndola inválida.')
      return prateleirasGondola(db, g)
    }
    case 'prateleiras-resumo':
      return prateleirasResumo(db)
    // Móveis montáveis do mapa (tipo, posição, direção, medidas e montagem).
    case 'moveis':
      return moveisLista(db)
    // Relatório de um móvel (prateleiras, produtos, prateleira x depósito x ERP) para conferência e auditoria.
    case 'movel-relatorio': {
      const c = q.get('codigo') ?? ''
      if (!/^[A-Z]([0-9]{1,2})?$/.test(c)) throw new DashError('Móvel inválido.')
      return prateleirasMovel(db, c)
    }
    case 'prateleiras-mov': {
      const de = ISO.test(q.get('de') ?? '') ? q.get('de')! : hojeBelem(), ate = ISO.test(q.get('ate') ?? '') ? q.get('ate')! : de
      const g = q.get('gondola')
      return prateleirasMovimento(db, de, ate, g && /^[A-Z][0-9]{1,2}$/.test(g) ? g : null)
    }

    // Vendas perdidas (produto em falta) registradas pelas atendentes.
    case 'faltas': {
      const fim = hojeBelem(), de = ISO.test(q.get('de') ?? '') ? q.get('de')! : fim.slice(0, 8) + '01', ate = ISO.test(q.get('ate') ?? '') ? q.get('ate')! : fim
      try { return await relatorioFaltas(db, de, ate) } catch (e) { if (e instanceof FaltaErro) throw new DashError(e.message); throw e }
    }

    case 'meses':
      return db.select('vw_meses_movimento', 'select=mes,documentos&order=mes.desc').catch(() => [])

    // ---------- Gestão do estoque ----------
    // Curva ABC: quantos itens e quanto do faturamento em cada classe, e a curva de Pareto resumida.
    case 'abc': {
      try {
        const rows = await db.selectAll<{ posicao: number; acumulado_pct: Num; participacao_pct: Num; faturamento: Num; classe: string; referencia: string }>('mv_produto_abc', 'select=posicao,acumulado_pct,participacao_pct,faturamento,classe,referencia&order=posicao.asc')
        const total = rows.length
        const classes = CLASSES.map(c => {
          const r = rows.filter(x => x.classe === c)
          return { classe: c, itens: r.length, itens_pct: total ? r.length * 100 / total : 0, faturamento: r.reduce((a, x) => a + n(x.faturamento), 0), faturamento_pct: r.reduce((a, x) => a + n(x.participacao_pct), 0) }
        })
        const curva = amostra(rows.map(r => ({ posicao: Number(r.posicao), itens_pct: total ? Number(r.posicao) * 100 / total : 0, acumulado_pct: n(r.acumulado_pct), classe: r.classe })))
        return { total, referencia: rows[0]?.referencia ?? null, classes, curva }
      } catch (e) { throw faltaGestao(e) }
    }

    // Qualidade do dado: lista de problemas por item, do item A de maior valor para baixo.
    case 'qualidade': {
      const limit = int(q.get('limit'), 50, 1, 200), offset = int(q.get('offset'), 0, 0, 1_000_000)
      const prob = pick(q.get('problema'), PROBLEMAS), cls = pick(q.get('classe'), CLASSES), s = busca(q.get('busca'))
      const filtro = (prob ? `&problema=eq.${prob}` : '') + (cls ? `&classe=eq.${cls}` : '') + (s ? ilike('descricao', s) : '')
      const ord = pick(q.get('ordem'), ['valor', 'faturamento', 'estoque', 'descricao'])
      const ordem = ord ? `&order=${ord}.${q.get('dir') === 'asc' ? 'asc' : 'desc'}.nullslast` : '&order=classe.asc,valor.desc.nullslast,faturamento.desc'
      return db.selectPage('vw_qualidade_dados', `select=*${filtro}${ordem}`, limit, offset).catch(e => { throw faltaGestao(e) })
    }

    case 'qualidade-resumo': {
      const [problemas, carga] = await Promise.all([db.select('vw_qualidade_resumo', 'select=*').catch(e => { throw faltaGestao(e) }), cargaVendas(db)])
      return { problemas, carga }
    }

    // Sugestão de compra: itens no ponto de pedido ou abaixo, com último preço e fornecedor.
    case 'reposicao': {
      const limit = int(q.get('limit'), 50, 1, q.get('fornecedor') ? 1000 : 200), offset = int(q.get('offset'), 0, 0, 1_000_000)
      const filtro = filtroReposicao(q)
      const ord = pick(q.get('ordem'), ['valor_sugestao', 'sugestao_compra', 'venda_media_diaria', 'cobertura_dias', 'estoque', 'descricao', 'classe', 'ponto_pedido', 'estoque_maximo'])
      const ordem = ord ? `&order=${ord}.${q.get('dir') === 'asc' ? 'asc' : 'desc'}.nullslast` : '&order=classe.asc,em_ruptura.desc,venda_media_diaria.desc'
      const fq = q.get('fornecedor'), forn = fq !== null && /^\d{1,10}$/.test(fq) ? Number(fq) : null
      const pagina = forn === null
        ? db.selectPage<Record<string, unknown>>('vw_reposicao', `select=*${filtro}${ordem}`, limit, offset)
        // Um fornecedor (pela última compra de cada item): lê a sugestão inteira e filtra aqui.
        : db.selectAll<Record<string, unknown>>('vw_reposicao', `select=*${filtro}${ordem}`).then(async todas => {
            const ult = await ultimoFornecedorDe(db, todas.map(r => Number(r.idmercadoriavariacao)))
            const dele = todas.filter(r => (ult.get(Number(r.idmercadoriavariacao)) ?? 0) === forn)
            return { rows: dele.slice(offset, offset + limit), total: dele.length }
          })
      const [page, carga, cfg] = await Promise.all([
        pagina.catch(e => { throw faltaGestao(e) }),
        cargaVendas(db),
        db.select('cfg_reposicao', 'select=*&order=classe.asc').catch(() => []),
      ])
      return { ...page, rows: await comUltimaCompra(db, page.rows), carga, parametros: cfg }
    }

    // Sugestão de compra somada por fornecedor (o da última compra de cada item), com os mesmos filtros da lista.
    case 'reposicao-fornecedores': {
      const todas = await db.selectAll<{ idmercadoriavariacao: number; valor_sugestao: Num; em_ruptura: boolean; classe: string }>('vw_reposicao', `select=idmercadoriavariacao,valor_sugestao,em_ruptura,classe${filtroReposicao(q)}&order=idmercadoriavariacao.asc`).catch(e => { throw faltaGestao(e) })
      const ult = await ultimoFornecedorDe(db, todas.map(r => Number(r.idmercadoriavariacao)))
      const g = new Map<number, { idfornecedor: number; itens: number; valor: number; sem_custo: number; em_falta: number; classe_a: number }>()
      for (const r of todas) {
        const f = ult.get(Number(r.idmercadoriavariacao)) ?? 0
        const x = g.get(f) ?? { idfornecedor: f, itens: 0, valor: 0, sem_custo: 0, em_falta: 0, classe_a: 0 }
        x.itens++; if (r.valor_sugestao === null) x.sem_custo++; else x.valor += n(r.valor_sugestao)
        if (r.em_ruptura) x.em_falta++; if (r.classe === 'A') x.classe_a++
        g.set(f, x)
      }
      const nome = await nomesPessoas(db, [...g.keys()].filter(f => f > 0))
      const rows = [...g.values()].map(x => ({ ...x, valor: Math.round(x.valor * 100) / 100, nome: x.idfornecedor ? nome.get(x.idfornecedor) || `Fornecedor ${x.idfornecedor}` : 'Sem compra registrada' }))
        .sort((a, b) => (a.idfornecedor === 0 ? 1 : 0) - (b.idfornecedor === 0 ? 1 : 0) || b.valor - a.valor)
      return { rows, itens: todas.length, valor: Math.round(rows.reduce((a, r) => a + r.valor, 0) * 100) / 100 }
    }

    // Contagem cíclica: lista do dia (A, depois B, depois C) e o que falta por classe.
    case 'contagem': {
      const limit = int(q.get('limit'), 85, 1, 300), s = busca(q.get('busca')), cls = pick(q.get('classe'), CLASSES)
      // Só dígitos (leitor de código de barras): procura pelo EAN exato; senão, pela descrição.
      const filtro = (cls ? `&classe=eq.${cls}` : '') + (/^\d{6,14}$/.test(s) ? `&codigobarras=eq.${s}` : s ? ilike('descricao', s) : '')
      try {
        const [lista, resumo] = await Promise.all([
          db.select('vw_contagem_pendente', `select=*${filtro}&order=prioridade.asc,posicao.asc,valor_estoque.desc.nullslast&limit=${limit}`),
          db.select<{ classe: string; pendentes: Num }>('vw_contagem_resumo', 'select=classe,pendentes'),
        ])
        const qtd = (k: string) => n(resumo.find(r => r.classe === k)?.pendentes ?? 0)
        const a = qtd('A'), b = qtd('B'), c = qtd('C')
        return { lista, pendentes: { A: a, B: b, C: c }, por_dia: { A: Math.ceil(a / 22), B: Math.ceil(b / 66), C: Math.ceil(c / 264) } }
      } catch (e) { throw faltaGestao(e) }
    }

    // Conciliação: acurácia por mês e classe e as últimas contagens com a diferença para o sistema.
    case 'conciliacao': {
      try {
        const [acuracia, ultimas] = await Promise.all([
          db.select('vw_contagem_acuracia', 'select=*&order=mes.desc,classe.asc&limit=36'),
          db.select<Record<string, Num>>('cnt_contagem', 'select=*&order=contado_em.desc&limit=50'),
        ])
        const ids = [...new Set(ultimas.map(u => Number(u.idmercadoriavariacao)).filter(Number.isSafeInteger))]
        const nomes = ids.length ? await db.select<{ idmercadoriavariacao: number; descricao: string | null }>('vw_produto_desempenho', `idmercadoriavariacao=in.(${ids.join(',')})&select=idmercadoriavariacao,descricao`) : []
        const nome = new Map(nomes.map(x => [Number(x.idmercadoriavariacao), x.descricao]))
        return { acuracia, ultimas: ultimas.map(u => ({ ...u, descricao: nome.get(Number(u.idmercadoriavariacao)) ?? null, diferenca: n(u.qtd_contada) - n(u.qtd_sistema) })) }
      } catch (e) { throw faltaGestao(e) }
    }

    // Relatório de custo-serviço: um mês por linha.
    case 'custo-servico':
      return db.select('vw_custo_servico_mensal', 'select=*&order=mes.desc&limit=24').catch(e => { throw faltaGestao(e) })

    // Ficha completa de um item (painel que abre ao clicar no produto).
    case 'produto': {
      const id = q.get('id')
      if (!id || !/^\d{1,12}$/.test(id)) throw new DashError('Informe o id da variação.')
      const r = await produtoDetalhe(Number(id), db)
      if (!r) throw new DashError('Item não encontrado.')
      return r
    }
  }
  throw new DashError('Consulta desconhecida.')
}

/** A classificação dos produtos é pronta (mv_produto_classe): refaz na hora para a regra salva valer já. */
async function atualizarClasse(db: Supabase) {
  await db.rpc('atualizar_classe', {}).catch(e => { if (!(e instanceof SupabaseError && /atualizar_classe|PGRST202/.test(e.message))) throw e })
}

/** Cria, altera ou remove ({"prefixo", "setor": null}) uma regra de setor por prefixo de NCM. */
export async function salvarRegraNcm(db: Supabase, body: Record<string, unknown>) {
  const p = typeof body.prefixo === 'string' ? body.prefixo.replace(/\D/g, '') : ''
  if (!/^\d{2,8}$/.test(p)) throw new DashError('"prefixo" precisa ter de 2 a 8 dígitos do NCM.')
  if (body.setor === null) await db.deleteWhere('cfg_ncm_setor', `prefixo=eq.${p}`)
  else {
    if (typeof body.setor !== 'string' || !SETORES.includes(body.setor)) throw new DashError(`"setor" precisa ser um de: ${SETORES.join(', ')} (ou null).`)
    await db.upsert('cfg_ncm_setor', [{ prefixo: p, setor: body.setor }], 'prefixo')
  }
  await atualizarClasse(db)
  return { ok: true }
}

/** Classifica uma seção do ERP num setor (ou remove a classificação). */
export async function salvarSecao(db: Supabase, body: Record<string, unknown>) {
  const id = body.idsecao
  if (!Number.isSafeInteger(id)) throw new DashError('"idsecao" inválido.')
  if (body.setor === null) await db.deleteWhere('cfg_secao_setor', `idsecao=eq.${id}`)
  else {
    if (typeof body.setor !== 'string' || !SETORES.includes(body.setor)) throw new DashError(`"setor" precisa ser um de: ${SETORES.join(', ')} (ou null).`)
    await db.upsert('cfg_secao_setor', [{ idsecao: id, setor: body.setor }], 'idsecao')
  }
  await atualizarClasse(db)
  return { ok: true }
}

/** Classifica um produto num setor comercial (ou tira a classificação, com setor null). Vale para todas as telas. */
export async function salvarSetorComercial(db: Supabase, body: Record<string, unknown>, quem: string) {
  const ids = (Array.isArray(body.ids) ? body.ids : [body.idmercadoriavariacao]).map(Number)
  if (!ids.length || ids.length > 500 || !ids.every(id => Number.isSafeInteger(id) && id > 0)) throw new DashError('"ids" inválido (de 1 a 500 códigos de produto).')
  if (body.setor === null) { await db.deleteWhere('cad_setor_comercial', `idmercadoriavariacao=in.(${ids.join(',')})`); return { ok: true, removidos: ids.length } }
  const lista = await db.select<{ nome: string }>('cad_setor_comercial_lista', 'select=nome').catch(e => { throw faltaSetores(e) })
  if (typeof body.setor !== 'string' || !lista.some(l => l.nome === body.setor)) throw new DashError(`"setor" precisa ser um de: ${lista.map(l => l.nome).join(', ')} (ou null).`)
  const agora = new Date().toISOString()
  await db.upsert('cad_setor_comercial', ids.map(id => ({ idmercadoriavariacao: id, setor: body.setor, origem: 'sistema', atualizado_em: agora, atualizado_por: quem.slice(0, 120) })), 'idmercadoriavariacao')
  return { ok: true, salvos: ids.length }
}

/** Registra uma contagem física. O saldo do sistema e o custo são lidos aqui, no momento da contagem. */
export async function salvarContagem(db: Supabase, body: Record<string, unknown>, quem: string) {
  const id = body.idmercadoriavariacao
  if (!Number.isSafeInteger(id) || (id as number) <= 0) throw new DashError('"idmercadoriavariacao" inválido.')
  const qtd = typeof body.qtd_contada === 'number' ? body.qtd_contada : Number(body.qtd_contada)
  if (!Number.isFinite(qtd) || qtd < 0 || qtd > 1_000_000) throw new DashError('"qtd_contada" precisa ser um número de 0 a 1.000.000.')
  const motivo = body.motivo === undefined || body.motivo === null || body.motivo === '' ? null : body.motivo
  if (motivo !== null && (typeof motivo !== 'string' || !MOTIVOS.includes(motivo))) throw new DashError(`"motivo" precisa ser um de: ${MOTIVOS.join(', ')}.`)
  const obs = typeof body.observacao === 'string' ? body.observacao.trim().slice(0, 300) : null
  const [item] = await db.select<{ estoque_atual: Num; custo_unitario: Num }>('vw_produto_desempenho', `idmercadoriavariacao=eq.${id}&select=estoque_atual,custo_unitario`)
  if (!item) throw new DashError('Item não encontrado.')
  const [abc] = await db.select<{ classe: string }>('mv_produto_abc', `idmercadoriavariacao=eq.${id}&select=classe`).catch(e => { throw faltaGestao(e) })
  const [salvo] = await db.insert<Record<string, unknown>>('cnt_contagem', {
    idmercadoriavariacao: id, qtd_contada: qtd, qtd_sistema: n(item.estoque_atual), custo_unitario: item.custo_unitario === null ? null : n(item.custo_unitario),
    classe: abc?.classe ?? 'C', motivo, observacao: obs || null, contado_por: quem.slice(0, 120),
  }).catch(e => { throw faltaGestao(e) })
  return { ok: true, contagem: salvo, diferenca: qtd - n(item.estoque_atual) }
}
