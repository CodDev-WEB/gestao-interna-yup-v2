// Log de movimentações de todos os itens: filtros por período, tipo, quem lançou e produto.
import { useApi, type Page } from '../api'
import { CircleAlert, Hand, PackageMinus, PackagePlus, Repeat } from 'lucide-react'
import { celulas, TIPOS_LOG, type Mov, type RespLog, type ResumoManual } from '../LogMovimentos'
import { brl, dec, int } from '../format'
import { type Col, DataTable, Empty, ErrorState, Loading, Metric, PageHead, SearchBox, useParam, useTableState } from '../ui'

const hoje = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Belem' }).format(new Date())
const menos = (iso: string, d: number) => { const [y, m, dd] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd - d)).toISOString().slice(0, 10) }

export default function LogMovimentacoes() {
  const [de, setDe] = useParam('de', menos(hoje(), 6))
  const [ate, setAte] = useParam('ate', hoje())
  const [tipo, setTipo] = useParam('tipo')
  const [usuario, setUsuario] = useParam('usuario')
  const [busca, setBusca] = useParam('busca')
  const t = useTableState('datahora', 'desc')
  const qs = new URLSearchParams({ limit: String(t.pageSize), offset: String((t.page - 1) * t.pageSize), de, ate })
  if (tipo) qs.set('tipo', tipo); if (usuario) qs.set('usuario', usuario); if (busca) qs.set('busca', busca)
  const { data: r, error, loading, reload } = useApi<RespLog>(`dash/log?${qs}`)
  const { data: usuarios } = useApi<{ id: number; nome: string; movimentos: number }[]>('dash/log-usuarios')
  const page: Page<Mov> | null = r ? { rows: r.linhas, total: r.total } : null

  const cols: Col<Mov>[] = [
    { key: 'produto', label: 'Produto', wrap: true, render: m => celulas(m, true).produto },
    { key: 'quando', label: 'Quando', render: m => celulas(m, true).quando },
    { key: 'operacao', label: 'Operação', className: 'col-op', render: m => celulas(m, true).operacao },
    { key: 'mov', label: 'Movimento', right: true, render: m => celulas(m, true).movimento },
    { key: 'valor', label: 'Valor', right: true, className: 'money', render: m => celulas(m, true).valor },
    { key: 'quem', label: 'Quem lançou', render: m => celulas(m, true).quem },
  ]

  return (
    <>
      <PageHead section="Estoque" title="Log de movimentações">
        Tudo o que mudou nos itens: vendas, entradas, saídas, ajustes de estoque e de lote, devoluções e mudanças de preço, com quem lançou no ERP, data e hora, o documento e o saldo antes e depois. Lançamentos feitos à mão mostram o valor a custo e se foram compensados (troca de lote, correção) ou não, para achar perda ou desvio. O mais recente aparece primeiro.
      </PageHead>
      <div className="toolbar">
        <label className="field-inline">De <input className="input" type="date" value={de} max={ate} onChange={e => e.target.value && setDe(e.target.value)} /></label>
        <label className="field-inline">Até <input className="input" type="date" value={ate} min={de} onChange={e => e.target.value && setAte(e.target.value)} /></label>
        <label className="field-inline">Tipo
          <select className="select" value={tipo} onChange={e => setTipo(e.target.value)}>
            <option value="">Todos</option>
            <option value="entradas">Só o que aumentou o estoque</option>
            <option value="saidas">Só o que diminuiu o estoque</option>
            <option value="manuais">Lançamentos manuais (feitos à mão)</option>
            <option value="suspeitos">Ajustes com falta ou sobra (possível perda ou desvio)</option>
            {TIPOS_LOG.map(x => <option key={x.id} value={x.id}>{x.nome}</option>)}
          </select>
        </label>
        <label className="field-inline">Quem lançou
          <select className="select" value={usuario} onChange={e => setUsuario(e.target.value)}>
            <option value="">Todos</option>
            {(usuarios ?? []).map(u => <option key={u.id} value={u.id}>{u.nome}</option>)}
          </select>
        </label>
        <SearchBox value={busca} onChange={setBusca} placeholder="Produto: nome ou código" />
      </div>
      {r?.manuais && r.manuais.manuais > 0 && <ResumoManuais r={r.manuais} tipo={tipo} usuario={usuario} filtrar={(t, u) => { if (u !== undefined) setUsuario(u); else setTipo(t) }} />}
      {error ? <ErrorState message={error} onRetry={reload} /> : !page ? <Loading /> : page.rows.length === 0 ? <Empty>Nenhuma movimentação com esses filtros.</Empty> : (
        <DataTable busy={loading} caption="Log de movimentações" cols={cols} rows={page.rows} total={page.total} page={t.page} pageSize={t.pageSize} onPage={t.onPage} onPageSize={t.onPageSize} rowKey={m => m.id} />
      )}
    </>
  )
}

/** Lançamentos manuais do período: o que foi compensado e o que saiu ou entrou sem explicação, por quem lançou. */
function ResumoManuais({ r, tipo, usuario, filtrar }: { r: ResumoManual; tipo: string; usuario: string; filtrar: (tipo: string, usuario?: string) => void }) {
  return (
    <section className="log-manuais" aria-label="Lançamentos manuais do período">
      <div className="metrics">
        <Metric icon={<Hand size={18} />} tone="turquoise" label="Lançamentos manuais" value={int(r.manuais)} detail="ajustes, lançamentos manuais, implantação e lote" onClick={() => filtrar(tipo === 'manuais' ? '' : 'manuais')} pressed={tipo === 'manuais'} />
        <Metric icon={<Repeat size={18} />} tone="green" label="Ajustes compensados" value={int(r.compensados)} detail="ajustes que se anulam (troca de lote, correção, passagem para o B.O)" />
        <Metric icon={<PackageMinus size={18} />} tone="red" label="Ajustes com falta" value={int(r.saidas_sem_par)} detail={`faltam ${dec(r.saidas_sem_par_qtd)} un. · ${brl(r.saidas_sem_par_valor)} a custo`} onClick={() => filtrar(tipo === 'suspeitos' ? '' : 'suspeitos')} pressed={tipo === 'suspeitos'} />
        <Metric icon={<PackagePlus size={18} />} tone="gold" label="Ajustes com sobra (sem nota)" value={int(r.entradas_sem_par)} detail={`sobram ${dec(r.entradas_sem_par_qtd)} un. · ${brl(r.entradas_sem_par_valor)} a custo`} />
        {r.sem_documento > 0 && <Metric icon={<CircleAlert size={18} />} tone="red" label="Saldo mudou sem documento" value={int(r.sem_documento)} />}
      </div>
      {r.por_usuario.length > 0 && (
        <div className="table-wrap cards-sm"><table>
          <caption className="sr-only">Lançamentos manuais por quem lançou</caption>
          <thead><tr><th>Quem lançou</th><th className="r">Manuais</th><th className="r">Ajustes compensados</th><th className="r">Ajustes com falta</th><th className="r">Valor a custo</th><th className="r">Ajustes com sobra</th><th className="r">Valor a custo</th><th></th></tr></thead>
          <tbody>{r.por_usuario.map(u => (
            <tr key={u.usuario + (u.idusuario ?? '')} className={u.saidas > 0 ? 'log-risco' : undefined}>
              <td data-label="Quem lançou"><span className="title">{u.usuario}</span></td>
              <td className="r num" data-label="Manuais">{int(u.lancamentos)}</td>
              <td className="r num" data-label="Ajustes compensados">{int(u.compensados)}</td>
              <td className="r num" data-label="Ajustes com falta">{u.saidas ? <b className="down">{int(u.saidas)} (faltam {dec(u.saidas_qtd)} un.)</b> : '—'}</td>
              <td className="r money" data-label="Valor a custo">{u.saidas ? brl(u.saidas_valor) : '—'}</td>
              <td className="r num" data-label="Ajustes com sobra">{u.entradas ? `${int(u.entradas)} (sobram ${dec(u.entradas_qtd)} un.)` : '—'}</td>
              <td className="r money" data-label="Valor a custo">{u.entradas ? brl(u.entradas_valor) : '—'}</td>
              <td data-label="">{u.idusuario !== null && <button type="button" className="btn small" onClick={() => filtrar(tipo, usuario === String(u.idusuario) ? '' : String(u.idusuario))}>{usuario === String(u.idusuario) ? 'Ver todos' : 'Ver lançamentos'}</button>}</td>
            </tr>))}
          </tbody>
        </table></div>
      )}
    </section>
  )
}
