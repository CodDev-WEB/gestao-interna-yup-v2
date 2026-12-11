// Controle de saída por nota de entrada (Fornecedores → Controle por nota): o que entrou na nota, quanto já saiu
// (vendas desde a entrada, PEPS), custo, venda, lucro, o que recomprar e, quando a nota tem, as parcelas.
import { ArrowLeft, Banknote, CalendarClock, Clock, Hourglass, PackageCheck, Pencil, Plus, RefreshCw, RotateCw, Trash2, TrendingUp, Wallet } from 'lucide-react'
import NotaForm from './NotaForm'
import { useState } from 'react'
import { api, useApi } from './api'
import { brl, data, dec, int, pct } from './format'
import { ItemLink } from './ProdutoPainel'
import { Empty, ErrorState, Loading, Metric, useParam, useParamsSet } from './ui'

type Item = {
  id: number | null; codigo_fornecedor: string | null; descricao: string; descricao_sistema: string | null; ean: string | null; cadastrado: boolean
  entrada: number; saida: number; saldo: number; custo: number; custo_entrada: number; custo_saida: number
  preco_medio: number | null; preco_tabela: number | null; venda: number; lucro: number; margem: number | null
  giro_pct: number; venda_dia: number; acaba_em_dias: number | null; ultima_venda: string | null; estoque_loja: number | null
  recomprar: number; recomprar_valor: number
  prateleira_dias: number | null; idade_saldo_dias: number | null; giro: number; giro_anual: number; gira_a_cada_dias: number | null
  venda_dia_90: number; venda_dia_desde: number; ritmo_dia: number; saldo_outras_notas: number; dura_dias: number | null; acaba_em: string | null
  pedir_ate: string | null; nota_dura_dias: number | null; dias_sem_venda: number | null; situacao: string
}
type Parcela = { n: number; vencimento: string; valor: number; acumulado: number; coberta: boolean; falta: number; previsao: string | null }
type Resp = {
  nota: { chave: string; titulo: string; fornecedor: string; destinatario: string | null; numero: string | null; entrada: string; valor_nota: number; observacao: string | null }
  hoje: string; dias: number; notas: { chave: string; titulo: string; entrada: string }[]; itens: Item[]; parcelas: Parcela[]
  total: { entrada: number; saida: number; saldo: number; custo_entrada: number; custo_saida: number; custo_saldo: number; venda: number; lucro: number; margem: number | null; giro_pct: number; venda_dia: number; recomprar_valor: number; sem_cadastro: number
    prateleira_dias: number | null; giro: number; giro_anual: number; gira_a_cada_dias: number | null; dura_dias: number | null; acaba_em: string | null; situacoes: Record<string, number>; prazo_pedido: number }
}
const SIT: Record<string, { nome: string; cls: string }> = {
  rapido: { nome: 'Sai rápido', cls: 'good' }, normal: { nome: 'Giro normal', cls: 'good' }, lento: { nome: 'Giro lento', cls: 'warn' },
  encalhado: { nome: 'Encalhado', cls: 'bad' }, sem_venda: { nome: 'Sem venda em 90 dias', cls: 'bad' }, vendido: { nome: 'Nota vendida', cls: 'neutral' },
}
const curta = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(2, 4)}`
const dd = (v: number | null) => (v === null ? '—' : `${int(v)} ${v === 1 ? 'dia' : 'dias'}`)

/** Controle de uma nota: entrada x saída, giro e parcelas. */
function ControleDaNota({ nota, onEditar, onExcluida }: { nota: string; onEditar: () => void; onExcluida: () => void }) {
  const { data: r, error, loading, reload } = useApi<Resp>(`dash/controle-nota?nota=${encodeURIComponent(nota)}`)
  const [excluindo, setExcluindo] = useState(false)
  if (error) return <ErrorState message={error} onRetry={reload} />
  if (!r) return <Loading rows={8} />
  const t = r.total, n = r.nota
  const repor = r.itens.filter(i => i.recomprar > 0)

  return (
    <div aria-busy={loading || undefined}>
      <div className="group-title">
        <h2 className="fech-sub" data-exportar-titulo={`${n.titulo} ${data(n.entrada)}`}>{n.fornecedor}{n.destinatario ? ` → ${n.destinatario}` : ''}</h2>
        <div className="cn-acoes">
          <button type="button" className="btn secondary small" onClick={onEditar}><Pencil size={14} aria-hidden />Editar nota</button>
          <button type="button" className="btn secondary small" disabled={excluindo} onClick={async () => {
            if (!window.confirm(`Excluir a nota ${n.numero ?? ''} de ${n.fornecedor} do controle? Os produtos e as vendas não mudam.`)) return
            setExcluindo(true)
            try { await api('dash/controle-nota-excluir', { method: 'POST', body: JSON.stringify({ chave: n.chave }) }); onExcluida() }
            catch (e) { window.alert(e instanceof Error ? e.message : String(e)); setExcluindo(false) }
          }}><Trash2 size={14} aria-hidden />Excluir</button>
        </div>
      </div>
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
              <th className="r">Custo total</th><th className="r">Preço unit.</th><th className="r">Venda total</th><th className="r">Lucro</th><th className="r">Recomprar</th>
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
                  <td className="r">{i.recomprar ? <><b>{dec(i.recomprar)} un.</b><small>{brl(i.recomprar_valor)}</small></> : '—'}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr>
              <td>Total</td><td className="r">{dec(t.entrada)}</td><td className="r">{dec(t.saida)}</td><td className="r">{dec(t.saldo)}</td><td></td>
              <td className="r money">{brl(t.custo_saida)}</td><td></td><td className="r money">{brl(t.venda)}</td><td className="r money">{brl(t.lucro)}</td><td className="r">{brl(t.recomprar_valor)}</td>
            </tr></tfoot>
          </table>
        </div>
      </section>

      <section className="panel section" aria-labelledby="cn-giro">
        <div className="group-title"><h2 id="cn-giro">Giro e tempo de prateleira</h2><span>{Object.entries(t.situacoes).map(([k, v]) => `${int(v)} ${(SIT[k]?.nome ?? k).toLowerCase()}`).join(' · ')}</span></div>
        <div className="metrics" style={{ marginBottom: 12 }}>
          <Metric icon={<Clock size={16} />} label="Tempo de prateleira" value={dd(t.prateleira_dias)} detail="média da entrada até a venda" />
          <Metric icon={<RotateCw size={16} />} tone="blue" label="Giro da nota" value={`${dec(t.giro_anual)}× ao ano`} detail={t.gira_a_cada_dias !== null ? `gira a cada ${dd(t.gira_a_cada_dias)}` : 'ainda sem venda'} />
          <Metric icon={<Hourglass size={16} />} tone="gold" label="Saldo da nota dura" value={dd(t.dura_dias)} detail={t.acaba_em ? `acaba por volta de ${data(t.acaba_em)}` : 'sem ritmo de venda para prever'} />
          <Metric icon={<CalendarClock size={16} />} tone="purple" label="Idade do saldo" value={dd(t.saldo > 0 ? r.dias - 1 : null)} detail={`${dec(t.saldo)} un. paradas desde ${data(n.entrada)}`} />
        </div>
        <div className="table-wrap">
          <table>
            <caption className="sr-only">Giro e tempo de prateleira por produto</caption>
            <thead><tr>
              <th>Mercadoria</th><th className="r">Saldo</th><th className="r">Vende por dia</th><th className="r">Tempo de prateleira</th><th className="r">Giro</th>
              <th className="r">Dura</th><th className="r">Pedir até</th><th className="r">Dias sem venda</th><th>Situação</th>
            </tr></thead>
            <tbody>
              {r.itens.filter(i => i.cadastrado).map(i => (
                <tr key={i.id}>
                  <td className="wrap"><ItemLink id={i.id!}>{i.descricao}</ItemLink><small>{i.saldo_outras_notas > 0 ? `${dec(i.saldo_outras_notas)} un. de nota anterior saem antes` : `estoque na loja ${dec(i.estoque_loja ?? 0)}`}</small></td>
                  <td className="r">{dec(i.saldo)}<small>de {dec(i.entrada)}</small></td>
                  <td className="r">{i.ritmo_dia > 0 ? dec(i.ritmo_dia) : '—'}<small>{i.ritmo_dia > 0 ? `90 dias ${dec(i.venda_dia_90)} · nota ${dec(i.venda_dia_desde)}` : 'sem venda'}</small></td>
                  <td className="r">{dd(i.prateleira_dias)}<small>{i.idade_saldo_dias !== null ? `saldo com ${dd(i.idade_saldo_dias)}` : 'tudo vendido'}</small></td>
                  <td className="r">{i.giro > 0 ? `${dec(i.giro_anual)}×/ano` : '—'}<small>{i.gira_a_cada_dias !== null ? `a cada ${dd(i.gira_a_cada_dias)}` : ''}</small></td>
                  <td className="r">{i.saldo <= 0 ? '—' : dd(i.dura_dias)}<small>{i.acaba_em ? `até ${curta(i.acaba_em)}` : i.saldo > 0 ? 'sem ritmo' : ''}</small></td>
                  <td className="r">{i.pedir_ate ? <b className={i.pedir_ate <= r.hoje ? 'down' : ''}>{data(i.pedir_ate)}</b> : i.saldo <= 0 && i.recomprar > 0 ? <b className="down">já</b> : '—'}</td>
                  <td className="r">{i.dias_sem_venda === null ? '—' : int(i.dias_sem_venda)}</td>
                  <td><span className={`pill ${SIT[i.situacao]?.cls ?? ''}`}>{SIT[i.situacao]?.nome ?? i.situacao}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="hint" style={{ marginTop: 8 }}>Vende por dia = média desde a entrada, com peso que cresce até 30 dias, completada pela média dos últimos 90 dias. Dura = (saldo de notas anteriores do produto + saldo desta) ÷ vende por dia. Pedir até = fim previsto menos {int(t.prazo_pedido)} dias de entrega. Giro = saída ÷ estoque médio da nota, levado para o ano. Situação pela duração: até 30 dias sai rápido, até 90 normal, até 180 lento, acima disso encalhado.</p>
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

type ResumoNota = {
  chave: string; numero: string | null; fornecedor: string; titulo: string; entrada: string; valor_nota: number; itens: number; dias: number
  entrada_un: number; saida_un: number; giro_pct: number; venda: number; lucro: number; margem: number | null; custo_saldo: number
  dura_dias: number | null; acaba_em: string | null; prateleira_dias: number | null; parcelas: number; parcelas_cobertas: number; proxima_parcela: Parcela | null
}
type RespEmpresa = { empresas: { nome: string; notas: number }[]; empresa: string | null; notas: ResumoNota[] }

/** Lista das notas de entrada da empresa: um controle por nota. */
function ListaNotas({ r, abrir }: { r: RespEmpresa; abrir: (chave: string) => void }) {
  if (!r.notas.length) return <Empty>Nenhuma nota desta empresa ainda. Use “Nova nota” para cadastrar.</Empty>
  const soma = (f: (x: ResumoNota) => number) => r.notas.reduce((a, x) => a + f(x), 0)
  return (
    <section className="panel section" aria-labelledby="cn-lista">
      <div className="group-title"><h2 id="cn-lista" data-exportar-titulo={r.empresa ?? undefined}>Notas de entrada · {r.empresa}</h2><span>{int(r.notas.length)} {r.notas.length === 1 ? 'nota' : 'notas'} · clique para abrir o controle</span></div>
      <div className="table-wrap">
        <table>
          <caption className="sr-only">Notas de entrada da empresa</caption>
          <thead><tr>
            <th>Nota</th><th className="r">Entrada</th><th className="r">Valor da nota</th><th className="r">Saída</th><th className="r">Venda</th><th className="r">Lucro</th>
            <th className="r">Ainda na loja</th><th className="r">Saldo dura</th><th>Parcelas</th>
          </tr></thead>
          <tbody>
            {r.notas.map(x => (
              <tr key={x.chave}>
                <td className="wrap"><button type="button" className="vp-link" onClick={() => abrir(x.chave)}>{x.numero ?? `Nota de ${data(x.entrada)}`}</button><small>{x.fornecedor} · {int(x.itens)} produtos</small></td>
                <td className="r">{data(x.entrada)}<small>há {dd(x.dias - 1)}</small></td>
                <td className="r money">{brl(x.valor_nota)}</td>
                <td className="r">{dec(x.saida_un)} de {dec(x.entrada_un)} un.<small>{pct(x.giro_pct)} do custo girou</small></td>
                <td className="r money">{brl(x.venda)}</td>
                <td className="r money">{brl(x.lucro)}<small>{x.margem !== null ? `margem ${pct(x.margem)}` : ''}</small></td>
                <td className="r money">{brl(x.custo_saldo)}<small>a custo</small></td>
                <td className="r">{dd(x.dura_dias)}<small>{x.acaba_em ? `até ${curta(x.acaba_em)}` : ''}</small></td>
                <td>{!x.parcelas ? <span className="muted">sem parcelas</span> : x.proxima_parcela
                  ? <><span className={`pill ${x.proxima_parcela.previsao && x.proxima_parcela.previsao <= x.proxima_parcela.vencimento ? 'warn' : 'bad'}`}>{int(x.parcelas_cobertas)} de {int(x.parcelas)} cobertas</span><small>próxima {data(x.proxima_parcela.vencimento)}: faltam {brl(x.proxima_parcela.falta)}</small></>
                  : <span className="pill good">Todas cobertas</span>}</td>
              </tr>
            ))}
          </tbody>
          {r.notas.length > 1 && <tfoot><tr>
            <td>Total</td><td></td><td className="r money">{brl(soma(x => x.valor_nota))}</td><td className="r">{dec(soma(x => x.saida_un))} de {dec(soma(x => x.entrada_un))} un.</td>
            <td className="r money">{brl(soma(x => x.venda))}</td><td className="r money">{brl(soma(x => x.lucro))}</td><td className="r money">{brl(soma(x => x.custo_saldo))}</td><td></td><td></td>
          </tr></tfoot>}
        </table>
      </div>
    </section>
  )
}

export default function ControleNotas() {
  const [empresa] = useParam('empresa')
  const [nota] = useParam('nota')
  const [editar] = useParam('editar')
  const mudar = useParamsSet()
  const lista = useApi<RespEmpresa>(`dash/controle-notas?empresa=${encodeURIComponent(empresa)}`)
  const r = lista.data
  const atual = r?.empresa ?? empresa

  if (editar) return <NotaForm chave={editar === 'nova' ? null : editar} empresaPadrao={atual} empresas={r?.empresas.map(e => e.nome) ?? []}
    onSalvo={(ch, emp) => { mudar({ editar: null, nota: ch, empresa: emp }); lista.reload() }} onCancelar={() => mudar({ editar: null })} />

  return (
    <>
      <div className="controls">
        <div className="chips" role="group" aria-label="Empresa">
          {(r?.empresas ?? []).map(e => <button key={e.nome} className="chip" aria-pressed={e.nome === atual} onClick={() => mudar({ empresa: e.nome, nota: null })}>{e.nome} ({int(e.notas)})</button>)}
        </div>
        <button type="button" className="btn small" onClick={() => mudar({ editar: 'nova' })}><Plus size={15} aria-hidden />Nova nota</button>
      </div>
      {nota ? (
        <>
          <button type="button" className="ver-mais" onClick={() => mudar({ nota: null })}><ArrowLeft size={14} aria-hidden /> notas da {atual}</button>
          <ControleDaNota nota={nota} onEditar={() => mudar({ editar: nota })} onExcluida={() => { mudar({ nota: null }); lista.reload() }} />
        </>
      ) : lista.error ? <ErrorState message={lista.error} onRetry={lista.reload} /> : !r ? <Loading rows={6} /> : <ListaNotas r={r} abrir={ch => mudar({ nota: ch })} />}
    </>
  )
}
