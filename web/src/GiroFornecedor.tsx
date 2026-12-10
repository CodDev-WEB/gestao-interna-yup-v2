// Giro e tempo de prateleira por fornecedor, produto a produto (Fornecedores → Giro e prateleira).
import { useMemo, useState } from 'react'
import { useApi } from './api'
import { brl, data, dec, int, pct } from './format'
import { ItemLink } from './ProdutoPainel'
import { type Col, DataTable, Empty, ErrorState, Loading, SearchBox, useParam, useTableState } from './ui'

type Prod = {
  id: number; descricao: string | null; setor: string | null
  fornecedor: { qtd: number; valor: number; compras: number; ultima: string | null; intervalo_dias: number | null; lote_medio: number; custo_unitario: number | null }
  outros_fornecedores_qtd: number
  vendido: { qtd: number; liquido: number; cmv: number; lucro: number; margem_pct: number | null; dias_com_venda: number }
  venda_dia: number; estoque: { qtd: number; valor: number; inicio_qtd: number }
  cobertura_dias: number | null; giro: number | null; giro_anual: number | null; dias_para_girar: number | null
  prateleira_dias: number | null; idade_estoque_dias: number | null; renovar_a_cada_dias: number | null; dias_sem_venda: number | null
  situacao: string; viabilidade: 'manter' | 'rever' | 'tirar'; motivo: string
}
type Resp = { fornecedor: { id: number; nome: string | null }; de: string; ate: string; dias: number; produtos: Prod[]
  total: null | { produtos: number; comprado: number; compras: number; vendido_liquido: number; cmv: number; lucro: number; margem_pct: number | null; estoque_valor: number; giro: number | null; prateleira_dias: number | null; situacoes: Record<string, number>; viabilidade: Record<string, number>; parado_valor: number } }
type Forn = { idfornecedor: number; nome: string | null; total_comprado: number | string }

const SITUACAO: Record<string, { nome: string; cls: string }> = {
  rapido: { nome: 'Sai rápido', cls: 'good' }, normal: { nome: 'Giro normal', cls: 'good' }, lento: { nome: 'Giro lento', cls: 'warn' },
  encalhado: { nome: 'Encalhado', cls: 'bad' }, parado: { nome: 'Parado', cls: 'bad' }, em_falta: { nome: 'Em falta', cls: 'warn' }, inativo: { nome: 'Inativo', cls: 'neutral' },
}
const VIAB: Record<string, { nome: string; cls: string }> = { manter: { nome: 'Vale manter', cls: 'good' }, rever: { nome: 'Rever', cls: 'warn' }, tirar: { nome: 'Não recomprar', cls: 'bad' } }
const dd = (v: number | null) => (v === null ? '—' : `${int(v)} ${v === 1 ? 'dia' : 'dias'}`)

// Valor de cada coluna para ordenar (texto, número ou data).
const CHAVE: Record<string, (p: Prod) => string | number | null> = {
  descricao: p => p.descricao ?? '', comprado: p => p.fornecedor.valor, ultima: p => p.fornecedor.ultima, vendido: p => p.vendido.qtd, liquido: p => p.vendido.liquido,
  cmv: p => p.vendido.cmv, margem: p => p.vendido.margem_pct, venda_dia: p => p.venda_dia, disponivel: p => p.estoque.qtd, estoque: p => p.estoque.valor, giro: p => p.giro,
  prateleira: p => p.prateleira_dias, idade: p => p.idade_estoque_dias, cobertura: p => p.cobertura_dias, renovar: p => p.renovar_a_cada_dias,
  sem_venda: p => p.dias_sem_venda, situacao: p => p.situacao, viabilidade: p => ({ tirar: 0, rever: 1, manter: 2 })[p.viabilidade],
}

export default function GiroFornecedor() {
  const [forn, setForn] = useParam('fornecedor')
  const [meses, setMeses] = useParam('meses', '12')
  const [filtro, setFiltro] = useParam('situacao')
  const [busca, setBusca] = useParam('busca')
  const t = useTableState('liquido')
  const [ver, setVer] = useState(false)
  const lista = useApi<{ rows: Forn[] }>('dash/fornecedores?limit=200&offset=0&ordem=total_comprado&dir=desc')
  const { data: r, error, loading, reload } = useApi<Resp>(forn ? `dash/giro-fornecedor?fornecedor=${forn}&meses=${meses}` : null)

  const linhas = useMemo(() => {
    if (!r) return []
    const q = busca.trim().toLowerCase()
    let l = r.produtos.filter(p => (!filtro || p.situacao === filtro || p.viabilidade === filtro) && (!q || `${p.id} ${p.descricao ?? ''}`.toLowerCase().includes(q)))
    const f = CHAVE[t.sort] ?? CHAVE.liquido, s = t.dir === 'asc' ? 1 : -1
    l = [...l].sort((a, b) => { const x = f(a), y = f(b); if (x === null && y === null) return 0; if (x === null) return 1; if (y === null) return -1; return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'pt-BR', { numeric: true })) * s })
    return l
  }, [r, filtro, busca, t.sort, t.dir])
  const pagina = linhas.slice((t.page - 1) * t.pageSize, t.page * t.pageSize)

  const cols: Col<Prod>[] = [
    { key: 'descricao', label: 'Produto', wrap: true, sort: true, tipo: 'texto', render: p => <><ItemLink id={p.id}>{p.id} · {p.descricao ?? `Item ${p.id}`}</ItemLink><small>{p.setor ?? 'Sem setor'}{p.outros_fornecedores_qtd > 0 ? ` · +${dec(p.outros_fornecedores_qtd)} un. de outros fornecedores` : ''}</small></> },
    { key: 'disponivel', label: 'Disponível em estoque', right: true, sort: true, tipo: 'numero', render: p => p.estoque.qtd > 0
      ? <><b>{dec(p.estoque.qtd)} un.</b><small>{brl(p.estoque.valor)} a custo</small></>
      : <><span className="pill bad">Sem estoque</span>{p.estoque.qtd < 0 ? <small>saldo no ERP: {dec(p.estoque.qtd)} un.</small> : null}</> },
    { key: 'comprado', label: 'Comprado deste fornecedor', right: true, sort: true, tipo: 'numero', render: p => <>{brl(p.fornecedor.valor)}<small>{dec(p.fornecedor.qtd)} un. em {int(p.fornecedor.compras)} {p.fornecedor.compras === 1 ? 'compra' : 'compras'}{p.fornecedor.custo_unitario !== null ? ` · ${brl(p.fornecedor.custo_unitario)}/un.` : ''}</small></> },
    { key: 'ultima', label: 'Última compra', right: true, sort: true, tipo: 'data', render: p => <>{data(p.fornecedor.ultima)}<small>{p.fornecedor.intervalo_dias !== null ? `compra a cada ${dd(p.fornecedor.intervalo_dias)}` : 'uma compra'}</small></> },
    { key: 'vendido', label: 'Vendido', right: true, sort: true, tipo: 'numero', render: p => <>{dec(p.vendido.qtd)} un.<small>em {int(p.vendido.dias_com_venda)} dias com venda</small></> },
    { key: 'liquido', label: 'Venda líquida', right: true, sort: true, tipo: 'numero', className: 'money', render: p => brl(p.vendido.liquido) },
    { key: 'cmv', label: 'Custo do giro (CMV)', right: true, sort: true, tipo: 'numero', className: 'money', render: p => <>{brl(p.vendido.cmv)}<small>lucro {brl(p.vendido.lucro)}</small></> },
    { key: 'margem', label: 'Margem', right: true, sort: true, tipo: 'numero', render: p => <span className={p.vendido.margem_pct !== null && p.vendido.margem_pct < 15 ? 'down' : ''}>{pct(p.vendido.margem_pct)}</span> },
    { key: 'venda_dia', label: 'Venda por dia', right: true, sort: true, tipo: 'numero', extra: true, render: p => dec(p.venda_dia) },
    { key: 'giro', label: 'Giro', right: true, sort: true, tipo: 'numero', render: p => <>{p.giro === null ? '—' : `${dec(p.giro)}×`}<small>{p.dias_para_girar !== null ? `gira a cada ${dd(p.dias_para_girar)}` : ''}</small></> },
    { key: 'prateleira', label: 'Tempo de prateleira', right: true, sort: true, tipo: 'numero', render: p => <>{dd(p.prateleira_dias)}<small>da entrada até a venda</small></> },
    { key: 'idade', label: 'Idade do estoque', right: true, sort: true, tipo: 'numero', extra: true, render: p => <>{dd(p.idade_estoque_dias)}<small>há quanto tempo o que sobrou entrou</small></> },
    { key: 'cobertura', label: 'Estoque dura', right: true, sort: true, tipo: 'numero', render: p => dd(p.cobertura_dias) },
    { key: 'renovar', label: 'Renovar a cada', right: true, sort: true, tipo: 'numero', render: p => <>{dd(p.renovar_a_cada_dias)}<small>{p.fornecedor.lote_medio ? `lote de ${dec(p.fornecedor.lote_medio)} un.` : ''}</small></> },
    { key: 'sem_venda', label: 'Dias sem venda', right: true, sort: true, tipo: 'numero', extra: true, render: p => p.dias_sem_venda === null ? '—' : int(p.dias_sem_venda) },
    { key: 'viabilidade', label: 'Viabilidade', sort: true, tipo: 'numero', wrap: true, render: p => <><span className={`pill ${VIAB[p.viabilidade].cls}`}>{VIAB[p.viabilidade].nome}</span> <span className={`pill ${SITUACAO[p.situacao]?.cls ?? ''}`}>{SITUACAO[p.situacao]?.nome ?? p.situacao}</span><small>{p.motivo}</small></> },
  ]
  const tt = r?.total

  return (
    <>
      <div className="controls">
        <label className="pager-size">Fornecedor
          <select className="select" value={forn} onChange={e => setForn(e.target.value)} aria-label="Fornecedor">
            <option value="">Escolha um fornecedor…</option>
            {(lista.data?.rows ?? []).map(f => <option key={f.idfornecedor} value={f.idfornecedor}>{f.nome ?? `Pessoa ${f.idfornecedor}`} — {brl(f.total_comprado)}</option>)}
          </select>
        </label>
        <div className="chips" role="group" aria-label="Período">
          {['3', '6', '12'].map(m => <button key={m} className="chip" aria-pressed={meses === m} onClick={() => setMeses(m)}>Últimos {m} meses</button>)}
        </div>
        <button type="button" className="ver-mais" onClick={() => setVer(v => !v)} aria-expanded={ver}>{ver ? 'esconder' : 'como é calculado'}</button>
      </div>
      {ver && (
        <div className="custos-formulas">
          <h4>Giro e custo do giro</h4><p>Custo do giro = custo (CMV) do que foi vendido no período. Giro = CMV ÷ estoque médio a custo (média entre o estoque do início e o de hoje): quantas vezes o estoque “virou” no período. Gira a cada = dias do período ÷ giro.</p>
          <h4>Tempo de prateleira</h4><p>Cada unidade vendida sai do lote mais antigo (primeiro que entra, primeiro que sai). Tempo de prateleira = média dos dias entre a entrada do lote e a venda. O estoque que já existia no início do período conta como entrado no primeiro dia, então o tempo dele é o mínimo. Idade do estoque = há quantos dias, em média, entrou o que ainda está na prateleira.</p>
          <h4>Estoque dura e renovar a cada</h4><p>Estoque dura = estoque de hoje ÷ venda média por dia. Renovar a cada = lote médio comprado deste fornecedor ÷ venda por dia (de quanto em quanto tempo o estoque acaba e precisa de nova compra). “Compra a cada” mostra o intervalo real entre as compras.</p>
          <h4>Viabilidade</h4><p>Não recomprar: parado (sem venda no período com estoque) ou encalhado (estoque para mais de 180 dias ou 90 dias sem venda). Rever: giro lento (91–180 dias de estoque), margem abaixo de 15% ou vendeu muito pouco. Vale manter: o resto. Venda e custo são do produto inteiro, mesmo quando também veio de outro fornecedor.</p>
        </div>
      )}
      {!forn ? <Empty>Escolha um fornecedor para ver o giro de cada produto.</Empty> : error ? <ErrorState message={error} onRetry={reload} /> : !r ? <Loading rows={8} /> : !tt ? <Empty>Nenhuma compra deste fornecedor no período.</Empty> : (
        <div aria-busy={loading || undefined}>
          <h2 className="fech-sub">{r.fornecedor.nome ?? `Fornecedor ${r.fornecedor.id}`} · {data(r.de)} a {data(r.ate)} ({int(r.dias)} dias)</h2>
          <div className="custos-kpis">
            <div><span>Comprado no período</span><b>{brl(tt.comprado)}</b><small>{int(tt.compras)} notas · {int(tt.produtos)} produtos</small></div>
            <div><span>Venda líquida</span><b>{brl(tt.vendido_liquido)}</b><small>custo do giro {brl(tt.cmv)} · margem {pct(tt.margem_pct)}</small></div>
            <div><span>Giro do fornecedor</span><b>{tt.giro === null ? '—' : `${dec(tt.giro)}×`}</b><small>prateleira média {dd(tt.prateleira_dias)}</small></div>
            <div><span>Estoque hoje</span><b>{brl(tt.estoque_valor)}</b><small>{brl(tt.parado_valor)} parado ou encalhado</small></div>
          </div>
          <div className="controls">
            <div className="chips" role="group" aria-label="Filtrar">
              <button className="chip" aria-pressed={!filtro} onClick={() => setFiltro('')}>Todos ({int(tt.produtos)})</button>
              {(['tirar', 'rever', 'manter'] as const).map(v => tt.viabilidade[v] ? <button key={v} className="chip" aria-pressed={filtro === v} onClick={() => setFiltro(v)}>{VIAB[v].nome} ({int(tt.viabilidade[v])})</button> : null)}
              {Object.entries(SITUACAO).map(([k, s]) => tt.situacoes[k] ? <button key={k} className="chip" aria-pressed={filtro === k} onClick={() => setFiltro(k)}>{s.nome} ({int(tt.situacoes[k])})</button> : null)}
            </div>
            <SearchBox value={busca} onChange={setBusca} placeholder="Buscar produto ou código" />
          </div>
          {linhas.length === 0 ? <Empty>Nenhum produto com esses filtros.</Empty> : (
            <DataTable busy={loading} caption="Giro e prateleira por produto" cols={cols} rows={pagina} total={linhas.length} page={t.page} pageSize={t.pageSize} onPage={t.onPage} onPageSize={t.onPageSize} sort={t.sort} dir={t.dir} onSort={t.onSort} rowKey={p => String(p.id)} />
          )}
        </div>
      )}
    </>
  )
}
