// Estoque inicial de cada mês (saldo no dia 1º × custo médio do ERP naquele momento), calculado de madrugada pelo Worker.
import { Fragment, useState } from 'react'
import { Boxes } from 'lucide-react'
import { useApi } from './api'
import { brl, dec, int, pct } from './format'
import { ErrorState, Loading, Metric } from './ui'

type Mes = { mes: string; data: string; valor: number; unidades: number; itens: number; negativos: number; unidades_negativas: number; sem_custo: number; estoque_final: number | null; variacao_pct: number | null; setores: { setor: string; valor: number; pct: number | null }[] }
export type RespEI = { calculado_em: string | null; historico_ate: string | null; em_andamento: boolean; lotes_feitos: number; meses: Mes[] }

const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']
const nomeMes = (m: string) => { const [y, mm] = m.split('-').map(Number); return `${MESES[mm - 1]} de ${y}` }
const fmtDH = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Belem', dateStyle: 'short', timeStyle: 'short' })
const PRIMEIRO_CONFIAVEL = '2025-09' // antes disso a linha do tempo do estoque ainda tinha os acertos da implantação do ERP

export function useEstoqueInicial() { return useApi<RespEI>('dash/estoque-inicial') }

/** Cartão do topo do Resumo do mês. */
export function CartaoEstoqueInicial({ mes, r }: { mes: string; r: RespEI | null }) {
  const m = r?.meses.find(x => x.mes === mes)
  return (
    <Metric icon={<Boxes size={18} />} tone="blue" label="Estoque inicial" value={!r ? '…' : m ? brl(m.valor) : '—'}
      detail={!r ? 'carregando…' : !m ? (r.em_andamento ? 'calculando…' : 'sem dados deste mês') : <>em 1º/{mes.slice(5, 7)} · {m.estoque_final !== null ? <>final {brl(m.estoque_final)}</> : 'mês em andamento'}</>}
      onClick={() => document.getElementById('ei-h')?.scrollIntoView({ behavior: 'smooth' })} />
  )
}

export default function EstoqueInicial({ mes, r, error, reload }: { mes: string; r: RespEI | null; error: string | null; reload: () => void }) {
  const [aberto, setAberto] = useState<string | null>(null)
  const [ver, setVer] = useState(false)
  const lista = r ? [...r.meses].reverse() : []
  return (
    <section className="aud-card section custos-mes" aria-labelledby="ei-h">
      <div className="custos-topo">
        <div>
          <h2 id="ei-h">Estoque inicial por mês</h2>
          <p className="hint">Valor do estoque no primeiro instante de cada mês, a custo. O estoque final de um mês é o inicial do seguinte. Clique num mês para ver por setor.</p>
        </div>
        <button type="button" className="ver-mais" onClick={() => setVer(v => !v)} aria-expanded={ver}>{ver ? 'esconder' : 'como é calculado'}</button>
      </div>
      {ver && (
        <div className="custos-formulas">
          <h4>Quantidade no dia 1º</h4>
          <p>Pela linha do tempo do estoque do ERP (cada venda, compra, ajuste e inventário grava o saldo antes e depois). O saldo do item no dia 1º é o “saldo anterior” do primeiro movimento dele a partir do dia 1º; se ele não mexeu mais, o saldo depois do último movimento.</p>
          <h4>Custo</h4>
          <p>Custo médio que o ERP gravou no último documento do item antes do dia 1º (o mesmo custo usado no CMV). Item sem nenhum documento antes usa o custo médio atual.</p>
          <h4>O que fica de fora</h4>
          <p>Saldo negativo não entra no valor (aparece à parte). Só a loja (empresa 1). Recalculado toda madrugada.</p>
        </div>
      )}
      {error ? <ErrorState message={error} onRetry={reload} /> : !r ? <Loading rows={5} /> : !lista.length ? (
        <p className="hint">{r.em_andamento ? `Calculando pela primeira vez (${r.lotes_feitos} de ~33 lotes de itens). Leva cerca de uma hora; os números aparecem aqui ao terminar.` : 'Ainda não calculado.'}</p>
      ) : (
        <>
          <div className="table-wrap" tabIndex={0} role="region" aria-label="Estoque inicial por mês"><table>
            <caption className="sr-only">Estoque inicial por mês</caption>
            <thead><tr><th>Mês</th><th className="r">Estoque inicial</th><th className="r">Variação</th><th className="r">Estoque final</th><th className="r">Unidades</th><th className="r">Itens com saldo</th><th className="r">Itens negativos</th></tr></thead>
            <tbody>{lista.map(m => {
              const ab = aberto === m.mes
              return (
                <Fragment key={m.mes}>
                  <tr className={`dev-linha${m.mes === mes ? ' linha-atual' : ''}`} onClick={() => setAberto(ab ? null : m.mes)}>
                    <td><button type="button" className="ver-mais" aria-expanded={ab} onClick={e => { e.stopPropagation(); setAberto(ab ? null : m.mes) }}>{nomeMes(m.mes)}</button>{m.mes < PRIMEIRO_CONFIAVEL && <small>implantação do ERP: valor aproximado</small>}</td>
                    <td className="r money"><b>{brl(m.valor)}</b></td>
                    <td className={`r ${m.variacao_pct === null ? '' : m.variacao_pct >= 0 ? 'up' : 'down'}`}>{m.variacao_pct === null ? '—' : `${m.variacao_pct > 0 ? '+' : ''}${pct(m.variacao_pct)}`}</td>
                    <td className="r money">{m.estoque_final === null ? <span className="muted">em andamento</span> : brl(m.estoque_final)}</td>
                    <td className="r">{dec(m.unidades)}</td>
                    <td className="r">{int(m.itens)}{m.sem_custo > 0 && <small>{m.sem_custo} sem custo</small>}</td>
                    <td className="r">{m.negativos ? <>{int(m.negativos)}<small>{dec(-m.unidades_negativas)} un.</small></> : '—'}</td>
                  </tr>
                  {ab && (
                    <tr className="dev-itens"><td colSpan={7}>
                      <table><thead><tr><th>Setor</th><th className="r">Estoque inicial</th><th className="r">Participação</th></tr></thead>
                        <tbody>{m.setores.map(s => <tr key={s.setor}><td>{s.setor}</td><td className="r money">{brl(s.valor)}</td><td className="r">{pct(s.pct)}</td></tr>)}</tbody></table>
                    </td></tr>
                  )}
                </Fragment>
              )
            })}</tbody>
          </table></div>
          <p className="hint">Calculado em {r.calculado_em ? fmtDH.format(new Date(r.calculado_em)) : '—'}{r.historico_ate ? `, com a linha do tempo do estoque lida até ${fmtDH.format(new Date(r.historico_ate))}` : ''}.{r.em_andamento ? ' Recalculando agora.' : ''} “Sem categoria” são itens ainda sem setor comercial definido.</p>
        </>
      )}
    </section>
  )
}
