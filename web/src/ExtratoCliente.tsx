// Extrato do cliente (ficha do cliente → Extrato): compras do período agrupadas por dia, semana ou mês, com itens,
// quem atendeu, forma de pagamento e a situação das compras a prazo. Exporta em PDF e Excel com o contexto escolhido.

import { useState } from 'react'
import { FileSpreadsheet, FileText } from 'lucide-react'
import { useApi } from './api'
import { brl, data as fmtData, dec, int } from './format'
import { baixarExcel, baixarPdf, type Documento, type Secao } from './exportar'
import { Empty, ErrorState, Loading, Metric, Tabs } from './ui'
import { AlarmClock, CalendarClock, HandCoins, ShoppingBasket } from 'lucide-react'

type Prazo = { valor: number; pago: number; aberto: number; vencido: number; vencimento: string | null; parcelas: number; situacao: 'paga' | 'em_aberto' | 'vencida' | 'parcial'; pago_em: string | null }
type Compra = {
  iddocumento: number; numero: number | null; datahora: string; data: string; bruto: number; desconto: number; liquido: number; vendedor: string | null
  itens: { id: number | null; descricao: string; qtd: number; valor: number }[]; pagamentos: { forma: string; valor: number }[]; prazo: Prazo | null
}
type Resp = {
  cliente: { id: number; nome: string }; de: string; ate: string; hoje: string; formas_completas: boolean
  resumo: { compras: number; itens: number; bruto: number; desconto: number; liquido: number; compras_prazo: number; a_prazo: number; pago_prazo: number; aberto_prazo: number; aberto_fora: number; saldo_devedor: number; vencido: number }
  formas: { forma: string; compras: number; valor: number }[]
  compras: Compra[]
  abertas_fora: { iddocumento: number; numero: number | null; data: string | null; prazo: Prazo }[]
}
type Grupo = 'dia' | 'semana' | 'mes'

const SIT = { paga: ['Paga', 'good'], em_aberto: ['Em aberto', 'neutral'], parcial: ['Paga em parte', 'warn'], vencida: ['Vencida', 'bad'] } as const
const PERIODOS = [{ id: 'hoje', label: 'Hoje' }, { id: 'semana', label: 'Esta semana' }, { id: 'mes', label: 'Este mês' }, { id: 'mes_passado', label: 'Mês passado' }, { id: '90d', label: '90 dias' }]
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']

const iso = (d: Date) => d.toISOString().slice(0, 10)
const utc = (s: string) => new Date(s + 'T12:00:00Z')
function hoje() { return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Belem' }).format(new Date()) }
function periodo(p: string): [string, string] {
  const h = hoje(), d = utc(h), [y, m] = h.split('-').map(Number)
  switch (p) {
    case 'hoje': return [h, h]
    case 'semana': { const s = new Date(d); s.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return [iso(s), h] }
    case 'mes_passado': return [iso(new Date(Date.UTC(y, m - 2, 1))), iso(new Date(Date.UTC(y, m - 1, 0)))]
    case '90d': { const s = new Date(d); s.setUTCDate(d.getUTCDate() - 89); return [iso(s), h] }
    default: return [h.slice(0, 8) + '01', h]
  }
}
/** Chave e rótulo do grupo de uma data (semana começa na segunda). */
function grupoDe(data: string, g: Grupo): [string, string] {
  if (g === 'dia') return [data, fmtData(data)]
  if (g === 'mes') { const [y, m] = data.split('-').map(Number); return [data.slice(0, 7), `${MESES[m - 1]} de ${y}`] }
  const d = utc(data), ini = new Date(d); ini.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
  const fim = new Date(ini); fim.setUTCDate(ini.getUTCDate() + 6)
  return [iso(ini), `Semana de ${fmtData(iso(ini)).slice(0, 5)} a ${fmtData(iso(fim)).slice(0, 5)}`]
}
const cent = (v: number) => Math.round(v * 100)
const soma = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((a, x) => a + cent(f(x)), 0) / 100
const hora = (dh: string) => new Date(dh).toLocaleTimeString('pt-BR', { timeZone: 'America/Belem', hour: '2-digit', minute: '2-digit' })
const formas = (x: Compra) => x.pagamentos.map(p => x.pagamentos.length > 1 ? `${p.forma} ${brl(p.valor)}` : p.forma).join(' + ') || '—'
const situacaoPrazo = (p: Prazo | null) => !p ? '' : p.situacao === 'paga' ? `paga${p.pago_em ? ` em ${fmtData(p.pago_em)}` : ''}` : `${SIT[p.situacao][0].toLowerCase()} · vence ${fmtData(p.vencimento)}`

export default function ExtratoCliente({ id }: { id: number }) {
  const [p, setP] = useState('mes')
  const [livre, setLivre] = useState<[string, string] | null>(null)
  const [g, setG] = useState<Grupo>('dia')
  const [soPrazo, setSoPrazo] = useState(false)
  const [gerando, setGerando] = useState<'' | 'pdf' | 'xlsx'>('')
  const [de, ate] = livre ?? periodo(p)
  const { data: r, error, loading, reload } = useApi<Resp>(`dash/cliente-extrato?id=${id}&de=${de}&ate=${ate}`)
  const atual = r && r.de === de && r.ate === ate && r.cliente.id === id ? r : null

  const compras = atual ? atual.compras.filter(x => !soPrazo || x.prazo) : []
  const grupos = new Map<string, { rotulo: string; compras: Compra[] }>()
  for (const x of compras) { const [k, rot] = grupoDe(x.data, g); const gg = grupos.get(k) ?? { rotulo: rot, compras: [] }; gg.compras.push(x); grupos.set(k, gg) }
  const listaGrupos = [...grupos].sort((a, b) => b[0].localeCompare(a[0])).map(([k, v]) => ({ chave: k, ...v }))

  const exportar = async (tipo: 'pdf' | 'xlsx') => {
    if (!atual) return
    const t = atual.resumo
    const secoes: Secao[] = [
      { nome: 'Resumo', cartoes: true, colunas: [{ chave: 'indicador', titulo: 'Indicador', tipo: 'texto' }, { chave: 'valor', titulo: 'Valor', tipo: 'texto' }, { chave: 'detalhe', titulo: 'Detalhe', tipo: 'texto' }], linhas: [
        { indicador: soPrazo ? 'Compras a prazo' : 'Total comprado', valor: brl(soPrazo ? t.a_prazo : t.liquido), detalhe: `${int(soPrazo ? t.compras_prazo : t.compras)} compras no período` },
        { indicador: 'Comprado a prazo', valor: brl(t.a_prazo), detalhe: `${int(t.compras_prazo)} compras · pago ${brl(t.pago_prazo)}` },
        { indicador: 'Saldo devedor hoje', valor: brl(t.saldo_devedor), detalhe: t.aberto_fora ? `inclui ${brl(t.aberto_fora)} de compras fora do período` : 'parcelas a prazo em aberto' },
        { indicador: 'Vencido', valor: brl(t.vencido), detalhe: t.vencido ? 'parcelas com vencimento antes de hoje' : 'nada vencido' },
      ] },
      { nome: `Por ${g === 'dia' ? 'dia' : g === 'semana' ? 'semana' : 'mês'}`, colunas: [
        { chave: 'periodo', titulo: g === 'dia' ? 'Dia' : g === 'semana' ? 'Semana' : 'Mês', tipo: 'texto' }, { chave: 'compras', titulo: 'Compras', tipo: 'inteiro' },
        { chave: 'itens', titulo: 'Itens', tipo: 'inteiro' }, { chave: 'valor', titulo: 'Valor pago', tipo: 'moeda' }, { chave: 'prazo', titulo: 'A prazo', tipo: 'moeda' }, { chave: 'aberto', titulo: 'Em aberto', tipo: 'moeda' }],
        linhas: listaGrupos.map(x => ({ periodo: x.rotulo, compras: x.compras.length, itens: x.compras.reduce((a, c) => a + c.itens.length, 0), valor: soma(x.compras, c => c.liquido), prazo: soma(x.compras, c => c.prazo?.valor ?? 0), aberto: soma(x.compras, c => c.prazo?.aberto ?? 0) })),
        totais: { compras: compras.length, itens: compras.reduce((a, c) => a + c.itens.length, 0), valor: soma(compras, c => c.liquido), prazo: soma(compras, c => c.prazo?.valor ?? 0), aberto: soma(compras, c => c.prazo?.aberto ?? 0) } },
      ...(soPrazo ? [] : [{ nome: 'Formas de pagamento', colunas: [{ chave: 'forma', titulo: 'Forma', tipo: 'texto' as const }, { chave: 'compras', titulo: 'Compras', tipo: 'inteiro' as const }, { chave: 'valor', titulo: 'Valor', tipo: 'moeda' as const }], linhas: atual.formas, totais: { valor: soma(atual.formas, f => f.valor) } }]),
      { nome: soPrazo ? 'Compras a prazo do período' : 'Compras do período', colunas: [
        { chave: 'data', titulo: 'Data', tipo: 'texto', sub: 'hora' }, { chave: 'itens', titulo: 'Itens', tipo: 'texto', sub: 'itens_lista' }, { chave: 'vendedor', titulo: 'Atendido por', tipo: 'texto' },
        { chave: 'valor', titulo: 'Valor pago', tipo: 'moeda' }, { chave: 'forma', titulo: 'Pagamento', tipo: 'texto' }, { chave: 'prazo', titulo: 'A prazo', tipo: 'moeda' },
        { chave: 'aberto', titulo: 'Em aberto', tipo: 'moeda' }, { chave: 'situacao', titulo: 'Situação a prazo', tipo: 'texto' }],
        linhas: compras.map(x => ({ data: fmtData(x.data), hora: `${hora(x.datahora)}${x.numero ? ` · nº ${x.numero}` : ''}`, itens: `${x.itens.length} ${x.itens.length === 1 ? 'item' : 'itens'}`,
          itens_lista: x.itens.map(i => `${dec(i.qtd)}x ${i.descricao} ${brl(i.valor)}`).join(' · '), vendedor: x.vendedor ?? '—', valor: x.liquido, forma: formas(x),
          prazo: x.prazo?.valor ?? null, aberto: x.prazo ? x.prazo.aberto : null, situacao: situacaoPrazo(x.prazo) || '—' })),
        totais: { valor: soma(compras, c => c.liquido), prazo: soma(compras, c => c.prazo?.valor ?? 0), aberto: soma(compras, c => c.prazo?.aberto ?? 0) } },
      ...(atual.abertas_fora.length ? [{ nome: 'Compras a prazo em aberto de outras datas', colunas: [
        { chave: 'data', titulo: 'Data', tipo: 'data' as const }, { chave: 'numero', titulo: 'Venda nº', tipo: 'texto' as const }, { chave: 'valor', titulo: 'A prazo', tipo: 'moeda' as const },
        { chave: 'aberto', titulo: 'Em aberto', tipo: 'moeda' as const }, { chave: 'vencimento', titulo: 'Vencimento', tipo: 'data' as const }, { chave: 'situacao', titulo: 'Situação', tipo: 'texto' as const }],
        linhas: atual.abertas_fora.map(x => ({ data: x.data, numero: x.numero ? String(x.numero) : String(x.iddocumento), valor: x.prazo.valor, aberto: x.prazo.aberto, vencimento: x.prazo.vencimento, situacao: SIT[x.prazo.situacao][0] })),
        totais: { valor: soma(atual.abertas_fora, x => x.prazo.valor), aberto: soma(atual.abertas_fora, x => x.prazo.aberto) } }] : []),
    ]
    const doc: Documento = {
      titulo: `Extrato de ${atual.cliente.nome}`,
      subtitulo: [`Cliente código ${atual.cliente.id}`, `Período: ${fmtData(de)} a ${fmtData(ate)}`, `Agrupado por: ${g === 'dia' ? 'dia' : g === 'semana' ? 'semana' : 'mês'}`,
        soPrazo ? 'Mostrando: só compras a prazo' : 'Mostrando: todas as compras', `Saldo devedor a prazo hoje: ${brl(t.saldo_devedor)}${t.vencido ? ` (vencido ${brl(t.vencido)})` : ''}`].join('\n'),
      secoes, arquivo: `extrato ${atual.cliente.nome} ${de} a ${ate}${soPrazo ? ' a prazo' : ''}`,
    }
    setGerando(tipo)
    try { await (tipo === 'pdf' ? baixarPdf(doc) : baixarExcel(doc)) } finally { setGerando('') }
  }

  return (
    <>
      <div className="toolbar extrato-filtros">
        <Tabs label="Período" value={livre ? 'livre' : p} onChange={v => { setP(v); setLivre(null) }} options={PERIODOS} />
        <label className="field-inline">De <input className="input" type="date" value={de} max={ate} onChange={e => e.target.value && setLivre([e.target.value, ate])} /></label>
        <label className="field-inline">Até <input className="input" type="date" value={ate} min={de} onChange={e => e.target.value && setLivre([de, e.target.value])} /></label>
      </div>
      <div className="toolbar extrato-filtros">
        <Tabs<Grupo> label="Agrupar por" value={g} onChange={setG} options={[{ id: 'dia', label: 'Diário' }, { id: 'semana', label: 'Semanal' }, { id: 'mes', label: 'Mensal' }]} />
        <Tabs label="Mostrar" value={soPrazo ? 'prazo' : 'todas'} onChange={v => setSoPrazo(v === 'prazo')} options={[{ id: 'todas', label: 'Todas as compras' }, { id: 'prazo', label: 'Só a prazo' }]} />
        <span className="export-bar">
          <button type="button" className="btn secondary small" onClick={() => exportar('pdf')} disabled={!atual || !!gerando}><FileText size={15} aria-hidden />{gerando === 'pdf' ? 'Gerando…' : 'PDF'}</button>
          <button type="button" className="btn secondary small" onClick={() => exportar('xlsx')} disabled={!atual || !!gerando}><FileSpreadsheet size={15} aria-hidden />{gerando === 'xlsx' ? 'Gerando…' : 'Excel'}</button>
        </span>
      </div>
      {error ? <ErrorState message={error} onRetry={reload} /> : !atual ? <Loading rows={6} /> : (
        <div aria-busy={loading || undefined}>
          {!atual.formas_completas && <p className="hint">Período com muitas compras: a forma de pagamento veio só das primeiras. Escolha um período menor para ver todas.</p>}
          <div className="metrics compact">
            <Metric icon={<ShoppingBasket size={16} />} tone="gold" label={soPrazo ? 'Compras a prazo' : 'Total comprado'} value={brl(soPrazo ? atual.resumo.a_prazo : atual.resumo.liquido)} detail={`${int(soPrazo ? atual.resumo.compras_prazo : atual.resumo.compras)} compras no período`} />
            <Metric icon={<HandCoins size={16} />} tone="purple" label="Comprado a prazo" value={brl(atual.resumo.a_prazo)} detail={`${int(atual.resumo.compras_prazo)} compras · pago ${brl(atual.resumo.pago_prazo)}`} />
            <Metric icon={<CalendarClock size={16} />} tone="turquoise" label="Saldo devedor hoje" value={brl(atual.resumo.saldo_devedor)} detail={atual.resumo.aberto_fora ? `inclui ${brl(atual.resumo.aberto_fora)} de outras datas` : 'parcelas a prazo em aberto'} />
            <Metric icon={<AlarmClock size={16} />} tone="red" label="Vencido" value={brl(atual.resumo.vencido)} detail={atual.resumo.vencido ? 'vencimento antes de hoje' : 'nada vencido'} />
          </div>
          {!compras.length ? <Empty>{soPrazo ? 'Nenhuma compra a prazo no período.' : 'Nenhuma compra no período.'}</Empty> : (
            <>
              <section className="drawer-block">
                <h3>Por {g === 'dia' ? 'dia' : g === 'semana' ? 'semana' : 'mês'}</h3>
                <div className="table-wrap"><table><caption className="sr-only">Compras por {g}</caption>
                  <thead><tr><th>{g === 'dia' ? 'Dia' : g === 'semana' ? 'Semana' : 'Mês'}</th><th className="r">Compras</th><th className="r">Valor pago</th><th className="r">A prazo</th><th className="r">Em aberto</th></tr></thead>
                  <tbody>{listaGrupos.map(x => (
                    <tr key={x.chave}><td>{x.rotulo}</td><td className="r">{int(x.compras.length)}</td><td className="r money">{brl(soma(x.compras, c => c.liquido))}</td>
                      <td className="r money">{brl(soma(x.compras, c => c.prazo?.valor ?? 0))}</td><td className="r money">{brl(soma(x.compras, c => c.prazo?.aberto ?? 0))}</td></tr>
                  ))}</tbody>
                  <tfoot><tr><th>Total</th><td className="r">{int(compras.length)}</td><td className="r money">{brl(soma(compras, c => c.liquido))}</td><td className="r money">{brl(soma(compras, c => c.prazo?.valor ?? 0))}</td><td className="r money">{brl(soma(compras, c => c.prazo?.aberto ?? 0))}</td></tr></tfoot>
                </table></div>
              </section>
              <section className="drawer-block">
                <h3>{soPrazo ? 'Compras a prazo' : 'Compras'}</h3>
                <div className="table-wrap cards-sm"><table><caption className="sr-only">Compras do período</caption>
                  <thead><tr><th>Quando</th><th>Itens</th><th className="r">Valor pago</th><th>Pagamento</th><th>A prazo</th></tr></thead>
                  <tbody>{compras.map(x => (
                    <tr key={x.iddocumento}>
                      <td><span className="title">{fmtData(x.data)}</span><small>{hora(x.datahora)}{x.numero ? ` · nº ${x.numero}` : ''}{x.vendedor ? ` · ${x.vendedor}` : ''}</small></td>
                      <td className="wrap" data-label="Itens">{x.itens.map((i, k) => <div key={k}>{dec(i.qtd)}× {i.descricao} <span className="muted">{brl(i.valor)}</span></div>)}</td>
                      <td className="r money" data-label="Valor pago">{brl(x.liquido)}{x.desconto > 0 && <small>desconto {brl(x.desconto)}</small>}</td>
                      <td data-label="Pagamento">{formas(x)}</td>
                      <td data-label="A prazo">{x.prazo ? <><span className={`pill ${SIT[x.prazo.situacao][1]}`}>{SIT[x.prazo.situacao][0]}</span><small>{x.prazo.situacao === 'paga' ? (x.prazo.pago_em ? `paga em ${fmtData(x.prazo.pago_em)}` : '') : `${brl(x.prazo.aberto)} vence ${fmtData(x.prazo.vencimento)}`}</small></> : '—'}</td>
                    </tr>
                  ))}</tbody></table></div>
              </section>
            </>
          )}
          {atual.abertas_fora.length > 0 && (
            <section className="drawer-block">
              <h3>A prazo em aberto de outras datas</h3>
              <div className="table-wrap"><table><caption className="sr-only">Compras a prazo em aberto de outras datas</caption>
                <thead><tr><th>Data</th><th className="r">A prazo</th><th className="r">Em aberto</th><th>Vencimento</th><th>Situação</th></tr></thead>
                <tbody>{atual.abertas_fora.map(x => (
                  <tr key={x.iddocumento}><td>{fmtData(x.data)}<small>{x.numero ? `nº ${x.numero}` : `documento ${x.iddocumento}`}</small></td><td className="r money">{brl(x.prazo.valor)}</td><td className="r money">{brl(x.prazo.aberto)}</td><td>{fmtData(x.prazo.vencimento)}</td><td><span className={`pill ${SIT[x.prazo.situacao][1]}`}>{SIT[x.prazo.situacao][0]}</span></td></tr>
                ))}</tbody>
                <tfoot><tr><th>Total</th><td className="r money">{brl(soma(atual.abertas_fora, x => x.prazo.valor))}</td><td className="r money">{brl(soma(atual.abertas_fora, x => x.prazo.aberto))}</td><td /><td /></tr></tfoot>
              </table></div>
            </section>
          )}
        </div>
      )}
    </>
  )
}
