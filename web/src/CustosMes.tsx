// Custos do mês por setor: CMV, CMA e CMC (CGM). Farmácia pelo inventário periódico.
import { useState } from 'react'
import { useApi } from './api'
import { brl, pct } from './format'
import { ErrorState, Loading } from './ui'

type Linha = {
  setor: string; mercadoria: boolean; metodo: 'periodico' | 'permanente'
  receita: number; devolucoes: number; receita_liquida: number; cmv: number; cmv_permanente: number; cmv_periodico: number | null
  estoque_inicial: number | null; estoque_final: number | null; lucro_bruto: number; margem_pct: number | null; cmv_sobre_receita_pct: number | null
  cma: number; cma_movimentos: number; ajuste_entrada: number
  cmc: number; cmc_produtos: number; cmc_frete: number; cmc_ipi: number; cmc_st: number; cmc_outros: number; notas: number; itens_sem_custo: number
}
type Resp = { mes: string; limitado: boolean; setores: Linha[]; total: { receita_liquida: number; cmv: number; lucro_bruto: number; margem_pct: number | null; cma: number; ajuste_entrada: number; cmc: number; cmc_produtos: number; cmc_frete: number; cmc_ipi: number; cmc_st: number; cmc_outros: number; notas: number; devolucoes: number } }

export default function CustosMes({ mes }: { mes: string }) {
  const { data: r, error, loading, reload } = useApi<Resp>(`dash/custos-mes?mes=${mes}`)
  const [ver, setVer] = useState(false)
  const t = r?.total
  return (
    <section className="aud-card section custos-mes" aria-labelledby="custos-h">
      <div className="custos-topo">
        <div>
          <h2 id="custos-h">Custos do mês por setor</h2>
          <p className="hint">CMV, CMA e CMC (CGM) de cada setor comercial. Farmácia pelo inventário periódico; os demais pelo custo médio de cada venda. Serviços e taxas ficam fora dos totais.</p>
        </div>
        <button type="button" className="ver-mais" onClick={() => setVer(v => !v)} aria-expanded={ver}>{ver ? 'esconder fórmulas' : 'como é calculado'}</button>
      </div>
      {ver && (
        <div className="custos-formulas">
          <h4>CMV — Custo da Mercadoria Vendida</h4>
          <p>Demais setores: soma do custo médio do ERP de cada item vendido no mês, menos o custo do que voltou em devolução (inventário permanente).</p>
          <p><b>Farmácia / Medicamentos:</b> Estoque inicial + Compras do mês (CMC) + Ajustes de entrada − Estoque final − CMA (inventário periódico). Medicamento é vendido fracionado e tem amostra, troca e vencimento; pela fórmula do inventário, tudo o que saiu do estoque vira custo. Estoques avaliados pelo custo médio atual. O valor pelo método permanente aparece ao lado, para comparar.</p>
          <h4>CMA — Custo do Material Aplicado</h4>
          <p>Mercadoria que saiu do estoque sem venda: uso e consumo, aplicação em serviço (banho e tosa, clínica), perda e ajuste de saída, pelo custo médio. Ajustes de entrada (sobras de inventário) aparecem à parte.</p>
          <h4>CMC / CGM — Custo da Mercadoria Comprada</h4>
          <p>Valor dos produtos nas notas de entrada do mês + frete + IPI + ICMS-ST + outros custos lançados em cada nota.</p>
        </div>
      )}
      {error ? <ErrorState message={error} onRetry={reload} /> : !r || !t ? <Loading rows={5} /> : (
        <div aria-busy={loading || undefined}>
          <div className="custos-kpis">
            <div><span>Receita líquida</span><b>{brl(t.receita_liquida)}</b><small>vendas − devoluções ({brl(t.devolucoes)})</small></div>
            <div><span>CMV</span><b>{brl(t.cmv)}</b><small>{t.receita_liquida ? pct(t.cmv / t.receita_liquida * 100) : '—'} da receita · margem {pct(t.margem_pct)}</small></div>
            <div><span>CMA</span><b>{brl(t.cma)}</b><small>saídas sem venda · ajustes de entrada {brl(t.ajuste_entrada)}</small></div>
            <div><span>CMC / CGM</span><b>{brl(t.cmc)}</b><small>{t.notas} notas · frete {brl(t.cmc_frete)} · ICMS-ST {brl(t.cmc_st)}</small></div>
          </div>
          <div className="table-wrap" tabIndex={0} role="region" aria-label="Custos por setor"><table>
            <caption className="sr-only">Custos do mês por setor</caption>
            <thead><tr><th>Setor</th><th className="r">Receita líquida</th><th className="r">CMV</th><th className="r">CMV / receita</th><th className="r">Lucro bruto</th><th className="r">Margem</th><th className="r">CMA</th><th className="r">CMC / CGM</th></tr></thead>
            <tbody>{r.setores.map(l => (
              <tr key={l.setor} className={l.mercadoria ? undefined : 'linha-fora'}>
                <td className="wrap"><b>{l.setor}</b>
                  {l.metodo === 'periodico' && <small>Inventário periódico: EI {brl(l.estoque_inicial)} + compras {brl(l.cmc)} + ajustes {brl(l.ajuste_entrada)} − EF {brl(l.estoque_final)} − CMA {brl(l.cma)}. Pelo custo de cada venda: {brl(l.cmv_permanente)}.</small>}
                  {!l.mercadoria && <small>Serviço/taxa: fora dos totais de mercadoria.</small>}
                  {l.itens_sem_custo > 0 && <small>{l.itens_sem_custo} itens vendidos sem custo no ERP</small>}</td>
                <td className="r money">{brl(l.receita_liquida)}</td>
                <td className="r money">{brl(l.cmv)}</td>
                <td className="r">{pct(l.cmv_sobre_receita_pct)}</td>
                <td className="r money">{brl(l.lucro_bruto)}</td>
                <td className={`r ${l.margem_pct !== null && l.margem_pct < 0 ? 'down' : ''}`}>{pct(l.margem_pct)}</td>
                <td className="r money">{l.cma ? brl(l.cma) : '—'}{l.cma_movimentos > 0 && <small>{l.cma_movimentos} saídas</small>}</td>
                <td className="r money">{l.cmc ? brl(l.cmc) : '—'}{l.notas > 0 && <small>{l.notas} {l.notas === 1 ? 'nota' : 'notas'}{l.cmc - l.cmc_produtos > 0.004 ? ` · inclui ${brl(Math.round((l.cmc - l.cmc_produtos) * 100) / 100)} de frete/IPI/ST/outros` : ''}</small>}</td>
              </tr>))}</tbody>
            <tfoot><tr><td>Total das mercadorias</td><td className="r money">{brl(t.receita_liquida)}</td><td className="r money">{brl(t.cmv)}</td>
              <td className="r">{t.receita_liquida ? pct(t.cmv / t.receita_liquida * 100) : '—'}</td><td className="r money">{brl(t.lucro_bruto)}</td><td className="r">{pct(t.margem_pct)}</td>
              <td className="r money">{brl(t.cma)}</td><td className="r money">{brl(t.cmc)}</td></tr></tfoot>
          </table></div>
          {r.limitado && <p className="hint">Mais de 5 mil produtos vendidos no mês: os de menor valor ficaram fora do CMV.</p>}
        </div>
      )}
    </section>
  )
}
