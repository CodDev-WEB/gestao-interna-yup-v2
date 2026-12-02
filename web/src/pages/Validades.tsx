import { type Page, useApi } from '../api'
import { brl, data, dec, int } from '../format'
import { FAIXAS, faixa } from '../labels'
import { AlertTriangle, CalendarClock, CalendarX, ChevronLeft, ChevronRight, Clock } from 'lucide-react'
import { ItemLink } from '../ProdutoPainel'
import { type Col, DataTable, Empty, ErrorState, Loading, Metric, PageHead, SearchBox, useParam, useTableState } from '../ui'

type Lote = { idmercadoriavariacao: number; descricao: string | null; lote: string; dtvalidade: string; qtdsaldo: number | string; dias_para_vencer: number; faixa: string; valor_em_risco: number | string | null; venda_media_diaria: number | string | null; dias_para_vender: number | string | null; risco_perda: boolean; idlocalestoque: number; dtentrada: string; qtd_lote?: number | string; estoque_item?: number | string; qtd_ja_saiu?: number | string }
type PorDia = { dia: string; lotes: number; produtos: number; unidades: number; valor: number }
type ResumoPeriodo = { de: string; ate: string; lotes: number; produtos: number; unidades: number; valor: number; produtos_em_risco: number; unidades_em_risco: number; valor_em_risco: number; por_dia: PorDia[] }
type Resumo = { faixa: string; lotes: number; valor: number | string; lotes_em_risco: number; valor_em_risco: number | string | null; unidades?: number | string; unidades_em_risco?: number | string; produtos?: number }

// Período de vencimento na URL, num parâmetro só: dia-AAAA-MM-DD, sem-AAAA-MM-DD (segunda-feira) ou mes-AAAA-MM.
type Tipo = 'dia' | 'sem' | 'mes'
const iso = (d: Date) => d.toISOString().slice(0, 10)
const dt = (s: string) => new Date(`${s}T12:00:00Z`)
const somaDias = (s: string, n: number) => { const d = dt(s); d.setUTCDate(d.getUTCDate() + n); return iso(d) }
const hoje = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10) // Belém (UTC−3)
const segunda = (s: string) => somaDias(s, -((dt(s).getUTCDay() + 6) % 7))
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']
const SEMANA = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb']
function inicio(tipo: Tipo, ref = hoje()) { return tipo === 'dia' ? ref : tipo === 'sem' ? segunda(ref) : ref.slice(0, 7) }
function lerPeriodo(v: string): { tipo: Tipo; ref: string; de: string; ate: string; rotulo: string } | null {
  const m = /^(dia|sem|mes)-(\d{4}-\d{2}(?:-\d{2})?)$/.exec(v)
  if (!m) return null
  const tipo = m[1] as Tipo, ref = m[2]
  if (tipo === 'mes') {
    if (!/^\d{4}-\d{2}$/.test(ref)) return null
    const [y, mm] = ref.split('-').map(Number)
    return { tipo, ref, de: `${ref}-01`, ate: iso(new Date(Date.UTC(y, mm, 0))), rotulo: `${MESES[mm - 1]} de ${y}` }
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ref)) return null
  if (tipo === 'dia') return { tipo, ref, de: ref, ate: ref, rotulo: `${SEMANA[dt(ref).getUTCDay()]}, ${data(ref)}${ref === hoje() ? ' (hoje)' : ''}` }
  const fim = somaDias(ref, 6)
  return { tipo, ref, de: ref, ate: fim, rotulo: `${data(ref)} a ${data(fim)}${hoje() >= ref && hoje() <= fim ? ' (esta semana)' : ''}` }
}
function mover(p: { tipo: Tipo; ref: string }, n: number) {
  if (p.tipo === 'dia') return `dia-${somaDias(p.ref, n)}`
  if (p.tipo === 'sem') return `sem-${somaDias(p.ref, 7 * n)}`
  const [y, m] = p.ref.split('-').map(Number), d = new Date(Date.UTC(y, m - 1 + n, 1))
  return `mes-${iso(d).slice(0, 7)}`
}

export default function Validades() {
  const [vence, setVence] = useParam('vence')
  const per = lerPeriodo(vence)
  const [fx, setFx] = useParam('faixa')
  const [risco, setRisco] = useParam('risco')
  const [busca, setBusca] = useParam('busca')
  const t = useTableState('dias_para_vencer', 'asc')
  const qs = new URLSearchParams({ limit: String(t.pageSize), offset: String((t.page - 1) * t.pageSize), ordem: t.sort, dir: t.dir })
  if (fx) qs.set('faixa', fx); if (risco) qs.set('risco', '1'); if (busca) qs.set('busca', busca)
  if (per) { qs.set('de', per.de); qs.set('ate', per.ate) }
  const { data: p, error, loading, reload } = useApi<Page<Lote> & { resumo?: ResumoPeriodo }>(`dash/lotes?${qs}`)
  const rp = per ? p?.resumo : undefined
  const { data: res } = useApi<Resumo[]>('dash/lotes-resumo')
  const r = (id: string) => res?.find(x => x.faixa === id)

  const cols: Col<Lote>[] = [
    { key: 'descricao', label: 'Produto', wrap: true, sort: true, tipo: 'texto', render: l => <><ItemLink id={l.idmercadoriavariacao}>{l.descricao || `Variação ${l.idmercadoriavariacao}`}</ItemLink><small>Lote {l.lote} · entrada {data(l.dtentrada)}{l.estoque_item !== undefined ? ` · ${dec(l.estoque_item)} un. em estoque no total` : ''}</small></> },
    { key: 'dias_para_vencer', label: 'Validade', sort: true, tipo: 'numero', render: l => { const f = faixa(l.faixa); return <><span className={f.classe}>{data(l.dtvalidade)}</span><small>{l.dias_para_vencer < 0 ? `venceu há ${-l.dias_para_vencer} dias` : `em ${l.dias_para_vencer} dias`}</small></> } },
    { key: 'qtdsaldo', label: 'Unidades disponíveis', right: true, sort: true, render: l => <>{dec(l.qtdsaldo)}{Number(l.qtd_ja_saiu ?? 0) > 0 && <small>lote tinha {dec(l.qtd_lote)}</small>}</> },
    { key: 'valor_em_risco', label: 'Valor (custo)', right: true, sort: true, className: 'money', render: l => brl(l.valor_em_risco) },
    { key: 'vmd', label: 'Venda por dia', right: true, sort: true, ordem: 'venda_media_diaria', tipo: 'numero', sm: false, render: l => dec(l.venda_media_diaria) },
    { key: 'dpv', label: 'Dias para vender', right: true, sort: true, ordem: 'dias_para_vender', tipo: 'numero', render: l => l.dias_para_vender === null ? 'sem venda' : int(l.dias_para_vender) },
    { key: 'risco', label: 'Risco de perda', sort: true, ordem: 'risco_perda', tipo: 'texto', render: l => l.risco_perda ? <span className="pill bad">Não vende a tempo</span> : <span className="pill good">Vende antes</span> },
  ]

  return (
    <>
      <PageHead section="VALIDADES" title="Validades">
        Unidades realmente disponíveis em estoque e a validade de cada uma, vencendo em até 90 dias. Como o ERP não baixa o lote na venda, o estoque atual do item é repartido entre os lotes, considerando que sai primeiro o que vence primeiro; lote cujas unidades já saíram não aparece. Ordem: o que vence primeiro aparece primeiro; os já vencidos ficam juntos no fim da lista (ou no cartão Vencido). O risco considera a venda média dos últimos 90 dias.
      </PageHead>
      <div className="metrics" style={{ marginBottom: 18 }}>
        {FAIXAS.slice(0, 4).map((f, i) => {
          const n = Number(r(f.id)?.unidades ?? 0), nl = r(f.id)?.lotes ?? 0
          const Icon = [CalendarX, AlertTriangle, Clock, CalendarClock][i]
          return (
            <Metric key={f.id} icon={<Icon size={18} />} tone={n > 0 ? f.tom as 'red' | 'gold' : 'blue'} label={f.nome}
              value={!res ? '—' : `${dec(n)} ${n === 1 ? 'unidade' : 'unidades'}`} valueClass={n > 0 ? f.classe : ''}
              detail={!res ? 'carregando…' : `${int(r(f.id)?.produtos ?? 0)} produtos, ${int(nl)} ${nl === 1 ? 'lote' : 'lotes'} · ${brl(r(f.id)?.valor ?? 0)} a custo · ${dec(r(f.id)?.unidades_em_risco ?? 0)} un. em risco`}
              onClick={() => setFx(fx === f.id ? '' : f.id)} pressed={fx === f.id} />
          )
        })}
      </div>
      <div className="vence-periodo">
        <div className="chips" role="group" aria-label="Período de vencimento">
          <button className="chip" aria-pressed={!per} onClick={() => setVence('')}>Próximos 90 dias</button>
          <button className="chip" aria-pressed={per?.tipo === 'dia'} onClick={() => setVence(`dia-${inicio('dia', per?.de)}`)}>Diário</button>
          <button className="chip" aria-pressed={per?.tipo === 'sem'} onClick={() => setVence(`sem-${inicio('sem', per?.de)}`)}>Semanal</button>
          <button className="chip" aria-pressed={per?.tipo === 'mes'} onClick={() => setVence(`mes-${inicio('mes', per?.de)}`)}>Mensal</button>
        </div>
        {per && (
          <div className="vence-nav">
            <button type="button" className="btn secondary icon" onClick={() => setVence(mover(per, -1))} aria-label="Período anterior"><ChevronLeft size={16} aria-hidden /></button>
            <b aria-live="polite">Vence {per.tipo === 'dia' ? 'em' : per.tipo === 'sem' ? 'na semana de' : 'em'} {per.rotulo}</b>
            <button type="button" className="btn secondary icon" onClick={() => setVence(mover(per, 1))} aria-label="Próximo período"><ChevronRight size={16} aria-hidden /></button>
            <button type="button" className="ver-mais" onClick={() => setVence(`${per.tipo}-${inicio(per.tipo)}`)}>{per.tipo === 'dia' ? 'hoje' : per.tipo === 'sem' ? 'esta semana' : 'este mês'}</button>
          </div>
        )}
      </div>
      {per && rp && (
        <div className="vence-resumo">
          <p><b>{dec(rp.unidades)} {rp.unidades === 1 ? 'unidade' : 'unidades'}</b> de {int(rp.produtos)} {rp.produtos === 1 ? 'produto' : 'produtos'} ({int(rp.lotes)} {rp.lotes === 1 ? 'lote' : 'lotes'}) · <b>{brl(rp.valor)}</b> a custo
            {rp.unidades_em_risco > 0 ? <> · <span className="down">{dec(rp.unidades_em_risco)} un. ({brl(rp.valor_em_risco)}) não vendem a tempo</span></> : rp.lotes ? ' · tudo vende antes de vencer' : ''}</p>
          {per.tipo !== 'dia' && rp.por_dia.length > 0 && (
            <div className="vence-dias" role="list" aria-label="Quanto vence em cada dia">
              {rp.por_dia.map(d => (
                <button type="button" role="listitem" key={d.dia} className="vence-dia" onClick={() => setVence(`dia-${d.dia}`)} title={`Ver o que vence em ${data(d.dia)}`}>
                  <span>{SEMANA[dt(d.dia).getUTCDay()]} {data(d.dia).slice(0, 5)}</span><b>{dec(d.unidades)} un.</b><small>{d.produtos} {d.produtos === 1 ? 'produto' : 'produtos'} · {brl(d.valor)}</small>
                </button>))}
            </div>
          )}
        </div>
      )}
      <div className="controls">
        <div className="chips" role="group" aria-label="Filtro de risco">
          <button className="chip" aria-pressed={!risco} onClick={() => setRisco('')}>Todos os lotes</button>
          <button className="chip" aria-pressed={!!risco} onClick={() => setRisco('1')}>Só os que não vendem a tempo</button>
        </div>
        <SearchBox value={busca} onChange={setBusca} placeholder="Buscar produto" />
      </div>
      {error ? <ErrorState message={error} onRetry={reload} /> : !p ? <Loading /> : p.rows.length === 0 ? <Empty>{per ? `Nenhuma unidade disponível vencendo ${per.tipo === 'dia' ? 'neste dia' : per.tipo === 'sem' ? 'nesta semana' : 'neste mês'}${fx || risco || busca ? ' com esses filtros' : ''}.` : 'Nenhuma unidade disponível com esses filtros.'}</Empty> : (
        <DataTable busy={loading} caption="Unidades disponíveis por validade" cols={cols} rows={p.rows} total={p.total} page={t.page} pageSize={t.pageSize} onPage={t.onPage} onPageSize={t.onPageSize} sort={t.sort} dir={t.dir} onSort={t.onSort} rowKey={l => `${l.idlocalestoque}-${l.idmercadoriavariacao}-${l.lote}-${l.dtvalidade}-${l.dtentrada}`} />
      )}
    </>
  )
}
