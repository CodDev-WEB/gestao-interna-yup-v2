// Sugestivo de pedido: escolhe o fornecedor, adiciona os itens (pela busca ou trazendo os do fornecedor), digita a
// quantidade e vê custo, total e quanto o estoque vai durar. Exporta em Excel/PDF ou copia o texto do pedido.
// O rascunho fica guardado neste navegador até limpar.
import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Boxes, ClipboardCopy, Package, Plus, Trash2, TrendingDown, Wallet, Wand2, X } from 'lucide-react'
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
}
type FornPreco = { id: number; nome: string; custo: number; data: string; margem: number | null; antigo: boolean; compras_12m: number; unidades_12m: number; media_12m: number | null }
type Linha = ItemApi & { qtd: string; custoTxt: string; custoManual?: boolean }
type Achado = { idmercadoriavariacao: number; descricao: string | null; codigobarras: string | null; estoque_atual: number | string | null }
type Forn = { idfornecedor: number; nome: string | null }
type Col = 'produto' | 'estoque' | 'venda' | 'sugestao' | 'qtd' | 'custo' | 'melhor' | 'total' | 'dura'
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
const valorCol = (l: Linha, c: Col, forn = ''): number | string | null => c === 'melhor' ? comparar(l, forn).economiaUn : c === 'produto' ? l.descricao : c === 'estoque' ? l.estoque : c === 'venda' ? l.venda_dia : c === 'sugestao' ? l.sugestao
  : c === 'qtd' ? qtdDe(l) : c === 'custo' ? custoDe(l) : c === 'total' ? qtdDe(l) * custoDe(l) : duraDe(l)
const COLS: { col: Col; nome: string }[] = [{ col: 'produto', nome: 'Produto' }, { col: 'estoque', nome: 'Estoque' }, { col: 'venda', nome: 'Venda/dia' }, { col: 'sugestao', nome: 'Sugestão' }, { col: 'qtd', nome: 'Quantidade' }, { col: 'custo', nome: 'Custo unit.' }, { col: 'melhor', nome: 'Preço nos fornecedores' }, { col: 'total', nome: 'Total' }, { col: 'dura', nome: 'Dura' }]
type Rascunho = { forn: string; obs: string; itens: { id: number; qtd: string; custoTxt: string; custoManual?: boolean }[] }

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
  ['Produto', 'Nome do item no sistema. Embaixo: a classe (A = itens que somam 80% do faturamento do último ano; B = os próximos 15%; C = o restante), o código do item no fornecedor, a embalagem e o código de barras.'],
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
  const [forn, setForn] = useState(inicial.current?.forn ?? '')
  const [obs, setObs] = useState(inicial.current?.obs ?? '')
  const [linhas, setLinhas] = useState<Linha[]>([])
  const [carregando, setCarregando] = useState('')
  const [erro, setErro] = useState('')
  const [aviso, setAviso] = useState('')
  const [q, setQ] = useState('')
  // Ordem da tabela: clicar no título ordena do menor para o maior; clicar de novo, do maior para o menor.
  // A ordem é fixada no clique: digitar uma quantidade não faz a linha mudar de lugar.
  const [ordem, setOrdem] = useState<{ col: Col; dir: 'asc' | 'desc'; ids: number[] } | null>(null)
  const [achados, setAchados] = useState<Achado[]>([])
  const lista = useApi<{ rows: Forn[] }>('dash/fornecedores?limit=200&offset=0&ordem=nome&dir=asc')
  const fornecedores = lista.data?.rows ?? []
  const nomeForn = fornecedores.find(f => String(f.idfornecedor) === forn)?.nome ?? (forn ? `Fornecedor ${forn}` : '')

  const buscarItens = (params: string) => api<{ itens: ItemApi[] }>(`dash/pedido-itens?${params}${forn ? `&fornecedor=${forn}` : ''}`).then(r => r.itens)
  // Junta itens novos à lista; os que já estão mantêm a quantidade digitada.
  const juntar = (novos: ItemApi[], qtdPadrao: (i: ItemApi) => string) => setLinhas(ls => {
    const tem = new Set(ls.map(l => l.id))
    return [...ls, ...novos.filter(i => !tem.has(i.id)).map(i => ({ ...i, qtd: qtdPadrao(i), custoTxt: din(i.custo) }))]
  })
  const sugestaoTxt = (i: ItemApi) => (i.sugestao > 0 ? String(Math.ceil(i.sugestao)) : '')

  // Abre o rascunho guardado: busca de novo os dados dos itens (estoque e custo de hoje) e mantém o que foi digitado.
  useEffect(() => {
    const r = inicial.current
    if (!r?.itens.length) return
    setCarregando('Abrindo o pedido guardado…')
    api<{ itens: ItemApi[] }>(`dash/pedido-itens?ids=${r.itens.map(i => i.id).join(',')}${r.forn ? `&fornecedor=${r.forn}` : ''}`)
      .then(({ itens }) => { const por = new Map(itens.map(i => [i.id, i])); setLinhas(r.itens.filter(x => por.has(x.id)).map(x => ({ ...por.get(x.id)!, qtd: x.qtd, custoManual: !!x.custoManual, custoTxt: x.custoManual ? x.custoTxt : din(por.get(x.id)!.custo) }))) })
      .catch(e => setErro(e.message)).finally(() => setCarregando(''))
  }, [])

  // Guarda o rascunho neste navegador.
  useEffect(() => {
    try { localStorage.setItem(CHAVE, JSON.stringify({ forn, obs, itens: linhas.map(l => ({ id: l.id, qtd: l.qtd, custoTxt: l.custoTxt, ...(l.custoManual ? { custoManual: true } : {}) })) } satisfies Rascunho)) } catch { /* sem storage */ }
  }, [forn, obs, linhas])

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
    buscarItens(`trazer=${modo}`).then(n => {
      const antes = linhas.length
      juntar(n, sugestaoTxt)
      setAviso(n.length ? `${int(n.length)} itens encontrados${antes ? ' (os que já estavam no pedido ficaram como estavam)' : ''}.` : modo === 'sugestao' ? 'Nenhum item deste fornecedor chegou ao ponto de pedido.' : 'Nenhuma compra deste fornecedor nos últimos 12 meses.')
    }).catch(e => setErro(e.message)).finally(() => setCarregando(''))
  }
  // Trocar o fornecedor refaz custo e código do fornecedor dos itens que já estão no pedido.
  const trocarForn = (f: string) => {
    setForn(f); setAviso(''); setErro('')
    if (!linhas.length) return
    setCarregando('Atualizando custos para o fornecedor…')
    api<{ itens: ItemApi[] }>(`dash/pedido-itens?ids=${linhas.map(l => l.id).join(',')}${f ? `&fornecedor=${f}` : ''}`)
      .then(({ itens }) => { const por = new Map(itens.map(i => [i.id, i])); setLinhas(ls => ls.map(l => por.has(l.id) ? { ...por.get(l.id)!, qtd: l.qtd, custoManual: false, custoTxt: din(por.get(l.id)!.custo) } : l)) })
      .catch(e => setErro(e.message)).finally(() => setCarregando(''))
  }
  const muda = (id: number, campo: 'qtd' | 'custoTxt', v: string) => setLinhas(ls => ls.map(l => (l.id === id ? { ...l, [campo]: v, ...(campo === 'custoTxt' ? { custoManual: true } : {}) } : l)))
  const remover = (id: number) => setLinhas(ls => ls.filter(l => l.id !== id))
  const limpar = () => { if (!linhas.length || confirm('Limpar o pedido inteiro?')) { setLinhas([]); setObs(''); setAviso('') } }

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

  // Exportar (Excel/PDF): só os itens com quantidade, com as colunas do pedido.
  const exportar = useMemo(() => ordenadas.filter(l => qtdDe(l) > 0).map(l => ({
    codigo: String(l.id), origem_custo: origemCusto(l, nomeForn).txt, cod_forn: l.codigo_fornecedor ?? '', ean: l.codigobarras ?? '', descricao: l.descricao, embalagem: l.embalagem ?? '',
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
      { chave: 'descricao', titulo: 'Produto', tipo: 'texto' }, { chave: 'embalagem', titulo: 'Embalagem', tipo: 'texto' }, { chave: 'qtd', titulo: 'Quantidade', tipo: 'numero' },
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
        Escolha o fornecedor, adicione os itens e digite a quantidade. O custo vem da última compra com esse fornecedor (ou da última compra, ou do cadastro) e pode ser alterado. O pedido fica guardado neste navegador até você limpar.
      </PageHead>

      <section className="panel section" aria-labelledby="ped-forn" data-exportar-titulo={nomeForn || undefined}>
        <h2 id="ped-forn" className="sr-only">Fornecedor e itens</h2>
        <div className="controls" data-exportar="nao">
          <label className="pager-size">Fornecedor
            <select className="select" value={forn} onChange={e => trocarForn(e.target.value)} aria-label="Fornecedor">
              <option value="">Sem fornecedor definido</option>
              {forn && !fornecedores.some(f => String(f.idfornecedor) === forn) && <option value={forn}>Fornecedor {forn}</option>}
              {fornecedores.map(f => <option key={f.idfornecedor} value={f.idfornecedor}>{f.nome || `Pessoa ${f.idfornecedor}`}</option>)}
            </select>
          </label>
          <button type="button" className="btn secondary small" disabled={!forn || !!carregando} onClick={() => trazer('sugestao')} title="Itens que chegaram ao ponto de pedido e cuja última compra foi com este fornecedor"><Wand2 size={15} aria-hidden />Trazer os que precisam de compra</button>
          <button type="button" className="btn secondary small" disabled={!forn || !!carregando} onClick={() => trazer('todos')} title="Tudo o que foi comprado deste fornecedor nos últimos 12 meses"><Boxes size={15} aria-hidden />Trazer todos os itens dele</button>
        </div>
        <div className="nf-busca" data-exportar="nao">
          <input className="input" type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Adicionar item: nome, código ou código de barras" aria-label="Buscar item para o pedido" />
          {achados.length > 0 && (
            <ul className="nf-achados" role="listbox">
              {achados.map(a => <li key={a.idmercadoriavariacao}><button type="button" onClick={() => adicionar(a)}><b>{a.idmercadoriavariacao}</b> {a.descricao}<small>estoque {dec(a.estoque_atual ?? 0)}</small></button></li>)}
            </ul>
          )}
        </div>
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

      {linhas.length === 0 ? (!carregando && <Empty>Nenhum item no pedido ainda. Escolha o fornecedor e use "Trazer os que precisam de compra", ou busque um item acima.</Empty>) : (
        <section className="panel section" aria-labelledby="ped-itens">
          <div className="group-title">
            <h2 id="ped-itens">Itens do pedido</h2>
            <div className="cn-acoes" data-exportar="nao">
              <button type="button" className="btn secondary small" onClick={() => setLinhas(ls => ls.map(l => ({ ...l, qtd: sugestaoTxt(l) || l.qtd })))}><Wand2 size={14} aria-hidden />Usar a sugestão em todos</button>
              <button type="button" className="btn secondary small" onClick={() => setLinhas(ls => ls.filter(l => qtdDe(l) > 0))}><X size={14} aria-hidden />Tirar os sem quantidade</button>
              <button type="button" className="btn secondary small" onClick={copiar} disabled={!comQtd.length}><ClipboardCopy size={14} aria-hidden />Copiar pedido</button>
              <button type="button" className="btn secondary small" onClick={limpar}><Trash2 size={14} aria-hidden />Limpar</button>
            </div>
          </div>
          <div className="table-wrap" data-exportar-completo="pedido">
            <table className="nf-tabela ped-tabela">
              <caption className="sr-only">Itens do pedido</caption>
              <thead><tr>{COLS.map(c => {
                const ativa = ordem?.col === c.col, Seta = ordem?.dir === 'desc' ? ArrowDown : ArrowUp
                return <th key={c.col} className={c.col === 'produto' || c.col === 'melhor' ? '' : 'r'} aria-sort={ativa ? (ordem!.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                  <button type="button" onClick={() => ordenar(c.col)} title="Clique para ordenar (de novo inverte)">{c.nome}{ativa && <Seta size={13} aria-hidden />}</button>
                </th>
              })}<th><span className="sr-only">Remover</span></th></tr></thead>
              <tbody>
                {ordenadas.map(l => {
                  const qtd = qtdDe(l), custo = custoDe(l), dura = duraDe(l)
                  const margem = margemDe(l, custo), cmp = comparar(l, forn)
                  // Mais de um fornecedor com preço recente: aí faz sentido indicar o mais viável.
                  const varios = l.fornecedores.filter(f => !f.antigo).length > 1 || cmp.outro
                  return (
                    <tr key={l.id}>
                      <td>
                        <ItemLink id={l.id}>{l.descricao}</ItemLink>
                        <small>{[l.classe && <ClasseTag key="c" classe={l.classe} />, l.codigo_fornecedor && `cód. forn. ${l.codigo_fornecedor.replace(/^0+/, '')}`, l.embalagem && l.embalagem.toUpperCase() !== 'UNID' && `emb. ${l.embalagem}${l.fator && l.fator !== 1 ? ` c/ ${dec(l.fator)}` : ''}`, l.codigobarras].filter(Boolean).map((x, k) => <span key={k}>{k ? ' · ' : ''}{x}</span>)}</small>
                      </td>
                      <td className="r">{l.estoque <= 0 ? <span className="status-bad">{dec(l.estoque)}</span> : dec(l.estoque)}</td>
                      <td className="r">{l.venda_dia > 0 ? dec(l.venda_dia) : <span className="muted">sem venda</span>}{l.demanda_irregular && <small>irregular</small>}</td>
                      <td className="r">{l.sugestao > 0 ? <button type="button" className="vp-link" onClick={() => muda(l.id, 'qtd', sugestaoTxt(l))} title="Usar a sugestão">{int(l.sugestao)}</button> : <span className="muted">—</span>}</td>
                      <td className="r"><input className="input nf-num" inputMode="decimal" value={l.qtd} onChange={e => muda(l.id, 'qtd', e.target.value)} aria-label={`Quantidade de ${l.descricao}`} placeholder="0" /></td>
                      <td className="r"><input className="input nf-num" inputMode="decimal" value={l.custoTxt} onChange={e => muda(l.id, 'custoTxt', e.target.value)} aria-label={`Custo unitário de ${l.descricao}`} placeholder="0,00" />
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
                      <td><button type="button" className="icon-btn" onClick={() => remover(l.id)} aria-label={`Remover ${l.descricao}`}><Trash2 size={15} aria-hidden /></button></td>
                    </tr>
                  )
                })}
              </tbody>
              <tfoot><tr><th>Total</th><th /><th /><th /><th className="r">{dec(unidades)}</th><th /><th className="r">{economia > 0 ? <span className="status-bad">economia {brl(economia)}</span> : null}</th><th className="r">{brl(total)}</th><th /><th /></tr></tfoot>
            </table>
          </div>
          <label className="ped-obs">Observação do pedido
            <textarea className="input" rows={2} value={obs} onChange={e => setObs(e.target.value)} placeholder="Ex.: prazo de pagamento, entrega, condição combinada" />
          </label>
          <button type="button" className="btn secondary small" onClick={() => document.querySelector<HTMLInputElement>('input[aria-label="Buscar item para o pedido"]')?.focus()} data-exportar="nao"><Plus size={14} aria-hidden />Adicionar mais itens</button>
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
