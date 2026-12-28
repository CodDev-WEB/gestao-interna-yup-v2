// Folha de conferência física do recebimento: só a lista de produtos a conferir, com espaços em branco para anotar
// à mão (recebido, avariado, físico na loja, observação). Abre numa janela própria pronta para imprimir ou salvar em PDF
// (no diálogo de impressão do navegador: "Salvar como PDF"). Não altera nada.

import logoUrl from './assets/logo-yup.png'

export type ItemFolha = {
  nome: string; codigo: number | null; ean: string | null; cprod: string; unidade: string; fator: number
  qtd_total: number; qtd_faturada: number; qtd_bonificada: number; qtd_faturada_nota: number; qtd_bonificada_nota: number
  lotes: { lote: string; qtd: number | null; validade: string | null }[]; lancado: boolean; notas: string[]
}
export type NotaFolha = { numero: string; serie: string | null; emissao: string | null; emitente: string | null; lancada: boolean; bonificacao: boolean }

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
const num = (n: number) => n.toLocaleString('pt-BR', { maximumFractionDigits: 3 })
const data = (s: string | null) => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}` : '')

export function abrirFolhaConferencia(o: { id: number; titulo: string; notas: NotaFolha[]; itens: ItemFolha[] }) {
  const w = window.open('', '_blank')
  if (!w) { alert('O navegador bloqueou a janela. Permita pop-ups para este site e clique de novo.'); return }
  const itens = [...o.itens].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))
  const lancadas = o.notas.filter(n => n.lancada).length
  const regra = lancadas === o.notas.length
    ? 'Notas já lançadas no ERP: no "Físico na loja", conte tudo o que há na loja, inclusive o que chegou (sem as avariadas).'
    : lancadas === 0
      ? 'Notas ainda não lançadas no ERP: no "Físico na loja", conte o que há na loja SEM a mercadoria que acabou de chegar.'
      : 'Atenção: há nota lançada e nota não lançada. Veja em cada produto se conta com ou sem a mercadoria nova.'
  const misto = lancadas > 0 && lancadas < o.notas.length
  const agora = new Date().toLocaleString('pt-BR', { timeZone: 'America/Belem', dateStyle: 'short', timeStyle: 'short' })
  const totalUn = itens.reduce((a, i) => a + i.qtd_total, 0)

  const linhas = itens.map((i, k) => {
    const caixa = i.fator !== 1
      ? `${num(i.qtd_faturada_nota + i.qtd_bonificada_nota)} ${esc(i.unidade)} × ${num(i.fator)}`
      : ''
    const bonif = i.qtd_bonificada > 0 ? `${num(i.qtd_faturada)} fat. + ${num(i.qtd_bonificada)} bonif.` : ''
    const lotes = i.lotes.filter(l => l.lote || l.validade).map(l => `${esc(l.lote || 's/ lote')}${l.validade ? ` · val. ${data(l.validade)}` : ''}${l.qtd !== null ? ` (${num(l.qtd)})` : ''}`).join('<br>')
    return `<tr>
      <td class="n">${k + 1}</td>
      <td class="prod"><b>${esc(i.nome)}</b>
        <small>${i.codigo ? `Cód. ${i.codigo}` : '<i>sem cadastro</i>'}${i.ean ? ` · EAN ${esc(i.ean)}` : ''} · forn. ${esc(i.cprod)}${o.notas.length > 1 ? ` · NF ${esc(i.notas.join(', '))}` : ''}</small>
        ${lotes ? `<small>Lote: ${lotes}</small>` : ''}
        ${misto ? `<small class="regra">${i.lancado ? 'Conte COM a mercadoria nova' : 'Conte SEM a mercadoria nova'}</small>` : ''}</td>
      <td class="r qnota"><b>${num(i.qtd_total)}</b>${caixa ? `<small>${caixa}</small>` : ''}${bonif ? `<small>${bonif}</small>` : ''}</td>
      <td class="campo"></td><td class="campo"></td><td class="campo"></td><td class="obs"></td>
    </tr>`
  }).join('')

  const notas = o.notas.map(n => `<span>NF ${esc(n.numero)}${n.serie ? `-${esc(n.serie)}` : ''}${n.emissao ? ` de ${data(n.emissao)}` : ''}${n.bonificacao ? ' (bonificação)' : ''} · ${n.lancada ? 'lançada' : 'não lançada'}</span>`).join('')
  const emitentes = [...new Set(o.notas.map(n => n.emitente).filter(Boolean))].map(esc).join(', ')

  w.document.write(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<title>Conferência física #${o.id} - ${esc(o.titulo)}</title>
<style>
  @page { size: A4 portrait; margin: 12mm 10mm 14mm; }
  * { box-sizing: border-box; }
  body { font: 11px/1.35 -apple-system, "Segoe UI", Roboto, Arial, sans-serif; color: #1d1d1f; margin: 0; padding: 16px; }
  .barra { display: flex; gap: 10px; align-items: center; margin-bottom: 14px; padding: 10px 12px; background: #e6f4f5; border-radius: 10px; font-size: 13px; }
  .barra button { font: inherit; font-weight: 600; padding: 8px 16px; border-radius: 8px; border: 0; background: #0b7f89; color: #fff; cursor: pointer; }
  .barra label { display: flex; gap: 6px; align-items: center; }
  header { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; border-bottom: 2px solid #1d1d1f; padding-bottom: 8px; margin-bottom: 8px; }
  header img { height: 34px; }
  h1 { font-size: 17px; margin: 0 0 2px; }
  .sub { color: #424245; }
  .notas { display: flex; flex-wrap: wrap; gap: 4px 14px; margin: 2px 0; color: #424245; }
  .meta { text-align: right; font-size: 10.5px; color: #424245; white-space: nowrap; }
  .regra-geral { border: 1.5px solid #1d1d1f; border-radius: 6px; padding: 6px 8px; margin: 8px 0; font-weight: 600; }
  .leg { color: #424245; margin: 0 0 8px; }
  table { width: 100%; border-collapse: collapse; }
  thead { display: table-header-group; }
  tr { page-break-inside: avoid; break-inside: avoid; }
  th { font-size: 10px; text-align: left; border-bottom: 1.5px solid #1d1d1f; padding: 5px 4px; vertical-align: bottom; }
  td { border-bottom: 1px solid #b8b8bd; padding: 6px 4px; vertical-align: top; }
  .r { text-align: right; }
  .n { width: 22px; color: #6e6e73; }
  .prod small, .qnota small { display: block; color: #424245; font-size: 9.5px; margin-top: 1px; }
  .prod small.regra { color: #1d1d1f; font-weight: 700; }
  .qnota { width: 72px; white-space: nowrap; }
  .campo { width: 62px; border-left: 1px solid #d2d2d7; }
  td.campo { height: 34px; }
  .obs { width: 120px; border-left: 1px solid #d2d2d7; }
  body.cega .qnota b, body.cega .qnota small, body.cega .tot-un { visibility: hidden; }
  tfoot td { border-bottom: 0; border-top: 1.5px solid #1d1d1f; font-weight: 600; }
  .assin { display: grid; grid-template-columns: 1.4fr 1fr 1.4fr; gap: 24px; margin-top: 34px; page-break-inside: avoid; }
  .assin div { border-top: 1px solid #1d1d1f; padding-top: 4px; font-size: 10px; color: #424245; }
  @media print { .barra { display: none; } body { padding: 0; } }
</style></head>
<body>
<div class="barra">
  <button type="button" onclick="window.print()">Imprimir / salvar em PDF</button>
  <label><input type="checkbox" id="cega" onchange="document.body.classList.toggle('cega', this.checked)"> Esconder a quantidade da nota (contagem às cegas)</label>
</div>
<header>
  <div>
    <h1>Conferência física do recebimento</h1>
    <div class="sub">#${o.id} · ${esc(o.titulo)}${emitentes ? ` · ${emitentes}` : ''}</div>
    <div class="notas">${notas}</div>
  </div>
  <div class="meta"><img src="${new URL(logoUrl, location.href).href}" alt=""><br>Impresso em ${esc(agora)}<br>${itens.length} produtos<span class="tot-un"> · ${num(totalUn)} un. na nota</span></div>
</header>
<div class="regra-geral">${esc(regra)}</div>
<p class="leg"><b>Recebido</b>: o que chegou (contado na caixa). <b>Avariado</b>: chegou quebrado, vencido ou violado. <b>Físico na loja</b>: o que há na loja agora. Quantidades em unidades de venda.</p>
<table>
  <thead><tr><th class="n">#</th><th>Produto</th><th class="r qnota">Na nota (un.)</th><th class="campo">Recebido</th><th class="campo">Avariado</th><th class="campo">Físico na loja</th><th class="obs">Observação</th></tr></thead>
  <tbody>${linhas}</tbody>
  <tfoot><tr><td></td><td>${itens.length} produtos</td><td class="r"><span class="tot-un">${num(totalUn)}</span></td><td></td><td></td><td></td><td></td></tr></tfoot>
</table>
<div class="assin"><div>Conferido por</div><div>Data e hora</div><div>Assinatura</div></div>
</body></html>`)
  w.document.close()
  w.focus()
}
