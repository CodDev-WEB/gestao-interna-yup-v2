// Simples Nacional: notas fiscais de venda emitidas (NFC-e e NF-e) por mês e no ano, a receita bruta dos últimos
// 12 meses (RBT12), a faixa e a alíquota efetiva estimada do Anexo I (comércio), e quanto falta para os limites.

import { useSearchParams } from 'react-router-dom'
import { AlertTriangle, CalendarRange, FileCheck2, Gauge, Landmark } from 'lucide-react'
import { useApi } from '../api'
import { brl, int, pct } from '../format'
import { ErrorState, Loading, Metric, PageHead, Tabs } from '../ui'

type Mes = {
  mes: string; futuro: boolean; em_andamento: boolean
  nfce: number; nfce_valor: number; nfe: number; nfe_valor: number; notas_qtd: number; notas_valor: number
  canceladas: number; canceladas_valor: number; outras_situacoes: number; outras_situacoes_valor: number
  nao_receita: number; nao_receita_valor: number; vendas_sistema: number; sem_nota: number; rbt12_vendas: number; pct_com_nota: number | null
  rbt12: number; rbt12_completa: boolean; faixa: number | null; aliquota_efetiva: number | null; das_estimado: number | null
}
type Resp = {
  ano: number; anos: number[]; hoje: string; dados_desde: string | null; teto: number; sublimite: number
  anexo: { faixa: number; ate: number; aliquota: number; deduzir: number }[]
  resumo: {
    notas_valor: number; notas_qtd: number; nfce: number; nfce_valor: number; nfe: number; nfe_valor: number
    canceladas: number; canceladas_valor: number; vendas_sistema: number; sem_nota: number; das_estimado: number; ano_anterior_notas: number
    referencia: { mes: string; rbt12: number; completa: boolean; faixa: number | null; aliquota_efetiva: number | null } | null
    referencia_vendas: { rbt12: number; faixa: number | null; aliquota_efetiva: number | null } | null
  }
  meses: Mes[]
  nao_receita: { natureza: string; notas: number; valor: number }[]
}

const NOME_MES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']
const nomeMes = (m: string) => `${NOME_MES[Number(m.slice(5, 7)) - 1]}/${m.slice(0, 4)}`
const curtoMes = (m: string) => `${NOME_MES[Number(m.slice(5, 7)) - 1].slice(0, 3)}/${m.slice(2, 4)}`
const pct4 = (v: number | null) => v === null ? '—' : `${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`

export default function Simples() {
  const [sp, setSp] = useSearchParams()
  const anoQ = sp.get('ano')
  const { data: r, error, loading, reload } = useApi<Resp>(`dash/simples${anoQ ? `?ano=${anoQ}` : ''}`)
  const setAno = (v: string) => { const n = new URLSearchParams(sp); n.set('ano', v); setSp(n, { replace: true }) }

  return (
    <>
      <PageHead section="Análises" title="Simples Nacional">
        Notas fiscais de venda emitidas pela loja (NFC-e e NF-e autorizadas) em cada mês e no ano, com a receita bruta dos 12 meses anteriores (RBT12),
        a faixa e a alíquota efetiva do Anexo I (comércio). O imposto mostrado é uma estimativa sobre o valor das notas: não separa produtos com ICMS-ST
        nem monofásicos, que reduzem o valor a pagar no PGDAS-D.
      </PageHead>
      {error ? <ErrorState message={error} onRetry={reload} /> : !r ? <Loading rows={8} /> : <Painel r={r} loading={loading} setAno={setAno} />}
    </>
  )
}

function Painel({ r, loading, setAno }: { r: Resp; loading: boolean; setAno: (v: string) => void }) {
  const { resumo: s } = r
  const ref = s.referencia
  const visiveis = r.meses.filter(m => !m.futuro && (!r.dados_desde || m.mes >= r.dados_desde))
  const restanteTeto = r.teto - (ref?.rbt12 ?? 0), restanteSub = r.sublimite - (ref?.rbt12 ?? 0)
  const fechado = r.ano < Number(r.hoje.slice(0, 4))
  const anteriorParcial = !!r.dados_desde && r.dados_desde > `${r.ano - 1}-01`
  return (
    <div aria-busy={loading || undefined}>
      <div className="toolbar">
        <Tabs label="Ano" value={String(r.ano)} onChange={setAno} options={r.anos.map(a => ({ id: String(a), label: String(a) }))} />
      </div>
      {r.dados_desde && <p className="hint">O sistema tem notas desde {nomeMes(r.dados_desde)}. A RBT12 de um mês cuja janela começa antes disso fica incompleta e aparece marcada.</p>}

      <div className="metrics">
        <Metric icon={<FileCheck2 size={18} />} label={fechado ? `Notas emitidas em ${r.ano}` : `Notas emitidas em ${r.ano} até hoje`} value={brl(s.notas_valor)}
          detail={`${int(s.notas_qtd)} notas: ${int(s.nfce)} NFC-e (${brl(s.nfce_valor)}) e ${int(s.nfe)} NF-e (${brl(s.nfe_valor)})`} />
        <Metric icon={<CalendarRange size={18} />} tone="blue" label={ref ? `RBT12 de ${nomeMes(ref.mes)}` : 'RBT12'} value={brl(ref?.rbt12)}
          detail={ref ? `Notas dos 12 meses anteriores${ref.completa ? '' : ' (incompleta: faltam meses sem dados no sistema)'}` : undefined} />
        <Metric icon={<Gauge size={18} />} tone="gold" label="Faixa e alíquota efetiva" value={ref?.faixa ? `${ref.faixa}ª faixa · ${pct4(ref.aliquota_efetiva)}` : 'Acima do teto'}
          detail={`Estimativa do DAS sobre as notas de ${r.ano}: ${brl(s.das_estimado)}`} />
        <Metric icon={<Landmark size={18} />} tone={restanteSub < 0 ? 'red' : 'green'} label="Quanto falta para os limites" value={restanteSub >= 0 ? brl(restanteSub) : 'Sublimite ultrapassado'}
          detail={`Até o sublimite de ICMS (${brl(r.sublimite)}). Até o teto do Simples (${brl(r.teto)}): ${restanteTeto >= 0 ? brl(restanteTeto) : 'ultrapassado'}`} />
      </div>

      <section className="aud-card simples-card simples-semnota-card">
        <h3>Valor não faturado em {r.ano}{fechado ? '' : ' até hoje'}</h3>
        <p className="hint">Vendas registradas no sistema que não saíram em nota fiscal: vendas do sistema (já sem as devoluções) menos as notas de venda autorizadas.</p>
        <div className="simples-comparo">
          <div><span>Vendas no sistema</span><strong>{brl(s.vendas_sistema)}</strong></div>
          <div><span>Notas emitidas</span><strong>{brl(s.notas_valor)}</strong><small>{s.vendas_sistema > 0 ? `${pct(s.notas_valor / s.vendas_sistema * 100)} das vendas` : ''}</small></div>
          <div className="destaque"><span>Não faturado</span><strong>{brl(s.sem_nota)}</strong><small>{s.vendas_sistema > 0 ? `${pct(s.sem_nota / s.vendas_sistema * 100)} das vendas` : ''}</small></div>
        </div>
        {ref && r.resumo.referencia_vendas && (
          <p className="simples-se">Se todas as vendas tivessem nota, a RBT12 de {nomeMes(ref.mes)} seria <strong>{brl(r.resumo.referencia_vendas.rbt12)}</strong>
            {r.resumo.referencia_vendas.faixa ? <> ({r.resumo.referencia_vendas.faixa}ª faixa, alíquota efetiva de <strong>{pct4(r.resumo.referencia_vendas.aliquota_efetiva)}</strong>)</> : <>, <strong>acima do teto do Simples</strong></>}
            {' '}em vez de {brl(ref.rbt12)} ({ref.faixa ? `${ref.faixa}ª faixa, ${pct4(ref.aliquota_efetiva)}` : 'acima do teto'}).
            {r.resumo.referencia_vendas.rbt12 > r.sublimite && <> Passa do sublimite de ICMS ({brl(r.sublimite)}).</>}</p>
        )}
      </section>

      <section className="aud-card simples-card">
        <h3>Notas emitidas por mês em {r.ano}</h3>
        <p className="hint">Só notas autorizadas de venda. Canceladas e notas que não são venda (devolução de compra, por exemplo) ficam fora da soma. O valor é a soma dos itens de cada nota.</p>
        <div className="table-wrap cards-sm" tabIndex={0} role="region" aria-label="Notas por mês"><table className="simples-tabela">
          <thead><tr>
            <th>Mês</th><th className="r">NFC-e</th><th className="r">NF-e de venda</th><th className="r">Total das notas</th><th className="r">Canceladas</th>
            <th className="r">Vendas no sistema</th><th className="r">Não faturado</th><th className="r">RBT12</th><th className="r">Alíquota efetiva</th><th className="r">DAS estimado</th>
          </tr></thead>
          <tbody>
            {visiveis.map(m => (
              <tr key={m.mes}>
                <td data-label="Mês"><strong>{nomeMes(m.mes)}</strong>{m.em_andamento && <small className="simples-sub">em andamento</small>}</td>
                <td data-label="NFC-e" className="r">{brl(m.nfce_valor)}<small className="simples-sub">{int(m.nfce)} notas</small></td>
                <td data-label="NF-e de venda" className="r">{brl(m.nfe_valor)}<small className="simples-sub">{int(m.nfe)} notas</small></td>
                <td data-label="Total das notas" className="r"><strong>{brl(m.notas_valor)}</strong><small className="simples-sub">{int(m.notas_qtd)} notas</small></td>
                <td data-label="Canceladas" className="r">{m.canceladas ? <>{brl(m.canceladas_valor)}<small className="simples-sub">{int(m.canceladas)} notas</small></> : '—'}</td>
                <td data-label="Vendas no sistema" className="r">{brl(m.vendas_sistema)}{m.pct_com_nota !== null && <small className="simples-sub">{pct(m.pct_com_nota)} com nota</small>}</td>
                <td data-label="Não faturado" className="r simples-semnota">{brl(m.sem_nota)}{m.vendas_sistema > 0 && <small className="simples-sub">{pct(m.sem_nota / m.vendas_sistema * 100)} das vendas</small>}</td>
                <td data-label="RBT12" className="r">{brl(m.rbt12)}{!m.rbt12_completa && <small className="simples-sub simples-aviso">incompleta</small>}</td>
                <td data-label="Alíquota efetiva" className="r">{pct4(m.aliquota_efetiva)}{m.faixa && <small className="simples-sub">{m.faixa}ª faixa</small>}</td>
                <td data-label="DAS estimado" className="r">{brl(m.das_estimado)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr>
            <td data-label="">Total de {r.ano}</td>
            <td data-label="NFC-e" className="r">{brl(s.nfce_valor)}<small className="simples-sub">{int(s.nfce)} notas</small></td>
            <td data-label="NF-e de venda" className="r">{brl(s.nfe_valor)}<small className="simples-sub">{int(s.nfe)} notas</small></td>
            <td data-label="Total das notas" className="r"><strong>{brl(s.notas_valor)}</strong><small className="simples-sub">{int(s.notas_qtd)} notas</small></td>
            <td data-label="Canceladas" className="r">{s.canceladas ? <>{brl(s.canceladas_valor)}<small className="simples-sub">{int(s.canceladas)} notas</small></> : '—'}</td>
            <td data-label="Vendas no sistema" className="r">{brl(s.vendas_sistema)}{s.vendas_sistema > 0 && <small className="simples-sub">{pct(s.notas_valor / s.vendas_sistema * 100)} com nota</small>}</td>
            <td data-label="Não faturado" className="r simples-semnota">{brl(s.sem_nota)}{s.vendas_sistema > 0 && <small className="simples-sub">{pct(s.sem_nota / s.vendas_sistema * 100)} das vendas</small>}</td>
            <td data-label="RBT12" /><td data-label="Alíquota efetiva" />
            <td data-label="DAS estimado" className="r">{brl(s.das_estimado)}</td>
          </tr></tfoot>
        </table></div>
      </section>

      <div className="simples-grade">
        <section className="aud-card simples-card">
          <h3>Ano a ano</h3>
          <div className="table-wrap"><table>
            <thead><tr><th>Ano</th><th className="r">Notas emitidas</th><th className="r">Variação</th><th className="r">Uso do teto</th></tr></thead>
            <tbody>
              <tr><td>{r.ano - 1}</td><td className="r">{brl(s.ano_anterior_notas)}</td><td className="r">—</td><td className="r">{pct(s.ano_anterior_notas / r.teto * 100)}</td></tr>
              <tr><td><strong>{r.ano}</strong>{!fechado && <small className="simples-sub">até {curtoMes(r.hoje.slice(0, 7))}</small>}</td><td className="r"><strong>{brl(s.notas_valor)}</strong></td>
                <td className="r">{s.ano_anterior_notas > 0 && !anteriorParcial ? pct((s.notas_valor / s.ano_anterior_notas - 1) * 100) : '—'}</td><td className="r">{pct(s.notas_valor / r.teto * 100)}</td></tr>
            </tbody>
          </table></div>
          {anteriorParcial && <p className="hint simples-nota"><AlertTriangle size={13} aria-hidden /> {Number(r.dados_desde!.slice(0, 4)) < r.ano ? `${r.ano - 1} só tem notas a partir de ${nomeMes(r.dados_desde!)}, por isso a variação não é mostrada.` : `O sistema não tem notas de ${r.ano - 1}.`}</p>}
        </section>

        <section className="aud-card simples-card">
          <h3>Tabela do Anexo I (comércio)</h3>
          <div className="table-wrap"><table>
            <thead><tr><th>Faixa</th><th className="r">RBT12 até</th><th className="r">Alíquota</th><th className="r">Parcela a deduzir</th></tr></thead>
            <tbody>{r.anexo.map(f => (
              <tr key={f.faixa} className={ref?.faixa === f.faixa ? 'simples-atual' : undefined}>
                <td>{f.faixa}ª{ref?.faixa === f.faixa && <small className="simples-sub">faixa atual</small>}</td><td className="r">{brl(f.ate)}</td><td className="r">{pct4(f.aliquota)}</td><td className="r">{brl(f.deduzir)}</td>
              </tr>))}</tbody>
          </table></div>
          <p className="hint simples-nota">Alíquota efetiva = (RBT12 × alíquota − parcela a deduzir) ÷ RBT12.</p>
        </section>
      </div>

      {r.nao_receita.length > 0 && (
        <section className="aud-card simples-card">
          <h3>Notas de saída que não entram na receita em {r.ano}</h3>
          <div className="table-wrap"><table>
            <thead><tr><th>Natureza da operação</th><th className="r">Notas</th><th className="r">Valor</th></tr></thead>
            <tbody>{r.nao_receita.map(n => <tr key={n.natureza}><td>{n.natureza}</td><td className="r">{int(n.notas)}</td><td className="r">{brl(n.valor)}</td></tr>)}</tbody>
          </table></div>
        </section>
      )}
    </div>
  )
}
