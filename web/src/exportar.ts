// Exportação para Excel (.xlsx) e PDF. As bibliotecas só carregam quando alguém clica em baixar.
import logoUrl from './assets/logo-yup.png'

// Valores em reais vão para o Excel como número com formato de moeda (somáveis), não como texto.

export type Tipo = 'texto' | 'moeda' | 'numero' | 'inteiro' | 'pct' | 'data'
/** sub: chave do texto de apoio da célula (vai como 2ª linha no PDF e como coluna à parte no Excel).
 *  direita: coluna de texto com números de tipos misturados (R$, %, quantidade), alinhada à direita no PDF. */
export type Coluna = { chave: string; titulo: string; tipo: Tipo; sub?: string; direita?: boolean }
/** cartoes: indicadores (rótulo, valor, detalhe) desenhados como cartões no PDF. */
export type Secao = { nome: string; colunas: Coluna[]; linhas: Record<string, unknown>[]; totais?: Record<string, unknown> | null; cartoes?: boolean; completa?: string }

/** Exportação completa: a página registra uma função que busca TODAS as linhas do filtro atual (não só a página na tela).
 *  A tabela dentro de [data-exportar-completo="chave"] é trocada, no arquivo, pelo que a função devolver. */
export type Completa = () => Promise<{ colunas: Coluna[]; linhas: Record<string, unknown>[] }>
const completas = new Map<string, Completa>()
export function registrarExportacaoCompleta(chave: string, fn: Completa) {
  completas.set(chave, fn)
  return () => { if (completas.get(chave) === fn) completas.delete(chave) }
}
/** Preenche as seções marcadas como completas (busca as linhas no servidor). */
export async function completarSecoes(secoes: Secao[]): Promise<Secao[]> {
  return Promise.all(secoes.map(async sec => {
    const fn = sec.completa ? completas.get(sec.completa) : undefined
    if (!fn) return sec
    const r = await fn()
    return { ...sec, colunas: r.colunas, linhas: r.linhas, totais: null }
  }))
}
export const temCompleta = (secoes: Secao[]) => secoes.some(s => s.completa && completas.has(s.completa))
export type Documento = { titulo: string; subtitulo?: string; secoes: Secao[]; arquivo: string }

const FMT_EXCEL: Record<Tipo, string | undefined> = { texto: undefined, moeda: '"R$" #,##0.00;[Red]-"R$" #,##0.00', numero: '#,##0.###', inteiro: '#,##0', pct: '0.00"%"', data: 'dd/mm/yyyy' }

export const nomeArquivo = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'relatorio'
export const carimbo = () => new Date().toLocaleString('pt-BR', { timeZone: 'America/Belem' })

function valorNumero(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? (Math.abs(n) < 0.005 ? 0 : n) : null
}

/** Texto para PDF/tela, no padrão brasileiro. */
export function textoCelula(v: unknown, tipo: Tipo): string {
  if (v === null || v === undefined || v === '') return '—'
  const n = valorNumero(v)
  switch (tipo) {
    case 'moeda': return n === null ? String(v) : n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
    case 'inteiro': return n === null ? String(v) : n.toLocaleString('pt-BR', { maximumFractionDigits: 0 })
    case 'numero': return n === null ? String(v) : n.toLocaleString('pt-BR', { maximumFractionDigits: 3 })
    case 'pct': return n === null ? String(v) : `${n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`
    case 'data': { const s = String(v); return /^\d{4}-\d{2}-\d{2}/.test(s) ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}` : s }
    default: return String(v)
  }
}

/** Colunas com texto de apoio viram duas no Excel: o valor e o detalhe ao lado. */
function planas(cols: Coluna[]): Coluna[] {
  return cols.flatMap(c => c.sub ? [c, { chave: c.sub, titulo: `${c.titulo} - detalhe`, tipo: 'texto' as Tipo }] : [c])
}

export async function baixarExcel(doc: Documento) {
  const XLSX = await import('xlsx')
  const wb = XLSX.utils.book_new()
  const usados = new Set<string>()
  for (const sec of doc.secoes) {
    const s = { ...sec, colunas: planas(sec.colunas) }
    const aoa: unknown[][] = [[doc.titulo], [doc.subtitulo ?? ''], [`Gerado em ${carimbo()}`], [], s.colunas.map(c => c.titulo)]
    const conv = (v: unknown, c: Coluna) => {
      if (c.tipo === 'texto') return v ?? ''
      if (c.tipo === 'data') { const t = String(v ?? ''); return /^\d{4}-\d{2}-\d{2}/.test(t) ? new Date(t.slice(0, 10) + 'T12:00:00') : t }
      return valorNumero(v) ?? ''
    }
    for (const l of s.linhas) aoa.push(s.colunas.map(c => conv(l[c.chave], c)))
    if (s.totais) aoa.push(s.colunas.map((c, i) => i === 0 && c.tipo === 'texto' && (s.totais![c.chave] === undefined) ? 'Total' : conv(s.totais![c.chave], c)))
    const ws = XLSX.utils.aoa_to_sheet(aoa, { cellDates: true })
    const inicio = 5
    s.colunas.forEach((c, ci) => {
      const z = FMT_EXCEL[c.tipo]; if (!z) return
      for (let r = inicio; r < aoa.length; r++) { const ref = XLSX.utils.encode_cell({ r, c: ci }); if (ws[ref] && ws[ref].t !== 's') ws[ref].z = z }
    })
    // Largura de cada coluna conforme o conteúdo (o título e os valores, sem casos fora da curva), entre 8 e 60 caracteres.
    ws['!cols'] = s.colunas.map((c, ci) => {
      const tams = aoa.slice(inicio).map(r => { const v = r[ci]; return v instanceof Date ? 10 : typeof v === 'number' ? (FMT_EXCEL[c.tipo]?.includes('R$') ? 14 : 10) : String(v ?? '').length }).sort((a, b) => a - b)
      const p90 = tams.length ? tams[Math.min(tams.length - 1, Math.floor(tams.length * 0.9))] : 0
      const titulo = Math.max(...c.titulo.split(/\s+/).map(w => w.length), Math.min(c.titulo.length, 18))
      return { wch: Math.min(60, Math.max(8, titulo + 2, p90 + 2)) }
    })
    ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: inicio - 1, c: 0 }, e: { r: Math.max(inicio - 1, aoa.length - 1 - (s.totais ? 1 : 0)), c: Math.max(0, s.colunas.length - 1) } }) }
    let nome = (s.nome || 'Dados').replace(/[\\/?*[\]:]/g, ' ').slice(0, 31).trim() || 'Dados'
    for (let i = 2; usados.has(nome); i++) nome = `${nome.slice(0, 28)} ${i}`
    usados.add(nome)
    XLSX.utils.book_append_sheet(wb, ws, nome)
  }
  XLSX.writeFile(wb, `${nomeArquivo(doc.arquivo)}.xlsx`)
}

// ---------- PDF executivo ----------
// Cabeçalho com a logo, título, contexto (aba, período e filtros) e informações sem sobreposição: cada bloco mede a
// própria altura antes de ser desenhado. Indicadores em cartões (valor sempre numa linha só), tabelas com números
// alinhados à direita que nunca quebram no meio, texto de apoio como 2ª linha da célula, totais alinhados às colunas
// e rodapé com "página X de Y". Repete um cabeçalho compacto nas demais páginas.

export const COR = { tinta: [29, 29, 31] as const, cinza: [110, 110, 115] as const, linha: [222, 222, 228] as const, fundo: [246, 246, 248] as const, marca: [11, 127, 137] as const, cabecalho: [24, 37, 51] as const }
export const MARGEM = 40
/** A fonte do PDF (Helvetica) não tem alguns símbolos: troca setas e sinal de menos e tira o que não seria desenhado. */
export const limpo = (x: unknown) => String(x ?? '')
  .replace(/\s*[→⟶➔]\s*/g, ' -> ').replace(/[▲↑⬆]\s*\+?/g, '+').replace(/[▼↓⬇]\s*[-−]?/g, '-')
  .replace(/[−‒–]/g, '-').replace(/[  ]/g, ' ')
  .replace(/[^\x00-\xff—…•›‘’“”€]/g, '')
  .replace(/[ \t]{2,}/g, ' ').replace(/ ?\n ?/g, '\n').trim()

export async function logoDataUrl(): Promise<{ url: string; w: number; h: number } | null> {
  try {
    const blob = await (await fetch(logoUrl)).blob()
    const url = await new Promise<string>((ok, erro) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = erro; r.readAsDataURL(blob) })
    const img = await new Promise<HTMLImageElement>((ok, erro) => { const i = new Image(); i.onload = () => ok(i); i.onerror = erro; i.src = url })
    return { url, w: img.naturalWidth, h: img.naturalHeight }
  } catch { return null }
}

const numerica = (c: Coluna) => c.direita || (c.tipo !== 'texto' && c.tipo !== 'data')

type Medidor = { setFont: (f: string, s: string) => unknown; setFontSize: (n: number) => unknown; getTextWidth: (t: string) => number }
const PAD = 11 // espaço interno da célula (5 + 5) e uma folga
/** Largura de cada coluna da tabela no PDF.
 *  mínimo: a maior palavra da coluna (e do título), para nenhuma palavra quebrar no meio; números e datas, o valor inteiro.
 *  ideal: o tamanho natural do texto (a linha mais longa, sem contar casos fora da curva).
 *  Cabe o ideal: usa o ideal e espalha a sobra pelas colunas de texto. Cabe só o mínimo: reparte o espaço entre o mínimo
 *  e o ideal. Nem o mínimo cabe: diminui a fonte (até 5,6) e, se ainda faltar, reduz tudo na proporção. */
function largurasColunas(pdf: Medidor, colunas: Coluna[], corpo: string[][], pe: string[] | undefined, util: number, tam0: number) {
  const medir = (t: string, negrito = false) => { pdf.setFont('helvetica', negrito ? 'bold' : 'normal'); return pdf.getTextWidth(t) }
  const p90 = (xs: number[]) => { if (!xs.length) return 0; const o = [...xs].sort((a, b) => a - b); return o[Math.min(o.length - 1, Math.floor(o.length * 0.9))] }
  // Amostra (tabelas enormes): o suficiente para medir sem travar.
  const linhas = corpo.length > 1500 ? corpo.filter((_, k) => k % Math.ceil(corpo.length / 1500) === 0) : corpo
  const calc = (tam: number) => {
    pdf.setFontSize(tam)
    const min: number[] = [], ideal: number[] = []
    colunas.forEach((c, i) => {
      const titulo = limpo(c.titulo)
      const palavraTitulo = Math.max(0, ...titulo.split(/\s+/).map(w => medir(w, true)))
      const textos = [...linhas.map(r => r[i] ?? ''), ...(pe ? [pe[i] ?? ''] : [])].filter(t => t && t !== '—')
      if (numerica(c) || c.tipo === 'data') {
        // O valor principal nunca quebra; o texto de apoio (2ª linha) pode quebrar.
        const valor = Math.max(0, ...textos.map(t => medir(t.split('\n')[0], true)))
        const apoio = p90(textos.map(t => Math.max(0, ...t.split('\n').slice(1).map(x => medir(x)))))
        min.push(Math.max(palavraTitulo, Math.min(valor, util / 3)) + PAD)
        ideal.push(Math.max(palavraTitulo, valor, Math.min(apoio, 110), Math.min(medir(titulo, true), 90)) + PAD)
      } else {
        const palavra = Math.max(0, ...textos.map(t => Math.max(0, ...t.split(/\s+/).map(w => medir(w)))))
        const linhaLonga = p90(textos.map(t => Math.max(0, ...t.split('\n').map(x => medir(x)))))
        min.push(Math.max(palavraTitulo, Math.min(palavra, util * 0.22)) + PAD)
        ideal.push(Math.max(palavraTitulo, Math.min(linhaLonga, util * 0.42), Math.min(medir(titulo, true), 110)) + PAD)
      }
    })
    return { min, ideal: ideal.map((x, i) => Math.max(x, min[i])) }
  }
  const soma = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
  let tam = tam0, m = calc(tam)
  while (soma(m.min) > util && tam > 5.6) { tam = Math.round((tam - 0.4) * 10) / 10; m = calc(tam) }
  const { min, ideal } = m
  let larguras: number[]
  if (soma(ideal) <= util) {
    // Sobra espaço: vai para as colunas de texto (descrição, nomes), na proporção do tamanho delas.
    const sobra = util - soma(ideal)
    const texto = colunas.map((c, i) => (!numerica(c) && c.tipo !== 'data' ? ideal[i] : 0)), st = soma(texto)
    larguras = ideal.map((x, i) => x + (st ? sobra * texto[i] / st : sobra / ideal.length))
  } else if (soma(min) <= util) {
    const falta = util - soma(min), folga = ideal.map((x, i) => x - min[i]), sf = soma(folga)
    larguras = min.map((x, i) => x + (sf ? falta * folga[i] / sf : 0))
  } else {
    const k = util / soma(min)
    larguras = min.map(x => x * k)
  }
  pdf.setFont('helvetica', 'normal'); pdf.setFontSize(tam)
  return { larguras, fonte: tam }
}

export async function baixarPdf(doc: Documento) {
  const [{ jsPDF }, { default: autoTable }, logo] = await Promise.all([import('jspdf'), import('jspdf-autotable'), logoDataUrl()])
  const largas = doc.secoes.some(s => !s.cartoes && s.colunas.length > 6)
  const pdf = new jsPDF({ orientation: largas ? 'landscape' : 'portrait', unit: 'pt', format: 'a4' })
  const W = pdf.internal.pageSize.getWidth(), H = pdf.internal.pageSize.getHeight()
  const util = W - 2 * MARGEM
  const gerado = carimbo()
  const cor = (c: readonly number[]) => [c[0], c[1], c[2]] as [number, number, number]
  const fonte = (estilo: 'normal' | 'bold', tamanho: number, c: readonly number[]) => { pdf.setFont('helvetica', estilo); pdf.setFontSize(tamanho); pdf.setTextColor(...cor(c)) }

  // Cabeçalho completo (1ª página): logo, marca e data; título; contexto quebrado em linhas; filete.
  let y = 34
  const alturaLogo = 30
  const larguraLogo = logo ? alturaLogo * logo.w / logo.h : 0
  if (logo) pdf.addImage(logo.url, 'PNG', MARGEM, y, larguraLogo, alturaLogo)
  const xMarca = MARGEM + (logo ? larguraLogo + 10 : 0)
  fonte('bold', 12, COR.tinta); pdf.text('Yup', xMarca, y + 13)
  pdf.setTextColor(...cor(COR.marca)); pdf.text('Intelligence', xMarca + pdf.getTextWidth('Yup '), y + 13)
  fonte('normal', 8.5, COR.cinza); pdf.text('Gestão interna', xMarca, y + 26)
  pdf.text(`Gerado em ${gerado}`, W - MARGEM, y + 13, { align: 'right' })
  y += alturaLogo + 30
  fonte('bold', 20, COR.tinta)
  const linhasTitulo = pdf.splitTextToSize(limpo(doc.titulo), util) as string[]
  pdf.text(linhasTitulo, MARGEM, y); y += (linhasTitulo.length - 1) * 23 + 16
  if (doc.subtitulo) {
    fonte('normal', 9, COR.cinza)
    // Cada parte do contexto ("Período: …", "Filtros: …") começa numa linha própria.
    const linhas = limpo(doc.subtitulo).split('\n').flatMap(l => pdf.splitTextToSize(l, util) as string[])
    pdf.text(linhas, MARGEM, y); y += linhas.length * 11.5
  }
  y += 4
  pdf.setDrawColor(...cor(COR.marca)); pdf.setLineWidth(1.4); pdf.line(MARGEM, y, MARGEM + 60, y)
  pdf.setDrawColor(...cor(COR.linha)); pdf.setLineWidth(0.6); pdf.line(MARGEM + 60, y, W - MARGEM, y)
  y += 26

  const topoPaginas = 64 // espaço do cabeçalho compacto nas páginas seguintes
  const rodape = 46
  const novaPaginaSePreciso = (altura: number) => { if (y + altura > H - rodape) { pdf.addPage(); y = topoPaginas } }

  const tituloSecao = (nome: string, nota?: string) => {
    novaPaginaSePreciso(70)
    fonte('bold', 12.5, COR.tinta)
    const linhas = pdf.splitTextToSize(limpo(nome), util - 120) as string[]
    pdf.text(linhas, MARGEM, y)
    if (nota) { fonte('normal', 8, COR.cinza); pdf.text(nota, W - MARGEM, y, { align: 'right' }) }
    y += (linhas.length - 1) * 15 + 10
  }

  for (const s of doc.secoes) {
    if (s.cartoes) {
      // Indicadores em cartões, distribuídos por igual nas linhas (5 → 3+2, não 4+1).
      tituloSecao(s.nome)
      const max = largas ? 5 : 4, gap = 10
      const porLinha = Math.ceil(s.linhas.length / Math.ceil(s.linhas.length / max))
      const largura = (util - gap * (porLinha - 1)) / porLinha
      const interno = largura - 24
      for (let i = 0; i < s.linhas.length; i += porLinha) {
        const linha = s.linhas.slice(i, i + porLinha)
        const medidas = linha.map(c => {
          // O valor fica numa linha só: a fonte diminui até caber (15 → 9 pt); só quebra se nem assim couber.
          const texto = limpo(c.valor ?? '—') || '—'
          let tam = 15
          pdf.setFont('helvetica', 'bold')
          for (; tam > 9; tam -= 0.5) { pdf.setFontSize(tam); if (pdf.getTextWidth(texto) <= interno) break }
          pdf.setFontSize(tam)
          const valor = pdf.splitTextToSize(texto, interno) as string[]
          pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8)
          const detalhe = c.detalhe ? pdf.splitTextToSize(limpo(c.detalhe), interno) as string[] : []
          pdf.setFontSize(8.5)
          const rotulo = pdf.splitTextToSize(limpo(c.indicador), interno) as string[]
          return { rotulo, valor, tam, detalhe, altura: 17 + (rotulo.length - 1) * 10.5 + 6 + tam + (valor.length - 1) * (tam + 3) + (detalhe.length ? 15 + (detalhe.length - 1) * 9.5 : 0) + 11 }
        })
        const alt = Math.max(...medidas.map(m => m.altura))
        novaPaginaSePreciso(alt + gap)
        linha.forEach((_, j) => {
          const x = MARGEM + j * (largura + gap), m = medidas[j]
          pdf.setFillColor(...cor(COR.fundo)); pdf.setDrawColor(...cor(COR.linha)); pdf.setLineWidth(0.6)
          pdf.roundedRect(x, y, largura, alt, 6, 6, 'FD')
          let yy = y + 17
          fonte('normal', 8.5, COR.cinza); pdf.text(m.rotulo, x + 12, yy); yy += (m.rotulo.length - 1) * 10.5 + 6 + m.tam
          fonte('bold', m.tam, COR.tinta); pdf.text(m.valor, x + 12, yy); yy += (m.valor.length - 1) * (m.tam + 3) + 4
          if (m.detalhe.length) { fonte('normal', 8, COR.cinza); pdf.text(m.detalhe, x + 12, yy + 13, { lineHeightFactor: 1.18 }) }
        })
        y += alt + gap
      }
      y += 16
      continue
    }

    // Tabela: tamanho da fonte conforme o número de colunas, para caber sem espremer o texto.
    const nc = s.colunas.length
    const tam = nc > 14 ? 6.6 : nc > 11 ? 7 : nc > 8 ? 7.4 : 7.8
    // Tabela muito larga (giro, mix): o texto de apoio fica só na coluna do produto; no Excel vai tudo.
    const primeiraTexto = s.colunas.find(c => c.tipo === 'texto' && !c.direita && c.titulo !== 'Código')
    const comApoio = (c: Coluna) => nc <= 12 || c === primeiraTexto
    const celula = (l: Record<string, unknown>, c: Coluna) => {
      const principal = limpo(textoCelula(l[c.chave], c.tipo))
      if (c.sub && !comApoio(c) && principal === '—' && limpo(l[c.sub])) return limpo(l[c.sub]) // célula só com o apoio (ex.: tendência)
      const apoio = c.sub && comApoio(c) ? limpo(l[c.sub]) : ''
      return apoio ? `${principal}\n${apoio}` : principal
    }
    const apoio = new Map<object, string[]>()
    const corpo = s.linhas.map(l => s.colunas.map(c => celula(l, c)))
    const pe = s.totais ? [s.colunas.map((c, i) => s.totais![c.chave] !== undefined && s.totais![c.chave] !== null && s.totais![c.chave] !== '' ? limpo(textoCelula(s.totais![c.chave], c.tipo)) : i === 0 ? 'Total' : '')] : undefined
    const { larguras, fonte: tamFinal } = largurasColunas(pdf, s.colunas, corpo, pe?.[0], util, tam)
    tituloSecao(s.nome, `${s.linhas.length.toLocaleString('pt-BR')} ${s.linhas.length === 1 ? 'linha' : 'linhas'}`)
    autoTable(pdf, {
      startY: y,
      head: [s.colunas.map(c => limpo(c.titulo))],
      body: corpo,
      foot: pe,
      showFoot: 'lastPage',
      showHead: 'everyPage',
      theme: 'plain',
      rowPageBreak: 'avoid',
      styles: { font: 'helvetica', fontSize: tamFinal, cellPadding: { top: 4.5, bottom: 4.5, left: 5, right: 5 }, overflow: 'linebreak', valign: 'middle', textColor: cor(COR.tinta), lineColor: cor(COR.linha) },
      headStyles: { fillColor: cor(COR.cabecalho), textColor: 255, fontStyle: 'bold', fontSize: tamFinal, valign: 'bottom' },
      footStyles: { fillColor: cor(COR.fundo), textColor: cor(COR.tinta), fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [250, 250, 251] },
      bodyStyles: { lineWidth: { bottom: 0.4 } },
      // Larguras calculadas para a página: nenhuma palavra quebra no meio (quando cabe) e o espaço vai para quem tem texto.
      columnStyles: Object.fromEntries(s.colunas.map((c, i) => [i, { halign: numerica(c) ? 'right' : 'left', cellWidth: larguras[i] }])),
      didParseCell: d => { if (numerica(s.colunas[d.column.index])) d.cell.styles.halign = 'right' },
      // Texto de apoio (2ª linha da célula) em cinza e menor: o autoTable desenha fundo e filete, e o texto vem depois.
      willDrawCell: d => {
        const c = s.colunas[d.column.index]
        if (d.section !== 'body' || !c?.sub || !comApoio(c) || !limpo(s.linhas[d.row.index]?.[c.sub])) return
        apoio.set(d.cell, d.cell.text as string[]); d.cell.text = []
      },
      didDrawCell: d => {
        const todas = apoio.get(d.cell); if (!todas) return
        const c = s.colunas[d.column.index]
        const principal = pdf.splitTextToSize(limpo(textoCelula(s.linhas[d.row.index][c.chave], c.tipo)), d.cell.width - 10) as string[]
        const resto = todas.slice(principal.length)
        const direita = d.cell.styles.halign === 'right'
        const xx = direita ? d.cell.x + d.cell.width - 5 : d.cell.x + 5
        const opc = { align: direita ? 'right' as const : 'left' as const }
        const lh = tamFinal * 1.15, lh2 = (tamFinal - 1) * 1.15
        let yy = d.cell.y + (d.cell.height - (principal.length * lh + resto.length * lh2)) / 2 + tamFinal * 0.82
        fonte('normal', tamFinal, COR.tinta); pdf.text(principal, xx, yy, opc); yy += principal.length * lh
        fonte('normal', tamFinal - 1, COR.cinza); pdf.text(resto, xx, yy - 0.5, opc)
        fonte('normal', tamFinal, COR.tinta)
      },
      margin: { left: MARGEM, right: MARGEM, top: topoPaginas, bottom: rodape },
    })
    y = (pdf as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 30
  }

  // Cabeçalho compacto (da 2ª página em diante) e rodapé em todas, com o total de páginas.
  const total = pdf.getNumberOfPages()
  for (let p = 1; p <= total; p++) {
    pdf.setPage(p)
    if (p > 1) {
      if (logo) pdf.addImage(logo.url, 'PNG', MARGEM, 22, 20 * logo.w / logo.h, 20)
      fonte('bold', 9.5, COR.tinta)
      const titulo = pdf.splitTextToSize(limpo(doc.titulo), util - 200) as string[]
      pdf.text(titulo[0] + (titulo.length > 1 ? '…' : ''), MARGEM + (logo ? 20 * logo.w / logo.h + 8 : 0), 36)
      fonte('normal', 8, COR.cinza); pdf.text(`Gerado em ${gerado}`, W - MARGEM, 36, { align: 'right' })
      pdf.setDrawColor(...cor(COR.linha)); pdf.setLineWidth(0.6); pdf.line(MARGEM, 48, W - MARGEM, 48)
    }
    pdf.setDrawColor(...cor(COR.linha)); pdf.setLineWidth(0.6); pdf.line(MARGEM, H - 30, W - MARGEM, H - 30)
    fonte('normal', 7.5, COR.cinza)
    pdf.text('Yup Intelligence · Gestão interna · valores conforme o ERP', MARGEM, H - 18)
    pdf.text(`Página ${p} de ${total}`, W - MARGEM, H - 18, { align: 'right' })
  }
  pdf.save(`${nomeArquivo(doc.arquivo)}.pdf`)
}

// ---------- Exportar o que está na tela (botões de cada aba) ----------

/** Texto como aparece na tela, com setas de variação viradas em sinal (▲ 2% → +2%, ▼ 2% → -2%) e espaços normalizados. */
export function normalizar(t: string): string {
  return t.replace(/[  ]/g, ' ').replace(/−/g, '-')
    .replace(/\s*[→⟶➔]\s*/g, ' -> ').replace(/[▲↑⬆]\s*\+?\s*/g, '+').replace(/[▼↓⬇]\s*-?\s*/g, '-').replace(/^[•·]\s*/, '').replace(/\s•\s*(?=[\d+-])/g, ' ')
    .replace(/\s+/g, ' ').trim()
}

/** Converte o texto mostrado ("R$ 1.234,56", "12,5%", "1.234") de volta em número e tipo. */
export function lerTexto(t: string): { v: unknown; tipo: Tipo } {
  const s = normalizar(t)
  let m = /^([+-]?)\s*R\$\s*([+-]?)([\d.]+(?:,\d+)?)$/.exec(s)
  if (m) return { v: Number((m[1] === '-' || m[2] === '-' ? '-' : '') + m[3].replace(/\./g, '').replace(',', '.')), tipo: 'moeda' }
  m = /^([+-]?[\d.]+(?:,\d+)?)\s*%$/.exec(s)
  if (m) return { v: Number(m[1].replace(/\./g, '').replace(',', '.')), tipo: 'pct' }
  if (/^[+-]?\d{1,3}(\.\d{3})*(,\d+)?$/.test(s) || /^[+-]?\d+(,\d+)?$/.test(s)) return { v: Number(s.replace(/\./g, '').replace(',', '.')), tipo: s.includes(',') ? 'numero' : 'inteiro' }
  m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s)
  if (m) return { v: `${m[3]}-${m[2]}-${m[1]}`, tipo: 'data' }
  return { v: s, tipo: 'texto' }
}

/** Texto visível de um elemento: select vira a opção escolhida, campo vira o valor, ícones e textos de leitor de tela
 *  saem. `tirar` remove partes antes de ler (o texto de apoio e a etiqueta de código, que vão à parte). */
function textoVisivel(el: Element, tirar = ''): string {
  const copia = el.cloneNode(true) as HTMLElement
  const origSel = el.querySelectorAll('select'), origIn = el.querySelectorAll('input')
  copia.querySelectorAll('select').forEach((s, i) => { const o = origSel[i] as HTMLSelectElement; s.replaceWith(document.createTextNode(o?.value ? ` ${o.selectedOptions[0]?.textContent ?? ''} ` : '')) })
  copia.querySelectorAll('input').forEach((s, i) => { const o = origIn[i] as HTMLInputElement; s.replaceWith(document.createTextNode(!o ? '' : o.type === 'checkbox' || o.type === 'radio' ? (o.checked ? ' sim ' : '') : ` ${o.value} `)) })
  copia.querySelectorAll(`svg, .sr-only, .visually-hidden${tirar ? ', ' + tirar : ''}`).forEach(x => x.remove())
  // Blocos internos (div, p, br) separam palavras: evita "AlimentaçãoFarmácia".
  copia.querySelectorAll('div, p, li, br').forEach(x => x.append(' '))
  return normalizar(copia.textContent ?? '')
}

function textoDe(el: Element) {
  // Texto principal, o texto de apoio (<small>) e o código do produto (etiqueta .cod), separados.
  const apoio = Array.from(el.querySelectorAll('small')).map(s => normalizar(s.textContent ?? '')).filter(Boolean)
  return { principal: textoVisivel(el, '.cod, small'), apoio: apoio.join(' · '), codigo: normalizar(el.querySelector('.cod')?.textContent ?? '') }
}

// data-exportar="nao": parte da tela que não vai para o arquivo (ex.: resumo de outros fornecedores quando um foi escolhido).
const visivel = (el: Element) => !el.closest('[aria-hidden="true"], [hidden], .export-bar, [data-exportar="nao"]') && (el as HTMLElement).getClientRects().length > 0

/** Texto de um título com as partes internas (nome, complemento em cinza) separadas por " · ". */
function textoTitulo(h: Element): string {
  const copia = h.cloneNode(true) as HTMLElement
  copia.querySelectorAll(':scope > .muted, :scope > small, :scope > .pill').forEach(x => x.prepend(' · '))
  return textoVisivel(copia)
}

/** Título mais próximo acima do elemento (h2/h3 do painel, ou legenda da tabela). */
function tituloAntes(el: Element, root: HTMLElement, legendasRepetidas = new Set<string>()): string {
  // Legenda visível vale mais; legenda só para leitor de tela (genérica, como "Embalagens") perde para o título do bloco.
  const capEl = el.tagName === 'TABLE' ? el.querySelector('caption') : null
  const cap = normalizar(capEl?.textContent ?? '')
  if (cap && !legendasRepetidas.has(cap)) return cap
  const titulos = Array.from(root.querySelectorAll('h2, h3, .panel-title, .painel-titulo')).filter(h => !h.closest('.page-head') && visivel(h))
  let achado = ''
  for (const h of titulos) {
    if (h.contains(el)) continue
    // Título de outra seção (que não contém o elemento) não serve: a tabela fica com o título da página.
    const dono = h.closest('section, .panel')
    if (dono && !dono.contains(el)) { if (h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) { achado = ''; continue } break }
    if (h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) achado = textoTitulo(h)
    else break
  }
  return achado || cap
}

/** Ordenação/visão escolhida no cabeçalho do próprio painel ("Ordenar por: Valor"), anexada ao nome da tabela. */
function controlesDoPainel(el: Element): string {
  const head = el.closest('.panel')?.querySelector('.panel-head')
  if (!head) return ''
  const partes = Array.from(head.querySelectorAll('[role="group"][aria-label]')).map(g => {
    const sel = Array.from(g.querySelectorAll('[aria-pressed="true"]')).map(e => textoVisivel(e, '.count')).filter(Boolean)
    return sel.length ? `${g.getAttribute('aria-label')}: ${sel.join(', ')}` : ''
  }).filter(Boolean)
  return partes.length ? ` (${partes.join('; ')})` : ''
}

/** Lê os indicadores, as tabelas e as listas visíveis da página atual, na ordem da tela. */
export function lerPagina(root: HTMLElement): Secao[] {
  const itens: { el: Element; secao: Secao }[] = []
  const usados = new Map<string, number>()
  const nomeUnico = (n: string) => { const k = usados.get(n) ?? 0; usados.set(n, k + 1); return k ? `${n} (${k + 1})` : n }

  // Indicadores: agrupados pelo título do painel em que estão (cada grupo vira uma faixa de cartões).
  const grupos = new Map<string, { el: Element; linhas: Record<string, unknown>[] }>()
  root.querySelectorAll('.metric').forEach(m => {
    if (!visivel(m)) return
    const pega = (sel: string) => { const x = m.querySelector(sel); return x ? textoVisivel(x) : '' }
    const linha = { indicador: pega('.metric-label, .label, dt'), valor: pega('.metric-value, .value, dd, strong'), detalhe: pega('.metric-detail, .detail, small') }
    if (!linha.indicador && !linha.valor) return
    const nome = tituloAntes(m, root) || 'Indicadores'
    const g = grupos.get(nome) ?? { el: m, linhas: [] }
    g.linhas.push(linha); grupos.set(nome, g)
  })
  grupos.forEach((g, nome) => itens.push({ el: g.el, secao: { nome: nomeUnico(nome), colunas: [{ chave: 'indicador', titulo: 'Indicador', tipo: 'texto' }, { chave: 'valor', titulo: 'Valor', tipo: 'texto' }, { chave: 'detalhe', titulo: 'Detalhe', tipo: 'texto' }], linhas: g.linhas, cartoes: true } }))

  // Legenda que se repete em várias tabelas (ex.: "Embalagens" em cada linha de produto) é genérica: vale o título do bloco.
  const legendas = new Map<string, number>()
  root.querySelectorAll('table > caption').forEach(c => { const x = normalizar(c.textContent ?? ''); legendas.set(x, (legendas.get(x) ?? 0) + 1) })
  const legendasRepetidas = new Set([...legendas].filter(([, n]) => n > 1).map(([x]) => x))
  root.querySelectorAll('table').forEach(t => {
    if (!visivel(t)) return
    const head = Array.from(t.querySelectorAll('thead tr:last-child th'))
    const linhasEl = Array.from(t.querySelectorAll('tbody tr')).filter(tr => tr.children.length > 1 || !tr.querySelector('[colspan]'))
    if (!linhasEl.length) return
    const brutas = linhasEl.map(tr => Array.from(tr.children).map(td => textoDe(td)))
    const n = Math.max(head.length, ...brutas.map(b => b.length))
    const titulos = Array.from({ length: n }, (_, i) => head[i] ? textoVisivel(head[i]) : '')
    const vazio = (x?: string) => !x || x === '—' || x === '-'
    // Colunas só de botões/ações (sem título e sem conteúdo) não vão para o arquivo.
    const interativa = (ci: number) => linhasEl.every(tr => !tr.children[ci] || !!tr.children[ci].querySelector('select, input, button'))
    const temConteudo = (ci: number) => brutas.some(b => !vazio(b[ci]?.principal) || !!b[ci]?.apoio)
    const manter = Array.from({ length: n }, (_, ci) => temConteudo(ci) || (!!titulos[ci] && !interativa(ci)))
    // Tipo da coluna: número se ao menos 80% das células preenchidas forem do mesmo tipo numérico; com tipos
    // numéricos misturados (R$ numa linha, % na outra) fica texto alinhado à direita.
    const tipos = Array.from({ length: n }, (_, ci) => {
      const ts = brutas.map(b => b[ci]?.principal ?? '').filter(x => !vazio(x)).map(x => lerTexto(x).tipo)
      if (!ts.length) return { tipo: 'texto' as Tipo, direita: false }
      const conta = new Map<Tipo, number>(); ts.forEach(x => conta.set(x, (conta.get(x) ?? 0) + 1))
      if (conta.has('numero') && conta.has('inteiro')) { conta.set('numero', conta.get('numero')! + conta.get('inteiro')!); conta.delete('inteiro') }
      const [top, qtd] = [...conta.entries()].sort((a, b) => b[1] - a[1])[0]
      if (top !== 'texto' && qtd / ts.length >= 0.8) return { tipo: top, direita: false }
      const numericas = ts.filter(x => x !== 'texto' && x !== 'data').length
      return { tipo: 'texto' as Tipo, direita: numericas / ts.length >= 0.6 }
    })
    const comApoio = Array.from({ length: n }, (_, ci) => brutas.some(b => !!b[ci]?.apoio))
    const comCodigo = Array.from({ length: n }, (_, ci) => brutas.some(b => !!b[ci]?.codigo))
    const colunas: Coluna[] = []
    for (let ci = 0; ci < n; ci++) {
      if (!manter[ci]) continue
      if (comCodigo[ci]) colunas.push({ chave: `k${ci}`, titulo: 'Código', tipo: 'texto' })
      colunas.push({ chave: `c${ci}`, titulo: titulos[ci] || (ci === 0 ? 'Item' : ''), tipo: tipos[ci].tipo, direita: tipos[ci].direita || (tipos[ci].tipo === 'texto' && !!head[ci]?.classList.contains('r')), ...(comApoio[ci] ? { sub: `d${ci}` } : {}) })
    }
    const valorDe = (x: string, tipo: Tipo) => tipo === 'texto' ? x : vazio(x) ? null : (lerTexto(x).tipo === tipo || (tipo === 'numero' && lerTexto(x).tipo === 'inteiro') ? lerTexto(x).v : x)
    const linhas = brutas.map(b => {
      const o: Record<string, unknown> = {}
      for (let ci = 0; ci < n; ci++) {
        const cel = b[ci]; if (!cel || !manter[ci]) continue
        o[`c${ci}`] = valorDe(cel.principal, tipos[ci].tipo)
        if (comApoio[ci]) o[`d${ci}`] = cel.apoio
        if (comCodigo[ci]) o[`k${ci}`] = cel.codigo
      }
      return o
    })
    // Totais: respeita colspan (a célula "Total" pode ocupar várias colunas).
    const foot = t.querySelector('tfoot tr')
    let totais: Record<string, unknown> | null = null
    if (foot) {
      totais = {}
      let ci = 0
      Array.from(foot.children).forEach(td => {
        const x = textoDe(td).principal
        if (x && manter[ci]) totais![`c${ci}`] = valorDe(x, tipos[ci]?.tipo ?? 'texto')
        ci += Math.max(1, (td as HTMLTableCellElement).colSpan || 1)
      })
    }
    const nome = (tituloAntes(t, root, legendasRepetidas) || normalizar(root.querySelector('h1')?.textContent ?? '') || 'Tabela') + controlesDoPainel(t)
    const completa = t.closest('[data-exportar-completo]')?.getAttribute('data-exportar-completo') ?? undefined
    itens.push({ el: t, secao: { nome: nomeUnico(nome), colunas, linhas, totais, ...(completa && completas.has(completa) ? { completa } : {}) } })
  })

  // Listas (sugestões, estoque por situação da Visão geral etc.): uma tabela por lista.
  root.querySelectorAll('ul.inset').forEach(ul => {
    if (!visivel(ul)) return
    const linhas = Array.from(ul.querySelectorAll(':scope > li')).map(li => {
      const main = li.querySelector('.row-main'), val = li.querySelector('.row-val')
      if (!main) return null
      const valCopia = val?.cloneNode(true) as HTMLElement | undefined
      valCopia?.querySelectorAll('small').forEach(x => x.remove())
      return {
        item: normalizar(main.querySelector('strong')?.textContent ?? main.textContent ?? ''),
        descricao: normalizar(Array.from(main.children).filter(x => x.tagName !== 'STRONG').map(x => x.textContent ?? '').join(' ')),
        valor: normalizar(valCopia?.textContent ?? ''),
        detalhe: normalizar(val?.querySelector('small')?.textContent ?? ''),
      }
    }).filter(Boolean) as Record<string, unknown>[]
    if (!linhas.length) return
    const tipoValor = linhas.every(l => lerTexto(String(l.valor)).tipo === 'moeda') ? 'moeda' : 'texto'
    if (tipoValor === 'moeda') linhas.forEach(l => { l.valor = lerTexto(String(l.valor)).v })
    const nome = tituloAntes(ul, root) || 'Lista'
    itens.push({ el: ul, secao: { nome: nomeUnico(nome), colunas: [{ chave: 'item', titulo: 'Item', tipo: 'texto' }, { chave: 'descricao', titulo: 'Descrição', tipo: 'texto' }, { chave: 'valor', titulo: 'Valor', tipo: tipoValor, direita: true }, { chave: 'detalhe', titulo: 'Detalhe', tipo: 'texto' }], linhas } })
  })

  // Lista de contagem (Conciliação → Contar hoje): vira folha de contagem, com a coluna "Contado" em branco.
  root.querySelectorAll('ul.count-list').forEach(ul => {
    if (!visivel(ul)) return
    const linhas = Array.from(ul.querySelectorAll(':scope > li')).map(li => {
      const nome = li.querySelector('.count-name')
      return { classe: normalizar(li.querySelector('.count-head')?.firstElementChild?.textContent ?? ''), codigo: normalizar(nome?.querySelector('.cod')?.textContent ?? ''), produto: nome ? textoVisivel(nome, 'small, .cod') : '', detalhe: normalizar(nome?.querySelector('small')?.textContent ?? ''), contado: ' ', motivo: ' ' }
    })
    if (!linhas.length) return
    itens.push({ el: ul, secao: { nome: nomeUnico(tituloAntes(ul, root) || 'Itens para contar'), colunas: [{ chave: 'classe', titulo: 'Classe', tipo: 'texto' }, { chave: 'codigo', titulo: 'Código', tipo: 'texto' }, { chave: 'produto', titulo: 'Produto', tipo: 'texto', sub: 'detalhe' }, { chave: 'contado', titulo: 'Quantidade contada', tipo: 'texto' }, { chave: 'motivo', titulo: 'Motivo da diferença', tipo: 'texto' }], linhas } })
  })

  // Na ordem em que aparecem na tela.
  itens.sort((a, b) => a.el === b.el ? 0 : a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)
  return itens.map(i => i.secao)
}

/** Contexto da tela para o cabeçalho: aba aberta, período, filtros, ordenação e busca, cada um com o seu nome. */
export function lerContexto(root: HTMLElement): { aba: string; linhas: string[] } {
  const aba = Array.from(root.querySelectorAll('.tabs.abas [aria-pressed="true"]')).filter(visivel).map(e => textoVisivel(e).replace(/\s*\(\d+\)$/, ''))[0] ?? ''
  const partes: string[] = []
  root.querySelectorAll('[role="group"][aria-label]').forEach(g => {
    if (g.classList.contains('abas') || !visivel(g) || g.closest('table, .drawer, [role="dialog"], .panel-head')) return
    const sel = Array.from(g.querySelectorAll('[aria-pressed="true"]')).map(e => textoVisivel(e, '.count')).filter(Boolean)
    if (sel.length) partes.push(`${g.getAttribute('aria-label')}: ${sel.join(', ')}`)
  })
  const datas = Array.from(root.querySelectorAll<HTMLInputElement>('input[type="date"], input[type="month"]')).filter(i => i.value && visivel(i) && !i.closest('table'))
  if (datas.length) partes.push(`Datas: ${datas.map(i => textoCelula(i.value, 'data')).join(' a ')}`)
  root.querySelectorAll<HTMLSelectElement>('select').forEach(s => {
    if (!visivel(s) || s.closest('table, .drawer, [role="dialog"], .pager, .panel-head') || !s.value) return
    const rotulo = s.getAttribute('aria-label') || normalizar(s.closest('label')?.firstChild?.textContent ?? '') || 'Filtro'
    partes.push(`${rotulo}: ${normalizar(s.selectedOptions[0]?.textContent ?? s.value)}`)
  })
  root.querySelectorAll<HTMLInputElement>('input[type="search"], input[type="text"]').forEach(i => {
    if (i.value && visivel(i) && !i.closest('table, .drawer, [role="dialog"]')) partes.push(`Busca: "${i.value}"`)
  })
  const cartoes = Array.from(root.querySelectorAll('.metric[aria-pressed="true"]')).filter(visivel).map(m => textoVisivel(m.querySelector('.metric-label') ?? m))
  if (cartoes.length) partes.push(`Filtrado por: ${cartoes.join(', ')}`)
  return { aba, linhas: [...new Set(partes)] }
}
