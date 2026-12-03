// Compras a prazo da equipe (Vendedoras → Compras a prazo): o que cada pessoa da equipe comprou na forma
// "VENDA A PRAZO", quanto já pagou, o saldo devedor de hoje (inclui compras antigas em aberto) e os vencimentos.
// Os dados vêm direto do ERP (a baixa das parcelas muda todo dia), com 5 minutos de cache.

import { useSearchParams } from 'react-router-dom'
import { AlarmClock, CalendarClock, HandCoins, Wallet } from 'lucide-react'
import { useApi } from './api'
import { brl, data as fmtData, dec, int } from './format'
import { Empty, ErrorState, Loading, Metric, Tabs } from './ui'

type Situacao = 'paga' | 'em_aberto' | 'vencida' | 'parcial'
type Compra = {
  iddocumento: number; numero: number | null; data: string; id: number; nome: string; cadastro_cliente: number | null; valor_prazo: number; pago: number; aberto: number; vencido: number
  situacao: Situacao; proximo_vencimento: string | null; no_periodo: boolean; vendido_por: string | null
  itens: { descricao: string; qtd: number; valor: number }[]
  parcelas: { parcela: number; valor: number; vencimento: string | null; situacao: 'paga' | 'em_aberto' | 'vencida'; pago: number; pago_em: string | null; aberto: number }[]
}
type Pessoa = { id: number; nome: string; ativo: boolean; cadastros: number[]; compras: number; valor: number; pago_periodo: number; aberto_periodo: number; aberto_total: number; vencido: number; proximo_vencimento: string | null; ultima_compra: string | null; antigas_em_aberto: number }
type Resp = {
  de: string; ate: string; hoje: string
  resumo: { compras: number; pessoas: number; valor: number; pago: number; aberto_periodo: number; aberto_total: number; vencido: number; antigas_em_aberto: number }
  pessoas: Pessoa[]; vencimentos: { vencimento: string; parcelas: number; valor: number; pessoas: number }[]; compras: Compra[]
}

const SIT: Record<Situacao, { nome: string; cls: string }> = {
  paga: { nome: 'Paga', cls: 'good' }, em_aberto: { nome: 'Em aberto', cls: 'neutral' }, parcial: { nome: 'Paga em parte', cls: 'warn' }, vencida: { nome: 'Vencida', cls: 'bad' },
}
const soma = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((a, x) => a + Math.round(f(x) * 100), 0) / 100

export default function ComprasPrazo({ de, ate }: { de: string; ate: string }) {
  const [sp, setSp] = useSearchParams()
  const set = (k: Record<string, string | null>) => setSp(prev => { const n = new URLSearchParams(prev); for (const [a, b] of Object.entries(k)) b === null ? n.delete(a) : n.set(a, b); return n }, { replace: true })
  const filtro = sp.get('situacao') ?? 'todas'
  const pessoa = sp.get('pessoa') ?? ''
  const { data: r, error, loading, reload } = useApi<Resp>(`dash/compras-prazo?de=${de}&ate=${ate}`)
  if (error) return <ErrorState message={error} onRetry={reload} />
  if (!r) return <Loading rows={8} />

  const visiveis = r.compras.filter(c => (!pessoa || String(c.id) === pessoa)
    && (filtro === 'todas' ? c.no_periodo : filtro === 'aberto' ? c.aberto > 0 : filtro === 'vencidas' ? c.vencido > 0 : c.no_periodo && c.situacao === 'paga'))
  const nomeFiltro = r.pessoas.find(p => String(p.id) === pessoa)?.nome

  return (
    <div aria-busy={loading || undefined}>
      <div className="metrics">
        <Metric icon={<HandCoins size={18} />} tone="purple" label="Comprado a prazo" value={brl(r.resumo.valor)} detail={`${int(r.resumo.compras)} compras de ${int(r.resumo.pessoas)} ${r.resumo.pessoas === 1 ? 'pessoa' : 'pessoas'} no período`} />
        <Metric icon={<Wallet size={18} />} tone="green" label="Já pago (do período)" value={brl(r.resumo.pago)} detail={`falta ${brl(r.resumo.aberto_periodo)} das compras do período`} />
        <Metric icon={<CalendarClock size={18} />} tone="gold" label="Saldo devedor hoje" value={brl(r.resumo.aberto_total)} detail={r.resumo.antigas_em_aberto ? `inclui ${brl(r.resumo.antigas_em_aberto)} de compras fora do período` : 'todas as parcelas em aberto da equipe'} />
        <Metric icon={<AlarmClock size={18} />} tone="red" label="Vencido" value={brl(r.resumo.vencido)} detail={r.resumo.vencido ? 'parcelas com vencimento antes de hoje' : 'nada vencido'} />
      </div>

      <section className="panel section">
        <div className="panel-head"><div><h2>Por pessoa da equipe</h2><p>Compras do período e o saldo devedor de hoje (soma também compras de outras datas ainda em aberto). Clique no nome para ver só as compras dela.</p></div></div>
        {!r.pessoas.length ? <Empty>Ninguém da equipe comprou a prazo no período nem tem parcela em aberto.</Empty> : (
          <div className="table-wrap cards-sm"><table>
            <caption className="sr-only">Compras a prazo por pessoa da equipe</caption>
            <thead><tr>
              <th>Pessoa</th><th className="r">Compras</th><th className="r">Comprado no período</th><th className="r">Pago</th><th className="r">Em aberto do período</th>
              <th className="r">Em aberto fora do período</th><th className="r">Saldo devedor hoje</th><th className="r">Vencido</th><th>Próximo vencimento</th><th>Última compra</th>
            </tr></thead>
            <tbody>{r.pessoas.map(p => (
              <tr key={p.id} aria-selected={String(p.id) === pessoa || undefined}>
                <td><button type="button" className="item-link" onClick={() => set({ pessoa: String(p.id) === pessoa ? null : String(p.id) })}>{p.nome}</button>
                  <small>código {p.id}{p.ativo ? '' : ' · inativa no cadastro'}{p.cadastros.length ? ` · compra também pelo cadastro de cliente ${p.cadastros.join(', ')}` : ''}</small></td>
                <td className="r" data-label="Compras">{int(p.compras)}</td>
                <td className="r money" data-label="Comprado">{brl(p.valor)}</td>
                <td className="r money" data-label="Pago">{brl(p.pago_periodo)}</td>
                <td className="r money" data-label="Em aberto do período">{brl(p.aberto_periodo)}</td>
                <td className="r money" data-label="Em aberto fora do período">{p.antigas_em_aberto ? brl(p.antigas_em_aberto) : '—'}</td>
                <td className="r money" data-label="Saldo devedor"><b>{brl(p.aberto_total)}</b></td>
                <td className="r money" data-label="Vencido">{p.vencido ? <span className="status-bad">{brl(p.vencido)}</span> : '—'}</td>
                <td data-label="Próximo vencimento">{fmtData(p.proximo_vencimento)}</td>
                <td data-label="Última compra">{fmtData(p.ultima_compra)}</td>
              </tr>
            ))}</tbody>
            <tfoot><tr>
              <th>Total ({int(r.pessoas.length)} pessoas)</th><td className="r">{int(soma(r.pessoas, p => p.compras))}</td>
              <td className="r money">{brl(soma(r.pessoas, p => p.valor))}</td><td className="r money">{brl(soma(r.pessoas, p => p.pago_periodo))}</td>
              <td className="r money">{brl(soma(r.pessoas, p => p.aberto_periodo))}</td><td className="r money">{brl(soma(r.pessoas, p => p.antigas_em_aberto))}</td>
              <td className="r money"><b>{brl(soma(r.pessoas, p => p.aberto_total))}</b></td><td className="r money">{brl(soma(r.pessoas, p => p.vencido))}</td><td /><td />
            </tr></tfoot>
          </table></div>
        )}
      </section>

      {r.vencimentos.length > 0 && (
        <section className="panel section">
          <div className="panel-head"><div><h2>Vencimentos em aberto</h2><p>Quanto da equipe vence em cada data (para o acerto ou desconto em folha).</p></div></div>
          <div className="table-wrap"><table>
            <caption className="sr-only">Parcelas em aberto por vencimento</caption>
            <thead><tr><th>Vencimento</th><th className="r">Parcelas</th><th className="r">Pessoas</th><th className="r">Valor</th></tr></thead>
            <tbody>{r.vencimentos.map(v => (
              <tr key={v.vencimento}><td>{fmtData(v.vencimento)}{v.vencimento < r.hoje && <small className="status-bad">vencido</small>}</td><td className="r">{int(v.parcelas)}</td><td className="r">{int(v.pessoas)}</td><td className="r money">{brl(v.valor)}</td></tr>
            ))}</tbody>
            <tfoot><tr><th>Total</th><td className="r">{int(soma(r.vencimentos, v => v.parcelas))}</td><td /><td className="r money">{brl(soma(r.vencimentos, v => v.valor))}</td></tr></tfoot>
          </table></div>
        </section>
      )}

      <section className="panel section">
        <div className="panel-head">
          <div><h2>Compras{nomeFiltro ? ` de ${nomeFiltro}` : ''}</h2><p>Cada compra a prazo com os itens, quem atendeu e a situação das parcelas.</p></div>
          <Tabs label="Mostrar" value={filtro} onChange={v => set({ situacao: v === 'todas' ? null : v })} options={[{ id: 'todas', label: 'Do período' }, { id: 'aberto', label: 'Em aberto (qualquer data)' }, { id: 'vencidas', label: 'Vencidas' }, { id: 'pagas', label: 'Pagas' }]} />
        </div>
        {pessoa && <p className="hint">Mostrando só {nomeFiltro}. <button type="button" className="item-link" onClick={() => set({ pessoa: null })}>Ver todas as pessoas</button></p>}
        {!visiveis.length ? <Empty>Nenhuma compra com esses filtros.</Empty> : (
          <div className="table-wrap cards-sm"><table>
            <caption className="sr-only">Compras a prazo da equipe</caption>
            <thead><tr><th>Data</th><th>Quem comprou</th><th>Itens</th><th>Atendida por</th><th className="r">Valor a prazo</th><th className="r">Pago</th><th className="r">Em aberto</th><th>Vencimento</th><th>Situação</th></tr></thead>
            <tbody>{visiveis.map(c => (
              <tr key={c.iddocumento}>
                <td data-label="Data">{fmtData(c.data)}<small>{c.numero ? `venda nº ${c.numero}` : `documento ${c.iddocumento}`}</small></td>
                <td data-label="Quem comprou">{c.nome}{c.cadastro_cliente && <small>pelo cadastro de cliente {c.cadastro_cliente}</small>}</td>
                <td className="wrap" data-label="Itens">{c.itens.length ? `${dec(c.itens[0].qtd)}× ${c.itens[0].descricao}` : '—'}
                  {c.itens.length > 1 && <small>{c.itens.slice(1).map(i => `${dec(i.qtd)}× ${i.descricao}`).join(' · ')}</small>}</td>
                <td data-label="Atendida por">{c.vendido_por ?? '—'}</td>
                <td className="r money" data-label="Valor a prazo">{brl(c.valor_prazo)}</td>
                <td className="r money" data-label="Pago">{brl(c.pago)}{c.parcelas.some(p => p.pago_em) && <small>{[...new Set(c.parcelas.map(p => p.pago_em).filter(Boolean))].map(d => fmtData(d)).join(', ')}</small>}</td>
                <td className="r money" data-label="Em aberto">{c.aberto ? <b>{brl(c.aberto)}</b> : '—'}</td>
                <td data-label="Vencimento">{c.parcelas.length === 1 ? fmtData(c.parcelas[0].vencimento) : c.parcelas.length ? `${c.parcelas.length} parcelas` : '—'}
                  {c.parcelas.length > 1 && <small>{c.parcelas.map(p => `${p.parcela}ª ${fmtData(p.vencimento)} ${brl(p.valor)}${p.situacao === 'paga' ? ' (paga)' : ''}`).join(' · ')}</small>}</td>
                <td data-label="Situação"><span className={`pill ${SIT[c.situacao].cls}`}>{SIT[c.situacao].nome}</span></td>
              </tr>
            ))}</tbody>
            <tfoot><tr>
              <th>Total ({int(visiveis.length)} compras)</th><td /><td /><td />
              <td className="r money">{brl(soma(visiveis, c => c.valor_prazo))}</td><td className="r money">{brl(soma(visiveis, c => c.pago))}</td>
              <td className="r money"><b>{brl(soma(visiveis, c => c.aberto))}</b></td><td /><td />
            </tr></tfoot>
          </table></div>
        )}
        <p className="hint">Compras a prazo = vendas em que o cliente é alguém da equipe (pelo cadastro de funcionária ou por um cadastro de cliente com o mesmo primeiro e último nome) e a forma de pagamento é "VENDA A PRAZO" no ERP. Valor a prazo é só a parte paga nessa forma (se parte foi no PIX ou cartão, fica de fora). Pago e em aberto seguem a baixa das parcelas no ERP, atualizada a cada 5 minutos.</p>
      </section>
    </div>
  )
}
