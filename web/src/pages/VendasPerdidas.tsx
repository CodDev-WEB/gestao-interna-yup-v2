// Vendas perdidas: o que os clientes procuraram e a loja não tinha (registrado pelas atendentes no app /faltas),
// quanto deixou de vender, quanto foi convertido para outro produto e por quem. Também define o código da loja.
import { Fragment, useState } from 'react'
import { ChevronRight, FileSpreadsheet, FileText } from 'lucide-react'
import { baixarExcel, baixarPdf, type Documento, type Secao } from '../exportar'
import { api, useApi } from '../api'
import { brl, data, dec, int, pct } from '../format'
import { ItemLink } from '../ProdutoPainel'
import { Empty, ErrorState, Loading, PageHead, useParam } from '../ui'

/** Diferença da conversão: +R$ 20,00 (vendeu mais caro) / -R$ 50,00 (vendeu mais barato). */
const difTxt = (v: number | null | undefined) => v === null || v === undefined ? '—' : v === 0 ? brl(0) : `${v > 0 ? '+' : '-'}${brl(Math.abs(v))}`
const difCls = (v: number | null | undefined) => v ? (v > 0 ? ' up' : ' down') : ''
const fone = (d: string) => d.length >= 10 ? `(${d.slice(0, 2)}) ${d.slice(2, -4)}-${d.slice(-4)}` : d
type Prod = { id: number | null; descricao: string; preco_unitario?: number | null; registros: number; unidades: number; perdido: number; convertidos: number; ultima: string; estoque_atual: number | null; atendentes: string[]; observacoes: string[]; setor?: string; procurado?: number; recuperado?: number; diferenca?: number; perda_real?: number }
type Atend = { nome: string; registros: number; convertidos: number; perdido: number; recuperado: number; conversao_pct: number | null; procurado?: number; diferenca?: number; perda_real?: number }
type Reg = { id: number; criado_em: string; vendedora_nome: string; idmercadoriavariacao: number | null; descricao: string; qtd: number; preco_unitario?: number | null; valor_total?: number | null; conv_preco_unitario?: number | null; conv_valor_total?: number | null; perdido: number; convertido: boolean; conv_idmercadoriavariacao?: number | null; conv_descricao: string | null; conv_qtd: number | null; observacao: string | null; cliente_nome?: string | null; cliente_whatsapp?: string | null; estoque_atual?: number | null; diferenca?: number | null; perda_real?: number; categoria?: string }
type Cat = { categoria: string; registros: number; unidades: number; produtos: number; pct_registros: number | null; procurado: number; perdido: number; pct_perdido: number | null; pct_procurado: number | null; convertidos: number; conversao_pct: number | null; recuperado: number; diferenca?: number; perda_real?: number; pct_perda_real?: number | null }
type Resp = { categorias?: Cat[]; total_procurado?: number; de: string; ate: string; pin_definido: boolean; pin_atualizado_em: string | null; total: { registros: number; unidades: number; perdido: number; convertidos: number; conversao_pct: number | null; recuperado: number; sem_cadastro: number; procurado?: number; diferenca?: number; perda_conversao?: number; ganho_conversao?: number; conversoes_mais_baratas?: number; conversoes_mais_caras?: number; perda_real?: number; pct_perda_real?: number | null }; produtos: Prod[]; sugestoes: Prod[]; atendentes: Atend[]; registros: Reg[] }

const hoje = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10)
const dh = (iso: string) => new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Belem', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

const hora = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { timeZone: 'America/Belem', hour: '2-digit', minute: '2-digit' })
const diaDe = (iso: string) => new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'America/Belem' })
const pctDe = (v: number, t: number) => t ? Math.round(v * 1000 / t) / 10 : null
const temEstoque = (x: Reg) => !!x.idmercadoriavariacao && Number(x.estoque_atual ?? 0) > 0

/** Relatório completo de vendas perdidas (PDF e Excel): resumo, categorias, produtos, sugestões, atendentes, clientes e registros. */
function documento(r: Resp): Documento {
  const t = r.total, procurado = r.total_procurado ?? 0, regs = r.registros
  const contatos = regs.filter(x => x.cliente_nome || x.cliente_whatsapp).sort((a, b) => Number(temEstoque(b)) - Number(temEstoque(a)) || b.criado_em.localeCompare(a.criado_em))
  const somaC = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((a, x) => a + Math.round(f(x) * 100), 0) / 100
  const secoes: Secao[] = [
    { nome: 'Resumo do período', cartoes: true, colunas: [{ chave: 'indicador', titulo: 'Indicador', tipo: 'texto' }, { chave: 'valor', titulo: 'Valor', tipo: 'texto' }, { chave: 'detalhe', titulo: 'Detalhe', tipo: 'texto' }], linhas: [
      { indicador: 'Registros', valor: int(t.registros), detalhe: `${dec(t.unidades)} unidades procuradas` },
      { indicador: 'Valor procurado', valor: brl(procurado), detalhe: 'quantidade × preço de venda' },
      { indicador: 'Perda real', valor: brl(t.perda_real ?? t.perdido), detalhe: `${pct(t.pct_perda_real)} do procurado · sem venda + vendido mais barato` },
      { indicador: 'Deixou de vender', valor: brl(t.perdido), detalhe: `${pct(pctDe(t.perdido * 100, procurado * 100))} do procurado · não virou venda` },
      { indicador: 'Conversão', valor: pct(t.conversao_pct), detalhe: `${int(t.convertidos)} convertidas · ${brl(t.recuperado)} vendidos no lugar` },
      { indicador: 'Diferença nas conversões', valor: difTxt(t.diferenca ?? 0), detalhe: `${int(t.conversoes_mais_baratas ?? 0)} mais baratas (-${brl(t.perda_conversao ?? 0)}) · ${int(t.conversoes_mais_caras ?? 0)} mais caras (+${brl(t.ganho_conversao ?? 0)})` },
      { indicador: 'Produtos novos pedidos', valor: int(r.sugestoes.length), detalhe: `${int(t.sem_cadastro)} pedidos de itens não cadastrados` },
      { indicador: 'Clientes para avisar', valor: int(contatos.length), detalhe: `${int(contatos.filter(temEstoque).length)} com o produto já em estoque` },
    ] },
  ]
  const cats = r.categorias ?? []
  if (cats.length) secoes.push({ nome: 'Por categoria', colunas: [
    { chave: 'categoria', titulo: 'Categoria', tipo: 'texto', sub: 'produtos_txt' }, { chave: 'registros', titulo: 'Registros', tipo: 'inteiro' }, { chave: 'pct_registros', titulo: '% registros', tipo: 'pct' },
    { chave: 'procurado', titulo: 'Valor procurado', tipo: 'moeda' }, { chave: 'perdido', titulo: 'Deixou de vender', tipo: 'moeda' },
    { chave: 'convertidos', titulo: 'Convertidas', tipo: 'inteiro', sub: 'conv_pct' }, { chave: 'recuperado', titulo: 'Vendido no lugar', tipo: 'moeda' }, { chave: 'diferenca', titulo: 'Diferença conversão', tipo: 'moeda' },
    { chave: 'perda_real', titulo: 'Perda real', tipo: 'moeda' }, { chave: 'pct_perda_real', titulo: '% perda real', tipo: 'pct' }],
    linhas: cats.map(x => ({ ...x, conv_pct: pct(x.conversao_pct), produtos_txt: `${int(x.produtos)} ${x.produtos === 1 ? 'produto' : 'produtos'}` })),
    totais: { registros: t.registros, pct_registros: t.registros ? 100 : null, procurado, perdido: t.perdido, convertidos: t.convertidos, recuperado: t.recuperado, diferenca: t.diferenca ?? 0, perda_real: t.perda_real ?? t.perdido, pct_perda_real: (t.perda_real ?? t.perdido) ? 100 : null } })
  if (r.produtos.length) secoes.push({ nome: 'Produtos em falta', colunas: [
    { chave: 'descricao', titulo: 'Produto', tipo: 'texto', sub: 'setor' }, { chave: 'codigo', titulo: 'Cód.', tipo: 'texto' }, { chave: 'registros', titulo: 'Vezes', tipo: 'inteiro' },
    { chave: 'unidades', titulo: 'Unidades', tipo: 'numero' }, { chave: 'preco', titulo: 'Valor unitário', tipo: 'moeda' }, { chave: 'procurado', titulo: 'Valor procurado', tipo: 'moeda' }, { chave: 'perdido', titulo: 'Deixou de vender', tipo: 'moeda' },
    { chave: 'convertidos', titulo: 'Convertidas', tipo: 'inteiro' }, { chave: 'diferenca', titulo: 'Diferença conversão', tipo: 'moeda' }, { chave: 'perda_real', titulo: 'Perda real', tipo: 'moeda' },
    { chave: 'estoque', titulo: 'Estoque hoje', tipo: 'numero' }, { chave: 'ultima', titulo: 'Último pedido', tipo: 'texto' }],
    linhas: r.produtos.map(p => ({ codigo: String(p.id), descricao: p.descricao, setor: p.setor ?? 'Sem setor', registros: p.registros, unidades: p.unidades, preco: p.preco_unitario ?? null, procurado: p.procurado ?? null, perdido: p.perdido, convertidos: p.convertidos, diferenca: p.convertidos ? p.diferenca ?? 0 : null, perda_real: p.perda_real ?? p.perdido, estoque: p.estoque_atual, ultima: diaDe(p.ultima) })),
    totais: { registros: r.produtos.reduce((a, p) => a + p.registros, 0), unidades: r.produtos.reduce((a, p) => a + p.unidades, 0), procurado: somaC(r.produtos, p => p.procurado ?? 0), perdido: somaC(r.produtos, p => p.perdido), convertidos: r.produtos.reduce((a, p) => a + p.convertidos, 0), diferenca: somaC(r.produtos, p => p.diferenca ?? 0), perda_real: somaC(r.produtos, p => p.perda_real ?? p.perdido) } })
  if (r.sugestoes.length) secoes.push({ nome: 'Sugestões de produtos novos (a loja não vende)', colunas: [
    { chave: 'descricao', titulo: 'Produto pedido', tipo: 'texto', sub: 'obs' }, { chave: 'registros', titulo: 'Vezes', tipo: 'inteiro' }, { chave: 'unidades', titulo: 'Unidades', tipo: 'numero' },
    { chave: 'convertidos', titulo: 'Convertidas', tipo: 'inteiro' }, { chave: 'atendentes', titulo: 'Atendentes', tipo: 'texto' }, { chave: 'ultima', titulo: 'Último pedido', tipo: 'texto' }],
    linhas: r.sugestoes.map(p => ({ descricao: p.descricao, obs: p.observacoes.join(' · '), registros: p.registros, unidades: p.unidades, convertidos: p.convertidos, atendentes: p.atendentes.join(', '), ultima: diaDe(p.ultima) })),
    totais: { registros: r.sugestoes.reduce((a, p) => a + p.registros, 0), unidades: r.sugestoes.reduce((a, p) => a + p.unidades, 0), convertidos: r.sugestoes.reduce((a, p) => a + p.convertidos, 0) } })
  if (r.atendentes.length) secoes.push({ nome: 'Por atendente', colunas: [
    { chave: 'nome', titulo: 'Atendente', tipo: 'texto' }, { chave: 'registros', titulo: 'Registros', tipo: 'inteiro' }, { chave: 'pct_registros', titulo: '% registros', tipo: 'pct' }, { chave: 'procurado', titulo: 'Valor procurado', tipo: 'moeda' },
    { chave: 'convertidos', titulo: 'Convertidas', tipo: 'inteiro' }, { chave: 'conversao_pct', titulo: 'Conversão', tipo: 'pct' }, { chave: 'recuperado', titulo: 'Vendido no lugar', tipo: 'moeda' },
    { chave: 'diferenca', titulo: 'Diferença conversão', tipo: 'moeda' }, { chave: 'perdido', titulo: 'Deixou de vender', tipo: 'moeda' }, { chave: 'perda_real', titulo: 'Perda real', tipo: 'moeda' }],
    linhas: r.atendentes.map(a => ({ ...a, pct_registros: pctDe(a.registros, t.registros), diferenca: a.convertidos ? a.diferenca ?? 0 : null, perda_real: a.perda_real ?? a.perdido })),
    totais: { registros: t.registros, pct_registros: t.registros ? 100 : null, procurado, convertidos: t.convertidos, conversao_pct: t.conversao_pct, recuperado: t.recuperado, diferenca: t.diferenca ?? 0, perdido: t.perdido, perda_real: t.perda_real ?? t.perdido } })
  if (contatos.length) secoes.push({ nome: 'Clientes para avisar', colunas: [
    { chave: 'cliente', titulo: 'Cliente', tipo: 'texto', sub: 'whatsapp' }, { chave: 'situacao', titulo: 'Situação', tipo: 'texto' },
    { chave: 'produto', titulo: 'Produto que veio buscar', tipo: 'texto' }, { chave: 'codigo', titulo: 'Cód.', tipo: 'texto' }, { chave: 'qtd', titulo: 'Qtd', tipo: 'numero' }, { chave: 'preco', titulo: 'Valor unitário', tipo: 'moeda' }, { chave: 'total', titulo: 'Valor total', tipo: 'moeda' },
    { chave: 'estoque', titulo: 'Estoque hoje', tipo: 'numero' }, { chave: 'data', titulo: 'Data', tipo: 'texto' }],
    linhas: contatos.map(x => ({ situacao: temEstoque(x) ? 'Chegou: avisar' : !x.idmercadoriavariacao ? 'Produto novo' : 'Aguardando', cliente: x.cliente_nome || '—', whatsapp: x.cliente_whatsapp ? fone(x.cliente_whatsapp) : '—',
      codigo: x.idmercadoriavariacao ? String(x.idmercadoriavariacao) : '—', produto: x.descricao, qtd: x.qtd, preco: x.preco_unitario || null, total: x.valor_total || null, estoque: x.idmercadoriavariacao ? Number(x.estoque_atual ?? 0) : null, data: diaDe(x.criado_em) })) })
  secoes.push({ nome: 'Todos os registros', colunas: [
    { chave: 'data', titulo: 'Data', tipo: 'texto', sub: 'hora' }, { chave: 'atendente', titulo: 'Atendente', tipo: 'texto' }, { chave: 'codigo', titulo: 'Cód.', tipo: 'texto' },
    { chave: 'produto', titulo: 'Procurou', tipo: 'texto', sub: 'detalhe' }, { chave: 'qtd', titulo: 'Qtd', tipo: 'numero' }, { chave: 'preco', titulo: 'Valor unitário', tipo: 'moeda' }, { chave: 'total', titulo: 'Valor total', tipo: 'moeda' },
    { chave: 'conversao', titulo: 'Conversão', tipo: 'texto', sub: 'conv_valor' },
    { chave: 'cod_conv', titulo: 'Cód. conversão', tipo: 'texto' }, { chave: 'diferenca', titulo: 'Diferença', tipo: 'moeda' }, { chave: 'perda_real', titulo: 'Perda real', tipo: 'moeda' }],
    linhas: regs.map(x => ({ data: diaDe(x.criado_em), hora: hora(x.criado_em), atendente: x.vendedora_nome, codigo: x.idmercadoriavariacao ? String(x.idmercadoriavariacao) : '—', produto: x.descricao,
      detalhe: [x.observacao, (x.cliente_nome || x.cliente_whatsapp) && `cliente: ${[x.cliente_nome, x.cliente_whatsapp && fone(x.cliente_whatsapp)].filter(Boolean).join(' · ')}`].filter(Boolean).join(' · '),
      qtd: x.qtd, preco: x.preco_unitario || null, total: x.valor_total || null, conv_valor: x.convertido && x.conv_preco_unitario ? `${brl(x.conv_preco_unitario)} cada · total ${brl(x.conv_valor_total ?? 0)}` : '', conversao: x.convertido ? `Sim: ${dec(x.conv_qtd)}× ${x.conv_descricao ?? ''}` : 'Não', cod_conv: x.convertido && x.conv_idmercadoriavariacao ? String(x.conv_idmercadoriavariacao) : '—', diferenca: x.convertido ? x.diferenca ?? null : null, perda_real: (x.perda_real ?? x.perdido) || null })),
    totais: { qtd: regs.reduce((a, x) => a + Number(x.qtd), 0), total: somaC(regs, x => x.valor_total ?? 0), diferenca: t.diferenca ?? 0, perda_real: t.perda_real ?? t.perdido } })
  return {
    titulo: 'Vendas perdidas',
    subtitulo: [`Período: ${data(r.de)} a ${data(r.ate)}`, 'Registrado pelas atendentes no app da loja', 'Valor procurado = quantidade × preço de venda. Deixou de vender = o que não virou venda nenhuma. Diferença na conversão = vendido no lugar - valor procurado (negativo: vendeu mais barato).', 'Perda real = deixou de vender + o que se perdeu vendendo mais barato na conversão.', 'Estoque hoje: posição atual do ERP'].join('\n'),
    secoes, arquivo: `vendas perdidas ${r.de} a ${r.ate}`,
  }
}

/** Itens registrados de uma categoria (ao clicar na categoria): um produto por linha, somando os registros. */
function ItensDaCategoria({ regs }: { regs: Reg[] }) {
  const m = new Map<string, { id: number | null; descricao: string; preco: number | null; vezes: number; qtd: number; procurado: number; semVenda: number; conv: number; dif: number; real: number; ultima: string; atendentes: Set<string> }>()
  for (const x of regs) {
    const k = x.idmercadoriavariacao ? `i${x.idmercadoriavariacao}` : `t${x.descricao}`
    const a = m.get(k) ?? { id: x.idmercadoriavariacao, descricao: x.descricao, preco: x.preco_unitario ?? null, vezes: 0, qtd: 0, procurado: 0, semVenda: 0, conv: 0, dif: 0, real: 0, ultima: x.criado_em, atendentes: new Set<string>() }
    a.vezes++; a.qtd += Number(x.qtd); a.procurado += Math.round((x.valor_total ?? 0) * 100); a.semVenda += Math.round(x.perdido * 100); if (x.convertido) a.conv++
    a.dif += Math.round((x.diferenca ?? 0) * 100); a.real += Math.round((x.perda_real ?? x.perdido) * 100); if (x.criado_em > a.ultima) a.ultima = x.criado_em; a.atendentes.add(x.vendedora_nome); m.set(k, a)
  }
  const itens = [...m.values()].sort((a, b) => b.real - a.real || b.vezes - a.vezes)
  if (!itens.length) return <p className="hint">Nenhum item.</p>
  return (
    <table className="cat-sub"><caption className="sr-only">Itens da categoria</caption>
      <thead><tr><th>Produto</th><th className="r">Vezes</th><th className="r">Unidades</th><th className="r">Valor unitário</th><th className="r">Procurado</th><th className="r">Sem venda</th><th className="r">Convertidas</th><th className="r">Diferença conversão</th><th className="r">Perda real</th><th>Último registro</th></tr></thead>
      <tbody>{itens.map((a, i) => (
        <tr key={i}>
          <td className="wrap">{a.id ? <ItemLink id={a.id}>{a.descricao}</ItemLink> : <>{a.descricao}<small>não cadastrado no ERP</small></>}<small>{[...a.atendentes].join(', ')}</small></td>
          <td className="r">{int(a.vezes)}</td><td className="r">{dec(a.qtd)}</td><td className="r money">{a.preco ? brl(a.preco) : '—'}</td>
          <td className="r money">{brl(a.procurado / 100)}</td><td className="r money">{brl(a.semVenda / 100)}</td><td className="r">{int(a.conv)}</td>
          <td className={`r money${difCls(a.dif)}`}>{a.conv ? difTxt(a.dif / 100) : '—'}</td><td className="r money down">{brl(a.real / 100)}</td><td>{dh(a.ultima)}</td>
        </tr>))}
      </tbody>
    </table>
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

export default function VendasPerdidas() {
  const [de, setDe] = useParam('de', hoje().slice(0, 8) + '01'), [ate, setAte] = useParam('ate', hoje())
  const [aba, setAba] = useState<'categorias' | 'produtos' | 'sugestoes' | 'contatos' | 'atendentes' | 'registros'>('categorias')
  const { data: r, error, loading, reload } = useApi<Resp>(`dash/faltas?de=${de}&ate=${ate}`)
  const [gerando, setGerando] = useState<'' | 'pdf' | 'xlsx'>('')
  const [catAberta, setCatAberta] = useState<string | null>(null)
  const exportar = async (tipo: 'pdf' | 'xlsx') => { if (!r) return; setGerando(tipo); try { const d = documento(r); await (tipo === 'pdf' ? baixarPdf(d) : baixarExcel(d)) } finally { setGerando('') } }
  // Clientes que deixaram contato: primeiro os que o produto já chegou (estoque hoje > 0), depois os mais recentes.
  const chegou = (x: Reg) => !!x.idmercadoriavariacao && Number(x.estoque_atual ?? 0) > 0
  const contatos = (r?.registros ?? []).filter(x => x.cliente_nome || x.cliente_whatsapp).sort((a, b) => Number(chegou(b)) - Number(chegou(a)) || b.criado_em.localeCompare(a.criado_em))
  return (
    <>
      <PageHead section="VENDAS" title="Vendas perdidas" semExportar actions={<span className="export-bar">
        <button type="button" className="btn secondary small" onClick={() => exportar('pdf')} disabled={!r || !!gerando}><FileText size={15} aria-hidden />{gerando === 'pdf' ? 'Gerando…' : 'PDF'}</button>
        <button type="button" className="btn secondary small" onClick={() => exportar('xlsx')} disabled={!r || !!gerando}><FileSpreadsheet size={15} aria-hidden />{gerando === 'xlsx' ? 'Gerando…' : 'Excel'}</button>
      </span>}>
        O que os clientes vieram procurar e a loja não tinha, registrado pelas atendentes no app. Valor perdido = quantidade × preço de venda, quando não houve conversão para outro produto.
      </PageHead>
      <div className="controls">
        <label className="pager-size">De<input className="input" type="date" value={de} onChange={e => setDe(e.target.value)} /></label>
        <label className="pager-size">Até<input className="input" type="date" value={ate} onChange={e => setAte(e.target.value)} /></label>
      </div>
      {error ? <ErrorState message={error} onRetry={reload} /> : !r ? <Loading rows={6} /> : (
        <div aria-busy={loading || undefined}>
          <div className="custos-kpis" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(165px, 1fr))' }}>
            <div><span>Registros</span><b>{int(r.total.registros)}</b><small>{dec(r.total.unidades)} unidades procuradas</small></div>
            <div><span>Valor procurado</span><b>{brl(r.total.procurado ?? r.total_procurado ?? 0)}</b><small>quantidade × preço de tudo que pediram</small></div>
            <div><span>Perda real</span><b className="down">{brl(r.total.perda_real ?? r.total.perdido)}</b><small>{pct(r.total.pct_perda_real)} do procurado · {brl(r.total.perdido)} sem venda + {brl(r.total.perda_conversao ?? 0)} vendidos mais barato</small></div>
            <div><span>Conversão</span><b>{pct(r.total.conversao_pct)}</b><small>{int(r.total.convertidos)} convertidas · {brl(r.total.recuperado)} vendidos no lugar</small></div>
            <div><span>Diferença nas conversões</span><b className={difCls(r.total.diferenca).trim()}>{difTxt(r.total.diferenca ?? 0)}</b><small>{int(r.total.conversoes_mais_baratas ?? 0)} mais baratas (−{brl(r.total.perda_conversao ?? 0)}) · {int(r.total.conversoes_mais_caras ?? 0)} mais caras (+{brl(r.total.ganho_conversao ?? 0)})</small></div>
            <div><span>Sugestões de produtos novos</span><b>{int(r.sugestoes.length)}</b><small>{int(r.total.sem_cadastro)} pedidos de produtos que a loja não vende</small></div>
          </div>
          <div className="chips" role="group" aria-label="Ver por" style={{ margin: '12px 0' }}>
            {([['categorias', 'Por categoria'], ['produtos', 'Produtos em falta'], ['sugestoes', `Sugestões de produtos novos (${r.sugestoes.length})`], ['contatos', `Clientes para avisar (${contatos.length})`], ['atendentes', 'Por atendente'], ['registros', 'Todos os registros']] as const).map(([k, n]) => <button key={k} className="chip" aria-pressed={aba === k} onClick={() => setAba(k)}>{n}</button>)}
          </div>
          {!r.registros.length ? <Empty>Nenhum registro no período.</Empty> : aba === 'categorias' ? (
            <div className="table-wrap" tabIndex={0} role="region" aria-label="Vendas perdidas por categoria"><table>
              <caption className="sr-only">Vendas perdidas por categoria</caption>
              <thead><tr><th>Categoria</th><th className="r">Registros</th><th className="r">% registros</th><th className="r">Procurado</th><th className="r">Sem venda</th><th className="r">Convertidas</th><th className="r">Diferença conversão</th><th className="r">Perda real</th><th className="r">% perda real</th></tr></thead>
              <tbody>{(r.categorias ?? []).map(x => { const aberta = catAberta === x.categoria; return (<Fragment key={x.categoria}>
                <tr className={`cat-linha${aberta ? ' aberta' : ''}`} onClick={() => setCatAberta(aberta ? null : x.categoria)}>
                  <td className="wrap"><button type="button" className="cat-abrir" aria-expanded={aberta} onClick={e => { e.stopPropagation(); setCatAberta(aberta ? null : x.categoria) }}><ChevronRight size={15} aria-hidden className="cat-seta" /><b>{x.categoria}</b></button><small>{int(x.produtos)} {x.produtos === 1 ? 'produto' : 'produtos'} · clique para ver os itens</small></td>
                  <td className="r">{int(x.registros)}</td>
                  <td className="r">{pct(x.pct_registros)}</td>
                  <td className="r money">{brl(x.procurado)}</td>
                  <td className="r money">{brl(x.perdido)}</td>
                  <td className="r">{int(x.convertidos)}<small>{pct(x.conversao_pct)}</small></td>
                  <td className={`r money${difCls(x.diferenca)}`}>{difTxt(x.diferenca ?? 0)}<small>no lugar: {brl(x.recuperado)}</small></td>
                  <td className="r money down"><b>{brl(x.perda_real ?? x.perdido)}</b></td>
                  <td className="r"><span className="cat-pct"><span className="cat-barra perdido" aria-hidden><i style={{ width: `${x.pct_perda_real ?? x.pct_perdido ?? 0}%` }} /></span>{pct(x.pct_perda_real ?? x.pct_perdido)}</span></td>
                </tr>
                {aberta && <tr className="cat-itens"><td colSpan={9}><ItensDaCategoria regs={r.registros.filter(g => g.categoria === x.categoria)} /></td></tr>}
              </Fragment>) })}
              </tbody>
              <tfoot><tr><th>Total</th><td className="r">{int(r.total.registros)}</td><td className="r">{r.total.registros ? pct(100) : '—'}</td><td className="r money">{brl(r.total_procurado ?? 0)}</td><td className="r money">{brl(r.total.perdido)}</td><td className="r">{int(r.total.convertidos)}</td><td className={`r money${difCls(r.total.diferenca)}`}>{difTxt(r.total.diferenca ?? 0)}</td><td className="r money">{brl(r.total.perda_real ?? r.total.perdido)}</td><td className="r">{(r.total.perda_real ?? r.total.perdido) ? pct(100) : '—'}</td></tr></tfoot>
            </table>
            <p className="hint">Procurado = quantidade × preço de venda de tudo que foi pedido. Sem venda (deixou de vender) = o que não virou venda nenhuma. Diferença na conversão = vendido no lugar − valor procurado das conversões (negativo: vendeu mais barato). Perda real = deixou de vender + o que se perdeu vendendo mais barato. Produto novo (não cadastrado) não tem preço no ERP.</p></div>
          ) : aba === 'produtos' ? (
            <div className="table-wrap" tabIndex={0} role="region" aria-label="Produtos mais procurados"><table>
              <caption className="sr-only">Produtos mais procurados</caption>
              <thead><tr><th>Produto</th><th className="r">Vezes</th><th className="r">Unidades</th><th className="r">Valor unitário</th><th className="r">Valor procurado</th><th className="r">Deixou de vender</th><th className="r">Convertidas</th><th className="r">Diferença na conversão</th><th className="r">Perda real</th><th className="r">Estoque hoje</th><th className="r">Último pedido</th></tr></thead>
              <tbody>{r.produtos.map((p, i) => (
                <tr key={i}><td className="wrap">{p.id ? <ItemLink id={p.id}>{p.descricao}</ItemLink> : <>{p.descricao}<small>não cadastrado no ERP</small></>}{p.setor && <small>{p.setor}</small>}</td><td className="r">{int(p.registros)}</td><td className="r">{dec(p.unidades)}</td>
                  <td className="r money">{p.preco_unitario ? brl(p.preco_unitario) : '—'}</td><td className="r money">{brl(p.procurado ?? 0)}</td><td className="r money">{brl(p.perdido)}</td><td className="r">{int(p.convertidos)}</td><td className={`r money${difCls(p.diferenca)}`}>{p.convertidos ? difTxt(p.diferenca ?? 0) : '—'}</td><td className="r money down">{brl(p.perda_real ?? p.perdido)}</td><td className="r">{p.estoque_atual === null ? '—' : dec(p.estoque_atual)}</td><td className="r">{data(p.ultima)}</td></tr>))}
              </tbody></table></div>
          ) : aba === 'sugestoes' ? (
            !r.sugestoes.length ? <Empty>Nenhuma sugestão de produto novo no período.</Empty> : (
            <div className="table-wrap" tabIndex={0} role="region" aria-label="Sugestões de produtos novos"><table>
              <caption className="sr-only">Sugestões de produtos novos</caption>
              <thead><tr><th>Produto sugerido (nome · marca · detalhe)</th><th className="r">Vezes</th><th className="r">Unidades</th><th className="r">Convertidas</th><th>Quem registrou</th><th>Observações</th><th className="r">Último pedido</th></tr></thead>
              <tbody>{r.sugestoes.map((p, i) => (
                <tr key={i}><td className="wrap"><b>{p.descricao}</b></td><td className="r">{int(p.registros)}</td><td className="r">{dec(p.unidades)}</td><td className="r">{int(p.convertidos)}</td>
                  <td className="wrap">{p.atendentes.join(', ')}</td><td className="wrap">{p.observacoes.length ? p.observacoes.join(' · ') : '—'}</td><td className="r">{data(p.ultima)}</td></tr>))}
              </tbody></table></div>)
          ) : aba === 'atendentes' ? (
            <div className="table-wrap" tabIndex={0} role="region" aria-label="Por atendente"><table>
              <caption className="sr-only">Registros por atendente</caption>
              <thead><tr><th>Atendente</th><th className="r">Registros</th><th className="r">Valor procurado</th><th className="r">Convertidas</th><th className="r">Conversão</th><th className="r">Vendido no lugar</th><th className="r">Diferença na conversão</th><th className="r">Deixou de vender</th><th className="r">Perda real</th></tr></thead>
              <tbody>{r.atendentes.map(a => <tr key={a.nome}><td>{a.nome}</td><td className="r">{int(a.registros)}</td><td className="r money">{brl(a.procurado ?? 0)}</td><td className="r">{int(a.convertidos)}</td><td className="r">{pct(a.conversao_pct)}</td><td className="r money">{brl(a.recuperado)}</td><td className={`r money${difCls(a.diferenca)}`}>{a.convertidos ? difTxt(a.diferenca ?? 0) : '—'}</td><td className="r money">{brl(a.perdido)}</td><td className="r money down">{brl(a.perda_real ?? a.perdido)}</td></tr>)}</tbody>
            </table></div>
          ) : aba === 'contatos' ? (!contatos.length ? <Empty>Nenhum cliente deixou nome ou WhatsApp no período.</Empty> : (
            <div className="table-wrap" tabIndex={0} role="region" aria-label="Clientes para avisar"><table>
              <caption className="sr-only">Clientes para avisar</caption>
              <thead><tr><th>Situação</th><th>Cliente</th><th>WhatsApp</th><th>Produto que veio buscar</th><th className="r">Qtd</th><th className="r">Valor unitário</th><th className="r">Valor total</th><th className="r">Estoque hoje</th><th>Quando</th><th>Atendente</th></tr></thead>
              <tbody>{contatos.map(x => {
                const ok = chegou(x), primeiro = x.cliente_nome ? x.cliente_nome.split(' ')[0] : ''
                const msg = `Olá${primeiro ? `, ${primeiro.charAt(0) + primeiro.slice(1).toLowerCase()}` : ''}! Aqui é da Yup Petstore. O produto que você procurou (${x.descricao}) ${ok ? 'já está disponível na loja' : 'ainda não chegou, mas avisaremos assim que chegar'}.`
                return <tr key={x.id}>
                  <td>{ok ? <span className="pill good">Chegou: avisar</span> : !x.idmercadoriavariacao ? <span className="pill neutral">Produto novo</span> : <span className="pill warn">Aguardando</span>}</td>
                  <td className="wrap"><b>{x.cliente_nome || '—'}</b></td>
                  <td>{x.cliente_whatsapp ? <a href={`https://wa.me/55${x.cliente_whatsapp}?text=${encodeURIComponent(msg)}`} target="_blank" rel="noreferrer">{fone(x.cliente_whatsapp)}</a> : '—'}</td>
                  <td className="wrap">{x.idmercadoriavariacao ? <ItemLink id={x.idmercadoriavariacao}>{x.descricao}</ItemLink> : <>{x.descricao}<small>não cadastrado no ERP</small></>}{x.convertido && <small>levou no lugar: {dec(x.conv_qtd)}× {x.conv_descricao}{x.conv_idmercadoriavariacao ? ` (cód. ${x.conv_idmercadoriavariacao})` : ''}</small>}{x.observacao && <small>{x.observacao}</small>}</td>
                  <td className="r">{dec(x.qtd)}</td>
                  <td className="r money">{x.preco_unitario ? brl(x.preco_unitario) : '—'}</td><td className="r money">{x.valor_total ? brl(x.valor_total) : '—'}</td>
                  <td className="r">{x.idmercadoriavariacao ? dec(x.estoque_atual ?? 0) : '—'}</td>
                  <td>{dh(x.criado_em)}</td><td className="wrap">{x.vendedora_nome}</td>
                </tr>
              })}</tbody>
            </table></div>
          )          ) : (
            <div className="table-wrap" tabIndex={0} role="region" aria-label="Todos os registros"><table>
              <caption className="sr-only">Todos os registros</caption>
              <thead><tr><th>Quando</th><th>Atendente</th><th className="r">Cód.</th><th>Procurou</th><th className="r">Qtd</th><th className="r">Valor unitário</th><th className="r">Valor total</th><th>Conversão</th><th className="r">Cód. conversão</th><th className="r">Diferença</th><th className="r">Perda real</th></tr></thead>
              <tbody>{r.registros.map(x => <tr key={x.id}><td>{dh(x.criado_em)}</td><td className="wrap">{x.vendedora_nome}</td><td className="r">{x.idmercadoriavariacao ?? '—'}</td><td className="wrap">{x.idmercadoriavariacao ? <ItemLink id={x.idmercadoriavariacao}>{x.descricao}</ItemLink> : x.descricao}{x.observacao && <small>{x.observacao}</small>}{(x.cliente_nome || x.cliente_whatsapp) && <small>cliente: {[x.cliente_nome, x.cliente_whatsapp && fone(x.cliente_whatsapp)].filter(Boolean).join(' · ')}</small>}</td>
                <td className="r">{dec(x.qtd)}</td><td className="r money">{x.preco_unitario ? brl(x.preco_unitario) : '—'}</td><td className="r money">{x.valor_total ? brl(x.valor_total) : '—'}</td><td className="wrap">{x.convertido ? <><span className="pill good">Sim: {dec(x.conv_qtd)}×</span> {x.conv_idmercadoriavariacao ? <ItemLink id={x.conv_idmercadoriavariacao}>{x.conv_descricao}</ItemLink> : x.conv_descricao}{x.conv_preco_unitario ? <small>{brl(x.conv_preco_unitario)} cada · total {brl(x.conv_valor_total ?? 0)}</small> : null}</> : <span className="pill bad">Não</span>}</td><td className="r">{x.convertido && x.conv_idmercadoriavariacao ? x.conv_idmercadoriavariacao : '—'}</td><td className={`r money${difCls(x.diferenca)}`}>{x.convertido ? difTxt(x.diferenca) : '—'}</td><td className="r money">{(x.perda_real ?? x.perdido) ? brl(x.perda_real ?? x.perdido) : '—'}</td></tr>)}</tbody>
            </table></div>
          )}
          <Pin definido={r.pin_definido} quando={r.pin_atualizado_em} onSalvou={reload} />
        </div>
      )}
    </>
  )
}
