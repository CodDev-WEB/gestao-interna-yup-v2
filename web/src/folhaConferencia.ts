// Folha de conferência física do recebimento, em PDF no mesmo padrão dos relatórios do sistema
// (logo, cabeçalho, tabela com cabeçalho escuro, rodapé com páginas). Só a lista de produtos a conferir,
// com espaços em branco para anotar à mão. Não altera nada.

import { COR, MARGEM, carimbo, limpo, logoDataUrl, nomeArquivo } from './exportar'

export type ItemFolha = {
  nome: string; codigo: number | null; ean: string | null; cprod: string; unidade: string; fator: number
  qtd_total: number; qtd_faturada: number; qtd_bonificada: number; qtd_faturada_nota: number; qtd_bonificada_nota: number
  lotes: { lote: string; qtd: number | null; validade: string | null }[]; lancado: boolean; notas: string[]
}
export type NotaFolha = { numero: string; serie: string | null; emissao: string | null; emitente: string | null; lancada: boolean; bonificacao: boolean }

const num = (n: number) => n.toLocaleString('pt-BR', { maximumFractionDigits: 3 })
const data = (s: string | null) => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}` : '')
const rgb = (c: readonly number[]) => [c[0], c[1], c[2]] as [number, number, number]

/** cega: sem a quantidade da nota (contagem às cegas). */
export async function baixarFolhaConferencia(o: { id: number; titulo: string; notas: NotaFolha[]; itens: ItemFolha[]; cega: boolean }) {
  const [{ jsPDF }, { default: autoTable }, logo] = await Promise.all([import('jspdf'), import('jspdf-autotable'), logoDataUrl()])
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' })
  const W = pdf.internal.pageSize.getWidth(), H = pdf.internal.pageSize.getHeight(), util = W - 2 * MARGEM
  const gerado = carimbo()
  const fonte = (estilo: 'normal' | 'bold', tam: number, c: readonly number[]) => { pdf.setFont('helvetica', estilo); pdf.setFontSize(tam); pdf.setTextColor(...rgb(c)) }

  const itens = [...o.itens].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))
  const lancadas = o.notas.filter(n => n.lancada).length
  const misto = lancadas > 0 && lancadas < o.notas.length
  const regra = lancadas === o.notas.length
    ? 'Nota já lançada no ERP: em "Físico na loja", conte tudo o que há na loja, inclusive o que chegou e as avariadas (elas só saem do sistema pela nota de devolução).'
    : lancadas === 0
      ? 'Nota ainda não lançada no ERP: em "Físico na loja", conte o que há na loja SEM a mercadoria que acabou de chegar.'
      : 'Há nota lançada e nota não lançada: veja em cada produto se conta com ou sem a mercadoria nova.'
  const totalUn = itens.reduce((a, i) => a + i.qtd_total, 0)

  // Cabeçalho (1ª página), igual aos relatórios do sistema.
  let y = 34
  const hLogo = 30, wLogo = logo ? hLogo * logo.w / logo.h : 0
  if (logo) pdf.addImage(logo.url, 'PNG', MARGEM, y, wLogo, hLogo)
  const xMarca = MARGEM + (logo ? wLogo + 10 : 0)
  fonte('bold', 12, COR.tinta); pdf.text('Yup', xMarca, y + 13)
  pdf.setTextColor(...rgb(COR.marca)); pdf.text('Intelligence', xMarca + pdf.getTextWidth('Yup '), y + 13)
  fonte('normal', 8.5, COR.cinza); pdf.text('Gestão interna', xMarca, y + 26)
  pdf.text(`Gerado em ${gerado}`, W - MARGEM, y + 13, { align: 'right' })
  y += hLogo + 30
  fonte('bold', 20, COR.tinta); pdf.text('Conferência física do recebimento', MARGEM, y); y += 16
  fonte('normal', 9, COR.cinza)
  const emitentes = [...new Set(o.notas.map(n => n.emitente).filter(Boolean))].join(', ')
  const ctx = [
    `Conferência #${o.id} · ${o.titulo}`,
    emitentes ? `Fornecedor: ${emitentes}` : '',
    `Notas: ${o.notas.map(n => `NF ${n.numero}${n.serie ? `-${n.serie}` : ''}${n.emissao ? ` de ${data(n.emissao)}` : ''}${n.bonificacao ? ' (bonificação)' : ''}, ${n.lancada ? 'lançada' : 'não lançada'}`).join('; ')}`,
    `${itens.length} ${itens.length === 1 ? 'produto' : 'produtos'}${o.cega ? ' · contagem às cegas (sem a quantidade da nota)' : ` · ${num(totalUn)} unidades na nota`}`,
  ].filter(Boolean).flatMap(l => pdf.splitTextToSize(limpo(l), util) as string[])
  pdf.text(ctx, MARGEM, y); y += ctx.length * 11.5 + 4
  pdf.setDrawColor(...rgb(COR.marca)); pdf.setLineWidth(1.4); pdf.line(MARGEM, y, MARGEM + 60, y)
  pdf.setDrawColor(...rgb(COR.linha)); pdf.setLineWidth(0.6); pdf.line(MARGEM + 60, y, W - MARGEM, y)
  y += 16

  // Regra de contagem em destaque e legenda.
  fonte('bold', 9, COR.tinta)
  const linhasRegra = pdf.splitTextToSize(limpo(regra), util - 24) as string[]
  const hRegra = linhasRegra.length * 11 + 14
  pdf.setFillColor(230, 244, 245); pdf.setDrawColor(...rgb(COR.marca)); pdf.setLineWidth(0.8)
  pdf.roundedRect(MARGEM, y, util, hRegra, 6, 6, 'FD')
  pdf.setTextColor(...rgb(COR.marca)); pdf.text(linhasRegra, MARGEM + 12, y + 16)
  y += hRegra + 14
  fonte('normal', 8.5, COR.cinza)
  const leg = pdf.splitTextToSize('Recebido: o que chegou (contado na caixa). Avariado: chegou quebrado, vencido ou violado. Físico na loja: o que há na loja agora. Quantidades em unidades de venda.', util) as string[]
  pdf.text(leg, MARGEM, y); y += leg.length * 10.5 + 8

  // Tabela: produto com detalhes em cinza; colunas em branco para anotar.
  const detalhes = itens.map(i => [
    `${i.codigo ? `Cód. ${i.codigo}` : 'Sem cadastro'}${i.ean ? ` · EAN ${i.ean}` : ''} · Cód. fornecedor ${i.cprod}${o.notas.length > 1 ? ` · NF ${i.notas.join(', ')}` : ''}`,
    ...i.lotes.filter(l => l.lote || l.validade).map(l => `Lote ${l.lote || 's/ nº'}${l.validade ? ` · validade ${data(l.validade)}` : ''}${l.qtd !== null && !o.cega ? ` · ${num(l.qtd)} un.` : ''}`),
    ...(misto ? [i.lancado ? 'CONTE COM A MERCADORIA NOVA' : 'CONTE SEM A MERCADORIA NOVA'] : []),
  ].map(limpo))
  const qtdNota = itens.map(i => o.cega ? [] : [
    ...(i.fator !== 1 ? [`${num(i.qtd_faturada_nota + i.qtd_bonificada_nota)} ${i.unidade} x ${num(i.fator)}`] : []),
    ...(i.qtd_bonificada > 0 ? [`${num(i.qtd_faturada)} fat. + ${num(i.qtd_bonificada)} bonif.`] : []),
  ].map(limpo))
  const colunas = ['#', 'Produto', ...(o.cega ? [] : ['Na nota (un.)']), 'Recebido', 'Avariado', 'Físico na loja', 'Observação']
  const wCampo = 54, wObs = o.cega ? 110 : 92, wN = 22, wNota = o.cega ? 0 : 58
  const wProd = util - wN - wNota - 3 * wCampo - wObs
  const iProd = 1, iNota = o.cega ? -1 : 2, iCampo = o.cega ? 2 : 3
  const corpo = itens.map((i, k) => [String(k + 1), [limpo(i.nome), ...detalhes[k]].join('\n'), ...(o.cega ? [] : [[num(i.qtd_total), ...qtdNota[k]].join('\n')]), '', '', '', ''])
  const pe = [['', `${itens.length} ${itens.length === 1 ? 'produto' : 'produtos'}`, ...(o.cega ? [] : [num(totalUn)]), '', '', '', '']]
  const topoPaginas = 64, rodape = 46
  const larguras = [wN, wProd, ...(o.cega ? [] : [wNota]), wCampo, wCampo, wCampo, wObs]

  autoTable(pdf, {
    startY: y, head: [colunas], body: corpo, foot: pe, showFoot: 'lastPage', showHead: 'everyPage', theme: 'plain', rowPageBreak: 'avoid',
    styles: { font: 'helvetica', fontSize: 8.4, cellPadding: { top: 6, bottom: 6, left: 5, right: 5 }, overflow: 'linebreak', valign: 'top', textColor: rgb(COR.tinta), lineColor: rgb(COR.linha) },
    headStyles: { fillColor: rgb(COR.cabecalho), textColor: 255, fontStyle: 'bold', fontSize: 8, valign: 'bottom' },
    footStyles: { fillColor: rgb(COR.fundo), textColor: rgb(COR.tinta), fontStyle: 'bold' },
    bodyStyles: { lineWidth: { bottom: 0.5 }, minCellHeight: 36 },
    columnStyles: Object.fromEntries(larguras.map((w, c) => [c, { cellWidth: w, halign: c === 0 || c === iNota ? 'right' as const : 'left' as const }])),
    // Produto e quantidade da nota: 1ª linha em destaque, o resto menor e em cinza (desenhados à mão).
    // A altura da linha é medida com as mesmas fontes usadas para desenhar (o texto padrão da célula sai vazio).
    didParseCell: d => {
      if (d.column.index === iNota || d.column.index === 0) d.cell.styles.halign = 'right'
      if (d.section !== 'body' || (d.column.index !== iProd && d.column.index !== iNota)) return
      const larg = larguras[d.column.index] - 10, k = d.row.index, direita = d.column.index === iNota
      pdf.setFont('helvetica', 'bold'); pdf.setFontSize(direita ? 10 : 8.8)
      let h = (pdf.splitTextToSize(direita ? num(itens[k].qtd_total) : limpo(itens[k].nome), larg) as string[]).length * 10.4
      pdf.setFont('helvetica', 'normal'); pdf.setFontSize(7.4)
      for (const t of direita ? qtdNota[k] : detalhes[k]) h += (pdf.splitTextToSize(t, larg) as string[]).length * 8.8
      d.cell.styles.minCellHeight = Math.max(36, h + 14)
      d.cell.text = ['']
    },
    didDrawCell: d => {
      if (d.section !== 'body') return
      if (d.column.index >= iCampo) {
        // Caixa de anotação: filete à esquerda para separar os campos.
        pdf.setDrawColor(...rgb(COR.linha)); pdf.setLineWidth(0.5); pdf.line(d.cell.x, d.cell.y, d.cell.x, d.cell.y + d.cell.height)
        return
      }
      if (d.column.index !== iProd && d.column.index !== iNota) return
      const k = d.row.index, direita = d.column.index === iNota
      const x = direita ? d.cell.x + d.cell.width - 5 : d.cell.x + 5, opc = { align: direita ? 'right' as const : 'left' as const }
      let yy = d.cell.y + 6 + 8
      fonte('bold', direita ? 10 : 8.8, COR.tinta)
      const ls = pdf.splitTextToSize(direita ? num(itens[k].qtd_total) : limpo(itens[k].nome), d.cell.width - 10) as string[]
      pdf.text(ls, x, yy, opc); yy += ls.length * 10.4
      for (const t of direita ? qtdNota[k] : detalhes[k]) {
        const forte = t.startsWith('CONTE ')
        fonte(forte ? 'bold' : 'normal', 7.4, forte ? COR.marca : COR.cinza)
        const l2 = pdf.splitTextToSize(t, d.cell.width - 10) as string[]
        pdf.text(l2, x, yy, opc); yy += l2.length * 8.8
      }
    },
    margin: { left: MARGEM, right: MARGEM, top: topoPaginas, bottom: rodape },
  })
  y = (pdf as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 48

  // Assinaturas.
  if (y + 30 > H - rodape) { pdf.addPage(); y = topoPaginas + 40 }
  const gap = 18
  let x = MARGEM
  for (const [rot, f] of [['Conferido por', 0.4], ['Data e hora', 0.22], ['Assinatura', 0.38]] as const) {
    const w = (util - 2 * gap) * f
    pdf.setDrawColor(...rgb(COR.tinta)); pdf.setLineWidth(0.6); pdf.line(x, y, x + w, y)
    fonte('normal', 8, COR.cinza); pdf.text(rot, x, y + 11)
    x += w + gap
  }

  // Cabeçalho compacto da 2ª página em diante e rodapé com páginas, como nos relatórios.
  const total = pdf.getNumberOfPages()
  for (let p = 1; p <= total; p++) {
    pdf.setPage(p)
    if (p > 1) {
      if (logo) pdf.addImage(logo.url, 'PNG', MARGEM, 22, 20 * logo.w / logo.h, 20)
      fonte('bold', 9.5, COR.tinta)
      const t = pdf.splitTextToSize(limpo(`Conferência física · #${o.id} ${o.titulo}`), util - 200) as string[]
      pdf.text(t[0] + (t.length > 1 ? '…' : ''), MARGEM + (logo ? 20 * logo.w / logo.h + 8 : 0), 36)
      fonte('normal', 8, COR.cinza); pdf.text(`Gerado em ${gerado}`, W - MARGEM, 36, { align: 'right' })
      pdf.setDrawColor(...rgb(COR.linha)); pdf.setLineWidth(0.6); pdf.line(MARGEM, 48, W - MARGEM, 48)
    }
    pdf.setDrawColor(...rgb(COR.linha)); pdf.setLineWidth(0.6); pdf.line(MARGEM, H - 30, W - MARGEM, H - 30)
    fonte('normal', 7.5, COR.cinza)
    pdf.text('Yup Intelligence · Gestão interna · conferência de recebimento', MARGEM, H - 18)
    pdf.text(`Página ${p} de ${total}`, W - MARGEM, H - 18, { align: 'right' })
  }
  pdf.save(`${nomeArquivo(`conferencia-fisica-${o.id}${o.cega ? '-cega' : ''}`)}.pdf`)
}
