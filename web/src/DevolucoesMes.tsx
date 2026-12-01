// Devoluções do mês, uma a uma: o que voltou, de quem, quem lançou, quem tinha vendido e de qual venda.
import { Fragment, useState } from 'react'
import { useApi } from './api'
import { brl, dec, int, pct } from './format'
import { ClienteLink } from './ClientePainel'
import { ItemLink } from './ProdutoPainel'
import { ErrorState, Loading } from './ui'

type ItemDev = { idmercadoriavariacao: number; descricao: string | null; setor: string; qtd: number; unitario: number | null; desconto: number; total: number; vendedora: string | null }
type Doc = {
  iddocumento: number; datahora: string; numero: string | null; idcliente: number | null; cliente: string | null; lancado_por: string | null; vendedoras: string[]
  total: number; unidades: number; itens: ItemDev[]
  venda_origem: { iddocumento: number; datahora: string | null; numero: string | null; vendido_por: string | null; total: number | null; devolvido_pct: number | null; dias_depois: number | null } | null
}
type Grupo = { nome: string; devolucoes: number; valor: number; unidades: number }
type Resp = { mes: string; devolucoes: number; total: number; unidades: number; itens: number; clientes: number; dias_medios: number | null
  por_usuario: Grupo[]; por_vendedora: Grupo[]; por_produto: Grupo[]; por_setor: Grupo[]; documentos: Doc[] }

const fmtDH = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Belem', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const dataHora = (iso: string | null) => (iso ? fmtDH.format(new Date(iso)).replace(',', '') : '—')
const diasTxt = (d: number | null) => (d === null ? '' : d <= 0 ? 'no mesmo dia' : d === 1 ? '1 dia depois' : `${d} dias depois`)

function Lista({ titulo, itens, total }: { titulo: string; itens: Grupo[]; total: number }) {
  return (
    <div className="dev-grupo">
      <h3>{titulo}</h3>
      <ol>{itens.map(g => (
        <li key={g.nome}><span>{g.nome}</span><b>{brl(g.valor)}</b>
          <small>{int(g.devolucoes)} {g.devolucoes === 1 ? 'devolução' : 'devoluções'} · {dec(g.unidades)} un. · {total ? pct(g.valor / total * 100) : '—'}</small></li>))}
      </ol>
    </div>
  )
}

export default function DevolucoesMes({ mes }: { mes: string }) {
  const { data: r, error, loading, reload } = useApi<Resp>(`dash/devolucoes-mes?mes=${mes}`)
  const [aberto, setAberto] = useState<number | null>(null)
  return (
    <section id="devolucoes" className="aud-card section dev-mes" aria-labelledby="dev-h">
      <h2 id="dev-h">Devoluções do mês</h2>
      <p className="hint">Cada devolução lançada no ERP: o que voltou, de qual cliente, quem lançou, quem tinha vendido e de qual venda veio. Clique numa linha para ver os itens.</p>
      {error ? <ErrorState message={error} onRetry={reload} /> : !r ? <Loading rows={4} /> : r.devolucoes === 0 ? <p className="hint">Nenhuma devolução neste mês.</p> : (
        <div aria-busy={loading || undefined}>
          <div className="custos-kpis">
            <div><span>Devolvido</span><b>{brl(r.total)}</b><small>{int(r.devolucoes)} devoluções · {int(r.clientes)} clientes</small></div>
            <div><span>Unidades</span><b>{dec(r.unidades)}</b><small>{int(r.itens)} itens</small></div>
            <div><span>Tempo até devolver</span><b>{r.dias_medios === null ? '—' : `${dec(r.dias_medios)} dias`}</b><small>em média, da venda à devolução</small></div>
          </div>
          <div className="dev-grupos">
            <Lista titulo="Por vendedora (quem vendeu o item)" itens={r.por_vendedora} total={r.total} />
            <Lista titulo="Por quem lançou a devolução" itens={r.por_usuario} total={r.total} />
            <Lista titulo="Por setor" itens={r.por_setor} total={r.total} />
            <Lista titulo="Produtos mais devolvidos" itens={r.por_produto.slice(0, 8)} total={r.total} />
          </div>
          {r.por_usuario.some(u => u.nome.startsWith('Usuário nº')) && (
            <p className="hint">“Usuário nº …” é um login do ERP sem funcionário vinculado. Para aparecer o nome, ligue esse usuário ao cadastro do funcionário no ERP.</p>
          )}
          <div className="table-wrap" tabIndex={0} role="region" aria-label="Devoluções do mês"><table>
            <caption className="sr-only">Devoluções do mês</caption>
            <thead><tr><th>Data</th><th>Cliente</th><th>O que voltou</th><th className="r">Valor</th><th>Venda de origem</th><th>Vendedora</th><th>Lançado por</th></tr></thead>
            <tbody>{r.documentos.map(d => {
              const ab = aberto === d.iddocumento, o = d.venda_origem
              return (
                <Fragment key={d.iddocumento}>
                  <tr className="dev-linha" onClick={() => setAberto(ab ? null : d.iddocumento)}>
                    <td><button type="button" className="ver-mais" aria-expanded={ab} onClick={e => { e.stopPropagation(); setAberto(ab ? null : d.iddocumento) }}>{dataHora(d.datahora)}</button><small>doc. {d.iddocumento}</small></td>
                    <td className="wrap">{d.idcliente ? <ClienteLink id={d.idcliente}>{d.cliente}</ClienteLink> : 'Sem cliente'}</td>
                    <td className="wrap">{d.itens.length === 1 ? <>{d.itens[0].idmercadoriavariacao} · {d.itens[0].descricao}</> : <>{d.itens.length} itens</>}<small>{dec(d.unidades)} un.</small></td>
                    <td className="r money">{brl(d.total)}</td>
                    <td className="wrap">{o ? <>{dataHora(o.datahora)}<small>{diasTxt(o.dias_depois)}{o.total !== null ? ` · venda de ${brl(o.total)}${o.devolvido_pct !== null ? ` (${pct(o.devolvido_pct)} voltou)` : ''}` : ''}</small></> : <span className="muted">não informada</span>}</td>
                    <td className="wrap">{d.vendedoras.join(', ') || '—'}</td>
                    <td className="wrap">{d.lancado_por ?? '—'}{o?.vendido_por && <small>venda lançada por {o.vendido_por}</small>}</td>
                  </tr>
                  {ab && (
                    <tr className="dev-itens"><td colSpan={7}>
                      <table><thead><tr><th>Código</th><th>Produto</th><th>Setor</th><th className="r">Qtd</th><th className="r">Unitário</th><th className="r">Desconto</th><th className="r">Total</th><th>Vendedora</th></tr></thead>
                        <tbody>{d.itens.map((i, k) => (
                          <tr key={k}><td>{i.idmercadoriavariacao}</td><td className="wrap"><ItemLink id={i.idmercadoriavariacao}>{i.descricao ?? `Item ${i.idmercadoriavariacao}`}</ItemLink></td><td>{i.setor}</td>
                            <td className="r">{dec(i.qtd)}</td><td className="r money">{brl(i.unitario)}</td><td className="r money">{i.desconto ? brl(i.desconto) : '—'}</td><td className="r money">{brl(i.total)}</td><td>{i.vendedora ?? '—'}</td></tr>))}
                        </tbody></table>
                      {o && <p className="hint">Venda de origem: documento {o.iddocumento}{o.numero && o.numero !== '0' ? `, nº ${o.numero}` : ''}, em {dataHora(o.datahora)}{o.vendido_por ? `, lançada por ${o.vendido_por}` : ''}.</p>}
                    </td></tr>
                  )}
                </Fragment>
              )
            })}</tbody>
            <tfoot><tr><td colSpan={3}>Total do mês</td><td className="r money">{brl(r.total)}</td><td colSpan={3} /></tr></tfoot>
          </table></div>
        </div>
      )}
    </section>
  )
}
