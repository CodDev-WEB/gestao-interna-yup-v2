// Ordenação pelo cabeçalho em todas as tabelas do sistema que não têm ordenação própria.
// Clicar no título ordena do menor para o maior (texto de A a Z, datas da mais antiga para a mais nova);
// clicar de novo, do maior para o menor. Vazios ("—") ficam sempre no fim. Ordena as linhas que estão na tela.
// Fica de fora: tabelas paginadas pelo servidor (.table-grid: ordenam na API), tabelas cujo cabeçalho já tem botões,
// tabelas com linhas de grupo/detalhe (células mescladas) e as marcadas com data-ordenar="nao".

type Estado = { col: number; dir: 'asc' | 'desc' }
const estado = new WeakMap<HTMLTableElement, Estado>()
const observando = new WeakSet<HTMLTableSectionElement>()
let movendo = false

const DATA_BR = /^(\d{2})\/(\d{2})\/(\d{4})(?:,?\s+(\d{2}):(\d{2}))?/
const MES_ANO = /^(jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)[a-z]*\.?\/?\s*(\d{2,4})$/i
const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']

function cabecalho(t: HTMLTableElement) {
  const linhas = t.tHead?.rows
  return linhas && linhas.length === 1 ? linhas[0] : null
}

function ordenavel(t: HTMLTableElement) {
  if (!t.closest('main') || t.closest('.table-grid, [data-ordenar="nao"]')) return false
  const h = cabecalho(t)
  if (!h || h.cells.length < 2 || h.querySelector('button, input, select')) return false
  if ([...h.cells].some(c => c.colSpan > 1)) return false
  const n = h.cells.length
  for (const tb of t.tBodies) for (const r of tb.rows) if (r.cells.length !== n || [...r.cells].some(c => c.colSpan > 1)) return false
  return [...t.tBodies].some(tb => tb.rows.length > 1)
}

/** Texto principal da célula: sem o texto de apoio (small), ícones e textos só para leitor de tela. */
function textoCelula(td: HTMLTableCellElement) {
  const campo = td.querySelector('input, select') as HTMLInputElement | HTMLSelectElement | null
  if (campo) return campo.value
  const c = td.cloneNode(true) as HTMLElement
  c.querySelectorAll('small, svg, .sr-only, .visually-hidden').forEach(x => x.remove())
  return (c.textContent ?? '').replace(/\s+/g, ' ').trim()
}

/** Valor para comparar: número (moeda, %, quantidade, data) ou texto; null = vazio. */
function valor(txt: string): { n: number } | { s: string } | null {
  const t = txt.trim()
  if (!t || /^[—–-]+$/.test(t) || /^(sem|nenhum|n\/a)\b/i.test(t)) return null
  const d = DATA_BR.exec(t)
  if (d) return { n: Date.UTC(+d[3], +d[2] - 1, +d[1], +(d[4] ?? 0), +(d[5] ?? 0)) }
  const m = MES_ANO.exec(t)
  if (m) { const a = +m[2]; return { n: (a < 100 ? 2000 + a : a) * 12 + MESES.indexOf(m[1].slice(0, 3).toLowerCase()) } }
  // Número no começo (R$ 1.234,56 · 12,5% · 30 dias · −3 · ▲ 4,2%): tira símbolos e lê no padrão brasileiro.
  const num = /^[^\d−-]{0,4}([−-]?\s?\d{1,3}(?:\.\d{3})*(?:,\d+)?|[−-]?\s?\d+(?:,\d+)?)/.exec(t)
  if (num) {
    const neg = /[−-]/.test(num[1]) || /^▼/.test(t)
    const x = Number(num[1].replace(/[−\s-]/g, '').replace(/\./g, '').replace(',', '.'))
    if (Number.isFinite(x)) return { n: neg ? -x : x }
  }
  return { s: t }
}

function ordenar(t: HTMLTableElement, col: number, dir: 'asc' | 'desc') {
  const h = cabecalho(t)
  if (!h) return
  movendo = true
  try {
    for (const tb of t.tBodies) {
      const linhas = [...tb.rows].map((r, i) => ({ r, i, v: valor(textoCelula(r.cells[col])) }))
      // Coluna numérica quando a maior parte dos valores preenchidos é número.
      const cheios = linhas.filter(x => x.v), nums = cheios.filter(x => x.v && 'n' in x.v).length
      const numerica = cheios.length > 0 && nums >= cheios.length * 0.6
      const chave = (v: { n: number } | { s: string }) => ('n' in v ? v.n : NaN)
      linhas.sort((a, b) => {
        if (!a.v || !b.v) return !a.v && !b.v ? a.i - b.i : !a.v ? 1 : -1
        let r: number
        if (numerica) {
          const x = chave(a.v), y = chave(b.v)
          r = Number.isNaN(x) || Number.isNaN(y) ? (Number.isNaN(x) ? 1 : 0) - (Number.isNaN(y) ? 1 : 0) : x - y
        } else r = ('s' in a.v ? a.v.s : String(chave(a.v))).localeCompare('s' in b.v ? b.v.s : String(chave(b.v)), 'pt-BR', { numeric: true, sensitivity: 'base' })
        return (dir === 'asc' ? r : -r) || a.i - b.i
      })
      const frag = document.createDocumentFragment()
      for (const x of linhas) frag.appendChild(x.r)
      tb.appendChild(frag)
    }
    for (const [k, th] of [...h.cells].entries()) th.setAttribute('aria-sort', k === col ? (dir === 'asc' ? 'ascending' : 'descending') : 'none')
    estado.set(t, { col, dir })
  } finally {
    // As mutações do próprio reordenamento chegam ao observador de forma assíncrona: libera depois delas.
    queueMicrotask(() => { movendo = false })
  }
}

/** Se a tela atualizar as linhas (filtro, nova busca), refaz a ordem escolhida. */
function observar(t: HTMLTableElement) {
  for (const tb of t.tBodies) {
    if (observando.has(tb)) continue
    observando.add(tb)
    let pendente = false
    new MutationObserver(() => {
      if (movendo || pendente) return
      pendente = true
      requestAnimationFrame(() => {
        pendente = false
        const e = estado.get(t)
        if (e && t.isConnected && ordenavel(t) && !t.contains(document.activeElement)) ordenar(t, e.col, e.dir)
      })
    }).observe(tb, { childList: true })
  }
}

/** Marca os cabeçalhos ordenáveis (cursor, foco pelo teclado, dica). */
function marcar(raiz: ParentNode) {
  for (const t of raiz.querySelectorAll('main table')) {
    const tab = t as HTMLTableElement
    const h = cabecalho(tab)
    if (!h) continue
    const ok = ordenavel(tab)
    for (const th of h.cells) {
      if (ok && th.textContent?.trim()) {
        if (th.dataset.ordenar !== 'sim') { th.dataset.ordenar = 'sim'; th.tabIndex = 0; th.title = 'Clique para ordenar (de novo inverte)' }
      } else if (th.dataset.ordenar === 'sim') { delete th.dataset.ordenar; th.removeAttribute('tabindex'); th.removeAttribute('title') }
    }
  }
}

function clicou(th: HTMLTableCellElement) {
  const t = th.closest('table') as HTMLTableElement | null
  if (!t || !ordenavel(t)) return
  const col = th.cellIndex, atual = estado.get(t)
  ordenar(t, col, atual?.col === col && atual.dir === 'asc' ? 'desc' : 'asc')
  observar(t)
}

let instalado = false
export function instalarOrdenacaoTabelas() {
  if (instalado || typeof document === 'undefined') return
  instalado = true
  document.addEventListener('click', e => {
    const th = (e.target as Element | null)?.closest?.('th[data-ordenar="sim"]') as HTMLTableCellElement | null
    if (th && !(e.target as Element).closest('a, button, input, select, label')) clicou(th)
  })
  document.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return
    const th = (e.target as Element | null)?.closest?.('th[data-ordenar="sim"]') as HTMLTableCellElement | null
    if (th && e.target === th) { e.preventDefault(); clicou(th) }
  })
  // Tabelas aparecem e mudam o tempo todo (React): marca os cabeçalhos a cada mudança, no máximo uma vez por quadro.
  let agendado = false
  const agendar = () => { if (agendado) return; agendado = true; requestAnimationFrame(() => { agendado = false; marcar(document) }) }
  new MutationObserver(() => { if (!movendo) agendar() }).observe(document.body, { childList: true, subtree: true })
  agendar()
}
