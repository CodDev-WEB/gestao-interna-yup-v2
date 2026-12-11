// Controle de saída por nota de entrada (Fornecedores → Controle por nota): o que entrou na nota, quanto já saiu
// (vendas desde a entrada, PEPS), custo, venda, lucro, o que recomprar e, quando a nota tem, as parcelas.
import { Banknote, PackageCheck, RefreshCw, TrendingUp, Wallet } from 'lucide-react'
import { useApi } from './api'
import { brl, data, dec, int, pct } from './format'
import { ItemLink } from './ProdutoPainel'
import { Empty, ErrorState, Loading, Metric, useParam } from './ui'

type Item = {
  id: number | null; codigo_fornecedor: string | null; descricao: string; descricao_sistema: string | null; ean: string | null; cadastrado: boolean
  entrada: number; saida: number; saldo: number; custo: number; custo_entrada: number; custo_saida: number
  preco_medio: number | null; preco_tabela: number | null; venda: number; lucro: number; margem: number | null
  giro_pct: number; venda_dia: number; acaba_em_dias: number | null; ultima_venda: string | null; estoque_loja: number | null
  recomprar: number; recomprar_valor: number
}
type Parcela = { n: number; vencimento: string; valor: number; acumulado: number; coberta: boolean; falta: number; previsao: string | null }
type Resp = {
  nota: { chave: string; titulo: string; fornecedor: string; destinatario: string | null; numero: string | null; entrada: string; valor_nota: number; observacao: string | null }
  hoje: string; dias: number; notas: { chave: string; titulo: string; entrada: string }[]; itens: Item[]; parcelas: Parcela[]
  total: { entrada: number; saida: number; saldo: number; custo_entrada: number; custo_saida: number; custo_saldo: number; venda: number; lucro: number; margem: number | null; giro_pct: number; venda_dia: number; recomprar_valor: number; sem_cadastro: number }
}
const dd = (v: number | null) => (v === null ? '—' : `${int(v)} ${v === 1 ? 'dia' : 'dias'}`)

export default function ControleNotas() {
  const [nota, setNota] = useParam('nota')
  const { data: r, error, loading, reload } = useApi<Resp>(`dash/controle-nota?nota=${encodeURIComponent(nota)}`)
  if (error) return <ErrorState message={error} onRetry={reload} />
  if (!r) return <Loading rows={8} />
  const t = r.total, n = r.nota
  const repor = r.itens.filter(i => i.recomprar > 0)

  return (
    <div aria-busy={loading || undefined}>
      <div className="controls">
        <div className="chips" role="group" aria-label="Nota">
          {r.notas.map(x => <button key={x.chave} className="chip" aria-pressed={x.chave === n.chave} onClick={() => setNota(x.chave)}>{x.titulo} · {data(x.entrada)}</button>)}
        </div>
      </div>
      <h2 className="fech-sub" data-exportar-titulo={`${n.titulo} ${data(n.entrada)}`}>{n.fornecedor}{n.destinatario ? ` → ${n.destinatario}` : ''}</h2>
      <p className="hint">{[n.numero, `entrada em ${data(n.entrada)}`, `${int(r.dias)} dias até ${data(r.hoje)}`, `nota de ${brl(n.valor_nota)}`].filter(Boolean).join(' · ')}{n.observacao ? `. ${n.observacao}` : ''}</p>

      <div className="metrics metrics-5" style={{ margin: '12px 0' }}>
        <Metric icon={<PackageCheck size={16} />} label="Saída" value={`${dec(t.saida)} de ${dec(t.entrada)} un.`} detail={`${pct(t.giro_pct)} do custo da nota já girou`} />
        <Metric icon={<Banknote size={16} />} tone="blue" label="Venda" value={brl(t.venda)} detail={`${brl(t.venda_dia)} por dia desde a entrada`} />
        <Metric icon={<TrendingUp size={16} />} tone="green" label="Lucro" value={brl(t.lucro)} detail={`margem ${pct(t.margem)} · custo do que saiu ${brl(t.custo_saida)}`} />
        <Metric icon={<Wallet size={16} />} tone="gold" label="Ainda na loja (custo)" value={brl(t.custo_saldo)} detail={`${dec(t.saldo)} un. desta nota`} />
        <Metric icon={<RefreshCw size={16} />} tone="purple" label="Para recompra" value={brl(t.recomprar_valor)} detail={repor.length ? `repor ${repor.length} ${repor.length === 1 ? 'produto' : 'produtos'} que saíram` : 'nada saiu ainda'} />
      </div>

      <section className="panel section" aria-labelledby="cn-itens">
        <div className="group-title"><h2 id="cn-itens">Produtos da nota</h2><span>{int(r.itens.length)} produtos</span></div>
        {t.sem_cadastro > 0 && <p className="hint">{int(t.sem_cadastro)} {t.sem_cadastro === 1 ? 'produto não tem' : 'produtos não têm'} cadastro no sistema: a saída fica zerada até o produto ser cadastrado e ligado aqui.</p>}
        <div className="table-wrap">
          <table>
            <caption className="sr-only">Entrada e saída dos produtos da nota</caption>
            <thead><tr>
              <th>Mercadoria</th><th className="r">Entrada</th><th className="r">Saída</th><th className="r">Saldo</th><th className="r">Custo unit.</th>
              <th className="r">Custo total</th><th className="r">Preço unit.</th><th className="r">Venda total</th><th className="r">Lucro</th><th className="r">Ritmo</th><th className="r">Recomprar</th>
            </tr></thead>
            <tbody>
              {r.itens.map((i, k) => (
                <tr key={i.id ?? `x${k}`}>
                  <td className="wrap">{i.id ? <ItemLink id={i.id}>{i.descricao}</ItemLink> : <b>{i.descricao}</b>}<small>{i.cadastrado ? `${i.codigo_fornecedor ? `cód. fornecedor ${i.codigo_fornecedor} · ` : ''}estoque na loja ${dec(i.estoque_loja ?? 0)}` : `sem cadastro no sistema${i.ean ? ` · EAN ${i.ean}` : ''}`}</small></td>
                  <td className="r">{dec(i.entrada)}</td>
                  <td className="r"><b>{dec(i.saida)}</b>{i.saida > 0 && <small>{pct(i.giro_pct, 0)}</small>}</td>
                  <td className="r">{i.saldo > 0 ? dec(i.saldo) : <span className="pill good">vendido</span>}</td>
                  <td className="r">{brl(i.custo)}</td>
                  <td className="r money">{brl(i.custo_saida)}<small>nota {brl(i.custo_entrada)}</small></td>
                  <td className="r">{i.preco_medio !== null ? brl(i.preco_medio) : i.preco_tabela !== null ? brl(i.preco_tabela) : '—'}<small>{i.preco_medio !== null ? 'média vendida' : i.preco_tabela !== null ? 'tabela' : ''}</small></td>
                  <td className="r money">{brl(i.venda)}</td>
                  <td className="r money"><span className={i.lucro < 0 ? 'down' : ''}>{brl(i.lucro)}</span><small>{i.margem !== null ? `margem ${pct(i.margem)}` : ''}</small></td>
                  <td className="r">{i.saida ? <>{dec(i.venda_dia)}/dia<small>{i.acaba_em_dias !== null ? `acaba em ${dd(i.acaba_em_dias)}` : `última ${data(i.ultima_venda)}`}</small></> : <span className="muted">sem venda</span>}</td>
                  <td className="r">{i.recomprar ? <><b>{dec(i.recomprar)} un.</b><small>{brl(i.recomprar_valor)}</small></> : '—'}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr>
              <td>Total</td><td className="r">{dec(t.entrada)}</td><td className="r">{dec(t.saida)}</td><td className="r">{dec(t.saldo)}</td><td></td>
              <td className="r money">{brl(t.custo_saida)}</td><td></td><td className="r money">{brl(t.venda)}</td><td className="r money">{brl(t.lucro)}</td><td></td><td className="r">{brl(t.recomprar_valor)}</td>
            </tr></tfoot>
          </table>
        </div>
      </section>

      {r.parcelas.length > 0 && (
        <section className="panel section" aria-labelledby="cn-parc">
          <div className="group-title"><h2 id="cn-parc">Parcelas com o fornecedor</h2><span>venda acumulada {brl(t.venda)}</span></div>
          <p className="hint">Compara o que já foi vendido desta nota com o total das parcelas até cada vencimento. A previsão usa o ritmo de venda desde a entrada ({brl(t.venda_dia)} por dia) e muda conforme as vendas.</p>
          <div className="table-wrap">
            <table>
              <caption className="sr-only">Parcelas da nota</caption>
              <thead><tr><th>Parcela</th><th className="r">Vencimento</th><th className="r">Valor</th><th className="r">Acumulado</th><th>Coberta pela venda?</th></tr></thead>
              <tbody>
                {r.parcelas.map(p => (
                  <tr key={p.n}>
                    <td>{p.n}ª</td><td className="r">{data(p.vencimento)}</td><td className="r money">{brl(p.valor)}</td><td className="r money">{brl(p.acumulado)}</td>
                    <td>{p.coberta ? <span className="pill good">Coberta</span> : <><span className={`pill ${p.previsao && p.previsao <= p.vencimento ? 'warn' : 'bad'}`}>Faltam {brl(p.falta)}</span><small>{p.previsao ? `no ritmo atual, em ${data(p.previsao)}${p.previsao <= p.vencimento ? ' (antes do vencimento)' : ' (depois do vencimento)'}` : 'sem venda ainda para prever'}</small></>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {!r.itens.length && <Empty>Nota sem produtos.</Empty>}
      <p className="hint" style={{ marginTop: 10 }}>Saída = vendas da loja desde a data da entrada; cada venda abate primeiro a nota mais antiga do mesmo produto (o estoque que já existia antes não conta). Custo total = saída × custo da nota. Recomprar = o que já saiu.</p>
    </div>
  )
}
