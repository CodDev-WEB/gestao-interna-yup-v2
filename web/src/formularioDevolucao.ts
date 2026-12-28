// Formulário de devolução de mercadoria ao fornecedor (PDF), no padrão dos relatórios do sistema.
// "Cód. interno" = código do produto na nota do fornecedor (cProd do XML); o código da loja vai embaixo do nome.
// Mesmas colunas do formulário em papel: Data, Fornecedor, NF, Cód. interno, Produto, Quantidade, Motivo, Estoquista, Motorista.
// Os dados da empresa vêm do XML da nota devolvida (destinatário) e da tela "Dados do formulário", nunca do código.

import { COR, MARGEM, carimbo, limpo, logoDataUrl, nomeArquivo } from './exportar'

export type EmpresaForm = { empresa: string; fantasia: string; cnpj: string; endereco: string; email: string; telefone: string }
export type FornecedorForm = { empresa: string; fantasia: string; cnpj: string; ie: string; endereco: string; telefone: string; email: string }
export type ItemForm = { data: string; nota: string; idmercadoriavariacao: number | null; codigobarras: string | null; codigo_fornecedor?: string; descricao: string; quantidade: number; motivo: string; lote: string; validade: string | null; custo_unitario: number | null; registrado_por: string | null }
export type DevolucaoForm = { id: number; fornecedor: string; estoquista: string; motorista: string; nf_devolucao: string; coletado_em: string | null; observacao: string }

const num = (n: number) => n.toLocaleString('pt-BR', { maximumFractionDigits: 3 })
const brl = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const data = (s: string | null) => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}` : '')
const rgb = (c: readonly number[]) => [c[0], c[1], c[2]] as [number, number, number]
const nomeCurto = (s: string | null) => (s ?? '').split('@')[0].toUpperCase()

/** comValores: inclui custo unitário e total (para o fornecedor conferir o crédito). */
export async function baixarFormularioDevolucao(o: { empresa: EmpresaForm; fornecedor?: FornecedorForm | null; devolucao: DevolucaoForm; itens: ItemForm[]; comValores: boolean }) {
  const [{ jsPDF }, { default: autoTable }, logo] = await Promise.all([import('jspdf'), import('jspdf-autotable'), logoDataUrl()])
  const pdf = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' })
  const W = pdf.internal.pageSize.getWidth(), H = pdf.internal.pageSize.getHeight(), util = W - 2 * MARGEM
  const gerado = carimbo()
  const fonte = (estilo: 'normal' | 'bold', tam: number, c: readonly number[]) => { pdf.setFont('helvetica', estilo); pdf.setFontSize(tam); pdf.setTextColor(...rgb(c)) }
  const { empresa: e, devolucao: d } = o

  // Cabeçalho: logo, os dados da loja (quem devolve) e, ao lado, no mesmo modelo, os do fornecedor (quem recebe).
  let y = 32
  const hLogo = 40, wLogo = logo ? hLogo * logo.w / logo.h : 0
  if (logo) pdf.addImage(logo.url, 'PNG', MARGEM, y, wLogo, hLogo)
  const xDados = MARGEM + wLogo + 22, reservaDir = 128, gapCab = 18
  const colW = (W - MARGEM - reservaDir - xDados - gapCab) / 2, rot = 72
  const f = o.fornecedor ?? { empresa: d.fornecedor, fantasia: '', cnpj: '', ie: '', endereco: '', telefone: '', email: '' }
  const bloco = (x: number, titulo: string, pares: [string, string][]) => {
    let yb = y + 8
    fonte('bold', 7.5, COR.marca); pdf.text(titulo.toUpperCase(), x, yb); yb += 11
    for (const [k, v] of pares.filter(([, v]) => v)) {
      fonte('normal', 8.5, COR.tinta); const ls = pdf.splitTextToSize(limpo(v), colW - rot) as string[]
      fonte('bold', 8.5, COR.cinza); pdf.text(`${k}:`, x, yb)
      fonte('normal', 8.5, COR.tinta); pdf.text(ls, x + rot, yb)
      yb += 10.5 * ls.length + 0.5
    }
    return yb
  }
  const yLoja = bloco(xDados, 'Loja (remetente)', [['Empresa', e.empresa], ['Nome fantasia', e.fantasia], ['CNPJ', e.cnpj], ['Endereço', e.endereco], ['E-mail', e.email], ['Telefone', e.telefone]])
  const xForn = xDados + colW + gapCab
  pdf.setDrawColor(...rgb(COR.linha)); pdf.setLineWidth(0.6)
  const yForn = bloco(xForn, 'Fornecedor (destinatário)', [['Empresa', f.empresa || d.fornecedor], ['Nome fantasia', f.fantasia], ['CNPJ', f.cnpj], ['IE', f.ie], ['Endereço', f.endereco], ['E-mail', f.email], ['Telefone', f.telefone]])
  const yy = Math.max(yLoja, yForn)
  pdf.line(xForn - gapCab / 2, y, xForn - gapCab / 2, yy - 6)
  fonte('normal', 8, COR.cinza); pdf.text(`Gerado em ${gerado}`, W - MARGEM, y + 9, { align: 'right' })
  fonte('bold', 11, COR.tinta); pdf.text(`Devolução nº ${d.id}`, W - MARGEM, y + 24, { align: 'right' })
  y = Math.max(y + hLogo, yy) + 18
  fonte('bold', 17, COR.tinta); pdf.text('Formulário de devolução de mercadoria ao fornecedor', MARGEM, y); y += 15
  fonte('normal', 9, COR.cinza)
  const ctx = [
    [d.nf_devolucao ? `NF de devolução: ${d.nf_devolucao}` : '', d.coletado_em ? `Coletado em ${new Date(d.coletado_em).toLocaleString('pt-BR', { timeZone: 'America/Belem', dateStyle: 'short', timeStyle: 'short' })}` : ''].filter(Boolean).join(' · '),
    d.observacao ? `Observação: ${d.observacao}` : '',
  ].filter(Boolean).flatMap(l => pdf.splitTextToSize(limpo(l), util) as string[])
  if (ctx.length) { pdf.text(ctx, MARGEM, y); y += ctx.length * 11.5 + 4 } else y -= 6
  pdf.setDrawColor(...rgb(COR.marca)); pdf.setLineWidth(1.4); pdf.line(MARGEM, y, MARGEM + 60, y)
  pdf.setDrawColor(...rgb(COR.linha)); pdf.setLineWidth(0.6); pdf.line(MARGEM + 60, y, W - MARGEM, y)
  y += 14

  const itens = [...o.itens].sort((a, b) => a.data.localeCompare(b.data) || a.descricao.localeCompare(b.descricao, 'pt-BR'))
  const cols = ['Data', 'Fornecedor', 'NF', 'Cód. interno', 'Produto', 'Quantidade', 'Motivo da devolução', ...(o.comValores ? ['Custo un.', 'Total'] : []), 'Estoquista', 'Motorista']
  const corpo = itens.map(i => [
    data(i.data), limpo(d.fornecedor), limpo(i.nota || '—'), limpo(i.codigo_fornecedor || (i.idmercadoriavariacao ? String(i.idmercadoriavariacao) : '—')),
    '',
    num(i.quantidade), limpo(i.motivo.toUpperCase()),
    ...(o.comValores ? [i.custo_unitario === null ? '—' : brl(i.custo_unitario), i.custo_unitario === null ? '—' : brl(i.custo_unitario * i.quantidade)] : []),
    limpo(nomeCurto(d.estoquista || i.registrado_por)), limpo(nomeCurto(d.motorista)),
  ])
  const totalQtd = itens.reduce((a, i) => a + i.quantidade, 0)
  const totalValor = itens.reduce((a, i) => a + (i.custo_unitario ?? 0) * i.quantidade, 0)
  const pe = [['', `${itens.length} ${itens.length === 1 ? 'produto' : 'produtos'}`, '', '', '', num(totalQtd), '', ...(o.comValores ? ['', brl(totalValor)] : []), '', '']]
  const w: Record<string, number> = o.comValores ? { Data: 52, Fornecedor: 84, NF: 44, 'Cód. interno': 52, Quantidade: 50, 'Motivo da devolução': 78, 'Custo un.': 58, Total: 64, Estoquista: 62, Motorista: 62 } : { Data: 54, Fornecedor: 110, NF: 48, 'Cód. interno': 54, Quantidade: 52, 'Motivo da devolução': 92, 'Custo un.': 56, Total: 62, Estoquista: 70, Motorista: 70 }
  const fixo = cols.filter(c => c !== 'Produto').reduce((a, c) => a + w[c], 0)
  const larguras = cols.map(c => (c === 'Produto' ? util - fixo : w[c]))
  const centro = new Set(['NF', 'Cód. interno', 'Quantidade', 'Motivo da devolução', 'Estoquista', 'Motorista', 'Data'])
  const direita = new Set(['Custo un.', 'Total'])
  const iProd = cols.indexOf('Produto')
  const topoPaginas = 64, rodape = 46
  const linhasProduto = (it: ItemForm, larg: number) => {
    const det = [it.codigo_fornecedor && it.idmercadoriavariacao ? `Cód. loja ${it.idmercadoriavariacao}` : '', it.codigobarras ? `EAN ${it.codigobarras}` : '', it.lote ? `Lote ${it.lote}` : '', it.validade ? `Val. ${data(it.validade)}` : ''].filter(Boolean).join(' · ')
    fonte('bold', 8, COR.tinta); const ls = pdf.splitTextToSize(limpo(it.descricao), larg) as string[]
    fonte('normal', 7, COR.cinza); const l2 = det ? (pdf.splitTextToSize(limpo(det), larg) as string[]) : []
    return { ls, l2 }
  }

  autoTable(pdf, {
    startY: y, head: [cols], body: corpo, foot: pe, showFoot: 'lastPage', showHead: 'everyPage', theme: 'grid', rowPageBreak: 'avoid',
    styles: { font: 'helvetica', fontSize: 8, cellPadding: { top: 4, bottom: 4, left: 4, right: 4 }, overflow: 'linebreak', valign: 'middle', textColor: rgb(COR.tinta), lineColor: rgb(COR.linha), lineWidth: 0.5 },
    headStyles: { fillColor: rgb(COR.cabecalho), textColor: 255, fontStyle: 'bold', fontSize: 7.8, halign: 'center' },
    footStyles: { fillColor: rgb(COR.fundo), textColor: rgb(COR.tinta), fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [250, 250, 251] },
    columnStyles: Object.fromEntries(cols.map((c, k) => [k, { cellWidth: larguras[k], halign: centro.has(c) ? 'center' as const : direita.has(c) ? 'right' as const : 'left' as const }])),
    didParseCell: dc => {
      if (dc.section === 'foot') dc.cell.styles.halign = cols[dc.column.index] === 'Quantidade' ? 'center' : direita.has(cols[dc.column.index]) ? 'right' : 'left'
      if (dc.section === 'body' && dc.column.index === iProd) {
        const { ls, l2 } = linhasProduto(itens[dc.row.index], larguras[iProd] - 8)
        dc.cell.styles.minCellHeight = ls.length * 9.4 + l2.length * 8.4 + 10
      }
    },
    // Produto: nome em destaque e os detalhes (EAN, lote, validade) menores, em cinza.
    didDrawCell: dc => {
      if (dc.section !== 'body' || dc.column.index !== iProd) return
      const { ls, l2 } = linhasProduto(itens[dc.row.index], dc.cell.width - 8)
      const alt = ls.length * 9.4 + l2.length * 8.4
      let yt = dc.cell.y + (dc.cell.height - alt) / 2 + 7
      fonte('bold', 8, COR.tinta); pdf.text(ls, dc.cell.x + 4, yt); yt += ls.length * 9.4
      if (l2.length) { fonte('normal', 7, COR.cinza); pdf.text(l2, dc.cell.x + 4, yt) }
    },
    margin: { left: MARGEM, right: MARGEM, top: topoPaginas, bottom: rodape },
  })
  y = (pdf as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 50

  // Assinaturas: quem entregou, quem levou e quem recebeu no fornecedor.
  if (y + 30 > H - rodape) { pdf.addPage(); y = topoPaginas + 50 }
  const gap = 24, wa = (util - 2 * gap) / 3
  const ass: [string, string][] = [['Estoquista (entregou)', nomeCurto(d.estoquista)], ['Motorista (levou)', nomeCurto(d.motorista)], ['Recebido pelo fornecedor', '']]
  ass.forEach(([rot, nome], k) => {
    const x = MARGEM + k * (wa + gap)
    if (nome) { fonte('normal', 9, COR.tinta); pdf.text(limpo(nome), x, y - 5) }
    pdf.setDrawColor(...rgb(COR.tinta)); pdf.setLineWidth(0.6); pdf.line(x, y, x + wa, y)
    fonte('normal', 8, COR.cinza); pdf.text(`${rot} · nome, data e assinatura`, x, y + 11)
  })

  const total = pdf.getNumberOfPages()
  for (let p = 1; p <= total; p++) {
    pdf.setPage(p)
    if (p > 1) {
      if (logo) pdf.addImage(logo.url, 'PNG', MARGEM, 22, 20 * logo.w / logo.h, 20)
      fonte('bold', 9.5, COR.tinta); pdf.text(limpo(`Devolução nº ${d.id} · ${d.fornecedor}`).slice(0, 90), MARGEM + (logo ? 20 * logo.w / logo.h + 8 : 0), 36)
      fonte('normal', 8, COR.cinza); pdf.text(`Gerado em ${gerado}`, W - MARGEM, 36, { align: 'right' })
      pdf.setDrawColor(...rgb(COR.linha)); pdf.setLineWidth(0.6); pdf.line(MARGEM, 48, W - MARGEM, 48)
    }
    pdf.setDrawColor(...rgb(COR.linha)); pdf.setLineWidth(0.6); pdf.line(MARGEM, H - 30, W - MARGEM, H - 30)
    fonte('normal', 7.5, COR.cinza)
    pdf.text(`Página ${p} de ${total}`, W - MARGEM, H - 18, { align: 'right' })
  }
  pdf.save(`${nomeArquivo(`devolucao-${d.id}-${d.fornecedor}`)}.pdf`)
}
