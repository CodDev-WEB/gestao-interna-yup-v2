// Sugestivo de pedido: escolhe o fornecedor, adiciona os itens (pela busca ou trazendo os do fornecedor), digita a
// quantidade e vê custo, total e quanto o estoque vai durar. Exporta em Excel/PDF ou copia o texto do pedido.
// Cada pedido é de um único fornecedor e fica salvo no sistema (lista "Pedidos salvos"): a equipe abre, altera,
// marca como enviado, cancela ou exclui. O que ainda não foi salvo fica guardado neste navegador.
import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Ban, Boxes, ClipboardCopy, FolderOpen, Package, Plus, RotateCcw, Save, Send, Trash2, TrendingDown, Wallet, Wand2, X } from 'lucide-react'
import { api, useApi } from '../api'
import { brl, data, dec, int } from '../format'
import { registrarExportacaoCompleta } from '../exportar'
import { ItemLink } from '../ProdutoPainel'
import { ClasseTag } from '../gestao'
import { Empty, ErrorState, Metric, PageHead } from '../ui'

type ItemApi = {
  id: number; descricao: string; codigobarras: string | null; secao: string | null; classe: string | null; estoque: number
  venda_dia: number; ponto_pedido: number | null; estoque_maximo: number | null; sugestao: number; demanda_irregular: boolean
  custo: number | null; custo_origem: 'fornecedor' | 'ultima_compra' | 'cadastro' | null; custo_fornecedor: number | null; compra_fornecedor: string | null
  custo_ultima: number | null; ultima_compra: string | null; ultimo_fornecedor: string | null; preco_venda: number | null
  codigo_fornecedor: string | null; embalagem: string | null; fator: number | null
  margem: number | null; fornecedores: FornPreco[]; melhor: FornPreco | null; media_compra: number | null; media_margem: number | null; sem_preco: { id: number; nome: string }[]
  curva_forn: Curva | null; no_mix: boolean
  abc_forn: { curva: Curva; posicao: number; participacao: number; faturamento_12m: number; unidades_12m: number; vendas_12m: number; lucro_12m: number | null } | null
}
type FornPreco = { id: number; nome: string; custo: number; data: string; margem: number | null; antigo: boolean; compras_12m: number; unidades_12m: number; media_12m: number | null }
type Linha = ItemApi & { qtd: string; custoTxt: string; custoManual?: boolean }
type Achado = { idmercadoriavariacao: number; descricao: string | null; codigobarras: string | null; estoque_atual: number | string | null }
type Forn = { idfornecedor: number; nome: string | null }
type Col = 'produto' | 'curva' | 'estoque' | 'venda' | 'sugestao' | 'qtd' | 'custo' | 'melhor' | 'total' | 'dura'
const duraDe = (l: Linha) => (l.venda_dia > 0 ? Math.round((Math.max(l.estoque, 0) + qtdDe(l)) / l.venda_dia) : null)
/** Comparação de preço: o mais barato dos últimos 12 meses, se é outro fornecedor, e quanto se economiza por unidade. */
const comparar = (l: Linha, forn: string) => {
  const custo = custoDe(l), m = l.melhor
  const outro = !!m && custo > 0 && String(m.id) !== forn && m.custo < custo * 0.995
  return { melhor: m, outro, economiaUn: outro && m ? custo - m.custo : 0 }
}
/** Nome curto do fornecedor: até o tipo da empresa (LTDA, S/A, EIRELI, ME…); o nome completo fica no título. */
const curto = (n: string) => { const m = /^(.+?)\s+(LTDA\.?|S\.?\/?A\.?|EIRELI|EPP|ME|IND\.?\s|COM\.?\s)(\s|$)/i.exec(n); const r = (m ? m[1] : n).trim(); return r.length > 34 ? r.slice(0, 33) + '…' : r }
const margemDe = (l: Linha, custo: number) => (l.preco_venda && custo > 0 ? (l.preco_venda - custo) * 100 / l.preco_venda : null)
// Curva ABC do item na loja (a mesma de Compras sugeridas); item sem classe conta como C.
type Curva = 'A' | 'B' | 'C'
const CURVAS: Curva[] = ['A', 'B', 'C']
// Com fornecedor escolhido vale a curva dentro do fornecedor; sem fornecedor, a curva da loja.
const curvaDe = (l: { classe: string | null; curva_forn?: Curva | null }): Curva => l.curva_forn ?? (l.classe === 'A' || l.classe === 'B' ? l.classe : 'C')
type CurvaPor = 'faturamento' | 'unidades' | 'lucro'
const CURVA_POR: Record<CurvaPor, string> = { faturamento: 'faturamento', unidades: 'unidades vendidas', lucro: 'lucro' }
const CHAVE_CURVA = 'yup.pedido.curvapor'
const lerCurvaPor = (): CurvaPor => { try { const v = localStorage.getItem(CHAVE_CURVA); return v === 'unidades' || v === 'lucro' ? v : 'faturamento' } catch { return 'faturamento' } }
/** Explicação da curva do item, para o título (passar o mouse). */
const dicaCurva = (l: Linha, por: CurvaPor) => {
  const a = l.abc_forn, loja = l.classe === 'A' || l.classe === 'B' ? l.classe : 'C'
  if (!a) return `Curva ${loja} da loja (faturamento do último ano)`
  return [`${a.posicao}º item do fornecedor em ${CURVA_POR[por]} (${a.participacao.toLocaleString('pt-BR')}% do total dele)`,
    `Últimos 12 meses: ${dec(a.unidades_12m)} un. em ${int(a.vendas_12m)} vendas, ${brl(a.faturamento_12m)}${a.lucro_12m !== null ? `, lucro ${brl(a.lucro_12m)}` : ''}`,
    `Curva na loja: ${loja}`, ...(l.no_mix ? [] : ['Não foi comprado deste fornecedor nos últimos 12 meses'])].join('\n')
}
const valorCol = (l: Linha, c: Col, forn = ''): number | string | null => c === 'melhor' ? comparar(l, forn).economiaUn : c === 'produto' ? l.descricao : c === 'curva' ? curvaDe(l) : c === 'estoque' ? l.estoque : c === 'venda' ? l.venda_dia : c === 'sugestao' ? l.sugestao
  : c === 'qtd' ? qtdDe(l) : c === 'custo' ? custoDe(l) : c === 'total' ? qtdDe(l) * custoDe(l) : duraDe(l)
const COLS: { col: Col; nome: string }[] = [{ col: 'produto', nome: 'Produto' }, { col: 'curva', nome: 'Curva' }, { col: 'estoque', nome: 'Estoque' }, { col: 'venda', nome: 'Venda/dia' }, { col: 'sugestao', nome: 'Sugestão' }, { col: 'qtd', nome: 'Quantidade' }, { col: 'custo', nome: 'Custo unit.' }, { col: 'melhor', nome: 'Preço nos fornecedores' }, { col: 'total', nome: 'Total' }, { col: 'dura', nome: 'Dura' }]
type ItemRascunho = { id: number; qtd: string; custoTxt?: string; custoManual?: boolean }
type Situacao = 'aberto' | 'enviado' | 'cancelado'
type Atual = { id: number | null; versao: string | null; status: Situacao; alteradoPor?: string | null }
// O que fica neste navegador: o pedido da tela (salvo ou não) e se tem alteração ainda não salva.
type Rascunho = { id?: number | null; versao?: string | null; status?: Situacao; sujo?: boolean; forn: string; obs: string; itens: ItemRascunho[] }
type Salvo = {
  id: number; idfornecedor: number; fornecedor: string; status: Situacao; obs: string; qtd_itens: number; unidades: number; total: number
  criado_por: string | null; criado_em: string; alterado_por: string | null; alterado_em: string
  itens?: { id: number; descricao: string; qtd: number; custo?: number; manual?: boolean }[]
}
const SITUACAO: Record<Situacao, string> = { aberto: 'Em aberto', enviado: 'Enviado', cancelado: 'Cancelado' }
const NOVO: Atual = { id: null, versao: null, status: 'aberto' }
const dataHora = (iso: string) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })
const qtdTxt = (q: number) => (q > 0 ? String(q).replace('.', ',') : '')

const CHAVE = 'yup.pedido.rascunho'
const num = (v: string) => { const x = Number(v.replace(/\s/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.')); return Number.isFinite(x) ? x : NaN }
const din = (v: number | null) => (v === null ? '' : v.toFixed(2).replace('.', ','))
const qtdDe = (l: Linha) => { const q = num(l.qtd); return q > 0 ? q : 0 }
const custoDe = (l: Linha) => { const c = num(l.custoTxt); return c >= 0 ? c : (l.custo ?? 0) }
// De onde veio o custo unitário da linha, dito com o nome de quem vendeu.
const origemCusto = (l: Linha, nomeForn: string): { txt: string; alerta: boolean } => {
  if (l.custoManual) return { txt: 'valor digitado', alerta: false }
  if (l.custo_origem === 'fornecedor') return { txt: `preço de ${nomeForn ? curto(nomeForn) : 'este fornecedor'}${l.compra_fornecedor ? ` em ${data(l.compra_fornecedor)}` : ''}`, alerta: false }
  if (l.custo_origem === 'ultima_compra') return { txt: `nunca comprado deste · preço de ${l.ultimo_fornecedor ? curto(l.ultimo_fornecedor) : 'outro fornecedor'}${l.ultima_compra ? ` em ${data(l.ultima_compra)}` : ''}`, alerta: true }
  if (l.custo_origem === 'cadastro') return { txt: 'nunca comprado · custo do cadastro', alerta: true }
  return { txt: 'sem custo', alerta: true }
}
// O que significa cada coluna da tabela de itens (aparece embaixo, como legenda).
const LEGENDA: [string, string][] = [
  ['Produto', 'Nome do item no sistema. Embaixo: o código do item no fornecedor, a embalagem e o código de barras.'],
  ['Curva', 'Curva ABC dentro do fornecedor: os itens comprados dele nos últimos 12 meses, ordenados pelo que venderam na loja em 12 meses (faturamento, unidades vendidas ou lucro, escolha em "Curva por"). A = os que somam 80% (os mais vantajosos dele, que giram mais e não podem faltar); B = os próximos 15%; C = o resto e os sem venda. O número embaixo é a posição do item no fornecedor; passe o mouse para ver as vendas de 12 meses e a curva na loja. Ao trazer itens, a curva A vem primeiro e, dentro de cada curva, os que mais vendem por dia. Sem fornecedor escolhido vale a curva da loja.'],
  ['Estoque', 'Quantidade na loja hoje. Fica em vermelho quando está zerado ou negativo.'],
  ['Venda/dia', 'Média vendida por dia nos últimos 90 dias. "irregular": a venda varia muito de um dia para outro; confira a quantidade antes de pedir.'],
  ['Sugestão', 'Quanto comprar para levar o estoque até o máximo da classe, quando o item chegou ao ponto de pedido (a mesma conta de Compras sugeridas). Clique no número para usá-lo na quantidade. "—": ainda não precisa comprar.'],
  ['Quantidade', 'Quanto você vai pedir. Só os itens com quantidade entram no total, no Excel/PDF e no texto copiado.'],
  ['Custo unit.', 'Preço por unidade. É sempre o preço do fornecedor do pedido: o da última compra com ele ("preço de … em…"). Só quando o item nunca foi comprado dele aparece, em destaque, o preço de quem vendeu por último ("nunca comprado deste · preço de …"); sem nenhuma compra, o custo do cadastro. Pode ser alterado ("valor digitado"). "margem": quanto do preço de venda da tabela sobra depois do custo.'],
  ['Preço nos fornecedores', 'Todos os fornecedores que já venderam o item, do mais barato para o mais caro: o custo por unidade da última compra com cada um, a margem que daria e a data. "(este)" é o fornecedor escolhido; ★ é onde é mais viável comprar (menor custo com preço dos últimos 12 meses). Preço com mais de 12 meses aparece como "antigo" e não entra na indicação. "Média de compra": quanto o item custou em média nos últimos 12 meses, somando todos os fornecedores. Em vermelho: outro fornecedor está mais barato e quanto você economiza por unidade. "Também cadastrado": fornecedor ligado ao item no ERP, mas sem compra registrada. Ordenar por esta coluna põe no topo a maior economia.'],
  ['Total', 'Quantidade × custo unitário.'],
  ['Dura', 'Quantos dias o estoque de hoje mais a quantidade pedida aguentam no ritmo da venda por dia. "—": o item não teve venda nos últimos 90 dias.'],
]
const lerRascunho = (): Rascunho | null => { try { const r = JSON.parse(localStorage.getItem(CHAVE) ?? 'null'); return r && Array.isArray(r.itens) ? r : null } catch { return null } }

async function copiarTexto(t: string) {
  try { await navigator.clipboard.writeText(t); return true } catch { /* tenta o jeito antigo */ }
  try {
    const ta = document.createElement('textarea'); ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0'
    document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok
  } catch { return false }
}

export default function Pedido() {
  const inicial = useRef(lerRascunho())
  const [atual, setAtual] = useState<Atual>(inicial.current?.id ? { id: inicial.current.id, versao: inicial.current.versao ?? null, status: inicial.current.status ?? 'aberto' } : NOVO)
  const [sujo, setSujo] = useState(!!inicial.current?.sujo || (!inicial.current?.id && !!inicial.current?.itens.length))
  const [forn, setForn] = useState(inicial.current?.forn ?? '')
  const [obs, setObs] = useState(inicial.current?.obs ?? '')
  const [linhas, setLinhas] = useState<Linha[]>([])
  const [carregando, setCarregando] = useState('')
  const [salvando, setSalvando] = useState(false)
  const [erro, setErro] = useState('')
  const [aviso, setAviso] = useState('')
  const [q, setQ] = useState('')
  const [filtro, setFiltro] = useState<Situacao | ''>('aberto')
  // Curvas ABC: de quais trazer itens e qual ver na lista.
  const [curvasTrazer, setCurvasTrazer] = useState<Curva[]>(CURVAS)
  const [verCurva, setVerCurva] = useState<Curva | ''>('')
  const [curvaPor, setCurvaPor] = useState<CurvaPor>(lerCurvaPor)
  // Ordem da tabela: clicar no título ordena do menor para o maior; clicar de novo, do maior para o menor.
  // A ordem é fixada no clique: digitar uma quantidade não faz a linha mudar de lugar.
  const [ordem, setOrdem] = useState<{ col: Col; dir: 'asc' | 'desc'; ids: number[] } | null>(null)
  const [achados, setAchados] = useState<Achado[]>([])
  const lista = useApi<{ rows: Forn[] }>('dash/fornecedores?limit=200&offset=0&ordem=nome&dir=asc')
  const fornecedores = lista.data?.rows ?? []
  const salvos = useApi<{ rows: Salvo[] }>(`dash/pedidos${filtro ? `?status=${filtro}` : ''}`)
  const nomeDe = (f: string) => fornecedores.find(x => String(x.idfornecedor) === f)?.nome ?? (f ? `Fornecedor ${f}` : '')
  const nomeForn = nomeDe(forn)
  // Pedido enviado ou cancelado só é alterado depois de reaberto.
  const travado = atual.status !== 'aberto'

  // Toda alteração no pedido da tela marca "não salvo".
  const editar = (f: (ls: Linha[]) => Linha[]) => { setLinhas(f); setSujo(true) }
  // Busca os dados de hoje dos itens (estoque, venda, custo) para o fornecedor; mantém quantidade e custo digitado.
  const montar = async (f: string, itens: ItemRascunho[], criterio: CurvaPor = curvaPor) => {
    if (!itens.length) return { linhas: [] as Linha[], faltam: 0 }
    const r = await api<{ itens: ItemApi[] }>(`dash/pedido-itens?ids=${itens.map(i => i.id).join(',')}${f ? `&fornecedor=${f}` : ''}&curva=${criterio}`)
    const por = new Map(r.itens.map(i => [i.id, i]))
    const ok = itens.filter(x => por.has(x.id))
    return { linhas: ok.map(x => { const i = por.get(x.id)!; return { ...i, qtd: x.qtd, custoManual: !!x.custoManual, custoTxt: x.custoManual && x.custoTxt !== undefined ? x.custoTxt : din(i.custo) } }), faltam: itens.length - ok.length }
  }
  const buscarItens = (params: string) => api<{ itens: ItemApi[] }>(`dash/pedido-itens?${params}${forn ? `&fornecedor=${forn}` : ''}&curva=${curvaPor}`).then(r => r.itens)
  // Trocar o critério da curva refaz a curva dos itens que já estão no pedido (mantém quantidade e custo).
  const mudarCurvaPor = (v: CurvaPor) => {
    setCurvaPor(v); try { localStorage.setItem(CHAVE_CURVA, v) } catch { /* sem storage */ }
    if (!linhas.length || !forn) return
    setCarregando('Recalculando a curva…'); setOrdem(null)
    montar(forn, linhas.map(l => ({ id: l.id, qtd: l.qtd, custoTxt: l.custoTxt, custoManual: l.custoManual })), v)
      .then(m => setLinhas(m.linhas)).catch(e => setErro(e.message)).finally(() => setCarregando(''))
  }
  // Junta itens novos à lista; os que já estão mantêm a quantidade digitada.
  const juntar = (novos: ItemApi[], qtdPadrao: (i: ItemApi) => string) => editar(ls => {
    const tem = new Set(ls.map(l => l.id))
    return [...ls, ...novos.filter(i => !tem.has(i.id)).map(i => ({ ...i, qtd: qtdPadrao(i), custoTxt: din(i.custo) }))]
  })
  const sugestaoTxt = (i: ItemApi) => (i.sugestao > 0 ? String(Math.ceil(i.sugestao)) : '')

  const novo = (f = '') => { setAtual(NOVO); setForn(f); setObs(''); setLinhas([]); setSujo(false); setOrdem(null); setQ('') }
  /** Abre um pedido salvo (sempre a versão do banco). */
  const abrir = async (id: number, avisoFim?: string) => {
    setErro(''); setAviso(''); setCarregando('Abrindo o pedido…')
    try {
      const p = await api<Salvo>(`dash/pedido?id=${id}`)
      const m = await montar(String(p.idfornecedor), (p.itens ?? []).map(i => ({ id: i.id, qtd: qtdTxt(i.qtd), custoManual: !!i.manual, custoTxt: i.manual && i.custo !== undefined ? din(i.custo) : undefined })))
      setAtual({ id: p.id, versao: p.alterado_em, status: p.status, alteradoPor: p.alterado_por }); setForn(String(p.idfornecedor)); setObs(p.obs ?? '')
      setLinhas(m.linhas); setSujo(false); setOrdem(null)
      setAviso([avisoFim ?? `Pedido nº ${p.id} aberto.`, m.faltam ? `${int(m.faltam)} itens não existem mais no cadastro e ficaram de fora.` : ''].filter(Boolean).join(' '))
      return true
    } catch (e) { setErro((e as Error).message); return false } finally { setCarregando('') }
  }
  /** Ir para outro fornecedor: abre o pedido em aberto dele, se houver; senão começa um pedido novo. */
  const irPara = async (f: string) => {
    if (!f) { novo(''); return }
    try {
      const r = await api<{ rows: Salvo[] }>(`dash/pedidos?status=aberto&fornecedor=${f}`)
      if (r.rows[0]) { await abrir(r.rows[0].id, `${nomeDe(f)} já tinha o pedido nº ${r.rows[0].id} em aberto; ele foi aberto para você continuar.`); return }
    } catch { /* sem a lista, começa um novo */ }
    novo(f)
  }

  // Ao entrar: o pedido salvo que estava na tela é aberto de novo do banco (versão atual); o que não estava salvo
  // volta deste navegador, com os dados de hoje dos itens.
  useEffect(() => {
    const r = inicial.current
    if (!r) return
    if (r.id && !r.sujo) { abrir(r.id).then(ok => { if (!ok) novo('') }); return }
    if (!r.itens.length) return
    setCarregando('Abrindo o pedido guardado…')
    montar(r.forn, r.itens).then(m => setLinhas(m.linhas)).catch(e => setErro(e.message)).finally(() => setCarregando(''))
  }, [])

  // Guarda o pedido da tela neste navegador.
  useEffect(() => {
    try { localStorage.setItem(CHAVE, JSON.stringify({ id: atual.id, versao: atual.versao, status: atual.status, sujo, forn, obs, itens: linhas.map(l => ({ id: l.id, qtd: l.qtd, custoTxt: l.custoTxt, ...(l.custoManual ? { custoManual: true } : {}) })) } satisfies Rascunho)) } catch { /* sem storage */ }
  }, [atual, sujo, forn, obs, linhas])
  // Avisa ao fechar a aba com alteração não salva.
  useEffect(() => {
    if (!sujo) return
    const f = (e: BeforeUnloadEvent) => { e.preventDefault() }
    window.addEventListener('beforeunload', f); return () => window.removeEventListener('beforeunload', f)
  }, [sujo])

  // Busca de produto (nome, código ou código de barras).
  useEffect(() => {
    const t = q.trim()
    if (t.length < 2) { setAchados([]); return }
    const h = setTimeout(() => { api<{ rows: Achado[] }>(`dash/produtos?busca=${encodeURIComponent(t)}&limit=8&offset=0`).then(r => setAchados(r.rows)).catch(() => setAchados([])) }, 300)
    return () => clearTimeout(h)
  }, [q])

  const adicionar = (a: Achado) => {
    setQ(''); setAchados([]); setErro('')
    if (linhas.some(l => l.id === a.idmercadoriavariacao)) { setAviso('Esse item já está no pedido.'); return }
    setCarregando('Buscando o item…')
    buscarItens(`ids=${a.idmercadoriavariacao}`).then(n => juntar(n, sugestaoTxt)).catch(e => setErro(e.message)).finally(() => setCarregando(''))
  }
  const trazer = (modo: 'sugestao' | 'todos') => {
    setErro(''); setAviso(''); setCarregando(modo === 'sugestao' ? 'Buscando os itens que precisam de compra…' : 'Buscando os itens comprados deste fornecedor…')
    buscarItens(`trazer=${modo}`).then(todos => {
      const antes = linhas.length, n = todos.filter(i => curvasTrazer.includes(curvaDe(i))), fora = todos.length - n.length
      const quais = curvasTrazer.length === 3 ? '' : ` da curva ${curvasTrazer.join(' e ')}`
      juntar(n, sugestaoTxt)
      setAviso(n.length ? `${int(n.length)} itens${quais} encontrados${fora ? ` (${int(fora)} de outras curvas ficaram de fora)` : ''}${antes ? '; os que já estavam no pedido ficaram como estavam' : ''}.`
        : fora ? `Nenhum item${quais}; ${int(fora)} de outras curvas ficaram de fora.` : modo === 'sugestao' ? 'Nenhum item deste fornecedor chegou ao ponto de pedido.' : 'Nenhuma compra deste fornecedor nos últimos 12 meses.')
    }).catch(e => setErro(e.message)).finally(() => setCarregando(''))
  }

  /** Salva no sistema. Devolve true se salvou. */
  const salvar = async (): Promise<boolean> => {
    setErro(''); setAviso('')
    if (!forn) { setErro('Escolha o fornecedor antes de salvar.'); return false }
    setSalvando(true)
    try {
      const p = await api<Salvo>('dash/pedido-salvar', { method: 'POST', body: JSON.stringify({
        id: atual.id, alterado_em: atual.versao, idfornecedor: Number(forn), obs,
        itens: linhas.map(l => ({ id: l.id, descricao: l.descricao, qtd: qtdDe(l), custo: custoDe(l) || null, manual: !!l.custoManual })),
      }) })
      setAtual({ id: p.id, versao: p.alterado_em, status: p.status, alteradoPor: p.alterado_por }); setSujo(false)
      setAviso(`Pedido nº ${p.id} salvo.`); salvos.reload(); return true
    } catch (e) {
      const m = (e as Error).message
      if (/foi excluído/.test(m)) setAtual(NOVO)
      setErro(m); return false
    } finally { setSalvando(false) }
  }
  /** Fornecedor trocado no seletor: um pedido é de um fornecedor só, então outro fornecedor é outro pedido. */
  const escolherForn = async (f: string) => {
    setAviso(''); setErro('')
    if (f === forn) return
    if (forn && (atual.id !== null || linhas.length > 0)) {
      if (sujo) {
        if (confirm(`O pedido de ${nomeForn} tem alterações não salvas.\n\nOK: salvar e ir para ${nomeDe(f) || 'um pedido novo'}.\nCancelar: continuar neste pedido.`)) { if (!(await salvar())) return }
        else return
      }
      await irPara(f); return
    }
    // Itens escolhidos antes do fornecedor: viram o pedido dele, com o custo dele.
    if (!forn && linhas.length) {
      try {
        const r = await api<{ rows: Salvo[] }>(`dash/pedidos?status=aberto&fornecedor=${f}`)
        if (r.rows[0]) { setErro(`${nomeDe(f)} já tem o pedido nº ${r.rows[0].id} em aberto. Abra ele na lista "Pedidos salvos" e adicione os itens lá, ou limpe esta lista antes.`); return }
      } catch { /* segue */ }
      setForn(f); setSujo(true); setCarregando('Atualizando custos para o fornecedor…')
      montar(f, linhas.map(l => ({ id: l.id, qtd: l.qtd, custoTxt: l.custoTxt, custoManual: l.custoManual }))).then(m => setLinhas(m.linhas)).catch(e => setErro(e.message)).finally(() => setCarregando(''))
      return
    }
    await irPara(f)
  }
  const pedirNovo = () => { if (!sujo || confirm('Descartar as alterações não salvas deste pedido e começar outro?')) { novo(''); setAviso(''); setErro('') } }
  const pedirAbrir = (id: number) => { if (id === atual.id && !sujo) return; if (!sujo || confirm('O pedido da tela tem alterações não salvas. Descartar e abrir o outro?')) abrir(id) }
  const mudarSituacao = async (id: number, st: Situacao) => {
    setErro(''); setAviso('')
    const daTela = id === atual.id
    if (st === 'cancelado' && !confirm(`Cancelar o pedido nº ${id}? Ele continua na lista como cancelado e pode ser reaberto.`)) return
    if (daTela && st === 'enviado' && sujo && !(await salvar())) return
    try {
      const p = await api<Salvo>('dash/pedido-situacao', { method: 'POST', body: JSON.stringify({ id, status: st }) })
      if (daTela) setAtual({ id: p.id, versao: p.alterado_em, status: p.status, alteradoPor: p.alterado_por })
      setAviso(`Pedido nº ${id}: ${st === 'aberto' ? 'reaberto, já pode alterar' : st === 'enviado' ? 'marcado como enviado' : 'cancelado'}.`); salvos.reload()
    } catch (e) { setErro((e as Error).message) }
  }
  const excluir = async (id: number | null) => {
    setErro(''); setAviso('')
    if (id === null) { if (!linhas.length || confirm('Descartar este pedido (ainda não salvo)?')) novo(''); return }
    if (!confirm(`Excluir o pedido nº ${id} de vez? Não dá para desfazer.`)) return
    try {
      await api('dash/pedido-excluir', { method: 'POST', body: JSON.stringify({ id }) })
      if (id === atual.id) novo('')
      setAviso(`Pedido nº ${id} excluído.`); salvos.reload()
    } catch (e) { setErro((e as Error).message) }
  }
  const muda = (id: number, campo: 'qtd' | 'custoTxt', v: string) => editar(ls => ls.map(l => (l.id === id ? { ...l, [campo]: v, ...(campo === 'custoTxt' ? { custoManual: true } : {}) } : l)))
  const remover = (id: number) => editar(ls => ls.filter(l => l.id !== id))
  const limpar = () => { if (!linhas.length || confirm('Tirar todos os itens deste pedido?')) { editar(() => []); setAviso('') } }

  const comQtd = linhas.filter(l => qtdDe(l) > 0)
  const total = comQtd.reduce((a, l) => a + qtdDe(l) * custoDe(l), 0)
  const unidades = comQtd.reduce((a, l) => a + qtdDe(l), 0)
  const semCusto = comQtd.filter(l => !(custoDe(l) > 0)).length
  const venda = comQtd.reduce((a, l) => a + qtdDe(l) * (l.preco_venda ?? 0), 0)
  const maisBaratos = comQtd.filter(l => comparar(l, forn).outro)
  const economia = maisBaratos.reduce((a, l) => a + qtdDe(l) * comparar(l, forn).economiaUn, 0)
  const hoje = new Date().toLocaleDateString('pt-BR')
  // Sem valor (ex.: "Dura" de item sem venda) fica sempre no fim.
  const ordenar = (col: Col, forcar?: 'asc' | 'desc') => {
    const dir: 'asc' | 'desc' = forcar ?? (ordem?.col === col && ordem.dir === 'asc' ? 'desc' : 'asc')
    const ids = [...linhas].sort((a, b) => {
      const x = valorCol(a, col, forn), y = valorCol(b, col, forn)
      if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1
      const r = typeof x === 'string' ? x.localeCompare(String(y), 'pt-BR', { sensitivity: 'base' }) : x - (y as number)
      return dir === 'asc' ? r : -r
    }).map(l => l.id)
    setOrdem({ col, dir, ids })
  }
  const pos = new Map((ordem?.ids ?? []).map((id, k) => [id, k]))
  // Itens adicionados depois do clique vão para o fim.
  const ordenadas = !ordem ? linhas : [...linhas].sort((a, b) => (pos.get(a.id) ?? 1e9) - (pos.get(b.id) ?? 1e9))

  // Lista na tela: todas as curvas ou só a escolhida em "Ver".
  const visiveis = verCurva ? ordenadas.filter(l => curvaDe(l) === verCurva) : ordenadas
  const visComQtd = visiveis.filter(l => qtdDe(l) > 0)
  const totalVis = visComQtd.reduce((a, l) => a + qtdDe(l) * custoDe(l), 0), unidadesVis = visComQtd.reduce((a, l) => a + qtdDe(l), 0)
  const economiaVis = visComQtd.reduce((a, l) => a + qtdDe(l) * comparar(l, forn).economiaUn, 0)
  // Pedido por curva ABC.
  const porCurva = CURVAS.map(c => {
    const ls = linhas.filter(l => curvaDe(l) === c), cq = ls.filter(l => qtdDe(l) > 0), precisa = ls.filter(l => l.sugestao > 0)
    const valor = cq.reduce((a, l) => a + qtdDe(l) * custoDe(l), 0)
    return { c, itens: ls.length, comQtd: cq.length, falta: ls.filter(l => l.estoque <= 0).length, precisa: precisa.length,
      atendidos: precisa.filter(l => qtdDe(l) >= Math.ceil(l.sugestao)).length, faltaSemQtd: ls.filter(l => l.estoque <= 0 && qtdDe(l) <= 0).length,
      unidades: cq.reduce((a, l) => a + qtdDe(l), 0), valor, pct: total > 0 ? valor * 100 / total : 0 }
  })

  // Exportar (Excel/PDF): só os itens com quantidade, com as colunas do pedido.
  const exportar = useMemo(() => ordenadas.filter(l => qtdDe(l) > 0).map(l => ({
    codigo: String(l.id), curva: curvaDe(l), origem_custo: origemCusto(l, nomeForn).txt, cod_forn: l.codigo_fornecedor ?? '', ean: l.codigobarras ?? '', descricao: l.descricao, embalagem: l.embalagem ?? '',
    qtd: qtdDe(l), custo: custoDe(l) || null, total: custoDe(l) ? Math.round(qtdDe(l) * custoDe(l) * 100) / 100 : null, estoque: l.estoque, venda_dia: l.venda_dia,
    dura: l.venda_dia > 0 ? Math.round((Math.max(l.estoque, 0) + qtdDe(l)) / l.venda_dia) : null,
    margem: margemDe(l, custoDe(l)), ...(() => { const c = comparar(l, forn); return {
      outros: l.fornecedores.filter(f => String(f.id) !== forn).map(f => `${curto(f.nome)}: ${brl(f.custo)}${f.margem !== null ? ` (${int(Math.round(f.margem))}%)` : ''} em ${data(f.data)}${f.antigo ? ' (antigo)' : ''}`).join('; '),
      media_compra: l.media_compra,
      // Quem tem o menor preço recente: este fornecedor, outro mais barato, ou outro com o mesmo preço.
      melhor_forn: !c.melhor ? '' : String(c.melhor.id) === forn ? 'Este fornecedor' : c.outro ? curto(c.melhor.nome) : `${curto(c.melhor.nome)} (mesmo preço)`, melhor_custo: c.outro && c.melhor ? c.melhor.custo : null,
      melhor_margem: c.outro && c.melhor ? c.melhor.margem : null, economia: c.outro ? Math.round(c.economiaUn * qtdDe(l) * 100) / 100 : null } })(),
  })), [ordenadas, forn, nomeForn])
  useEffect(() => registrarExportacaoCompleta('pedido', async () => ({
    colunas: [
      { chave: 'codigo', titulo: 'Código', tipo: 'texto' }, { chave: 'cod_forn', titulo: 'Cód. fornecedor', tipo: 'texto' }, { chave: 'ean', titulo: 'Código de barras', tipo: 'texto' },
      { chave: 'descricao', titulo: 'Produto', tipo: 'texto' }, { chave: 'curva', titulo: 'Curva', tipo: 'texto' }, { chave: 'embalagem', titulo: 'Embalagem', tipo: 'texto' }, { chave: 'qtd', titulo: 'Quantidade', tipo: 'numero' },
      { chave: 'custo', titulo: 'Custo unit.', tipo: 'moeda' }, { chave: 'origem_custo', titulo: 'Custo vem de', tipo: 'texto' }, { chave: 'margem', titulo: 'Margem', tipo: 'pct' }, { chave: 'total', titulo: 'Total', tipo: 'moeda' },
      { chave: 'media_compra', titulo: 'Média de compra (12m)', tipo: 'moeda' }, { chave: 'outros', titulo: 'Outros fornecedores', tipo: 'texto' },
      { chave: 'melhor_forn', titulo: 'Mais viável', tipo: 'texto' }, { chave: 'melhor_custo', titulo: 'Custo lá', tipo: 'moeda' }, { chave: 'melhor_margem', titulo: 'Margem lá', tipo: 'pct' }, { chave: 'economia', titulo: 'Economia', tipo: 'moeda' }, { chave: 'estoque', titulo: 'Estoque hoje', tipo: 'numero' },
      { chave: 'venda_dia', titulo: 'Venda por dia', tipo: 'numero' }, { chave: 'dura', titulo: 'Dura (dias) com o pedido', tipo: 'inteiro' },
    ],
    linhas: exportar,
  })), [exportar])

  const copiar = async () => {
    const t = [
      `*Pedido${nomeForn ? ` — ${nomeForn}` : ''}*`, `Data: ${hoje}`, '',
      ...ordenadas.filter(l => qtdDe(l) > 0).map(l => `${dec(qtdDe(l))} ${l.embalagem?.toLowerCase() === 'unid' || !l.embalagem ? 'un.' : l.embalagem} — ${l.descricao}${l.codigo_fornecedor ? ` (cód. ${l.codigo_fornecedor.replace(/^0+/, '')})` : ''}${l.codigobarras ? ` · EAN ${l.codigobarras}` : ''}`),
      '', `Itens: ${int(comQtd.length)} · Unidades: ${dec(unidades)}`, `Total estimado: ${brl(total)}`, ...(obs.trim() ? ['', `Obs.: ${obs.trim()}`] : []),
    ].join('\n')
    setAviso(await copiarTexto(t) ? 'Pedido copiado. É só colar no WhatsApp ou no e-mail do fornecedor.' : 'Não deu para copiar neste navegador.')
  }

  return (
    <>
      <PageHead section="COMPRAS" title="Sugestivo de pedido">
        Cada pedido é de um fornecedor só. Escolha o fornecedor, adicione os itens, digite a quantidade e clique em Salvar: o pedido fica na lista de pedidos salvos para a equipe abrir, alterar, marcar como enviado, cancelar ou excluir.
      </PageHead>

      <section className="panel section" aria-labelledby="ped-salvos" data-exportar="nao">
        <div className="group-title">
          <h2 id="ped-salvos">Pedidos salvos</h2>
          <div className="cn-acoes">
            <select className="select" value={filtro} onChange={e => setFiltro(e.target.value as Situacao | '')} aria-label="Situação dos pedidos">
              <option value="aberto">Em aberto</option><option value="enviado">Enviados</option><option value="cancelado">Cancelados</option><option value="">Todos</option>
            </select>
            <button type="button" className="btn secondary small" onClick={pedirNovo}><Plus size={14} aria-hidden />Novo pedido</button>
          </div>
        </div>
        {salvos.error ? <ErrorState message={salvos.error} />
          : !salvos.data ? <p className="hint">Carregando…</p>
          : salvos.data.rows.length === 0 ? <p className="hint">{filtro === 'aberto' ? 'Nenhum pedido em aberto.' : 'Nenhum pedido nesta situação.'} O pedido montado abaixo entra aqui quando você clica em Salvar.</p>
          : (
            <div className="table-wrap">
              <table className="nf-tabela ped-salvos" data-ordenar="nao">
                <caption className="sr-only">Pedidos salvos</caption>
                <thead><tr><th className="r">Nº</th><th>Fornecedor</th><th>Situação</th><th className="r">Itens</th><th className="r">Total</th><th>Última alteração</th><th><span className="sr-only">Ações</span></th></tr></thead>
                <tbody>
                  {salvos.data.rows.map(p => (
                    <tr key={p.id} className={p.id === atual.id ? 'ped-atual' : undefined} aria-current={p.id === atual.id ? 'true' : undefined}>
                      <td className="r">{p.id}</td>
                      <td title={p.fornecedor}>{curto(p.fornecedor)}</td>
                      <td><span className={`ped-sit ped-sit-${p.status}`}>{SITUACAO[p.status]}</span></td>
                      <td className="r">{int(p.qtd_itens)}</td>
                      <td className="r">{brl(p.total)}</td>
                      <td>{dataHora(p.alterado_em)}{p.alterado_por && <small>{p.alterado_por}</small>}</td>
                      <td className="ped-acoes-linha">
                        <button type="button" className="btn secondary small" onClick={() => pedirAbrir(p.id)} disabled={p.id === atual.id && !sujo}><FolderOpen size={14} aria-hidden />{p.id === atual.id ? 'Na tela' : 'Abrir'}</button>
                        <button type="button" className="icon-btn" onClick={() => excluir(p.id)} aria-label={`Excluir o pedido nº ${p.id}`} title="Excluir"><Trash2 size={15} aria-hidden /></button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </section>

      <section className="panel section" aria-labelledby="ped-forn" data-exportar-titulo={nomeForn ? `${nomeForn}${atual.id ? ` · pedido nº ${atual.id}` : ""}` : undefined}>
        <h2 id="ped-forn" className="sr-only">Fornecedor e itens</h2>
        <div className="ped-barra" data-exportar="nao">
          <div className="ped-barra-info">
            <strong>{atual.id ? `Pedido nº ${atual.id}` : 'Pedido novo'}</strong>
            {atual.id ? <span className={`ped-sit ped-sit-${atual.status}`}>{SITUACAO[atual.status]}</span> : <span className="ped-sit">ainda não salvo</span>}
            {sujo ? <span className="ped-sujo">alterações não salvas</span> : atual.versao && <small>salvo em {dataHora(atual.versao)}{atual.alteradoPor ? ` por ${atual.alteradoPor}` : ''}</small>}
          </div>
          <div className="cn-acoes">
            {!travado && <button type="button" className="btn small" onClick={salvar} disabled={salvando || !forn || (!sujo && atual.id !== null)}><Save size={14} aria-hidden />{salvando ? 'Salvando…' : 'Salvar'}</button>}
            {atual.id !== null && atual.status === 'aberto' && <button type="button" className="btn secondary small" onClick={() => mudarSituacao(atual.id!, 'enviado')} disabled={salvando}><Send size={14} aria-hidden />Marcar como enviado</button>}
            {atual.id !== null && atual.status !== 'aberto' && <button type="button" className="btn secondary small" onClick={() => mudarSituacao(atual.id!, 'aberto')}><RotateCcw size={14} aria-hidden />Reabrir para alterar</button>}
            {atual.id !== null && atual.status !== 'cancelado' && <button type="button" className="btn secondary small" onClick={() => mudarSituacao(atual.id!, 'cancelado')}><Ban size={14} aria-hidden />Cancelar pedido</button>}
            <button type="button" className="btn secondary small" onClick={() => excluir(atual.id)}><Trash2 size={14} aria-hidden />{atual.id ? 'Excluir' : 'Descartar'}</button>
          </div>
        </div>
        {travado && <p className="hint ped-travado" role="status">Este pedido está {atual.status === 'enviado' ? 'marcado como enviado' : 'cancelado'}. Para mudar quantidade ou itens, clique em "Reabrir para alterar".</p>}
        <div className="controls" data-exportar="nao">
          <label className="pager-size">Fornecedor
            <select className="select" value={forn} onChange={e => escolherForn(e.target.value)} aria-label="Fornecedor" disabled={travado || salvando || !!carregando}>
              <option value="">Escolha o fornecedor</option>
              {forn && !fornecedores.some(f => String(f.idfornecedor) === forn) && <option value={forn}>Fornecedor {forn}</option>}
              {fornecedores.map(f => <option key={f.idfornecedor} value={f.idfornecedor}>{f.nome || `Pessoa ${f.idfornecedor}`}</option>)}
            </select>
          </label>
          <button type="button" className="btn secondary small" disabled={!forn || !!carregando || travado} onClick={() => trazer('sugestao')} title="Itens que chegaram ao ponto de pedido e cuja última compra foi com este fornecedor"><Wand2 size={15} aria-hidden />Trazer os que precisam de compra</button>
          <button type="button" className="btn secondary small" disabled={!forn || !!carregando || travado} onClick={() => trazer('todos')} title="Tudo o que foi comprado deste fornecedor nos últimos 12 meses"><Boxes size={15} aria-hidden />Trazer todos os itens dele</button>
          <div className="chips ped-curvas" role="group" aria-label="Curvas a trazer">
            <span className="ped-curvas-rot">Trazer da curva</span>
            {CURVAS.map(c => <button key={c} type="button" className="chip" aria-pressed={curvasTrazer.includes(c)} disabled={travado}
              title={c === 'A' ? `Os itens do fornecedor que somam 80% do ${CURVA_POR[curvaPor]} em 12 meses: os mais vantajosos, que giram mais` : c === 'B' ? 'Os próximos 15%' : 'Os 5% restantes e os sem venda'}
              onClick={() => setCurvasTrazer(cs => cs.includes(c) ? (cs.length > 1 ? cs.filter(x => x !== c) : cs) : CURVAS.filter(x => x === c || cs.includes(x)))}>{c}</button>)}
          </div>
          <label className="pager-size">Curva por
            <select className="select" value={curvaPor} onChange={e => mudarCurvaPor(e.target.value as CurvaPor)} aria-label="Curva ABC calculada por" disabled={!!carregando}>
              <option value="faturamento">Faturamento</option><option value="unidades">Unidades vendidas (giro)</option><option value="lucro">Lucro</option>
            </select>
          </label>
        </div>
        {!travado && <div className="nf-busca" data-exportar="nao">
          <input className="input" type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Adicionar item: nome, código ou código de barras" aria-label="Buscar item para o pedido" />
          {achados.length > 0 && (
            <ul className="nf-achados" role="listbox">
              {achados.map(a => <li key={a.idmercadoriavariacao}><button type="button" onClick={() => adicionar(a)}><b>{a.idmercadoriavariacao}</b> {a.descricao}<small>estoque {dec(a.estoque_atual ?? 0)}</small></button></li>)}
            </ul>
          )}
        </div>}
        {carregando && <p className="hint" role="status">{carregando}</p>}
        {aviso && <p className="hint" role="status">{aviso}</p>}
        {erro && <ErrorState message={erro} />}
      </section>

      {linhas.length > 0 && (
        <div className="metrics">
          <Metric icon={<Package size={16} />} label="Itens com quantidade" value={int(comQtd.length)} detail={`${int(linhas.length)} na lista`} />
          <Metric icon={<Boxes size={16} />} tone="purple" label="Unidades" value={dec(unidades)} />
          <Metric icon={<Wallet size={16} />} tone="green" label="Total do pedido (custo)" value={brl(total)} detail={semCusto ? `${int(semCusto)} itens sem custo` : venda > 0 ? `vende por ${brl(venda)} na tabela` : undefined} />
          <Metric icon={<TrendingDown size={16} />} tone={maisBaratos.length ? 'red' : 'turquoise'} label="Mais barato em outro fornecedor" value={int(maisBaratos.length)}
            detail={maisBaratos.length ? `economia de ${brl(economia)} comprando lá` : 'este é o melhor preço dos itens pedidos'}
            onClick={maisBaratos.length ? () => ordenar('melhor', 'desc') : undefined} />
        </div>
      )}

      {linhas.length > 0 && (
        <section className="panel section" aria-labelledby="ped-abc">
          <div className="group-title"><h2 id="ped-abc">{forn ? `Pedido por curva ABC do fornecedor (por ${CURVA_POR[curvaPor]})` : 'Pedido por curva ABC da loja'}</h2></div>
          <div className="table-wrap">
            <table className="nf-tabela ped-abc" data-ordenar="nao">
              <caption className="sr-only">Pedido por curva ABC</caption>
              <thead><tr><th>Curva</th><th className="r">Itens na lista</th><th className="r">Precisam de compra</th><th className="r">Sugestão atendida</th><th className="r">Em falta sem quantidade</th><th className="r">Itens pedidos</th><th className="r">Unidades</th><th className="r">Total</th><th className="r">% do pedido</th></tr></thead>
              <tbody>
                {porCurva.map(x => (
                  <tr key={x.c} className={verCurva === x.c ? 'ped-atual' : undefined}>
                    <td><button type="button" className="vp-link" onClick={() => setVerCurva(v => v === x.c ? '' : x.c)} title="Ver só esta curva na lista"><ClasseTag classe={x.c} /> Curva {x.c}</button></td>
                    <td className="r">{int(x.itens)}</td>
                    <td className="r">{int(x.precisa)}</td>
                    <td className="r">{x.precisa ? <span className={x.atendidos < x.precisa && x.c === 'A' ? 'status-bad' : undefined}>{int(x.atendidos)} de {int(x.precisa)}</span> : <span className="muted">—</span>}</td>
                    <td className="r">{x.faltaSemQtd ? <span className={x.c === 'C' ? undefined : 'status-bad'}>{int(x.faltaSemQtd)}</span> : <span className="muted">0</span>}</td>
                    <td className="r">{int(x.comQtd)}</td>
                    <td className="r">{dec(x.unidades)}</td>
                    <td className="r">{brl(x.valor)}</td>
                    <td className="r"><span className="ped-barra-pct" aria-hidden><i style={{ width: `${Math.min(100, x.pct)}%` }} /></span>{x.pct.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><th>Total</th><th className="r">{int(linhas.length)}</th><th className="r">{int(porCurva.reduce((a, x) => a + x.precisa, 0))}</th><th className="r">{int(porCurva.reduce((a, x) => a + x.atendidos, 0))}</th><th className="r">{int(porCurva.reduce((a, x) => a + x.faltaSemQtd, 0))}</th><th className="r">{int(comQtd.length)}</th><th className="r">{dec(unidades)}</th><th className="r">{brl(total)}</th><th className="r">{total > 0 ? '100%' : '—'}</th></tr></tfoot>
            </table>
          </div>
          {porCurva[0].faltaSemQtd > 0 && <p className="hint ped-origem-alerta">{int(porCurva[0].faltaSemQtd)} {porCurva[0].faltaSemQtd === 1 ? 'item da curva A está' : 'itens da curva A estão'} em falta e sem quantidade no pedido. Curva A é o que mais vende: confira antes de enviar.</p>}
        </section>
      )}

      {linhas.length === 0 ? (!carregando && <Empty>Nenhum item neste pedido. Escolha o fornecedor e use "Trazer os que precisam de compra", ou busque um item acima.</Empty>) : (
        <section className="panel section" aria-labelledby="ped-itens">
          <div className="group-title">
            <h2 id="ped-itens">Itens do pedido</h2>
            <div className="cn-acoes" data-exportar="nao">
              {!travado && <button type="button" className="btn secondary small" onClick={() => editar(ls => ls.map(l => (!verCurva || curvaDe(l) === verCurva ? { ...l, qtd: sugestaoTxt(l) || l.qtd } : l)))}><Wand2 size={14} aria-hidden />{verCurva ? `Usar a sugestão na curva ${verCurva}` : 'Usar a sugestão em todos'}</button>}
              {!travado && <button type="button" className="btn secondary small" onClick={() => editar(ls => ls.filter(l => qtdDe(l) > 0))}><X size={14} aria-hidden />Tirar os sem quantidade</button>}
              <button type="button" className="btn secondary small" onClick={copiar} disabled={!comQtd.length}><ClipboardCopy size={14} aria-hidden />Copiar pedido</button>
              {!travado && <button type="button" className="btn secondary small" onClick={limpar}><Trash2 size={14} aria-hidden />Tirar todos os itens</button>}
            </div>
          </div>
          <div className="chips ped-ver" role="group" aria-label="Ver curva" data-exportar="nao">
            <span className="ped-curvas-rot">Ver</span>
            <button type="button" className="chip" aria-pressed={!verCurva} onClick={() => setVerCurva('')}>Todas ({int(linhas.length)})</button>
            {porCurva.map(x => <button key={x.c} type="button" className="chip" aria-pressed={verCurva === x.c} onClick={() => setVerCurva(x.c)}>Curva {x.c} ({int(x.itens)})</button>)}
          </div>
          <div className="table-wrap" data-exportar-completo="pedido">
            <table className="nf-tabela ped-tabela">
              <caption className="sr-only">Itens do pedido</caption>
              <thead><tr>{COLS.map(c => {
                const ativa = ordem?.col === c.col, Seta = ordem?.dir === 'desc' ? ArrowDown : ArrowUp
                return <th key={c.col} className={c.col === 'produto' || c.col === 'melhor' ? '' : c.col === 'curva' ? 'ped-curva' : 'r'} aria-sort={ativa ? (ordem!.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                  <button type="button" onClick={() => ordenar(c.col)} title="Clique para ordenar (de novo inverte)">{c.nome}{ativa && <Seta size={13} aria-hidden />}</button>
                </th>
              })}<th><span className="sr-only">Remover</span></th></tr></thead>
              <tbody>
                {visiveis.length === 0 && <tr><td colSpan={COLS.length + 1} className="muted">Nenhum item da curva {verCurva} neste pedido.</td></tr>}
                {visiveis.map(l => {
                  const qtd = qtdDe(l), custo = custoDe(l), dura = duraDe(l)
                  const margem = margemDe(l, custo), cmp = comparar(l, forn)
                  // Mais de um fornecedor com preço recente: aí faz sentido indicar o mais viável.
                  const varios = l.fornecedores.filter(f => !f.antigo).length > 1 || cmp.outro
                  return (
                    <tr key={l.id}>
                      <td>
                        <ItemLink id={l.id}>{l.descricao}</ItemLink>
                        <small>{[l.codigo_fornecedor && `cód. forn. ${l.codigo_fornecedor.replace(/^0+/, '')}`, l.embalagem && l.embalagem.toUpperCase() !== 'UNID' && `emb. ${l.embalagem}${l.fator && l.fator !== 1 ? ` c/ ${dec(l.fator)}` : ''}`, l.codigobarras].filter(Boolean).map((x, k) => <span key={k}>{k ? ' · ' : ''}{x}</span>)}</small>
                      </td>
                      <td className="ped-curva" title={dicaCurva(l, curvaPor)}><ClasseTag classe={curvaDe(l)} />{l.abc_forn && <small>{l.abc_forn.posicao}º</small>}</td>
                      <td className="r">{l.estoque <= 0 ? <span className="status-bad">{dec(l.estoque)}</span> : dec(l.estoque)}</td>
                      <td className="r">{l.venda_dia > 0 ? dec(l.venda_dia) : <span className="muted">sem venda</span>}{l.demanda_irregular && <small>irregular</small>}</td>
                      <td className="r">{l.sugestao > 0 ? <button type="button" className="vp-link" onClick={() => muda(l.id, 'qtd', sugestaoTxt(l))} title="Usar a sugestão" disabled={travado}>{int(l.sugestao)}</button> : <span className="muted">—</span>}</td>
                      <td className="r"><input className="input nf-num" inputMode="decimal" value={l.qtd} disabled={travado} onChange={e => muda(l.id, 'qtd', e.target.value)} aria-label={`Quantidade de ${l.descricao}`} placeholder="0" /></td>
                      <td className="r"><input className="input nf-num" inputMode="decimal" value={l.custoTxt} disabled={travado} onChange={e => muda(l.id, 'custoTxt', e.target.value)} aria-label={`Custo unitário de ${l.descricao}`} placeholder="0,00" />
                        {(() => { const o = origemCusto(l, nomeForn); return <small className={o.alerta ? 'ped-origem-alerta' : undefined}>{o.txt}</small> })()}{margem !== null && <small>margem {int(Math.round(margem))}%</small>}</td>
                      <td className={`ped-melhor${cmp.outro ? ' ped-outro' : ''}`}>
                        {l.fornecedores.length === 0 ? <span className="muted">sem compra registrada</span> : (
                          <ul className="ped-forns">
                            {l.fornecedores.slice(0, 5).map(f => { const best = varios && cmp.melhor?.id === f.id; return (
                              <li key={f.id} className={[best ? 'ped-best' : '', f.antigo ? 'ped-antigo' : ''].join(' ').trim() || undefined} title={f.nome + (f.media_12m !== null && f.compras_12m > 1 ? ` · média dele em 12 meses: ${brl(f.media_12m)} (${int(f.compras_12m)} compras)` : '')}>
                                <span className="ped-fn">{best && <span aria-label="mais viável">★ </span>}{curto(f.nome)}{String(f.id) === forn && <em> (este)</em>}</span>
                                <span className="ped-fv">{brl(f.custo)}{f.margem !== null && <> · {int(Math.round(f.margem))}%</>} · {f.antigo ? `antigo, ${data(f.data)}` : data(f.data)}</span>
                              </li>
                            ) })}
                            {l.fornecedores.length > 5 && <li className="muted">+{int(l.fornecedores.length - 5)} fornecedores</li>}
                          </ul>
                        )}
                        {l.media_compra !== null && <small>Média de compra (12 meses): {brl(l.media_compra)}{l.media_margem !== null ? ` · margem ${int(Math.round(l.media_margem))}%` : ''}</small>}
                        {cmp.outro && cmp.melhor ? <small className="ped-veredito" title={cmp.melhor.nome}>Mais viável: {curto(cmp.melhor.nome)} — {brl(cmp.economiaUn)} mais barato por un.</small>
                          : cmp.melhor && varios ? <small className="ped-ok">Mais viável: {String(cmp.melhor.id) === forn ? 'este fornecedor' : curto(cmp.melhor.nome)}</small> : null}
                        {l.sem_preco.length > 0 && <small className="muted" title={l.sem_preco.map(x => x.nome).join('\n')}>Também cadastrado: {l.sem_preco.map(x => curto(x.nome)).join(', ')} (sem compra)</small>}
                      </td>
                      <td className="r">{qtd ? brl(qtd * custo) : <span className="muted">—</span>}</td>
                      <td className="r">{dura === null ? <span className="muted">—</span> : `${int(dura)} dias`}</td>
                      <td><button type="button" className="icon-btn" onClick={() => remover(l.id)} disabled={travado} aria-label={`Remover ${l.descricao}`}><Trash2 size={15} aria-hidden /></button></td>
                    </tr>
                  )
                })}
              </tbody>
              <tfoot><tr><th>{verCurva ? `Total da curva ${verCurva}` : 'Total'}</th><th /><th /><th /><th /><th className="r">{dec(unidadesVis)}</th><th /><th className="r">{economiaVis > 0 ? <span className="status-bad">economia {brl(economiaVis)}</span> : null}</th><th className="r">{brl(totalVis)}</th><th /><th /></tr></tfoot>
            </table>
          </div>
          <label className="ped-obs">Observação do pedido
            <textarea className="input" rows={2} value={obs} disabled={travado} onChange={e => { setObs(e.target.value); setSujo(true) }} placeholder="Ex.: prazo de pagamento, entrega, condição combinada" />
          </label>
          {!travado && <button type="button" className="btn secondary small" onClick={() => document.querySelector<HTMLInputElement>('input[aria-label="Buscar item para o pedido"]')?.focus()} data-exportar="nao"><Plus size={14} aria-hidden />Adicionar mais itens</button>}
          <div className="ped-legenda" data-exportar="nao">
            <h3>Legenda</h3>
            <dl>
              {LEGENDA.map(([t, d]) => <div key={t}><dt>{t}</dt><dd>{d}</dd></div>)}
            </dl>
          </div>
        </section>
      )}
    </>
  )
}
