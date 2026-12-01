// Fechamento do mês no formato da planilha da loja ("DESEMPENHO DE VENDAS"), calculado do ERP pelos mesmos critérios,
// para conciliar: meta, semanas, notas emitidas, CMV custo efetivo × CMV fiscal (inventário) e o mesmo mês do ano anterior.
import { useState } from 'react'
import { api, useApi } from './api'
import { brl, dec, int, pct } from './format'
import type { RespEI } from './EstoqueInicial'
import { ErrorState, Loading } from './ui'

type Per = { de: string; ate: string; bruto: number; descontos: number; receita: number; devolucoes: number; liquido: number; vendas: number; documentos: number; ticket: number | null }
type Resp = {
  mes: string; meta: number | null; meta_atingida_pct: number | null; deficit: number | null
  mes_total: Per; semanas: (Per & { semana: number })[]
  notas: { nfce: number; nfe: number; total: number; nfe_documentos: number }
  cmv: { custo_efetivo: number; custo_medio: number; receita: number; pct: number | null; lucro: number; lucro_sobre_liquido_pct: number | null; lucro_sobre_bruto_pct: number | null; itens_sem_custo: number }
  ano_anterior: Per & { mes: string }
}
type Custos = { total: { cmc_produtos: number; cmc: number } }
type Mov = { tipo: string; entrada: boolean; valor: number; unidades: number; movimentos: number }
type Ponte = { mes: string; completa: boolean; calculado_em: string | null; estoque_inicial: number | null; estoque_final: number | null; movimentos: Mov[]; entradas: number; saidas: number; diferenca: number | null; diferenca_negativos?: number | null; diferenca_custo?: number | null }
const EXPLICA: Record<string, string> = {
  'Compras NF-e': 'notas de fornecedor, a custo de compra (com frete e ST)',
  'Compras avulsas (1A)': 'notas lançadas à mão',
  'Bonificação': 'mercadoria recebida sem custo na nota',
  'Devolução de cliente': 'mercadoria que voltou ao estoque',
  'Acerto de estoque (entrada)': 'inventário/acerto que aumentou o saldo',
  'Lançamento de estoque (entrada)': 'lançamento manual de entrada',
  'Lançamento de entrada (entrada)': 'entrada sem financeiro',
  'Vendas': 'custo médio do que foi vendido',
  'Lançamento de estoque (saída)': 'uso e consumo, serviço, perda, troca',
  'Acerto de estoque (saída)': 'inventário/acerto que baixou o saldo',
  'Devolução a fornecedor': 'NF-e de devolução',
}

const dm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`
const varPct = (a: number | null, b: number | null) => (a === null || b === null || !b ? null : (a / b - 1) * 100)
function Var({ v }: { v: number | null }) { return v === null ? <span className="muted">—</span> : <span className={v >= 0 ? 'up' : 'down'}>{v > 0 ? '+' : ''}{pct(v)}</span> }

export default function FechamentoMes({ mes, ei }: { mes: string; ei: RespEI | null }) {
  const [novo, setNovo] = useState(0)
  const { data: r, error, loading, reload } = useApi<Resp>(`dash/fechamento?mes=${mes}${novo ? `&novo=1&v=${novo}` : ''}`)
  const { data: cu } = useApi<Custos>(`dash/custos-mes?mes=${mes}`)
  const { data: po } = useApi<Ponte>(`dash/ponte?mes=${mes}`)
  const [editando, setEditando] = useState(false), [meta, setMeta] = useState(''), [erroMeta, setErroMeta] = useState<string | null>(null)
  const [ver, setVer] = useState(false)

  const prox = (() => { const [y, m] = mes.split('-').map(Number); const d = new Date(Date.UTC(y, m, 1)); return d.toISOString().slice(0, 7) })()
  const eiMes = ei?.meses.find(x => x.mes === mes), efMes = ei?.meses.find(x => x.mes === prox)
  // Compras do CMV fiscal: as da ponte do estoque (mesma avaliação das entradas), senão o CMC do mês.
  const comprasPonte = po?.completa ? po.movimentos.find(m => m.tipo === 'Compras NF-e')?.valor ?? 0 : null
  const compras = comprasPonte ?? cu?.total.cmc_produtos ?? null
  const cmvFiscal = eiMes && efMes && compras !== null ? eiMes.valor + compras - efMes.valor : null

  async function salvar() {
    setErroMeta(null)
    const v = Number(meta.replace(/\./g, '').replace(',', '.'))
    if (!Number.isFinite(v) || v <= 0) { setErroMeta('Informe um valor, por exemplo 500.000'); return }
    try { await api('dash/meta-mensal', { method: 'POST', body: JSON.stringify({ mes, valor: v }) }); setEditando(false); setNovo(n => n + 1) }
    catch (e) { setErroMeta(e instanceof Error ? e.message : String(e)) }
  }

  return (
    <section className="aud-card section custos-mes" aria-labelledby="fech-h">
      <div className="custos-topo">
        <div>
          <h2 id="fech-h">Fechamento do mês</h2>
          <p className="hint">Os números da planilha de fechamento (Desempenho de Vendas), calculados direto do ERP com os mesmos critérios, para conferir com o que é apresentado.</p>
        </div>
        <button type="button" className="ver-mais" onClick={() => setVer(v => !v)} aria-expanded={ver}>{ver ? 'esconder critérios' : 'critérios'}</button>
      </div>
      {ver && (
        <div className="custos-formulas">
          <h4>Faturamento e quantidade</h4>
          <p>Bruto = valor bruto dos itens vendidos. Líquido = líquido dos itens − devoluções do período (o “realizado” da meta). Quantidade de vendas = uma por venda e por vendedora: venda dividida entre duas vendedoras conta duas vezes, como na planilha. Ticket = líquido ÷ quantidade. Semanas: 1–7, 8–14, 15–21 e 22 até o fim do mês.</p>
          <h4>Notas emitidas</h4>
          <p>NFC-e = valor das vendas com cupom fiscal eletrônico (modelo 65). NF-e = todas as NF-e de saída do mês, inclusive devolução a fornecedor. A pré-venda (PV) sem nota não entra aqui.</p>
          <h4>CMV custo efetivo e lucro</h4>
          <p>CMV = Σ quantidade vendida × último custo (o custo de compra que o ERP grava em cada venda), sobre a receita total (líquido dos itens, antes das devoluções). Lucro = receita total − CMV.</p>
          <h4>CMV fiscal (inventário)</h4>
          <p>(Estoque inicial + Compras − Estoque final) ÷ faturamento líquido. Estoque pelo custo médio do ERP; compras = NF-e de fornecedor (sem bonificação) a custo de compra, as mesmas da ponte do estoque.</p>
          <h4>Ponte do estoque</h4>
          <p>Estoque inicial + entradas − saídas = estoque final. Cada movimento da linha do tempo do estoque do ERP, classificado pelo documento que o gerou. Entradas de compra pelo custo de compra da nota; o resto pelo custo médio do item naquele documento (senão o custo médio do item no mês, senão o atual). Documentos cancelados entram e saem e não contam.</p>
        </div>
      )}
      {error ? <ErrorState message={error} onRetry={reload} /> : !r ? <Loading rows={6} /> : (
        <div aria-busy={loading || undefined}>
          <div className="custos-kpis">
            <div><span>Meta do mês</span>
              {editando ? (
                <form className="meta-form" onSubmit={e => { e.preventDefault(); void salvar() }}>
                  <label className="sr-only" htmlFor="meta-v">Meta em reais</label>
                  <input id="meta-v" className="input" inputMode="decimal" value={meta} onChange={e => setMeta(e.target.value)} placeholder="500.000" autoFocus />
                  <button type="submit" className="btn">Salvar</button><button type="button" className="btn secondary" onClick={() => setEditando(false)}>Cancelar</button>
                  {erroMeta && <small className="down" role="alert">{erroMeta}</small>}
                </form>
              ) : <><b>{r.meta === null ? '—' : brl(r.meta)}</b><small><button type="button" className="ver-mais" onClick={() => { setMeta(r.meta ? String(r.meta).replace('.', ',') : ''); setEditando(true) }}>{r.meta === null ? 'definir meta' : 'alterar'}</button></small></>}
            </div>
            <div><span>Realizado (líquido)</span><b>{brl(r.mes_total.liquido)}</b><small>{r.meta ? <>{pct(r.meta_atingida_pct)} da meta · faltou {brl(r.deficit)}</> : 'vendas − devoluções'}</small></div>
            <div><span>Lucro (custo efetivo)</span><b>{brl(r.cmv.lucro)}</b><small>{pct(r.cmv.lucro_sobre_liquido_pct)} do líquido · {pct(r.cmv.lucro_sobre_bruto_pct)} do bruto</small></div>
            <div><span>Notas emitidas</span><b>{brl(r.notas.total)}</b><small>NFC-e {brl(r.notas.nfce)} · NF-e {brl(r.notas.nfe)} · {r.mes_total.bruto ? pct(r.notas.total / r.mes_total.bruto * 100) : '—'} do bruto</small></div>
          </div>

          <h3 className="fech-sub">Semanas do mês</h3>
          <div className="table-wrap" tabIndex={0} role="region" aria-label="Resumo semanal"><table>
            <caption className="sr-only">Resumo semanal</caption>
            <thead><tr><th>Semana</th><th className="r">Faturamento bruto</th><th className="r">Faturamento líquido</th><th className="r">Vendas</th><th className="r">Ticket médio</th><th className="r">Líquido vs. semana anterior</th></tr></thead>
            <tbody>{r.semanas.map((s, i) => (
              <tr key={s.semana}><td>{s.semana}ª semana<small>{dm(s.de)} a {dm(s.ate)}</small></td><td className="r money">{brl(s.bruto)}</td><td className="r money">{brl(s.liquido)}<small>devoluções {brl(s.devolucoes)}</small></td>
                <td className="r">{int(s.vendas)}<small>{int(s.documentos)} documentos</small></td><td className="r money">{brl(s.ticket)}</td><td className="r">{i ? <Var v={varPct(s.liquido, r.semanas[i - 1].liquido)} /> : '—'}</td></tr>))}
            </tbody>
            <tfoot><tr><td>Mês</td><td className="r money">{brl(r.mes_total.bruto)}</td><td className="r money">{brl(r.mes_total.liquido)}</td><td className="r">{int(r.mes_total.vendas)}</td><td className="r money">{brl(r.mes_total.ticket)}</td><td /></tr></tfoot>
          </table></div>

          <h3 className="fech-sub">CMV e lucro</h3>
          <div className="table-wrap" tabIndex={0} role="region" aria-label="CMV e lucro"><table>
            <caption className="sr-only">CMV e lucro pelos dois critérios</caption>
            <thead><tr><th>Critério</th><th className="r">CMV</th><th className="r">Base</th><th className="r">CMV ÷ base</th><th className="r">Lucro</th></tr></thead>
            <tbody>
              <tr><td className="wrap"><b>Custo efetivo</b><small>Σ quantidade × último custo, sobre a receita total</small></td><td className="r money">{brl(r.cmv.custo_efetivo)}</td><td className="r money">{brl(r.cmv.receita)}<small>receita total</small></td><td className="r">{pct(r.cmv.pct)}</td><td className="r money">{brl(r.cmv.lucro)}</td></tr>
              <tr><td className="wrap"><b>Fiscal (inventário)</b><small>{eiMes && efMes ? <>EI {brl(eiMes.valor)} + compras {brl(compras)} − EF {brl(efMes.valor)}</> : ei?.em_andamento ? 'aguardando o cálculo do estoque inicial' : 'estoque final do mês ainda não fechado'}</small></td>
                <td className="r money">{cmvFiscal === null ? '—' : brl(cmvFiscal)}</td><td className="r money">{brl(r.mes_total.liquido)}<small>faturamento líquido</small></td><td className="r">{cmvFiscal === null ? '—' : pct(cmvFiscal / r.mes_total.liquido * 100, 2)}</td><td className="r money">{cmvFiscal === null ? '—' : brl(r.mes_total.liquido - cmvFiscal)}</td></tr>
              <tr><td className="wrap"><b>Custo médio do ERP</b><small>Σ quantidade × custo médio, sobre a receita total</small></td><td className="r money">{brl(r.cmv.custo_medio)}</td><td className="r money">{brl(r.cmv.receita)}</td><td className="r">{r.cmv.receita ? pct(r.cmv.custo_medio / r.cmv.receita * 100) : '—'}</td><td className="r money">{brl(r.cmv.receita - r.cmv.custo_medio)}</td></tr>
            </tbody>
          </table></div>
          <h3 className="fech-sub">Ponte do estoque: o que entrou e o que saiu</h3>
          {!po ? <Loading rows={4} /> : !po.completa || po.estoque_inicial === null ? (
            <p className="hint">{po.completa ? 'Aguardando o estoque inicial do mês.' : 'Calculando as entradas e saídas do mês (roda depois do estoque inicial, cerca de 3 mil movimentos por minuto).'}</p>
          ) : (
            <>
              <div className="table-wrap" tabIndex={0} role="region" aria-label="Ponte do estoque"><table>
                <caption className="sr-only">Estoque inicial, entradas, saídas e estoque final do mês</caption>
                <thead><tr><th>Movimento</th><th className="r">Unidades</th><th className="r">Valor a custo</th></tr></thead>
                <tbody>
                  <tr className="ponte-total"><td><b>Estoque inicial</b><small>dia 1º</small></td><td /><td className="r money"><b>{brl(po.estoque_inicial)}</b></td></tr>
                  {po.movimentos.map(m => (
                    <tr key={m.tipo}><td className="wrap">{m.entrada ? '+ ' : '− '}{m.tipo}<small>{EXPLICA[m.tipo] ?? ''}{EXPLICA[m.tipo] ? ' · ' : ''}{int(m.movimentos)} movimentos</small></td>
                      <td className="r">{dec(Math.abs(m.unidades))}</td><td className={`r money ${m.entrada ? '' : 'down'}`}>{m.entrada ? '' : '−'}{brl(Math.abs(m.valor))}</td></tr>))}
                  {po.diferenca !== null && (po.diferenca_negativos != null && po.diferenca_custo != null ? <>
                    <tr><td className="wrap">± Saldos negativos<small>itens com saldo negativo ficam fora do estoque; entradas que zeraram (ou saídas que aprofundaram) esses saldos</small></td><td /><td className="r money">{brl(po.diferenca_negativos)}</td></tr>
                    <tr><td className="wrap">± Reavaliação do custo médio<small>o custo médio muda a cada compra e reavalia o que já estava no estoque</small></td><td /><td className="r money">{brl(po.diferenca_custo)}</td></tr>
                  </> : <tr><td className="wrap">± Diferença de custo<small>saldos negativos (ficam fora do estoque) e reavaliação do custo médio a cada compra; separados a partir do próximo recálculo da madrugada</small></td><td /><td className="r money">{brl(po.diferenca)}</td></tr>)}
                  <tr className="ponte-total"><td><b>Estoque final</b><small>dia 1º do mês seguinte</small></td><td /><td className="r money"><b>{po.estoque_final === null ? 'mês em andamento' : brl(po.estoque_final)}</b></td></tr>
                </tbody>
              </table></div>
              {cmvFiscal !== null && (() => {
                const v = (t: string) => Math.abs(po.movimentos.find(m => m.tipo === t)?.valor ?? 0)
                const vendas = v('Vendas'), outrasSaidas = po.movimentos.filter(m => !m.entrada && m.tipo !== 'Vendas').reduce((a, m) => a + Math.abs(m.valor), 0)
                const outrasEntradas = po.movimentos.filter(m => m.entrada && m.tipo !== 'Compras NF-e').reduce((a, m) => a + m.valor, 0)
                return (
                  <div className="custos-formulas">
                    <h4>Por que o CMV fiscal é {brl(cmvFiscal)}</h4>
                    <p>EI {brl(po.estoque_inicial)} + compras NF-e {brl(compras)} − EF {brl(po.estoque_final)} = {brl(cmvFiscal)}. Pela ponte, esse valor é: custo das vendas {brl(vendas)} + saídas sem venda {brl(outrasSaidas)} (uso e consumo, perdas, acertos, devolução a fornecedor) − entradas que não são compra de NF-e {brl(outrasEntradas)} (avulsas, bonificação, acertos, devoluções de clientes){po.diferenca ? ` − diferença de custo ${brl(po.diferenca)}` : ''}.</p>
                    <p>Por isso o CMV fiscal fica abaixo do custo das vendas: as entradas sem nota de fornecedor (acertos, lançamentos, avulsas e bonificação) aumentam o estoque sem passar pelas compras.</p>
                  </div>
                )
              })()}
            </>
          )}

          {r.cmv.itens_sem_custo > 0 && <p className="hint">{int(r.cmv.itens_sem_custo)} itens vendidos sem último custo no ERP entram com custo zero no custo efetivo.</p>}

          <h3 className="fech-sub">Comparação com {r.ano_anterior.mes.slice(5, 7)}/{r.ano_anterior.mes.slice(0, 4)}</h3>
          <div className="table-wrap" tabIndex={0} role="region" aria-label="Comparação com o ano anterior"><table>
            <caption className="sr-only">Mesmo mês do ano anterior</caption>
            <thead><tr><th>Indicador</th><th className="r">{r.ano_anterior.mes.slice(5, 7)}/{r.ano_anterior.mes.slice(0, 4)}</th><th className="r">{mes.slice(5, 7)}/{mes.slice(0, 4)}</th><th className="r">Variação</th></tr></thead>
            <tbody>
              {([['Faturamento bruto', 'bruto', brl], ['Faturamento líquido', 'liquido', brl], ['Quantidade de vendas', 'vendas', (v: number) => int(v)], ['Ticket médio', 'ticket', brl]] as [string, keyof Per, (v: number) => string][]).map(([n, k, f]) => (
                <tr key={k}><td>{n}</td><td className="r">{f(r.ano_anterior[k] as number)}</td><td className="r">{f(r.mes_total[k] as number)}</td><td className="r"><Var v={varPct(r.mes_total[k] as number, r.ano_anterior[k] as number)} /></td></tr>))}
            </tbody>
          </table></div>
          <p className="hint">Descontos do mês: {brl(r.mes_total.descontos)} · devoluções: {brl(r.mes_total.devolucoes)} · {dec(r.mes_total.vendas - r.mes_total.documentos)} vendas a mais na contagem por vendedora (vendas divididas).</p>
        </div>
      )}
    </section>
  )
}
