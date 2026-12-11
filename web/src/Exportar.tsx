// Botões "Excel" e "PDF" de cada aba: exportam os indicadores e as tabelas que estão na tela.
import { useRef, useState } from 'react'
import { FileSpreadsheet, FileText } from 'lucide-react'
import { baixarExcel, baixarPdf, completarSecoes, lerContexto, lerPagina, temCompleta } from './exportar'

export function ExportarPagina({ titulo }: { titulo?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const [ocupado, setOcupado] = useState<'' | 'xlsx' | 'pdf'>('')
  const [aviso, setAviso] = useState('')
  const rodar = async (tipo: 'xlsx' | 'pdf') => {
    const main = ref.current?.closest('main') as HTMLElement | null
    if (!main) return
    const nome = titulo ?? (main.querySelector('h1')?.textContent ?? 'Relatório').trim()
    const lidas = lerPagina(main)
    const completa = temCompleta(lidas)
    if (!lidas.length) { setAviso('Nada para exportar nesta tela ainda.'); return }
    const ctx = lerContexto(main)
    // data-exportar-titulo: complemento do título e do nome do arquivo (ex.: o fornecedor escolhido).
    const extra = Array.from(main.querySelectorAll('[data-exportar-titulo]')).map(e => (e.getAttribute('data-exportar-titulo') ?? '').trim()).filter(Boolean)
    const tituloDoc = [ctx.aba && ctx.aba.toUpperCase() !== nome.toUpperCase() ? `${nome} · ${ctx.aba}` : nome, ...extra].join(' · ')
    // Tabelas paginadas: o arquivo traz a página que está na tela; avisa quais linhas vieram.
    const pagina = Array.from(main.querySelectorAll('.pager-top .pager-count')).filter(p => (p as HTMLElement).getClientRects().length > 0).map(p => (p.textContent ?? '').replace(/\s+/g, ' ').trim()).find(t => /de [\d.]+$/.test(t) && !/de (\d+)–\1 de \1/.test(t))
    const cheia = pagina && /^Linhas 1–([\d.]+) de \1$/.test(pagina)
    const linhas = [...ctx.linhas, ...(pagina && !cheia && !completa ? [`${pagina} (a página que está na tela). Para a lista completa, aumente "Por página" ou use Relatórios.`] : [])]
    setOcupado(tipo); setAviso('')
    // Tabela com exportação completa: busca todas as linhas do filtro (pode levar alguns segundos).
    let secoes = lidas
    try { if (completa) secoes = await completarSecoes(lidas) }
    catch (e) { setAviso('Não deu para buscar a lista completa: ' + (e instanceof Error ? e.message : String(e))); setOcupado(''); return }
    const total = secoes.find(x => x.completa)
    if (total) linhas.push(`${total.linhas.length.toLocaleString('pt-BR')} linhas: a lista completa deste filtro.`)
    const doc = { titulo: tituloDoc, subtitulo: linhas.join('\n'), secoes, arquivo: `${tituloDoc.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim()} ${new Date().toISOString().slice(0, 10)}` }
    try { await (tipo === 'xlsx' ? baixarExcel(doc) : baixarPdf(doc)) }
    catch (e) { setAviso('Não deu para gerar o arquivo: ' + (e instanceof Error ? e.message : String(e))) }
    finally { setOcupado('') }
  }
  return (
    <div className="export-bar" ref={ref}>
      <button type="button" className="btn secondary small" onClick={() => rodar('xlsx')} disabled={!!ocupado} title="Baixar esta tela em Excel"><FileSpreadsheet size={15} aria-hidden />{ocupado === 'xlsx' ? 'Gerando…' : 'Excel'}</button>
      <button type="button" className="btn secondary small" onClick={() => rodar('pdf')} disabled={!!ocupado} title="Baixar esta tela em PDF"><FileText size={15} aria-hidden />{ocupado === 'pdf' ? 'Gerando…' : 'PDF'}</button>
      {aviso && <span className="export-aviso" role="status">{aviso}</span>}
    </div>
  )
}
