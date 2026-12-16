// Auditoria de bonificação: cada nota de bonificação ao lado da nota faturada do mesmo fornecedor.
// Mostra a diluição (custo correto), se foi lançada do jeito certo no ERP, a validade e a saída dos itens bonificados.

import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { CalendarClock, ChevronDown, ChevronRight, CircleAlert, Gift, Package, Percent, Receipt, TrendingDown, TriangleAlert } from 'lucide-react'
import { useApi } from '../api'
import { brl, data as fmtData, dec, int, pct } from '../format'
import { Empty, ErrorState, Loading, Metric, PageHead, Tabs } from '../ui'
import { registrarExportacaoCompleta } from '../exportar'

type Sinal = { nivel: 'erro' | 'atencao' | 'info'; codigo: string; texto: string; item?: string; impacto?: number; acao?: string }
type Item = {
  id: string; idmercadoriavariacao: number | null; descricao: string; classe: string | null; mesmo_produto: boolean; so_bonificado: boolean
  qtd_faturada: number; qtd_bonificada: number; valor_pago: number; valor_bonificado: number
  custo_nota: number | null; custo_faturado: number | null; custo_bonificado_lancado: number; custo_diluido: number; custo_erp: number | null; desconto_pct: number | null
  validade_faturado: string | null; validade_bonificado: string | null; lotes_faturado: string[]; lotes_bonificado: string[]; dias_para_vencer: number | null
  venda_dia: number; dias_para_vender: number | null; vendido_desde: number; estoque: number
}
type Nota = { id: number; numero: string | null; data: string; modelo?: string | null }
type Evento = {
  chave: string; data: string; idfornecedor: number; fornecedor: string; faturada: Nota | null
  bonificacoes: (Nota & { natureza: number | null; como_compra: boolean; na_faturada: boolean })[]
  valor_faturado: number; valor_bonificado: number; bonificacao_pct: number | null; valor_outro_produto: number; rateio_pct: number
  itens_bonificados: number; itens_mesmo_produto: number; itens_outro_produto: number; custo_indevido: number
  nivel: 'erro' | 'atencao' | 'ok'; sinais: Sinal[]; itens: Item[]
}
type Total = { eventos: number; valor_faturado: number; valor_bonificado: number; bonificacao_pct: number | null; com_erro: number; com_atencao: number; ok: number; custo_indevido: number; lancadas_como_compra: number; validade_problema: number; sem_saida: number }
type Res = { de: string; ate: string; ratear: boolean; eventos: Evento[]; total: Total }
type Forn = { idfornecedor: number; nome: string | null }
type Inflado = {
  id: number; descricao: string; fornecedor: string; bonificacoes_custo: number; custo_a_mais_lancado: number; unidades_bonificadas: number; ultima_bonificacao: string | null
  custo_medio_erp: number | null; custo_medio_correto: number | null; inflado_unidade: number; inflado_pct: number | null
  estoque: number; valor_inflado_estoque: number; saidas_desde: number; lucro_nao_mostrado: number
}
type ResInflado = { desde: string; itens: Inflado[]; total: { itens: number; ainda_inflados: number; abaixo: number; custo_lancado_bonificacoes: number; custo_a_mais_lancado: number; valor_inflado_estoque: number; lucro_nao_mostrado: number } }
type Aba = 'notas' | 'custo'
type Filtro = 'todos' | 'erro' | 'validade' | 'sem_saida' | 'outro'

const hoje = () => new Date(Date.now() - 3 * 3_600_000).toISOString().slice(0, 10)
const menos = (d: string, k: number) => new Date(Date.parse(`${d}T12:00:00Z`) - k * 86_400_000).toISOString().slice(0, 10)
const NIVEL = { erro: 'Problema', atencao: 'Atenção', ok: 'OK' } as const
const SINAL_ROT: Record<string, string> = {
  natureza: 'Lançada como compra', custo_bonificado: 'Bonificação com custo', custo_nao_diluido: 'Custo não diluído', sem_faturada: 'Sem nota faturada',
  sem_fornecedor: 'Sem fornecedor', outro_produto: 'Produto diferente', validade_menor: 'Validade menor', validade_curta: 'Validade curta',
  vence_antes: 'Vence antes de vender', sem_saida: 'Item sem saída', lote_diferente: 'Lote diferente', sem_cadastro: 'Sem produto vinculado', valor_diferente: 'Preço diferente da compra',
}
/** Por que cada tipo de sinal importa (aparece no topo de cada grupo). */
const EXPLICA: Record<string, string> = {
  natureza: 'Bonificação é mercadoria que a loja recebe sem pagar. Lançada como COMPRA, o ERP cria uma conta a pagar que não existe e dá custo cheio aos itens; o custo médio sobe e o lucro das vendas aparece menor do que é.',
  custo_bonificado: 'O custo médio é a média do que a loja pagou por unidade. Unidade bonificada com custo entra na média como se tivesse sido paga, então o custo fica acima do real e a margem dos relatórios fica abaixo do real.',
  custo_nao_diluido: 'A bonificação entrou sem custo, mas o custo médio do item não ficou no valor diluído. Pode ter havido ajuste manual ou outra entrada no meio.',
  sem_faturada: 'Sem a nota de compra ligada, não dá para saber quanto foi pago pelo pacote todo nem calcular o desconto real da bonificação.',
  sem_fornecedor: 'Nota no cadastro genérico some das compras do fornecedor e não pode ser comparada com a compra que a originou.',
  sem_cadastro: 'Linha de nota sem produto vinculado não movimenta o estoque do item: o sistema mostra menos estoque do que há e o custo não é diluído.',
  validade_curta: 'Bonificação perto do vencimento pode virar perda antes de ser vendida; a vantagem da bonificação some.',
  validade_menor: 'Quando a bonificação vem num lote mais velho que a compra, o fornecedor está usando a bonificação para escoar estoque perto do vencimento.',
  vence_antes: 'No ritmo atual de vendas, a loja não consegue vender tudo antes do vencimento. O que sobrar vira perda.',
  sem_saida: 'Item sem venda não vira dinheiro: a bonificação fica parada no estoque e ocupa espaço.',
  lote_diferente: 'Lotes diferentes do mesmo produto precisam ser separados para vender primeiro o que vence antes.',
  valor_diferente: 'O valor por unidade na nota de bonificação deveria ser o mesmo da compra. Diferente disso, o valor bonificado (e o desconto calculado por ele) não corresponde à realidade.',
  outro_produto: 'Brinde ou produto diferente do comprado: não dilui o custo de nenhum item comprado, a menos que seja rateado.',
}
const VALIDADE = new Set(['validade_menor', 'validade_curta', 'vence_antes'])
const nf = (n: Nota) => `NF ${n.numero ?? n.id}`

function situacaoValidade(i: Item) {
  if (!i.qtd_bonificada) return null
  if (i.dias_para_vencer === null) return { cls: '', txt: 'sem validade' }
  if (i.dias_para_vencer < 0) return { cls: 'bon-ruim', txt: 'vencida / errada' }
  if (i.dias_para_vender !== null && i.dias_para_vender > i.dias_para_vencer) return { cls: 'bon-ruim', txt: `vende em ${int(i.dias_para_vender)} d` }
  if (i.dias_para_vencer < 90) return { cls: 'bon-alerta', txt: `${int(i.dias_para_vencer)} d` }
  return { cls: 'bon-bom', txt: `${int(i.dias_para_vencer)} d` }
}

export default function Bonificacao() {
  const [de, setDe] = useState(() => menos(hoje(), 89))
  const [ate, setAte] = useState(hoje)
  const [forn, setForn] = useState('')
  const [ratear, setRatear] = useState(true)
  const [filtro, setFiltro] = useState<Filtro>('todos')
  const [aba, setAba] = useState<Aba>('notas')
  const [aberto, setAberto] = useState<Set<string>>(new Set())
  const lista = useApi<{ rows: Forn[] }>('dash/fornecedores?limit=200&offset=0&ordem=nome&dir=asc')
  const qs = `de=${de}&ate=${ate}${forn ? `&fornecedor=${forn}` : ''}${ratear ? '' : '&ratear=0'}`
  const { data: r, error, loading, reload } = useApi<Res>(aba === 'notas' ? `dash/bonificacao?${qs}` : null)

  const eventos = useMemo(() => (r?.eventos ?? []).filter(e =>
    filtro === 'todos' ? true
      : filtro === 'erro' ? e.nivel === 'erro'
      : filtro === 'validade' ? e.sinais.some(s => VALIDADE.has(s.codigo))
      : filtro === 'sem_saida' ? e.sinais.some(s => s.codigo === 'sem_saida')
      : e.itens_outro_produto > 0), [r, filtro])

  useEffect(() => registrarExportacaoCompleta('bonificacao', async () => ({
    colunas: [
      { chave: 'data', titulo: 'Entrada', tipo: 'data' }, { chave: 'fornecedor', titulo: 'Fornecedor', tipo: 'texto' },
      { chave: 'faturada', titulo: 'Nota faturada', tipo: 'texto' }, { chave: 'bonificacao', titulo: 'Nota bonificação', tipo: 'texto' },
      { chave: 'produto', titulo: 'Produto', tipo: 'texto' }, { chave: 'qf', titulo: 'Qtd faturada', tipo: 'numero' }, { chave: 'qb', titulo: 'Qtd bonificada', tipo: 'numero' },
      { chave: 'vc', titulo: 'Valor de compra', tipo: 'moeda' }, { chave: 'vcu', titulo: 'Compra por unidade', tipo: 'moeda' }, { chave: 'vbo', titulo: 'Valor bonificado', tipo: 'moeda' }, { chave: 'vbu', titulo: 'Bonificado por unidade', tipo: 'moeda' }, { chave: 'vpct', titulo: 'Bonificado sobre a compra %', tipo: 'pct' },
      { chave: 'qt', titulo: 'Qtd total (F + B)', tipo: 'numero' }, { chave: 'vdil', titulo: 'Valor faturado ÷ qtd total', tipo: 'moeda' }, { chave: 'desc', titulo: 'Desconto %', tipo: 'pct' }, { chave: 'cf', titulo: 'Custo faturado', tipo: 'moeda' }, { chave: 'cd', titulo: 'Custo diluído c/ impostos', tipo: 'moeda' },
      { chave: 'ce', titulo: 'Custo lançado no ERP', tipo: 'moeda' }, { chave: 'cb', titulo: 'Custo lançado na bonificação', tipo: 'moeda' },
      { chave: 'vf', titulo: 'Validade faturado', tipo: 'data' }, { chave: 'vb', titulo: 'Validade bonificado', tipo: 'data' },
      { chave: 'vd', titulo: 'Venda/dia', tipo: 'numero' }, { chave: 'vendido', titulo: 'Vendido desde a entrada', tipo: 'numero' },
      { chave: 'sinais', titulo: 'Sinais', tipo: 'texto' }, { chave: 'detalhe', titulo: 'O que aconteceu e como corrigir', tipo: 'texto' },
    ],
    linhas: eventos.flatMap(e => e.itens.filter(i => i.qtd_bonificada > 0).map(i => ({
      data: e.data, fornecedor: e.fornecedor, faturada: e.faturada ? nf(e.faturada) : 'não encontrada', bonificacao: e.bonificacoes.map(nf).join(', '),
      produto: i.descricao, qf: i.qtd_faturada, qb: i.qtd_bonificada, qt: i.qtd_faturada + i.qtd_bonificada, vdil: i.qtd_faturada > 0 ? i.valor_pago / (i.qtd_faturada + i.qtd_bonificada) : null, vc: i.valor_pago || null, vcu: i.custo_nota, vbo: i.valor_bonificado, vbu: i.qtd_bonificada ? i.valor_bonificado / i.qtd_bonificada : null, vpct: i.valor_pago ? i.valor_bonificado * 100 / i.valor_pago : null, desc: i.desconto_pct, cf: i.custo_faturado, cd: i.custo_diluido, ce: i.custo_erp, cb: i.custo_bonificado_lancado,
      vf: i.validade_faturado, vb: i.validade_bonificado, vd: i.venda_dia, vendido: i.vendido_desde,
      sinais: e.sinais.filter(s => s.item === i.id).map(s => SINAL_ROT[s.codigo] ?? s.codigo).join(', '),
      detalhe: e.sinais.filter(s => s.item === i.id || (!s.item && s.codigo === 'natureza')).map(s => `${s.texto}${s.acao ? ` Como corrigir: ${s.acao}` : ''}`).join(' | '),
    }))),
  })), [eventos])

  // O detalhe aberto ocupa só a largura visível da tabela (que rola para o lado no celular), sem alargá-la.
  const caixa = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = caixa.current; if (!el) return
    const ro = new ResizeObserver(() => el.style.setProperty('--bon-w', `${el.clientWidth}px`)); ro.observe(el)
    return () => ro.disconnect()
  }, [eventos.length > 0])
  const alternar = (k: string) => setAberto(a => { const n = new Set(a); if (n.has(k)) n.delete(k); else n.add(k); return n })
  const t = r?.total
  const chip = (id: Filtro, txt: string, n?: number) => <button type="button" className="chip" aria-pressed={filtro === id} onClick={() => setFiltro(id)}>{txt}{n !== undefined && <span className="count">{int(n)}</span>}</button>

  return (
    <>
      <PageHead section="Estoque" title="Auditoria de bonificação" tabs={<Tabs abas label="Visão" value={aba} onChange={setAba} options={[{ id: 'notas', label: 'Notas de bonificação' }, { id: 'custo', label: 'Custo médio inflado' }]} />}>
        Cada nota de bonificação ao lado da nota faturada do mesmo fornecedor: quanto a bonificação baixa o custo (diluição), se foi lançada do jeito certo, a validade e a saída dos itens.
      </PageHead>

      <div className="toolbar bon-filtros" data-exportar="nao">
        {aba === 'notas' && <><label>De <input type="date" value={de} max={ate} onChange={e => e.target.value && setDe(e.target.value)} /></label>
        <label>Até <input type="date" value={ate} min={de} onChange={e => e.target.value && setAte(e.target.value)} /></label></>}
        <label>Fornecedor
          <select value={forn} onChange={e => setForn(e.target.value)}>
            <option value="">Todos</option>
            {(lista.data?.rows ?? []).map(f => <option key={f.idfornecedor} value={f.idfornecedor}>{f.nome || `Fornecedor ${f.idfornecedor}`}</option>)}
          </select>
        </label>
        <label className="bon-check"><input type="checkbox" checked={ratear} onChange={e => setRatear(e.target.checked)} /> Ratear brinde no valor pago da nota faturada</label>
      </div>

      {aba === 'custo' ? <CustoInflado forn={forn} ratear={ratear} /> : error ? <ErrorState message={error} onRetry={reload} /> : !r ? <Loading /> : <>
        <div className="metrics">
          <Metric icon={<Gift size={18} />} tone="purple" label="Bonificações" value={int(t!.eventos)} detail={`${brl(t!.valor_bonificado)} em mercadoria`} />
          <Metric icon={<Percent size={18} />} tone="green" label="Bonificação média" value={pct(t!.bonificacao_pct, 2)} detail={`sobre ${brl(t!.valor_faturado)} faturado`} />
          <Metric icon={<Receipt size={18} />} tone="red" label="Lançadas como compra" value={int(t!.lancadas_como_compra)} detail={`${brl(t!.custo_indevido)} de custo que a loja não pagou`} />
          <Metric icon={<CalendarClock size={18} />} tone="gold" label="Problema de validade" value={int(t!.validade_problema)} detail="validade curta, menor que a faturada ou vence antes de vender" onClick={() => setFiltro(filtro === 'validade' ? 'todos' : 'validade')} pressed={filtro === 'validade'} />
        </div>

        {t!.lancadas_como_compra > 0 && <div className="notice error bon-aviso" role="note"><TriangleAlert size={18} aria-hidden /><div>
          <strong>{t!.lancadas_como_compra === t!.eventos ? 'Todas as bonificações do período foram lançadas' : `${int(t!.lancadas_como_compra)} de ${int(t!.eventos)} bonificações foram lançadas`} com a natureza COMPRA.</strong>{' '}
          Assim o ERP gera conta a pagar e dá custo cheio à mercadoria bonificada, e o custo médio sobe sem a loja ter pago. O certo é a natureza BONIFICAÇÃO (dentro ou fora do estado), que entra no estoque sem financeiro e sem custo; aí o próprio custo médio dilui.
        </div></div>}

        <div className="chips bon-chips" data-exportar="nao" role="group" aria-label="Mostrar">
          {chip('todos', 'Todas', t!.eventos)}{chip('erro', 'Com problema', t!.com_erro)}{chip('validade', 'Validade', t!.validade_problema)}{chip('sem_saida', 'Sem saída', t!.sem_saida)}{chip('outro', 'Produto diferente', r.eventos.filter(e => e.itens_outro_produto > 0).length)}
        </div>

        {loading && <p className="muted bon-hint">Atualizando…</p>}
        {!eventos.length ? <Empty>Nenhuma nota de bonificação {filtro === 'todos' ? 'no período' : 'com esse filtro'}.</Empty> :
          <div className="table-wrap" ref={caixa} data-exportar-completo="bonificacao" data-exportar-titulo="Itens bonificados">
            <table className="bon-tabela" data-ordenar="nao">
              <caption className="sr-only">Bonificações do período</caption>
              <thead><tr><th /><th>Entrada</th><th>Fornecedor</th><th>Notas</th><th className="r">Valor de compra</th><th className="r">Valor bonificado</th><th className="r">% bonif.</th><th className="r">Itens</th><th className="r">Custo indevido</th><th>Situação</th></tr></thead>
              <tbody>{eventos.map(e => {
                const ab = aberto.has(e.chave)
                return <Fragment key={e.chave}>
                  <tr className={`bon-ev bon-${e.nivel}`} onClick={() => alternar(e.chave)}>
                    <td><button type="button" className="icon-btn" aria-expanded={ab} aria-label={ab ? 'Fechar detalhes' : 'Ver detalhes'} onClick={ev => { ev.stopPropagation(); alternar(e.chave) }}>{ab ? <ChevronDown size={16} /> : <ChevronRight size={16} />}</button></td>
                    <td>{fmtData(e.data)}</td>
                    <td className="wrap">{e.fornecedor}</td>
                    <td className="wrap"><small>Faturada: {e.faturada ? `${nf(e.faturada)} (${fmtData(e.faturada.data)})` : <span className="bon-ruim">não encontrada</span>}</small>
                      <small>Bonificação: {e.bonificacoes.map(b => `${nf(b)}${b.na_faturada ? ' (na própria nota)' : ''}`).join(', ')}</small></td>
                    <td className="r money">{e.faturada ? brl(e.valor_faturado) : '—'}</td>
                    <td className="r money">{brl(e.valor_bonificado)}</td>
                    <td className="r">{pct(e.bonificacao_pct, 2)}</td>
                    <td className="r bon-n-itens">{int(e.itens_bonificados)}<small>{e.itens_mesmo_produto} iguais</small>{e.itens_outro_produto > 0 && <small>{e.itens_outro_produto} {e.itens_outro_produto === 1 ? 'outro' : 'outros'}</small>}</td>
                    <td className="r money">{e.custo_indevido > 0 ? <span className="bon-ruim">{brl(e.custo_indevido)}</span> : '—'}</td>
                    <td><span className={`bon-tag bon-tag-${e.nivel}`}>{NIVEL[e.nivel]}</span>
                      <small>{[...new Set(e.sinais.filter(s => s.nivel !== 'info').map(s => SINAL_ROT[s.codigo] ?? s.codigo))].join(' · ')}</small></td>
                  </tr>
                  {ab && <tr className="bon-det"><td colSpan={10}><Detalhe e={e} ratear={r.ratear} /></td></tr>}
                </Fragment>
              })}</tbody>
            </table>
          </div>}

        <details className="bon-legenda" data-exportar="nao">
          <summary>Como a auditoria calcula</summary>
          <ul>
            <li><b>Par de notas:</b> a nota de bonificação é ligada à nota faturada do mesmo fornecedor (cadastros unificados contam como um), de 4 dias antes a 4 dias depois, com mais produtos em comum. Bonificação dentro da própria nota faturada fica com ela.</li>
            <li><b>Mesmo produto:</b> quantidade total = faturada + bonificada; <b>valor faturado ÷ quantidade total</b> = quanto cada unidade custou de verdade. Ex.: 10 pagas a R$ 100 (R$ 1.000) + 2 bonificadas → 10 + 2 = 12 → R$ 1.000 ÷ 12 = R$ 83,33. Desconto = bonificadas ÷ total (2 ÷ 12 = 16,7%). O <b>custo diluído c/ impostos</b> faz a mesma conta com o custo que o ERP deu à compra (impostos e frete).</li>
            <li><b>Produto diferente</b> (brinde, amostra, outro item): com o rateio ligado, o valor pago na nota faturada se divide entre os itens faturados e o brinde, na proporção do valor de cada um na nota. O brinde fica com a parte dele e os faturados ficam um pouco mais baratos. Sem rateio, ou quando a bonificação veio sem nota faturada, o brinde custa zero.</li>
            <li><b>Custo faturado</b> é o custo que o ERP deu às linhas faturadas (com impostos e frete). <b>Custo lançado no ERP</b> é a média de faturado + bonificado como foi lançado. <b>Custo indevido</b> é o custo que entrou nas linhas bonificadas.</li>
            <li><b>Validade:</b> bonificação vencida ou com validade errada, com menos de 90 dias, mais de 30 dias menor que a do faturado, ou que vence antes de vender faturado + bonificado no ritmo dos últimos 90 dias.</li>
            <li><b>Sem saída:</b> item bonificado sem venda nos últimos 90 dias e sem venda desde a entrada.</li>
          </ul>
        </details>
      </>}
    </>
  )
}

function Detalhe({ e, ratear }: { e: Evento; ratear: boolean }) {
  const [todos, setTodos] = useState(false)
  const itens = todos ? e.itens : e.itens.filter(i => i.qtd_bonificada > 0)
  const soma = (f: (i: Item) => number) => itens.reduce((a, i) => a + f(i), 0)
  const ordem = { erro: 0, atencao: 1, info: 2 }
  // Sinais agrupados por tipo: o mais grave primeiro e, no mesmo nível, o de maior impacto em R$.
  const grupos = useMemo(() => {
    const m = new Map<string, { codigo: string; nivel: Sinal['nivel']; lista: Sinal[]; impacto: number; acoes: string[] }>()
    for (const x of e.sinais) {
      const g = m.get(x.codigo) ?? { codigo: x.codigo, nivel: x.nivel, lista: [], impacto: 0, acoes: [] }
      if (ordem[x.nivel] < ordem[g.nivel]) g.nivel = x.nivel
      g.lista.push(x); g.impacto += x.impacto ?? 0
      if (x.acao && !g.acoes.includes(x.acao)) g.acoes.push(x.acao)
      m.set(x.codigo, g)
    }
    for (const g of m.values()) g.lista.sort((a, b) => (b.impacto ?? 0) - (a.impacto ?? 0))
    return [...m.values()].sort((a, b) => ordem[a.nivel] - ordem[b.nivel] || b.impacto - a.impacto)
  }, [e.sinais])
  return (
    <div className="bon-detalhe">
      <dl className="bon-resumo">
        <div><dt>Valor de compra (nota faturada)</dt><dd>{e.faturada ? brl(e.valor_faturado) : 'sem nota faturada'}</dd></div>
        <div><dt>Valor bonificado</dt><dd>{brl(e.valor_bonificado)}</dd></div>
        <div><dt>Bonificado sobre a compra</dt><dd>{pct(e.bonificacao_pct, 2)}</dd></div>
        <div><dt>Mesmo produto · outro produto</dt><dd>{brl(e.valor_bonificado - e.valor_outro_produto)} · {brl(e.valor_outro_produto)}</dd></div>
      </dl>
      <div className="bon-grupos">{grupos.map(g => (
        <section key={g.codigo} className={`bon-grupo bon-g-${g.nivel}`} aria-label={SINAL_ROT[g.codigo] ?? g.codigo}>
          <header>
            {g.nivel === 'info' ? <CircleAlert size={16} aria-hidden /> : <TriangleAlert size={16} aria-hidden />}
            <strong>{SINAL_ROT[g.codigo] ?? g.codigo}</strong>
            <span className={`bon-tag bon-tag-${g.nivel === 'info' ? 'ok' : g.nivel}`}>{g.nivel === 'erro' ? 'Erro' : g.nivel === 'atencao' ? 'Atenção' : 'Informação'}</span>
            {g.lista.length > 1 && <span className="muted">{g.lista.length} ocorrências</span>}
            {g.impacto > 0.005 && <span className="bon-impacto">Impacto: {brl(g.impacto)}</span>}
          </header>
          {EXPLICA[g.codigo] && <p className="bon-porque"><b>Por que importa:</b> {EXPLICA[g.codigo]}</p>}
          <ol className="bon-ocorr">{g.lista.map((x, k) => <li key={k}>{x.texto}{x.impacto !== undefined && x.impacto > 0.005 && g.lista.length > 1 && <span className="bon-impacto-li"> · {brl(x.impacto)}</span>}
            {g.acoes.length > 1 && x.acao && <span className="bon-acao-li"><b>Como corrigir:</b> {x.acao}</span>}</li>)}</ol>
          {g.acoes.length === 1 && <p className="bon-acao"><b>Como corrigir:</b> {g.acoes[0]}</p>}
        </section>))}</div>
      {e.valor_outro_produto > 0 && <p className="muted bon-hint">Brinde/outro produto: {brl(e.valor_outro_produto)} {ratear && e.faturada ? `com o rateio, o valor pago se divide entre faturados e brinde: o custo dos faturados cai ${pct(e.rateio_pct, 2)} e o brinde fica com a parte dele.` : 'com custo zero, sem rateio.'}</p>}
      <div className="table-wrap"><table className="bon-itens">
        <caption className="sr-only">Itens</caption>
        <thead><tr><th>Produto</th><th className="r">Qtd comprada</th><th className="r">Valor de compra</th><th className="r">Qtd bonificada</th><th className="r">Valor bonificado</th><th className="r">Qtd total (F + B)</th><th className="r" title="Valor faturado do item dividido pela quantidade total (faturada + bonificada)">Valor faturado ÷ qtd total</th><th className="r">Desconto</th><th className="r">Custo faturado</th><th className="r" title="Mesma divisão usando o custo que o ERP deu à compra (com impostos e frete); com rateio, o brinde também entra">Custo diluído c/ impostos</th><th className="r">Lançado no ERP</th><th>Validade fat. → bonif.</th><th>Vence em</th><th className="r">Venda/dia</th><th className="r">Vendido desde</th></tr></thead>
        <tbody>{itens.map(i => {
          const v = situacaoValidade(i), dif = i.custo_erp !== null && i.custo_diluido > 0 ? i.custo_erp - i.custo_diluido : i.custo_erp !== null && i.so_bonificado ? i.custo_erp : null
          return <tr key={i.id}>
            <td className="wrap">{i.descricao}<small>{i.so_bonificado ? 'só na bonificação' : i.mesmo_produto ? 'faturado e bonificado' : 'só faturado'}{i.classe ? ` · curva ${i.classe}` : ''}{i.lotes_bonificado.length ? ` · lote bonif. ${i.lotes_bonificado.join(', ')}` : ''}</small></td>
            <td className="r">{i.qtd_faturada ? dec(i.qtd_faturada) : '—'}</td>
            <td className="r money">{i.valor_pago ? <>{brl(i.valor_pago)}{i.custo_nota !== null && <small>{brl(i.custo_nota)}/un</small>}</> : '—'}</td>
            <td className="r">{i.qtd_bonificada ? <b>{dec(i.qtd_bonificada)}</b> : '—'}</td>
            <td className="r money">{i.qtd_bonificada ? <>{brl(i.valor_bonificado)}<small>{brl(i.valor_bonificado / i.qtd_bonificada)}/un</small>{i.valor_pago > 0 && <small>{pct(i.valor_bonificado * 100 / i.valor_pago, 1)} da compra</small>}</> : '—'}</td>
            <td className="r">{i.qtd_faturada && i.qtd_bonificada ? <>{dec(i.qtd_faturada + i.qtd_bonificada)}<small>{dec(i.qtd_faturada)} + {dec(i.qtd_bonificada)}</small></> : dec(i.qtd_faturada + i.qtd_bonificada)}</td>
            <td className="r money">{i.qtd_faturada > 0 ? <><b>{brl(i.valor_pago / (i.qtd_faturada + i.qtd_bonificada))}</b><small>{brl(i.valor_pago)} ÷ {dec(i.qtd_faturada + i.qtd_bonificada)}</small></> : <span className="muted" title="Não veio na nota faturada: não há valor faturado deste produto para dividir">—</span>}</td>
            <td className="r">{pct(i.desconto_pct, 1)}</td>
            <td className="r money">{i.custo_faturado === null ? '—' : brl(i.custo_faturado)}</td>
            <td className="r money"><b>{brl(i.custo_diluido)}</b></td>
            <td className="r money">{i.custo_erp === null ? '—' : brl(i.custo_erp)}{dif !== null && Math.abs(dif) >= 0.01 && <small className={dif > 0 ? 'bon-ruim' : ''}>{dif > 0 ? '+' : '−'}{brl(Math.abs(dif))}/un</small>}</td>
            <td>{i.validade_faturado ? fmtData(i.validade_faturado) : '—'} → {i.validade_bonificado ? fmtData(i.validade_bonificado) : '—'}</td>
            <td>{v ? <span className={v.cls}>{v.txt}</span> : '—'}</td>
            <td className="r">{i.venda_dia > 0 ? dec(i.venda_dia) : <span className={i.qtd_bonificada ? 'bon-alerta' : ''}>sem venda</span>}</td>
            <td className="r">{dec(i.vendido_desde)}</td>
          </tr>
        })}</tbody>
        <tfoot><tr>
          <th scope="row">{todos ? 'Total da nota' : 'Total dos itens bonificados'}</th>
          <td className="r">{dec(soma(i => i.qtd_faturada))}</td>
          <td className="r money">{brl(soma(i => i.valor_pago))}</td>
          <td className="r">{dec(soma(i => i.qtd_bonificada))}</td>
          <td className="r money">{brl(soma(i => i.valor_bonificado))}{soma(i => i.valor_pago) > 0 && <small>{pct(soma(i => i.valor_bonificado) * 100 / soma(i => i.valor_pago), 2)} da compra destes itens</small>}</td>
          <td className="r">{dec(soma(i => i.qtd_faturada + i.qtd_bonificada))}</td>
          <td colSpan={9} />
        </tr></tfoot>
      </table></div>
      {e.itens.some(i => i.qtd_bonificada === 0) && <button type="button" className="btn secondary small" onClick={() => setTodos(!todos)}>{todos ? 'Mostrar só os bonificados' : `Mostrar também os ${e.itens.filter(i => !i.qtd_bonificada).length} itens só faturados`}</button>}
    </div>
  )
}

function CustoInflado({ forn, ratear }: { forn: string; ratear: boolean }) {
  const [todos, setTodos] = useState(false)
  const { data: r, error, reload } = useApi<ResInflado>(`dash/bonificacao-custo?${forn ? `fornecedor=${forn}&` : ''}${ratear ? '' : 'ratear=0'}`)
  if (error) return <ErrorState message={error} onRetry={reload} />
  if (!r) return <Loading />
  const t = r.total, itens = todos ? r.itens : r.itens.filter(i => i.inflado_unidade >= 0.01)
  return <>
    <div className="metrics">
      <Metric icon={<Package size={18} />} tone="red" label="Itens com custo médio inflado" value={int(t.ainda_inflados)} detail={`de ${int(t.itens)} afetados pelas bonificações`} />
      <Metric icon={<Receipt size={18} />} tone="gold" label="A mais no estoque hoje" value={brl(t.valor_inflado_estoque)} detail="estoque atual × custo a mais por unidade" />
      <Metric icon={<TrendingDown size={18} />} tone="purple" label="Lucro que não apareceu" value={brl(t.lucro_nao_mostrado)} detail="custo a mais nas saídas desde a bonificação" />
      <Metric icon={<Gift size={18} />} tone="blue" label="Custo lançado nas bonificações" value={brl(t.custo_lancado_bonificacoes)} detail={`notas desde ${fmtData(r.desde)}`} />
    </div>
    <p className="muted bon-hint">Custo médio que o ERP tem hoje e o que teria com as bonificações dos últimos 12 meses lançadas do jeito certo: bonificado do mesmo produto com custo zero{ratear ? ' e brinde com a parte dele no valor pago da nota faturada (o que baixa um pouco o custo dos itens faturados)' : ' e brinde com custo zero'}. Compras feitas depois da bonificação já diluíram parte da diferença; o que ainda está inflado aparece aqui. Para corrigir, ajuste no ERP o custo médio do item para o <b>custo correto</b> e lance as próximas bonificações com a natureza BONIFICAÇÃO.</p>
    <div className="chips bon-chips" data-exportar="nao" role="group" aria-label="Mostrar">
      <button type="button" className="chip" aria-pressed={!todos} onClick={() => setTodos(false)}>Ainda inflados<span className="count">{int(t.ainda_inflados)}</span></button>
      <button type="button" className="chip" aria-pressed={todos} onClick={() => setTodos(true)}>Todos os afetados<span className="count">{int(t.itens)}</span></button>
    </div>
    {!itens.length ? <Empty>Nenhum item com custo médio inflado por bonificação.</Empty> :
      <div className="table-wrap" data-exportar-titulo="Custo médio inflado"><table className="bon-inflado">
        <caption className="sr-only">Custo médio inflado pela bonificação</caption>
        <thead><tr><th>Produto</th><th className="r">Custo médio no ERP</th><th className="r">Custo correto</th><th className="r">A mais por unidade</th><th className="r">Estoque</th><th className="r">A mais no estoque</th><th className="r">Lucro que não apareceu</th><th className="r">Custo a mais lançado</th><th>Última bonificação</th></tr></thead>
        <tbody>{itens.map(i => <tr key={i.id}>
          <td className="wrap">{i.descricao}<small>{i.fornecedor}</small></td>
          <td className="r money">{i.custo_medio_erp === null ? '—' : brl(i.custo_medio_erp)}</td>
          <td className="r money"><b>{i.custo_medio_correto === null ? '—' : brl(i.custo_medio_correto)}</b>{i.custo_medio_correto === 0 && <small>só veio de bonificação, sem compra paga</small>}</td>
          <td className="r money">{i.inflado_unidade >= 0.01 ? <span className="bon-ruim">+{brl(i.inflado_unidade)}</span> : i.inflado_unidade <= -0.01 ? <span>−{brl(-i.inflado_unidade)}</span> : '—'}{i.inflado_pct !== null && Math.abs(i.inflado_unidade) >= 0.01 && <small>{i.inflado_unidade > 0 ? '+' : ''}{pct(i.inflado_pct, 1)}</small>}</td>
          <td className="r">{dec(i.estoque)}</td>
          <td className="r money">{i.valor_inflado_estoque > 0 ? brl(i.valor_inflado_estoque) : '—'}</td>
          <td className="r money">{i.lucro_nao_mostrado > 0 ? brl(i.lucro_nao_mostrado) : '—'}{i.saidas_desde > 0 && <small>{dec(i.saidas_desde)} un saíram</small>}</td>
          <td className="r money">{brl(i.custo_a_mais_lancado)}<small>{i.unidades_bonificadas > 0 ? `${dec(i.unidades_bonificadas)} un bonificadas` : 'rateio do brinde'}</small></td>
          <td>{i.ultima_bonificacao ? fmtData(i.ultima_bonificacao) : '—'}</td>
        </tr>)}</tbody>
      </table></div>}
    <details className="bon-legenda" data-exportar="nao">
      <summary>Como o custo inflado é calculado</summary>
      <ul>
        <li>Para cada item, o histórico de estoque do ERP é refeito desde a primeira bonificação dos últimos 12 meses, olhando só a diferença que a bonificação lançada com custo causou no custo médio.</li>
        <li>Na entrada da bonificação, a diferença sobe: custo lançado nela ÷ saldo depois da entrada. Ex.: 10 em estoque a R$ 100 + 2 bonificadas lançadas a R$ 100 → o ERP fica em R$ 100, o certo é R$ 1.000 ÷ 12 = R$ 83,33 (R$ 16,67 a mais).</li>
        <li>Cada compra depois dilui a diferença (saldo antes ÷ saldo depois). Se o estoque tinha zerado, o custo médio recomeça pela compra e a diferença some.</li>
        <li><b>Brinde com rateio:</b> o valor pago na nota faturada se divide entre os itens faturados e o brinde, na proporção do valor na nota (com o mesmo acréscimo de impostos e frete). O brinde fica com a parte dele e os itens faturados ficam um pouco mais baratos. Sem nota faturada (bonificação que veio sozinha, sem compra paga), o custo certo é zero.</li>
        <li><b>Custo correto</b> = custo médio do ERP − diferença.</li>
        <li><b>Lucro que não apareceu</b>: cada saída de estoque (venda ou baixa) levou o custo a mais daquele momento, então o lucro mostrado nas vendas ficou menor. Não passa do custo que entrou com as bonificações.</li>
      </ul>
    </details>
  </>
}
