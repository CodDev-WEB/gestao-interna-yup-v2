// Vendas perdidas: o que os clientes procuraram e a loja não tinha (registrado pelas atendentes no app /faltas).
// Uma regra só, igual em todas as visões, tela e PDF/Excel:
//   Procurado = quantidade × preço de venda do que o cliente pediu
//   = Saiu sem comprar (cliente foi embora) + Levou outro produto (procurava X, levou Y)
//   Deixou de faturar = Procurado − o que foi vendido no lugar
// Pedidos de produtos não cadastrados não têm preço: contam nos atendimentos, mas ficam fora dos valores.
import { Fragment, useState } from 'react'
import { ChevronRight, FileSpreadsheet, FileText } from 'lucide-react'
import { baixarExcel, baixarPdf, type Documento, type Secao } from '../exportar'
import { api, useApi } from '../api'
import { brl, data, dec, int, pct } from '../format'
import { ItemLink } from '../ProdutoPainel'
import { Empty, ErrorState, Loading, PageHead, useParam } from '../ui'

type Valores = {
  atendimentos: number; unidades: number; procurado: number
  sem_compra: { atendimentos: number; valor: number }
  levou_outro: { atendimentos: number; procurado: number; vendido: number; diferenca: number }
  deixou_de_faturar: number; pct_do_total: number | null; pct_do_procurado: number | null; conversao_pct: number | null; convertidos: number
  sem_preco: { atendimentos: number; vendido: number }
}
type Prod = Valores & { id: number | null; descricao: string; preco_unitario: number | null; setor: string; ultima: string; atendentes: string[]; observacoes: string[]; estoque_atual: number | null }
type Cat = Valores & { categoria: string; produtos: number }
type Atend = Valores & { nome: string }
type Reg = {
  id: number; criado_em: string; vendedora_nome: string; idmercadoriavariacao: number | null; descricao: string; qtd: number; preco_unitario: number | null
  convertido: boolean; conv_idmercadoriavariacao: number | null; conv_descricao: string | null; conv_qtd: number | null; conv_preco_unitario: number | null
  observacao: string | null; cliente_nome?: string | null; cliente_whatsapp?: string | null; estoque_atual?: number | null; categoria?: string
  valor_procurado: number | null; valor_vendido: number | null; deixou_de_faturar: number | null
}
type Resp = { de: string; ate: string; pin_definido: boolean; pin_atualizado_em: string | null; total: Valores; categorias: Cat[]; produtos: Prod[]; sugestoes: Prod[]; atendentes: Atend[]; registros: Reg[] }
type Aba = 'categorias' | 'produtos' | 'atendentes' | 'registros' | 'contatos' | 'sugestoes'

const hoje = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10)
const dh = (iso: string) => new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Belem', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
const hora = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { timeZone: 'America/Belem', hour: '2-digit', minute: '2-digit' })
const diaDe = (iso: string) => new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'America/Belem' })
const fone = (d: string) => d.length >= 10 ? `(${d.slice(0, 2)}) ${d.slice(2, -4)}-${d.slice(-4)}` : d
const temEstoque = (x: Reg) => !!x.idmercadoriavariacao && Number(x.estoque_atual ?? 0) > 0
const atd = (n: number) => `${int(n)} ${n === 1 ? 'atendimento' : 'atendimentos'}`
/** Deixou de faturar de um atendimento: negativo quer dizer que a conversão vendeu mais do que o procurado. */
const deixouTxt = (v: number | null) => v === null ? 'sem preço' : v < 0 ? `vendeu ${brl(-v)} a mais` : brl(v)
const resultado = (x: Reg) => !x.convertido ? 'Saiu sem comprar' : `Levou ${dec(x.conv_qtd)}× ${x.conv_descricao ?? ''}${x.conv_idmercadoriavariacao ? ` (cód. ${x.conv_idmercadoriavariacao})` : ''}`
const situacaoCliente = (x: Reg) => temEstoque(x) ? 'Chegou: avisar' : !x.idmercadoriavariacao ? 'Produto não cadastrado' : 'Aguardando'

/** Colunas iguais em todas as visões (categoria, produto, atendente), na ordem da conta. */
const COLS_VALORES: Secao['colunas'] = [
  { chave: 'atendimentos', titulo: 'Atendimentos', tipo: 'inteiro' }, { chave: 'procurado', titulo: 'Procurado', tipo: 'moeda' },
  { chave: 'sem_compra', titulo: 'Saiu sem comprar', tipo: 'moeda', sub: 'sem_compra_n' },
  { chave: 'levou', titulo: 'Levou outro (vendido)', tipo: 'moeda', sub: 'levou_txt' },
  { chave: 'deixou', titulo: 'Deixou de faturar', tipo: 'moeda' }, { chave: 'pct', titulo: '% do total', tipo: 'pct' },
]
const linhaValores = (v: Valores) => ({
  atendimentos: v.atendimentos, procurado: v.procurado, sem_compra: v.sem_compra.valor, sem_compra_n: atd(v.sem_compra.atendimentos),
  levou: v.levou_outro.vendido, levou_txt: v.levou_outro.atendimentos ? `${atd(v.levou_outro.atendimentos)} · procuravam ${brl(v.levou_outro.procurado)}` : 'nenhum',
  deixou: v.deixou_de_faturar, pct: v.pct_do_total,
})

/** Frases do resumo: a conta do período escrita por extenso (tela e PDF usam as mesmas). */
function frases(t: Valores) {
  const l = t.levou_outro
  return [
    `As atendentes registraram ${atd(t.atendimentos)} em que o cliente procurou um produto que a loja não tinha (${dec(t.unidades)} unidades)${t.sem_preco.atendimentos ? `: ${int(t.sem_compra.atendimentos + t.levou_outro.atendimentos)} de produtos com preço e ${int(t.sem_preco.atendimentos)} de produtos não cadastrados` : ''}.`,
    `Somando quantidade × preço de venda, o cliente procurava ${brl(t.procurado)}.`,
    `Em ${atd(t.sem_compra.atendimentos)} o cliente saiu sem comprar: ${brl(t.sem_compra.valor)}.`,
    l.atendimentos ? `Em ${atd(l.atendimentos)} o cliente levou outro produto: procurava ${brl(l.procurado)} e levou ${brl(l.vendido)} (${l.diferenca < 0 ? `${brl(-l.diferenca)} a menos` : l.diferenca > 0 ? `${brl(l.diferenca)} a mais` : 'o mesmo valor'}).` : 'Nenhum cliente levou outro produto no lugar.',
    `Resultado: a loja deixou de faturar ${brl(t.deixou_de_faturar)}${t.pct_do_procurado !== null ? ` (${pct(t.pct_do_procurado)} do que foi procurado)` : ''} = ${brl(t.sem_compra.valor)} sem compra ${l.diferenca <= 0 ? '+' : '-'} ${brl(Math.abs(l.diferenca))} da conversão.`,
    ...(t.sem_preco.atendimentos ? [`Outros ${atd(t.sem_preco.atendimentos)} foram de produtos não cadastrados no ERP (sem preço), por isso ficam fora dos valores${t.sem_preco.vendido ? `; nesses, ${brl(t.sem_preco.vendido)} foi vendido no lugar` : ''}.`] : []),
  ]
}

/** Relatório completo (PDF e Excel), com a mesma regra e as mesmas colunas da tela. */
function documento(r: Resp): Documento {
  const t = r.total, regs = r.registros
  const contatos = regs.filter(x => x.cliente_nome || x.cliente_whatsapp).sort((a, b) => Number(temEstoque(b)) - Number(temEstoque(a)) || b.criado_em.localeCompare(a.criado_em))
  const totalValores = linhaValores(t)
  const secoes: Secao[] = [
    { nome: 'Resumo do período', cartoes: true, colunas: [{ chave: 'indicador', titulo: 'Indicador', tipo: 'texto' }, { chave: 'valor', titulo: 'Valor', tipo: 'texto' }, { chave: 'detalhe', titulo: 'Detalhe', tipo: 'texto' }], linhas: [
      { indicador: '1. Procurado', valor: brl(t.procurado), detalhe: `${atd(t.atendimentos)} · ${dec(t.unidades)} unidades` },
      { indicador: '2. Saiu sem comprar', valor: brl(t.sem_compra.valor), detalhe: atd(t.sem_compra.atendimentos) },
      { indicador: '3. Levou outro produto', valor: brl(t.levou_outro.vendido), detalhe: `${atd(t.levou_outro.atendimentos)} · procuravam ${brl(t.levou_outro.procurado)}` },
      { indicador: '4. Deixou de faturar (1 - 3)', valor: brl(t.deixou_de_faturar), detalhe: `${pct(t.pct_do_procurado)} do procurado` },
    ] },
    { nome: 'Como ler', colunas: [{ chave: 'texto', titulo: 'Resumo do período', tipo: 'texto' }], linhas: frases(t).map(texto => ({ texto })) },
    { nome: 'Por categoria', colunas: [{ chave: 'nome', titulo: 'Categoria', tipo: 'texto', sub: 'detalhe' }, ...COLS_VALORES],
      linhas: r.categorias.map(c => ({ nome: c.categoria, detalhe: `${int(c.produtos)} ${c.produtos === 1 ? 'produto' : 'produtos'} · conversão ${pct(c.conversao_pct)}`, ...linhaValores(c) })), totais: totalValores },
    ...(r.produtos.length ? [{ nome: 'Produtos procurados', colunas: [
      { chave: 'nome', titulo: 'Produto', tipo: 'texto' as const, sub: 'detalhe' }, { chave: 'codigo', titulo: 'Cód.', tipo: 'texto' as const }, { chave: 'preco', titulo: 'Valor unitário', tipo: 'moeda' as const },
      ...COLS_VALORES, { chave: 'estoque', titulo: 'Estoque hoje', tipo: 'numero' as const }],
      linhas: r.produtos.map(p => ({ nome: p.descricao, detalhe: `${p.setor} · ${dec(p.unidades)} un. · último ${diaDe(p.ultima)}`, codigo: String(p.id), preco: p.preco_unitario, ...linhaValores(p), estoque: p.estoque_atual })) }] : []),
    { nome: 'Por atendente', colunas: [{ chave: 'nome', titulo: 'Atendente', tipo: 'texto', sub: 'detalhe' }, ...COLS_VALORES],
      linhas: r.atendentes.map(a => ({ nome: a.nome, detalhe: `conversão ${pct(a.conversao_pct)}`, ...linhaValores(a) })), totais: totalValores },
    ...(r.sugestoes.length ? [{ nome: 'Produtos não cadastrados (sugestões de produtos novos)', colunas: [
      { chave: 'nome', titulo: 'Produto pedido', tipo: 'texto' as const, sub: 'obs' }, { chave: 'atendimentos', titulo: 'Atendimentos', tipo: 'inteiro' as const }, { chave: 'unidades', titulo: 'Unidades', tipo: 'numero' as const },
      { chave: 'levou', titulo: 'Levaram outro', tipo: 'inteiro' as const }, { chave: 'quem', titulo: 'Quem registrou', tipo: 'texto' as const }, { chave: 'ultima', titulo: 'Último pedido', tipo: 'texto' as const }],
      linhas: r.sugestoes.map(p => ({ nome: p.descricao, obs: p.observacoes.join(' · '), atendimentos: p.atendimentos, unidades: p.unidades, levou: p.convertidos, quem: p.atendentes.join(', '), ultima: diaDe(p.ultima) })) }] : []),
    ...(contatos.length ? [{ nome: 'Clientes para avisar', colunas: [
      { chave: 'cliente', titulo: 'Cliente', tipo: 'texto' as const, sub: 'whatsapp' }, { chave: 'situacao', titulo: 'Situação', tipo: 'texto' as const },
      { chave: 'produto', titulo: 'Produto que veio buscar', tipo: 'texto' as const, sub: 'cod' }, { chave: 'qtd', titulo: 'Qtd', tipo: 'numero' as const }, { chave: 'preco', titulo: 'Valor unitário', tipo: 'moeda' as const },
      { chave: 'procurado', titulo: 'Procurado', tipo: 'moeda' as const }, { chave: 'estoque', titulo: 'Estoque hoje', tipo: 'numero' as const }, { chave: 'data', titulo: 'Data', tipo: 'texto' as const }],
      linhas: contatos.map(x => ({ cliente: x.cliente_nome || '—', whatsapp: x.cliente_whatsapp ? fone(x.cliente_whatsapp) : 'sem WhatsApp', situacao: situacaoCliente(x),
        produto: x.descricao, cod: x.idmercadoriavariacao ? `cód. ${x.idmercadoriavariacao}` : 'não cadastrado', qtd: x.qtd, preco: x.preco_unitario, procurado: x.valor_procurado,
        estoque: x.idmercadoriavariacao ? Number(x.estoque_atual ?? 0) : null, data: diaDe(x.criado_em) })) }] : []),
    { nome: 'Todos os atendimentos', colunas: [
      { chave: 'data', titulo: 'Data', tipo: 'texto', sub: 'hora' }, { chave: 'atendente', titulo: 'Atendente', tipo: 'texto' },
      { chave: 'produto', titulo: 'Cliente procurou', tipo: 'texto', sub: 'detalhe' }, { chave: 'qtd', titulo: 'Qtd', tipo: 'numero' }, { chave: 'preco', titulo: 'Valor unitário', tipo: 'moeda' },
      { chave: 'procurado', titulo: 'Procurado', tipo: 'moeda' }, { chave: 'resultado', titulo: 'O que aconteceu', tipo: 'texto', sub: 'res_det' },
      { chave: 'vendido', titulo: 'Vendido no lugar', tipo: 'moeda' }, { chave: 'deixou', titulo: 'Deixou de faturar', tipo: 'moeda' }],
      linhas: regs.map(x => ({ data: diaDe(x.criado_em), hora: hora(x.criado_em), atendente: x.vendedora_nome, produto: x.descricao,
        detalhe: [x.idmercadoriavariacao ? `cód. ${x.idmercadoriavariacao}` : 'não cadastrado', x.observacao, (x.cliente_nome || x.cliente_whatsapp) && `cliente: ${[x.cliente_nome, x.cliente_whatsapp && fone(x.cliente_whatsapp)].filter(Boolean).join(' · ')}`].filter(Boolean).join(' · '),
        qtd: x.qtd, preco: x.preco_unitario, procurado: x.valor_procurado, resultado: x.convertido ? 'Levou outro' : 'Saiu sem comprar',
        res_det: x.convertido ? `${dec(x.conv_qtd)}× ${x.conv_descricao ?? ''}${x.conv_idmercadoriavariacao ? ` (cód. ${x.conv_idmercadoriavariacao})` : ''}${x.conv_preco_unitario ? ` · ${brl(x.conv_preco_unitario)} cada` : ''}` : '',
        vendido: x.valor_vendido, deixou: x.deixou_de_faturar })),
      totais: { qtd: t.unidades, procurado: t.procurado, vendido: t.levou_outro.vendido + t.sem_preco.vendido, deixou: t.deixou_de_faturar } },
  ]
  return {
    titulo: 'Vendas perdidas',
    subtitulo: [`Período: ${data(r.de)} a ${data(r.ate)} · registrado pelas atendentes no app da loja`,
      'Procurado = quantidade × preço de venda do que o cliente pediu. Deixou de faturar = procurado - o que foi vendido no lugar.',
      'Negativo em "deixou de faturar" = a conversão vendeu mais do que o cliente procurava. Estoque hoje = posição atual do ERP.'].join('\n'),
    secoes, arquivo: `vendas perdidas ${r.de} a ${r.ate}`,
  }
}

/** Células de valores na tela (mesma ordem do PDF). */
function CelulasValores({ v }: { v: Valores }) {
  return <>
    <td className="r">{int(v.atendimentos)}</td>
    <td className="r money">{brl(v.procurado)}</td>
    <td className="r money">{brl(v.sem_compra.valor)}<small>{atd(v.sem_compra.atendimentos)}</small></td>
    <td className="r money">{brl(v.levou_outro.vendido)}<small>{v.levou_outro.atendimentos ? `${atd(v.levou_outro.atendimentos)} · procuravam ${brl(v.levou_outro.procurado)}` : 'nenhum'}</small></td>
    <td className="r money down"><b>{brl(v.deixou_de_faturar)}</b></td>
    <td className="r"><span className="cat-pct"><span className="cat-barra perdido" aria-hidden><i style={{ width: `${Math.max(0, Math.min(100, v.pct_do_total ?? 0))}%` }} /></span>{pct(v.pct_do_total)}</span></td>
  </>
}
const CabValores = () => <><th className="r">Atendimentos</th><th className="r">Procurado</th><th className="r">Saiu sem comprar</th><th className="r">Levou outro (vendido)</th><th className="r">Deixou de faturar</th><th className="r">% do total</th></>
const RodapeValores = ({ v, antes }: { v: Valores; antes: number }) => <tfoot><tr><th colSpan={antes}>Total</th>
  <td className="r">{int(v.atendimentos)}</td><td className="r money">{brl(v.procurado)}</td><td className="r money">{brl(v.sem_compra.valor)}</td><td className="r money">{brl(v.levou_outro.vendido)}</td><td className="r money">{brl(v.deixou_de_faturar)}</td><td className="r">{v.deixou_de_faturar ? pct(100) : '—'}</td></tr></tfoot>

/** Resumo em forma de conta: procurado = sem compra + levou outro; deixou de faturar = procurado - vendido. */
function Resumo({ t }: { t: Valores }) {
  const l = t.levou_outro
  return (
    <section className="vp-resumo">
      <div className="vp-conta">
        <div><span>Procurado</span><b>{brl(t.procurado)}</b><small>{atd(t.atendimentos)} · {dec(t.unidades)} un.</small></div>
        <i aria-hidden>=</i>
        <div><span>Saiu sem comprar</span><b className="down">{brl(t.sem_compra.valor)}</b><small>{atd(t.sem_compra.atendimentos)}</small></div>
        <i aria-hidden>+</i>
        <div><span>Levou outro produto</span><b>{brl(l.procurado)}</b><small>{atd(l.atendimentos)} · procuravam isto e levaram {brl(l.vendido)}</small></div>
        <i aria-hidden>→</i>
        <div className="vp-final"><span>Deixou de faturar</span><b className="down">{brl(t.deixou_de_faturar)}</b><small>{pct(t.pct_do_procurado)} do procurado · conversão {pct(t.conversao_pct)}</small></div>
      </div>
      <ul className="vp-frases">{frases(t).map((f, i) => <li key={i}>{f}</li>)}</ul>
    </section>
  )
}

function ItensDaCategoria({ itens }: { itens: Prod[] }) {
  if (!itens.length) return <p className="hint">Nenhum item.</p>
  return (
    <div className="cat-sub-wrap"><table className="cat-sub"><caption className="sr-only">Itens da categoria</caption>
      <thead><tr><th>Produto</th><CabValores /></tr></thead>
      <tbody>{itens.map((p, i) => (
        <tr key={i}>
          <td className="wrap">{p.id ? <ItemLink id={p.id}>{p.descricao}</ItemLink> : <>{p.descricao}<small>não cadastrado no ERP</small></>}<small>{p.preco_unitario ? `${brl(p.preco_unitario)} cada` : 'sem preço'} · estoque hoje {p.estoque_atual === null ? '—' : dec(p.estoque_atual)} · último {dh(p.ultima)}</small></td>
          <CelulasValores v={p} />
        </tr>))}
      </tbody>
    </table></div>
  )
}

function Pin({ definido, quando, onSalvou }: { definido: boolean; quando: string | null; onSalvou: () => void }) {
  const [pin, setPin] = useState(''), [msg, setMsg] = useState<string | null>(null), [aberto, setAberto] = useState(!definido)
  async function salvar() { setMsg(null); try { await api('dash/faltas-pin', { method: 'POST', body: JSON.stringify({ pin }) }); setPin(''); setAberto(false); setMsg('Código da loja salvo. Passe para as atendentes.'); onSalvou() } catch (e) { setMsg(e instanceof Error ? e.message : String(e)) } }
  return (
    <section className="aud-card section">
      <h2>App das atendentes</h2>
      <p className="hint">No celular da loja, abra <b>{location.origin}/faltas</b> e adicione à tela inicial. Na primeira vez a atendente digita o código da loja e escolhe o nome; o aparelho lembra.</p>
      <p>{definido ? <>Código da loja definido{quando ? ` em ${data(quando)}` : ''}. </> : <b className="down">O código da loja ainda não foi definido: as atendentes não conseguem entrar. </b>}
        {!aberto && <button type="button" className="ver-mais" onClick={() => setAberto(true)}>{definido ? 'trocar código' : 'definir código'}</button>}</p>
      {aberto && <form className="meta-form" onSubmit={e => { e.preventDefault(); void salvar() }}>
        <label className="sr-only" htmlFor="pin-loja">Código da loja (4 a 8 números)</label>
        <input id="pin-loja" className="input" inputMode="numeric" value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))} placeholder="4 a 8 números" />
        <button className="btn" disabled={pin.length < 4}>Salvar código</button>
      </form>}
      {msg && <p className="hint" role="status">{msg}</p>}
    </section>
  )
}

const ABAS: { id: Aba; nome: string; ajuda: string }[] = [
  { id: 'categorias', nome: 'Por categoria', ajuda: 'Quanto cada categoria deixou de faturar. Clique na categoria para ver os produtos.' },
  { id: 'produtos', nome: 'Por produto', ajuda: 'Cada produto que o cliente procurou e a loja não tinha, do que mais deixou de faturar para o que menos.' },
  { id: 'atendentes', nome: 'Por atendente', ajuda: 'Quantos atendimentos cada atendente registrou e quanto conseguiu converter em outro produto.' },
  { id: 'registros', nome: 'Todos os atendimentos', ajuda: 'Um atendimento por linha: o que o cliente procurou, o que aconteceu e quanto a loja deixou de faturar.' },
  { id: 'contatos', nome: 'Clientes para avisar', ajuda: 'Clientes que deixaram nome ou WhatsApp. "Chegou: avisar" = o produto já tem estoque hoje.' },
  { id: 'sugestoes', nome: 'Produtos não cadastrados', ajuda: 'Pedidos de produtos que a loja não vende (sem preço no ERP): sugestões de produtos novos.' },
]

export default function VendasPerdidas() {
  const [de, setDe] = useParam('de', hoje().slice(0, 8) + '01'), [ate, setAte] = useParam('ate', hoje())
  const [aba, setAba] = useState<Aba>('categorias')
  const [catAberta, setCatAberta] = useState<string | null>(null)
  const [gerando, setGerando] = useState<'' | 'pdf' | 'xlsx'>('')
  const { data: r, error, loading, reload } = useApi<Resp>(`dash/faltas?de=${de}&ate=${ate}`)
  const ok = r && r.total && 'sem_compra' in r.total ? r : null
  const contatos = (ok?.registros ?? []).filter(x => x.cliente_nome || x.cliente_whatsapp).sort((a, b) => Number(temEstoque(b)) - Number(temEstoque(a)) || b.criado_em.localeCompare(a.criado_em))
  const exportar = async (tipo: 'pdf' | 'xlsx') => { if (!ok) return; setGerando(tipo); try { const d = documento(ok); await (tipo === 'pdf' ? baixarPdf(d) : baixarExcel(d)) } finally { setGerando('') } }
  const contagem: Partial<Record<Aba, number>> = { contatos: contatos.length, sugestoes: ok?.sugestoes.length ?? 0 }
  return (
    <>
      <PageHead section="VENDAS" title="Vendas perdidas" semExportar actions={<span className="export-bar">
        <button type="button" className="btn secondary small" onClick={() => exportar('pdf')} disabled={!ok || !!gerando}><FileText size={15} aria-hidden />{gerando === 'pdf' ? 'Gerando…' : 'PDF'}</button>
        <button type="button" className="btn secondary small" onClick={() => exportar('xlsx')} disabled={!ok || !!gerando}><FileSpreadsheet size={15} aria-hidden />{gerando === 'xlsx' ? 'Gerando…' : 'Excel'}</button>
      </span>}>
        O que os clientes vieram procurar e a loja não tinha, registrado pelas atendentes no app. Procurado = quantidade × preço de venda; deixou de faturar = procurado − o que foi vendido no lugar.
      </PageHead>
      <div className="controls">
        <label className="pager-size">De<input className="input" type="date" value={de} onChange={e => setDe(e.target.value)} /></label>
        <label className="pager-size">Até<input className="input" type="date" value={ate} onChange={e => setAte(e.target.value)} /></label>
      </div>
      {error ? <ErrorState message={error} onRetry={reload} /> : !ok ? <Loading rows={6} /> : (
        <div aria-busy={loading || undefined}>
          {!ok.registros.length ? <Empty>Nenhum atendimento registrado no período.</Empty> : <>
            <Resumo t={ok.total} />
            <div className="chips" role="group" aria-label="Ver por" style={{ margin: '14px 0 6px' }}>
              {ABAS.map(a => <button key={a.id} className="chip" aria-pressed={aba === a.id} onClick={() => setAba(a.id)}>{a.nome}{contagem[a.id] !== undefined ? ` (${contagem[a.id]})` : ''}</button>)}
            </div>
            <p className="hint" style={{ margin: '0 0 8px' }}>{ABAS.find(a => a.id === aba)!.ajuda}</p>

            {aba === 'categorias' && (
              <div className="table-wrap" tabIndex={0} role="region" aria-label="Por categoria"><table>
                <caption className="sr-only">Por categoria</caption>
                <thead><tr><th>Categoria</th><CabValores /></tr></thead>
                <tbody>{ok.categorias.map(c => { const aberta = catAberta === c.categoria; return (<Fragment key={c.categoria}>
                  <tr className={`cat-linha${aberta ? ' aberta' : ''}`} onClick={() => setCatAberta(aberta ? null : c.categoria)}>
                    <td className="wrap"><button type="button" className="cat-abrir" aria-expanded={aberta} onClick={e => { e.stopPropagation(); setCatAberta(aberta ? null : c.categoria) }}><ChevronRight size={15} aria-hidden className="cat-seta" /><b>{c.categoria}</b></button><small>{int(c.produtos)} {c.produtos === 1 ? 'produto' : 'produtos'} · conversão {pct(c.conversao_pct)}</small></td>
                    <CelulasValores v={c} />
                  </tr>
                  {aberta && <tr className="cat-itens"><td colSpan={7}><ItensDaCategoria itens={[...ok.produtos, ...ok.sugestoes].filter(p => p.setor === c.categoria)} /></td></tr>}
                </Fragment>) })}</tbody>
                <RodapeValores v={ok.total} antes={1} />
              </table></div>
            )}

            {aba === 'produtos' && (
              <div className="table-wrap" tabIndex={0} role="region" aria-label="Por produto"><table>
                <caption className="sr-only">Por produto</caption>
                <thead><tr><th>Produto</th><CabValores /></tr></thead>
                <tbody>{ok.produtos.map(p => (
                  <tr key={p.id ?? p.descricao}>
                    <td className="wrap"><ItemLink id={p.id!}>{p.descricao}</ItemLink><small>{p.setor} · {dec(p.unidades)} un. · último {dh(p.ultima)}</small></td>
                    <td className="r money">{p.preco_unitario ? brl(p.preco_unitario) : '—'}</td><CelulasValores v={p} /><td className="r">{p.estoque_atual === null ? '—' : dec(p.estoque_atual)}</td>
                  </tr>))}</tbody>
              </table></div>
            )}

            {aba === 'atendentes' && (
              <div className="table-wrap" tabIndex={0} role="region" aria-label="Por atendente"><table>
                <caption className="sr-only">Por atendente</caption>
                <thead><tr><th>Atendente</th><CabValores /></tr></thead>
                <tbody>{ok.atendentes.map(a => <tr key={a.nome}><td className="wrap"><b>{a.nome}</b><small>conversão {pct(a.conversao_pct)}</small></td><CelulasValores v={a} /></tr>)}</tbody>
                <RodapeValores v={ok.total} antes={1} />
              </table></div>
            )}

            {aba === 'registros' && (
              <div className="table-wrap" tabIndex={0} role="region" aria-label="Todos os atendimentos"><table>
                <caption className="sr-only">Todos os atendimentos</caption>
                <thead><tr><th>Quando</th><th>Atendente</th><th>Cliente procurou</th><th className="r">Qtd</th><th className="r">Valor unitário</th><th className="r">Procurado</th><th>O que aconteceu</th><th className="r">Vendido no lugar</th><th className="r">Deixou de faturar</th></tr></thead>
                <tbody>{ok.registros.map(x => (
                  <tr key={x.id}>
                    <td>{dh(x.criado_em)}</td><td className="wrap">{x.vendedora_nome}</td>
                    <td className="wrap">{x.idmercadoriavariacao ? <ItemLink id={x.idmercadoriavariacao}>{x.descricao}</ItemLink> : <>{x.descricao}<small>não cadastrado no ERP</small></>}
                      {x.observacao && <small>{x.observacao}</small>}{(x.cliente_nome || x.cliente_whatsapp) && <small>cliente: {[x.cliente_nome, x.cliente_whatsapp && fone(x.cliente_whatsapp)].filter(Boolean).join(' · ')}</small>}</td>
                    <td className="r">{dec(x.qtd)}</td><td className="r money">{x.preco_unitario ? brl(x.preco_unitario) : '—'}</td><td className="r money">{x.valor_procurado === null ? '—' : brl(x.valor_procurado)}</td>
                    <td className="wrap">{x.convertido ? <><span className="pill good">Levou outro</span><small>{dec(x.conv_qtd)}× {x.conv_descricao}{x.conv_idmercadoriavariacao ? ` (cód. ${x.conv_idmercadoriavariacao})` : ''}{x.conv_preco_unitario ? ` · ${brl(x.conv_preco_unitario)} cada` : ''}</small></> : <span className="pill bad">Saiu sem comprar</span>}</td>
                    <td className="r money">{x.valor_vendido === null ? '—' : brl(x.valor_vendido)}</td>
                    <td className={`r money${x.deixou_de_faturar !== null && x.deixou_de_faturar < 0 ? ' up' : x.deixou_de_faturar ? ' down' : ''}`}>{deixouTxt(x.deixou_de_faturar)}</td>
                  </tr>))}</tbody>
                <tfoot><tr><th colSpan={3}>Total</th><td className="r">{dec(ok.total.unidades)}</td><td /><td className="r money">{brl(ok.total.procurado)}</td><td /><td className="r money">{brl(ok.total.levou_outro.vendido + ok.total.sem_preco.vendido)}</td><td className="r money">{brl(ok.total.deixou_de_faturar)}</td></tr></tfoot>
              </table></div>
            )}

            {aba === 'contatos' && (!contatos.length ? <Empty>Nenhum cliente deixou nome ou WhatsApp no período.</Empty> : (
              <div className="table-wrap" tabIndex={0} role="region" aria-label="Clientes para avisar"><table>
                <caption className="sr-only">Clientes para avisar</caption>
                <thead><tr><th>Situação</th><th>Cliente</th><th>WhatsApp</th><th>Produto que veio buscar</th><th className="r">Qtd</th><th className="r">Valor unitário</th><th className="r">Procurado</th><th className="r">Estoque hoje</th><th>Quando</th><th>Atendente</th></tr></thead>
                <tbody>{contatos.map(x => {
                  const chegou = temEstoque(x), primeiro = x.cliente_nome ? x.cliente_nome.split(' ')[0] : ''
                  const msg = `Olá${primeiro ? `, ${primeiro.charAt(0) + primeiro.slice(1).toLowerCase()}` : ''}! Aqui é da Yup Petstore. O produto que você procurou (${x.descricao}) ${chegou ? 'já está disponível na loja' : 'ainda não chegou, mas avisaremos assim que chegar'}.`
                  return <tr key={x.id}>
                    <td><span className={`pill ${chegou ? 'good' : !x.idmercadoriavariacao ? 'neutral' : 'warn'}`}>{situacaoCliente(x)}</span></td>
                    <td className="wrap"><b>{x.cliente_nome || '—'}</b></td>
                    <td>{x.cliente_whatsapp ? <a href={`https://wa.me/55${x.cliente_whatsapp}?text=${encodeURIComponent(msg)}`} target="_blank" rel="noreferrer">{fone(x.cliente_whatsapp)}</a> : '—'}</td>
                    <td className="wrap">{x.idmercadoriavariacao ? <ItemLink id={x.idmercadoriavariacao}>{x.descricao}</ItemLink> : <>{x.descricao}<small>não cadastrado no ERP</small></>}<small>{resultado(x)}</small>{x.observacao && <small>{x.observacao}</small>}</td>
                    <td className="r">{dec(x.qtd)}</td><td className="r money">{x.preco_unitario ? brl(x.preco_unitario) : '—'}</td><td className="r money">{x.valor_procurado === null ? '—' : brl(x.valor_procurado)}</td>
                    <td className="r">{x.idmercadoriavariacao ? dec(x.estoque_atual ?? 0) : '—'}</td><td>{dh(x.criado_em)}</td><td className="wrap">{x.vendedora_nome}</td>
                  </tr>
                })}</tbody>
              </table></div>
            ))}

            {aba === 'sugestoes' && (!ok.sugestoes.length ? <Empty>Nenhum pedido de produto não cadastrado no período.</Empty> : (
              <div className="table-wrap" tabIndex={0} role="region" aria-label="Produtos não cadastrados"><table>
                <caption className="sr-only">Produtos não cadastrados</caption>
                <thead><tr><th>Produto pedido (nome · marca · detalhe)</th><th className="r">Atendimentos</th><th className="r">Unidades</th><th className="r">Levaram outro</th><th>Quem registrou</th><th>Observações</th><th>Último pedido</th></tr></thead>
                <tbody>{ok.sugestoes.map((p, i) => (
                  <tr key={i}><td className="wrap"><b>{p.descricao}</b></td><td className="r">{int(p.atendimentos)}</td><td className="r">{dec(p.unidades)}</td><td className="r">{int(p.convertidos)}</td>
                    <td className="wrap">{p.atendentes.join(', ')}</td><td className="wrap">{p.observacoes.length ? p.observacoes.join(' · ') : '—'}</td><td>{dh(p.ultima)}</td></tr>))}</tbody>
              </table></div>
            ))}
          </>}
          <Pin definido={ok.pin_definido} quando={ok.pin_atualizado_em} onSalvou={reload} />
        </div>
      )}
    </>
  )
}
