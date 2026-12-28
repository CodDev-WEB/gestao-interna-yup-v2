// Formulário de devolução de mercadoria ao fornecedor (PDF), no padrão dos relatórios do sistema.
// "Cód. interno" = código do produto na nota do fornecedor (cProd do XML); o código da loja vai embaixo do nome.
// Mesmas colunas do formulário em papel: Data, Fornecedor, NF, Cód. interno, Produto, Quantidade, Motivo, Estoquista, Motorista.
// Os dados da empresa vêm do XML da nota devolvida (destinatário) e da tela "Dados do formulário", nunca do código.

import { COR, carimbo, limpo, logoDataUrl, nomeArquivo } from './exportar'

export type EmpresaForm = { empresa: string; fantasia: string; cnpj: string; endereco: string; email: string; telefone: string }
export type Responsaveis = { resp_bonificacao_setor?: string; resp_bonificacao_nome?: string; resp_boleto_setor?: string; resp_boleto_nome?: string }
export type FornecedorForm = { empresa: string; fantasia: string; cnpj: string; ie: string; endereco: string; telefone: string; email: string }
export type ItemForm = { data: string; nota: string; idmercadoriavariacao: number | null; codigobarras: string | null; codigo_fornecedor?: string; descricao: string; quantidade: number; motivo: string; lote: string; validade: string | null; custo_unitario: number | null; registrado_por: string | null }
export type DevolucaoForm = { id: number; fornecedor: string; estoquista: string; motorista: string; nf_devolucao: string; coletado_em: string | null; observacao: string; forma_credito?: 'bonificacao' | 'boleto' | null }

const num = (n: number) => n.toLocaleString('pt-BR', { maximumFractionDigits: 3 })
const dinheiro = (n: number) => n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const data = (s: string | null) => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}` : '')
// Margens ABNT (NBR 14724): 3 cm à esquerda e em cima, 2 cm à direita e embaixo.
const CM = 72 / 2.54, ML = 3 * CM, MR = 2 * CM, MT = 3 * CM, MB = 2 * CM
const rgb = (c: readonly number[]) => [c[0], c[1], c[2]] as [number, number, number]

/** comValores: inclui custo unitário e total (para o fornecedor conferir o crédito). */
export async function baixarFormularioDevolucao(o: { empresa: EmpresaForm & Responsaveis; fornecedor?: FornecedorForm | null; devolucao: DevolucaoForm; itens: ItemForm[]; comValores: boolean }) {
  const [{ jsPDF }, { default: autoTable }, logo] = await Promise.all([import('jspdf'), import('jspdf-autotable'), logoDataUrl()])
  const pdf = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' })
  const W = pdf.internal.pageSize.getWidth(), H = pdf.internal.pageSize.getHeight(), util = W - (ML + MR)
  const gerado = carimbo()
  const fonte = (estilo: 'normal' | 'bold', tam: number, c: readonly number[]) => { pdf.setFont('helvetica', estilo); pdf.setFontSize(tam); pdf.setTextColor(...rgb(c)) }
  const { empresa: e, devolucao: d } = o

  // Cabeçalho: logo, os dados da loja (quem devolve) e, ao lado, no mesmo modelo, os do fornecedor (quem recebe).
  let y = 2 * CM - 14
  const hLogo = 40, wLogo = logo ? hLogo * logo.w / logo.h : 0
  if (logo) pdf.addImage(logo.url, 'PNG', ML, y, wLogo, hLogo)
  const xDados = ML + wLogo + 22, reservaDir = 128, gapCab = 18
  const colW = (W - MR - reservaDir - xDados - gapCab) / 2, rot = 72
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
  fonte('normal', 8, COR.cinza); pdf.text(`Gerado em ${gerado}`, W - MR, y + 9, { align: 'right' })
  fonte('bold', 11, COR.tinta); pdf.text(`Devolução nº ${d.id}`, W - MR, y + 24, { align: 'right' })
  y = Math.max(y + hLogo, yy) + 18
  fonte('bold', 17, COR.tinta); pdf.text('Formulário de devolução de mercadoria ao fornecedor', ML, y); y += 15
  fonte('normal', 9, COR.cinza)
  const ctx = [
    [d.nf_devolucao ? `NF de devolução: ${d.nf_devolucao}` : '', d.coletado_em ? `Coletado em ${new Date(d.coletado_em).toLocaleString('pt-BR', { timeZone: 'America/Belem', dateStyle: 'short', timeStyle: 'short' })}` : ''].filter(Boolean).join(' · '),
    d.observacao ? `Observação: ${d.observacao}` : '',
  ].filter(Boolean).flatMap(l => pdf.splitTextToSize(limpo(l), util) as string[])
  if (ctx.length) { pdf.text(ctx, ML, y); y += ctx.length * 11.5 + 4 } else y -= 6
  pdf.setDrawColor(...rgb(COR.marca)); pdf.setLineWidth(1.4); pdf.line(ML, y, ML + 60, y)
  pdf.setDrawColor(...rgb(COR.linha)); pdf.setLineWidth(0.6); pdf.line(ML + 60, y, W - MR, y)
  y += 14

  const itens = [...o.itens].sort((a, b) => a.data.localeCompare(b.data) || a.descricao.localeCompare(b.descricao, 'pt-BR'))
  const cols = ['Data', 'Fornecedor', 'NF', 'Cód. interno', 'Produto', 'Qtd.', 'Motivo da devolução', ...(o.comValores ? ['Custo unit. (R$)', 'Total (R$)'] : []), 'Estoquista', 'Motorista']
  const corpo = itens.map(i => [
    data(i.data), limpo(d.fornecedor), limpo(i.nota || '—'), limpo(i.codigo_fornecedor || (i.idmercadoriavariacao ? String(i.idmercadoriavariacao) : '—')),
    '',
    num(i.quantidade), limpo(i.motivo),
    ...(o.comValores ? [i.custo_unitario === null ? '—' : dinheiro(i.custo_unitario), i.custo_unitario === null ? '—' : dinheiro(i.custo_unitario * i.quantidade)] : []),
    limpo(d.estoquista), limpo(d.motorista),
  ])
  const totalQtd = itens.reduce((a, i) => a + i.quantidade, 0)
  const totalValor = itens.reduce((a, i) => a + (i.custo_unitario ?? 0) * i.quantidade, 0)
  const pe = [['Total', `${itens.length} ${itens.length === 1 ? 'produto' : 'produtos'}`, '', '', '', num(totalQtd), '', ...(o.comValores ? ['', dinheiro(totalValor)] : []), '', '']]
  const w: Record<string, number> = o.comValores
    ? { Data: 44, Fornecedor: 78, NF: 38, 'Cód. interno': 44, 'Qtd.': 32, 'Motivo da devolução': 66, 'Custo unit. (R$)': 50, 'Total (R$)': 54, Estoquista: 56, Motorista: 56 }
    : { Data: 46, Fornecedor: 96, NF: 40, 'Cód. interno': 46, 'Qtd.': 34, 'Motivo da devolução': 80, Estoquista: 64, Motorista: 64 }
  const fixo = cols.filter(c => c !== 'Produto').reduce((a, c) => a + w[c], 0)
  const larguras = cols.map(c => (c === 'Produto' ? util - fixo : w[c]))
  // Alinhamento: texto à esquerda, números à direita, códigos e datas ao centro.
  const centro = new Set(['Data', 'NF', 'Cód. interno'])
  const direita = new Set(['Qtd.', 'Custo unit. (R$)', 'Total (R$)'])
  const iProd = cols.indexOf('Produto')
  const topoPaginas = MT, rodape = MB, FT = 7, FD = 6.2, LH = FT * 1.18, LD = FD * 1.2
  const linhasProduto = (it: ItemForm, larg: number) => {
    const det = [it.codigo_fornecedor && it.idmercadoriavariacao ? `Cód. loja ${it.idmercadoriavariacao}` : '', it.codigobarras ? `EAN ${it.codigobarras}` : '', it.lote ? `Lote ${it.lote}` : '', it.validade ? `Val. ${data(it.validade)}` : ''].filter(Boolean).join(' · ')
    fonte('bold', FT, COR.tinta); const ls = pdf.splitTextToSize(limpo(it.descricao), larg) as string[]
    fonte('normal', FD, COR.cinza); const l2 = det ? (pdf.splitTextToSize(limpo(det), larg) as string[]) : []
    return { ls, l2 }
  }

  // Tabela no padrão ABNT/IBGE: título em cima, bordas laterais abertas, traços só no cabeçalho e no fechamento, fonte embaixo.
  fonte('bold', 8.5, COR.tinta); pdf.text('Tabela 1 – Mercadorias devolvidas ao fornecedor', ML, y); y += 5
  autoTable(pdf, {
    startY: y, head: [cols], body: corpo, foot: pe, showFoot: 'lastPage', showHead: 'everyPage', theme: 'grid', rowPageBreak: 'avoid',
    styles: { font: 'helvetica', fontSize: FT, cellPadding: { top: 3, bottom: 3, left: 3, right: 3 }, overflow: 'linebreak', valign: 'middle', textColor: rgb(COR.tinta), lineColor: rgb(COR.linha), lineWidth: 0.4 },
    headStyles: { fillColor: rgb(COR.cabecalho), textColor: 255, fontStyle: 'bold', fontSize: FT, halign: 'center', valign: 'middle' },
    footStyles: { fillColor: rgb(COR.fundo), textColor: rgb(COR.tinta), fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 249, 250] },
    columnStyles: Object.fromEntries(cols.map((c, k) => [k, {
      cellWidth: larguras[k], halign: centro.has(c) ? 'center' as const : direita.has(c) ? 'right' as const : 'left' as const,
      cellPadding: { top: 3, bottom: 3, left: 3, right: direita.has(c) ? 5 : 3 },
    }])),
    // Tabela que continua na página seguinte: título repetido com "(continuação)", como pede a norma.
    didDrawPage: dp => { if (dp.pageNumber > 1) { fonte('bold', 8.5, COR.tinta); pdf.text('Tabela 1 – Mercadorias devolvidas ao fornecedor (continuação)', ML, topoPaginas - 5) } },
    didParseCell: dc => {
      if (dc.section === 'foot') dc.cell.styles.halign = direita.has(cols[dc.column.index]) ? 'right' : 'left'
      if (dc.section === 'body' && dc.column.index === iProd) {
        const { ls, l2 } = linhasProduto(itens[dc.row.index], larguras[iProd] - 6)
        dc.cell.styles.minCellHeight = ls.length * LH + l2.length * LD + 7
      }
    },
    // Produto: nome em destaque e os detalhes (EAN, lote, validade) menores, em cinza.
    didDrawCell: dc => {
      if (dc.section !== 'body' || dc.column.index !== iProd) return
      const { ls, l2 } = linhasProduto(itens[dc.row.index], dc.cell.width - 6)
      const alt = ls.length * LH + l2.length * LD
      let yt = dc.cell.y + (dc.cell.height - alt) / 2 + FT * 0.85
      fonte('bold', FT, COR.tinta); pdf.text(ls, dc.cell.x + 3, yt); yt += ls.length * LH
      if (l2.length) { fonte('normal', FD, COR.cinza); pdf.text(l2, dc.cell.x + 3, yt) }
    },
    margin: { left: ML, right: MR, top: topoPaginas, bottom: rodape },
  })
  y = (pdf as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 9
  fonte('normal', 6.8, COR.cinza); pdf.text(`Fonte: notas fiscais de entrada e registro de avarias da loja (${gerado.slice(0, 10)}).`, ML, y)
  y += 16

  // Assinaturas e termo de compensação da avaria, numa grade só de 3 colunas alinhadas.
  // Cada assinatura: espaço para assinar, linha, nome (negrito) e função embaixo. Sem nome, a linha fica para preencher à mão.
  const vTot = itens.reduce((a, i) => a + (i.custo_unitario ?? 0) * i.quantidade, 0)
  const e2 = o.empresa
  const gapA = 24, wa = (util - 2 * gapA) / 3
  // Nome e função são medidos e empilhados: nome longo quebra em linhas e a função desce junto, sem sobrepor.
  const assinatura = (x: number, yl: number, nome: string, funcao: string) => {
    pdf.setDrawColor(...rgb(COR.tinta)); pdf.setLineWidth(0.6); pdf.line(x, yl, x + wa, yl)
    let yt = yl + 10
    if (nome) {
      fonte('bold', 8, COR.tinta); const ls = pdf.splitTextToSize(limpo(nome), wa - 4) as string[]
      ls.forEach((l, k) => pdf.text(l, x + wa / 2, yt + k * 9.5, { align: 'center' })); yt += ls.length * 9.5
    } else yt += 9.5 // sem nome: a função fica na mesma altura das outras colunas
    fonte('normal', 7, COR.cinza); const lf = pdf.splitTextToSize(limpo(funcao), wa - 4) as string[]
    lf.forEach((l, k) => pdf.text(l, x + wa / 2, yt + k * 8.5, { align: 'center' }))
  }
  const caixa = (x: number, yc: number, marcada: boolean) => {
    pdf.setDrawColor(...rgb(COR.tinta)); pdf.setLineWidth(0.8); pdf.rect(x, yc - 8, 9, 9)
    if (marcada) { pdf.setLineWidth(1.1); pdf.line(x + 1.8, yc - 6.2, x + 7.2, yc - 0.8); pdf.line(x + 7.2, yc - 6.2, x + 1.8, yc - 0.8) }
  }
  const hBloco = 162
  if (y + hBloco > H - rodape) { pdf.addPage(); y = topoPaginas + 4 }

  // 1) Entrega da mercadoria.
  fonte('bold', 8.5, COR.tinta); pdf.text('Entrega da mercadoria', ML, y)
  const yl1 = y + 30
  const entrega: [string, string][] = [[d.estoquista, 'Estoquista · data e assinatura'], [d.motorista, 'Motorista · data e assinatura'], ['', 'Recebido pelo fornecedor · data e assinatura']]
  entrega.forEach(([nome, f], k) => assinatura(ML + k * (wa + gapA), yl1, nome, f))
  y = yl1 + 38

  // 2) Termo de compensação da avaria.
  pdf.setDrawColor(...rgb(COR.linha)); pdf.setLineWidth(0.5); pdf.line(ML, y - 10, W - MR, y - 10)
  fonte('bold', 8.5, COR.tinta); pdf.text('Termo de compensação da avaria', ML, y + 4)
  fonte('normal', 7.5, COR.cinza)
  pdf.text(limpo(`O fornecedor compensa ${vTot > 0 ? `R$ ${dinheiro(vTot)} ` : 'o valor '}desta devolução na forma marcada abaixo. Bonificação: reposição em mercadoria. Boleto: abatimento ou ressarcimento do valor.`), ML, y + 15, { maxWidth: util })
  const yc = y + 31
  const formas: [string, 'bonificacao' | 'boleto', string, string][] = [
    ['Bonificação', 'bonificacao', e2.resp_bonificacao_setor || 'Compras', e2.resp_bonificacao_nome || ''],
    ['Boleto', 'boleto', e2.resp_boleto_setor || 'Financeiro', e2.resp_boleto_nome || ''],
  ]
  const yl2 = yc + 32
  formas.forEach(([rot, chave, setor, nome], k) => {
    const x = ML + k * (wa + gapA)
    caixa(x, yc, d.forma_credito === chave)
    fonte('bold', 8.5, COR.tinta); pdf.text(rot, x + 14, yc); const wr = pdf.getTextWidth(rot)
    fonte('normal', 7.5, COR.cinza); pdf.text(limpo(`(${setor})`), x + 14 + wr + 4, yc)
    assinatura(x, yl2, nome, `Responsável pela avaria (${setor}) · data e assinatura`)
  })
  // Terceira coluna: quem do fornecedor confirma a compensação.
  assinatura(ML + 2 * (wa + gapA), yl2, '', 'Fornecedor · confirma a compensação')

  const total = pdf.getNumberOfPages()
  for (let p = 1; p <= total; p++) {
    pdf.setPage(p)
    if (p > 1) {
      if (logo) pdf.addImage(logo.url, 'PNG', ML, 22, 20 * logo.w / logo.h, 20)
      fonte('bold', 9.5, COR.tinta); pdf.text(limpo(`Devolução nº ${d.id} · ${d.fornecedor}`).slice(0, 90), ML + (logo ? 20 * logo.w / logo.h + 8 : 0), 36)
      fonte('normal', 8, COR.cinza); pdf.text(`Gerado em ${gerado}`, W - MR, 36, { align: 'right' })
      pdf.setDrawColor(...rgb(COR.linha)); pdf.setLineWidth(0.6); pdf.line(ML, 48, W - MR, 48)
    }
    pdf.setDrawColor(...rgb(COR.linha)); pdf.setLineWidth(0.6); pdf.line(ML, H - MB + 14, W - MR, H - MB + 14)
    fonte('normal', 7.5, COR.cinza)
    pdf.text(`Página ${p} de ${total}`, W - MR, H - MB + 25, { align: 'right' })
  }
  pdf.save(`${nomeArquivo(`devolucao-${d.id}-${d.fornecedor}`)}.pdf`)
}
