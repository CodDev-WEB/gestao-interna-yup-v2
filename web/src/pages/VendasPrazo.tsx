// Vendas a prazo (todos os clientes): o que foi vendido a prazo no período, por dia, semana ou mês, e quanto cada
// cliente deve hoje (parcelas em aberto de qualquer data), com código, nome, vencido e próximo vencimento, para a
// cobrança. Clicar no nome abre a ficha do cliente (aba Extrato tem o detalhe de cada compra). PDF e Excel.

import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { AlarmClock, CalendarClock, FileSpreadsheet, FileText, HandCoins, Users } from 'lucide-react'
import { useApi } from '../api'
import { brl, data as fmtData, int } from '../format'
import { baixarExcel, baixarPdf, type Documento, type Secao } from '../exportar'
import { ClienteLink } from '../ClientePainel'
import { Empty, ErrorState, Loading, Metric, PageHead, SearchBox, Tabs } from '../ui'

type Cliente = {
  id: number; nome: string; equipe: boolean; compras: number; valor: number; pago: number; aberto_periodo: number; sem_parcela: number
  primeira_compra: string | null; ultima_compra: string | null; saldo: number; aberto_fora: number; vencido: number; parcelas_abertas: number
  vencido_desde: string | null; proximo_vencimento: string | null; compra_mais_antiga_aberta: string | null
}
type Resp = {
  de: string; ate: string; hoje: string
  resumo: { compras: number; clientes_periodo: number; valor: number; pago: number; aberto_periodo: number; sem_parcela: number; saldo: number; vencido: number; clientes_devendo: number; clientes_vencidos: number }
  clientes: Cliente[]
  dias: { id: number; dia: string; compras: number; valor: number; aberto: number }[]
}
type Grupo = 'dia' | 'semana' | 'mes'
type Filtro = 'periodo' | 'devendo' | 'vencido'

const PERIODOS = [{ id: 'hoje', label: 'Hoje' }, { id: 'semana', label: 'Esta semana' }, { id: 'mes', label: 'Este mês' }, { id: 'mes_passado', label: 'Mês passado' }, { id: '90d', label: '90 dias' }]
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']
const NOME_GRUPO = { dia: 'dia', semana: 'semana', mes: 'mês' } as const
const FILTROS: { id: Filtro; label: string }[] = [{ id: 'periodo', label: 'Compraram no período' }, { id: 'devendo', label: 'Todos que devem' }, { id: 'vencido', label: 'Com parcela vencida' }]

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
const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
const situacao = (x: Cliente) => x.vencido > 0 ? `vencido desde ${fmtData(x.vencido_desde)}` : x.saldo > 0 ? `em dia${x.proximo_vencimento ? ` · vence ${fmtData(x.proximo_vencimento)}` : ''}` : x.compras ? 'pago' : '—'

export default function VendasPrazo() {
  const [sp, setSp] = useSearchParams()
  const set = (v: Record<string, string | null>) => setSp(prev => { const n = new URLSearchParams(prev); for (const [k, x] of Object.entries(v)) x === null ? n.delete(k) : n.set(k, x); return n }, { replace: true })
  const p = sp.get('periodo') ?? 'mes'
  const [de, ate] = sp.get('de') && sp.get('ate') ? [sp.get('de')!, sp.get('ate')!] : periodo(p)
  const g = (['dia', 'semana', 'mes'].includes(sp.get('grupo') ?? '') ? sp.get('grupo') : 'dia') as Grupo
  const filtro = (['periodo', 'devendo', 'vencido'].includes(sp.get('quem') ?? '') ? sp.get('quem') : 'periodo') as Filtro
  const busca = sp.get('busca') ?? ''
  const [gerando, setGerando] = useState<'' | 'pdf' | 'xlsx'>('')
  const { data: r, error, loading, reload } = useApi<Resp>(`dash/vendas-prazo?de=${de}&ate=${ate}`)
  const atual = r && r.de === de && r.ate === ate ? r : null

  const termo = semAcento(busca.trim())
  const casa = (id: number, nome: string) => !termo || String(id) === termo || semAcento(nome).includes(termo)
  const clientes = (atual?.clientes ?? []).filter(x => (filtro === 'periodo' ? x.compras > 0 : filtro === 'devendo' ? x.saldo > 0 : x.vencido > 0) && casa(x.id, x.nome))
  const nomeDe = new Map((atual?.clientes ?? []).map(x => [x.id, x.nome]))
  const dias = (atual?.dias ?? []).filter(x => casa(x.id, nomeDe.get(x.id) ?? ''))

  // Totais por dia/semana/mês e, dentro de cada um, cliente por cliente.
  const grupos = new Map<string, { rotulo: string; compras: number; valor: number; aberto: number; clientes: Map<number, { compras: number; valor: number; aberto: number }> }>()
  for (const x of dias) {
    const [k, rot] = grupoDe(x.dia, g)
    const gg = grupos.get(k) ?? { rotulo: rot, compras: 0, valor: 0, aberto: 0, clientes: new Map() }
    gg.compras += x.compras; gg.valor += cent(x.valor); gg.aberto += cent(x.aberto)
    const cc = gg.clientes.get(x.id) ?? { compras: 0, valor: 0, aberto: 0 }
    cc.compras += x.compras; cc.valor += cent(x.valor); cc.aberto += cent(x.aberto); gg.clientes.set(x.id, cc)
    grupos.set(k, gg)
  }
  const lista = [...grupos].sort((a, b) => b[0].localeCompare(a[0])).map(([k, v]) => ({ chave: k, ...v }))
  const detalhe = lista.flatMap(x => [...x.clientes].map(([id, v]) => ({ periodo: x.rotulo, id, codigo: String(id), nome: nomeDe.get(id) ?? `Cliente ${id}`, compras: v.compras, valor: v.valor / 100, aberto: v.aberto / 100 }))
    .sort((a, b) => b.valor - a.valor))
  const totDias = { compras: dias.reduce((a, x) => a + x.compras, 0), valor: soma(dias, x => x.valor), aberto: soma(dias, x => x.aberto) }

  const exportar = async (tipo: 'pdf' | 'xlsx') => {
    if (!atual) return
    const t = atual.resumo, ng = NOME_GRUPO[g]
    const secoes: Secao[] = [
      { nome: 'Resumo', cartoes: true, colunas: [{ chave: 'indicador', titulo: 'Indicador', tipo: 'texto' }, { chave: 'valor', titulo: 'Valor', tipo: 'texto' }, { chave: 'detalhe', titulo: 'Detalhe', tipo: 'texto' }], linhas: [
        { indicador: 'Vendido a prazo no período', valor: brl(t.valor), detalhe: `${int(t.compras)} vendas · ${int(t.clientes_periodo)} clientes` },
        { indicador: 'Já pago (do período)', valor: brl(t.pago), detalhe: `falta ${brl(t.aberto_periodo)} das vendas do período` },
        { indicador: 'A receber hoje', valor: brl(t.saldo), detalhe: `${int(t.clientes_devendo)} clientes devendo (todas as datas)` },
        { indicador: 'Vencido', valor: brl(t.vencido), detalhe: t.vencido ? `${int(t.clientes_vencidos)} ${t.clientes_vencidos === 1 ? 'cliente' : 'clientes'} com parcela vencida` : 'nada vencido' },
      ] },
      { nome: `Clientes para cobrar (${FILTROS.find(f => f.id === filtro)!.label.toLowerCase()})`, colunas: [
        { chave: 'codigo', titulo: 'Código', tipo: 'texto' }, { chave: 'nome', titulo: 'Cliente', tipo: 'texto', sub: 'obs' },
        { chave: 'compras', titulo: 'Vendas no período', tipo: 'inteiro' }, { chave: 'valor', titulo: 'Comprado no período', tipo: 'moeda' }, { chave: 'pago', titulo: 'Já pago', tipo: 'moeda' },
        { chave: 'saldo', titulo: 'Deve hoje', tipo: 'moeda' }, { chave: 'vencido', titulo: 'Vencido', tipo: 'moeda' }, { chave: 'situacao', titulo: 'Situação', tipo: 'texto' }],
        linhas: clientes.map(x => ({ codigo: String(x.id), nome: x.nome, obs: [x.equipe ? 'equipe' : '', x.aberto_fora > 0 ? `inclui ${brl(x.aberto_fora)} de compras de outras datas` : '', x.ultima_compra ? `última compra ${fmtData(x.ultima_compra)}` : ''].filter(Boolean).join(' · '),
          compras: x.compras, valor: x.valor, pago: x.pago, saldo: x.saldo, vencido: x.vencido, situacao: situacao(x) })),
        totais: { compras: clientes.reduce((a, x) => a + x.compras, 0), valor: soma(clientes, x => x.valor), pago: soma(clientes, x => x.pago), saldo: soma(clientes, x => x.saldo), vencido: soma(clientes, x => x.vencido) } },
      { nome: `Vendas a prazo por ${ng}`, colunas: [
        { chave: 'periodo', titulo: g === 'dia' ? 'Dia' : g === 'semana' ? 'Semana' : 'Mês', tipo: 'texto' }, { chave: 'clientes', titulo: 'Clientes', tipo: 'inteiro' }, { chave: 'compras', titulo: 'Vendas', tipo: 'inteiro' },
        { chave: 'valor', titulo: 'Vendido a prazo', tipo: 'moeda' }, { chave: 'aberto', titulo: 'Ainda em aberto', tipo: 'moeda' }],
        linhas: lista.map(x => ({ periodo: x.rotulo, clientes: x.clientes.size, compras: x.compras, valor: x.valor / 100, aberto: x.aberto / 100 })), totais: { compras: totDias.compras, valor: totDias.valor, aberto: totDias.aberto } },
      { nome: `Cliente por ${ng}`, colunas: [
        { chave: 'periodo', titulo: g === 'dia' ? 'Dia' : g === 'semana' ? 'Semana' : 'Mês', tipo: 'texto' }, { chave: 'codigo', titulo: 'Código', tipo: 'texto' }, { chave: 'nome', titulo: 'Cliente', tipo: 'texto' },
        { chave: 'compras', titulo: 'Vendas', tipo: 'inteiro' }, { chave: 'valor', titulo: 'Vendido a prazo', tipo: 'moeda' }, { chave: 'aberto', titulo: 'Ainda em aberto', tipo: 'moeda' }],
        linhas: detalhe, totais: { compras: totDias.compras, valor: totDias.valor, aberto: totDias.aberto } },
    ]
    const doc: Documento = {
      titulo: 'Vendas a prazo',
      subtitulo: [`Período: ${fmtData(de)} a ${fmtData(ate)}`, `Agrupado por: ${ng}`, `Clientes: ${FILTROS.find(f => f.id === filtro)!.label.toLowerCase()}${busca ? ` · busca "${busca}"` : ''}`,
        `A receber hoje: ${brl(atual.resumo.saldo)} de ${int(atual.resumo.clientes_devendo)} clientes${atual.resumo.vencido ? ` (vencido ${brl(atual.resumo.vencido)})` : ''}`, `Situação das parcelas em ${fmtData(atual.hoje)}, conforme o ERP`].join('\n'),
      secoes, arquivo: `vendas a prazo ${de} a ${ate}`,
    }
    setGerando(tipo)
    try { await (tipo === 'pdf' ? baixarPdf(doc) : baixarExcel(doc)) } finally { setGerando('') }
  }

  const ng = NOME_GRUPO[g]
  return (
    <>
      <PageHead section="Vendas" title="Vendas a prazo" semExportar
        actions={<span className="export-bar">
          <button type="button" className="btn secondary small" onClick={() => exportar('pdf')} disabled={!atual || !!gerando}><FileText size={15} aria-hidden />{gerando === 'pdf' ? 'Gerando…' : 'PDF'}</button>
          <button type="button" className="btn secondary small" onClick={() => exportar('xlsx')} disabled={!atual || !!gerando}><FileSpreadsheet size={15} aria-hidden />{gerando === 'xlsx' ? 'Gerando…' : 'Excel'}</button>
        </span>}>
        Todas as vendas registradas como VENDA A PRAZO no ERP: quanto cada cliente comprou no período, por dia, semana ou mês, e quanto deve hoje (parcelas em aberto de qualquer data), para cobrar. Clique no nome para abrir a ficha e o extrato do cliente. Valores ao centavo.
      </PageHead>
      <div className="toolbar">
        <Tabs label="Período" value={sp.get('de') ? 'livre' : p} onChange={v => set({ periodo: v, de: null, ate: null })} options={PERIODOS} />
        <label className="field-inline">De <input className="input" type="date" value={de} max={ate} onChange={e => e.target.value && set({ de: e.target.value, ate })} /></label>
        <label className="field-inline">Até <input className="input" type="date" value={ate} min={de} onChange={e => e.target.value && set({ de, ate: e.target.value })} /></label>
      </div>
      <div className="toolbar">
        <Tabs<Grupo> label="Agrupar por" value={g} onChange={v => set({ grupo: v === 'dia' ? null : v })} options={[{ id: 'dia', label: 'Diário' }, { id: 'semana', label: 'Semanal' }, { id: 'mes', label: 'Mensal' }]} />
        <Tabs<Filtro> label="Clientes" value={filtro} onChange={v => set({ quem: v === 'periodo' ? null : v })} options={FILTROS} />
        <SearchBox value={busca} onChange={v => set({ busca: v || null })} placeholder="Buscar nome ou código" />
      </div>
      {error ? <ErrorState message={error} onRetry={reload} /> : !atual ? <Loading rows={8} /> : (
        <div aria-busy={loading || undefined}>
          <div className="metrics">
            <Metric icon={<HandCoins size={18} />} tone="gold" label="Vendido a prazo" value={brl(atual.resumo.valor)} detail={`${int(atual.resumo.compras)} vendas · ${int(atual.resumo.clientes_periodo)} clientes no período`} />
            <Metric icon={<Users size={18} />} tone="purple" label="Já pago (do período)" value={brl(atual.resumo.pago)} detail={`falta ${brl(atual.resumo.aberto_periodo)} das vendas do período`} />
            <Metric icon={<CalendarClock size={18} />} tone="turquoise" label="A receber hoje" value={brl(atual.resumo.saldo)} detail={`${int(atual.resumo.clientes_devendo)} clientes devendo, todas as datas`} onClick={() => set({ quem: 'devendo' })} pressed={filtro === 'devendo'} />
            <Metric icon={<AlarmClock size={18} />} tone="red" label="Vencido" value={brl(atual.resumo.vencido)} detail={atual.resumo.vencido ? `${int(atual.resumo.clientes_vencidos)} ${atual.resumo.clientes_vencidos === 1 ? 'cliente' : 'clientes'} com parcela vencida` : 'nada vencido'} onClick={() => set({ quem: 'vencido' })} pressed={filtro === 'vencido'} />
          </div>
          {atual.resumo.sem_parcela > 0 && <p className="hint">{brl(atual.resumo.sem_parcela)} vendidos a prazo no período não têm parcela lançada no ERP: não entram em "já pago" nem em "a receber".</p>}

          <section className="panel">
            <div className="panel-head"><h2>Clientes para cobrar</h2><span className="muted">{int(clientes.length)} {clientes.length === 1 ? 'cliente' : 'clientes'}</span></div>
            {!clientes.length ? <Empty>{busca ? 'Nenhum cliente com esse nome ou código.' : filtro === 'periodo' ? 'Nenhuma venda a prazo no período.' : filtro === 'vencido' ? 'Ninguém com parcela vencida.' : 'Ninguém devendo.'}</Empty> : (
              <div className="table-wrap"><table><caption className="sr-only">Clientes para cobrar</caption>
                <thead><tr><th className="r">Código</th><th>Cliente</th><th className="r">Vendas no período</th><th className="r">Comprado no período</th><th className="r">Já pago</th><th className="r">Deve hoje</th><th className="r">Vencido</th><th>Situação</th></tr></thead>
                <tbody>{clientes.map(x => (
                  <tr key={x.id}>
                    <td className="r">{x.id}</td>
                    <td><ClienteLink id={x.id}>{x.nome}</ClienteLink>{x.equipe && <span className="pill neutral">equipe</span>}{x.aberto_fora > 0 && <small>inclui {brl(x.aberto_fora)} de compras de outras datas</small>}</td>
                    <td className="r">{int(x.compras)}</td><td className="r money">{brl(x.valor)}</td><td className="r money">{brl(x.pago)}</td>
                    <td className="r money"><strong>{brl(x.saldo)}</strong></td><td className={`r money${x.vencido ? ' down' : ''}`}>{brl(x.vencido)}</td>
                    <td><span className={`pill ${x.vencido ? 'bad' : x.saldo ? 'neutral' : 'good'}`}>{x.vencido ? 'Vencido' : x.saldo ? 'Em dia' : 'Pago'}</span><small>{situacao(x).replace(/^(vencido|em dia|pago)( · )?/, '')}</small></td>
                  </tr>
                ))}</tbody>
                <tfoot><tr><th colSpan={2}>Total</th><td className="r">{int(clientes.reduce((a, x) => a + x.compras, 0))}</td><td className="r money">{brl(soma(clientes, x => x.valor))}</td><td className="r money">{brl(soma(clientes, x => x.pago))}</td><td className="r money">{brl(soma(clientes, x => x.saldo))}</td><td className="r money">{brl(soma(clientes, x => x.vencido))}</td><td /></tr></tfoot>
              </table></div>
            )}
          </section>

          <section className="panel">
            <div className="panel-head"><h2>Vendas a prazo por {ng}</h2><span className="muted">{busca ? `só "${busca}"` : 'todos os clientes'}</span></div>
            {!lista.length ? <Empty>Nenhuma venda a prazo no período.</Empty> : (
              <div className="table-wrap"><table><caption className="sr-only">Vendas a prazo por {ng}</caption>
                <thead><tr><th>{g === 'dia' ? 'Dia' : g === 'semana' ? 'Semana' : 'Mês'}</th><th className="r">Clientes</th><th className="r">Vendas</th><th className="r">Vendido a prazo</th><th className="r">Ainda em aberto</th></tr></thead>
                <tbody>{lista.map(x => (
                  <tr key={x.chave}><td>{x.rotulo}</td><td className="r">{int(x.clientes.size)}</td><td className="r">{int(x.compras)}</td><td className="r money">{brl(x.valor / 100)}</td><td className="r money">{brl(x.aberto / 100)}</td></tr>
                ))}</tbody>
                <tfoot><tr><th>Total</th><td /><td className="r">{int(totDias.compras)}</td><td className="r money">{brl(totDias.valor)}</td><td className="r money">{brl(totDias.aberto)}</td></tr></tfoot>
              </table></div>
            )}
          </section>

          {lista.length > 0 && (
            <section className="panel">
              <div className="panel-head"><h2>Cliente por {ng}</h2><span className="muted">quem comprou em cada {ng}</span></div>
              <div className="table-wrap"><table><caption className="sr-only">Cliente por {ng}</caption>
                <thead><tr><th>{g === 'dia' ? 'Dia' : g === 'semana' ? 'Semana' : 'Mês'}</th><th className="r">Código</th><th>Cliente</th><th className="r">Vendas</th><th className="r">Vendido a prazo</th><th className="r">Ainda em aberto</th></tr></thead>
                <tbody>{detalhe.map((x, i) => (
                  <tr key={i}><td>{x.periodo}</td><td className="r">{x.id}</td><td><ClienteLink id={x.id}>{x.nome}</ClienteLink></td><td className="r">{int(x.compras)}</td><td className="r money">{brl(x.valor)}</td><td className="r money">{brl(x.aberto)}</td></tr>
                ))}</tbody>
                <tfoot><tr><th colSpan={3}>Total</th><td className="r">{int(totDias.compras)}</td><td className="r money">{brl(totDias.valor)}</td><td className="r money">{brl(totDias.aberto)}</td></tr></tfoot>
              </table></div>
            </section>
          )}
        </div>
      )}
    </>
  )
}
