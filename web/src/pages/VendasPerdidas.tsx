// Vendas perdidas: o que os clientes procuraram e a loja não tinha (registrado pelas atendentes no app /faltas),
// quanto deixou de vender, quanto foi convertido para outro produto e por quem. Também define o código da loja.
import { useState } from 'react'
import { FileSpreadsheet, FileText } from 'lucide-react'
import { baixarExcel, baixarPdf, type Documento, type Secao } from '../exportar'
import { api, useApi } from '../api'
import { brl, data, dec, int, pct } from '../format'
import { ItemLink } from '../ProdutoPainel'
import { Empty, ErrorState, Loading, PageHead, useParam } from '../ui'

const fone = (d: string) => d.length >= 10 ? `(${d.slice(0, 2)}) ${d.slice(2, -4)}-${d.slice(-4)}` : d
type Prod = { id: number | null; descricao: string; preco_unitario?: number | null; registros: number; unidades: number; perdido: number; convertidos: number; ultima: string; estoque_atual: number | null; atendentes: string[]; observacoes: string[]; setor?: string }
type Atend = { nome: string; registros: number; convertidos: number; perdido: number; recuperado: number; conversao_pct: number | null }
type Reg = { id: number; criado_em: string; vendedora_nome: string; idmercadoriavariacao: number | null; descricao: string; qtd: number; preco_unitario?: number | null; valor_total?: number | null; conv_preco_unitario?: number | null; conv_valor_total?: number | null; perdido: number; convertido: boolean; conv_idmercadoriavariacao?: number | null; conv_descricao: string | null; conv_qtd: number | null; observacao: string | null; cliente_nome?: string | null; cliente_whatsapp?: string | null; estoque_atual?: number | null }
type Cat = { categoria: string; registros: number; unidades: number; produtos: number; pct_registros: number | null; procurado: number; perdido: number; pct_perdido: number | null; pct_procurado: number | null; convertidos: number; conversao_pct: number | null; recuperado: number }
type Resp = { categorias?: Cat[]; total_procurado?: number; de: string; ate: string; pin_definido: boolean; pin_atualizado_em: string | null; total: { registros: number; unidades: number; perdido: number; convertidos: number; conversao_pct: number | null; recuperado: number; sem_cadastro: number }; produtos: Prod[]; sugestoes: Prod[]; atendentes: Atend[]; registros: Reg[] }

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
      { indicador: 'Deixou de vender', valor: brl(t.perdido), detalhe: `${pct(pctDe(t.perdido * 100, procurado * 100))} do valor procurado` },
      { indicador: 'Conversão', valor: pct(t.conversao_pct), detalhe: `${int(t.convertidos)} convertidas · ${brl(t.recuperado)} vendidos no lugar` },
      { indicador: 'Produtos novos pedidos', valor: int(r.sugestoes.length), detalhe: `${int(t.sem_cadastro)} pedidos de itens não cadastrados` },
      { indicador: 'Clientes para avisar', valor: int(contatos.length), detalhe: `${int(contatos.filter(temEstoque).length)} com o produto já em estoque` },
    ] },
  ]
  const cats = r.categorias ?? []
  if (cats.length) secoes.push({ nome: 'Por categoria', colunas: [
    { chave: 'categoria', titulo: 'Categoria', tipo: 'texto', sub: 'produtos_txt' }, { chave: 'registros', titulo: 'Registros', tipo: 'inteiro' }, { chave: 'pct_registros', titulo: '% registros', tipo: 'pct' },
    { chave: 'unidades', titulo: 'Unidades', tipo: 'numero' }, { chave: 'procurado', titulo: 'Valor procurado', tipo: 'moeda' }, { chave: 'perdido', titulo: 'Deixou de vender', tipo: 'moeda' },
    { chave: 'pct_perdido', titulo: '% do perdido', tipo: 'pct' }, { chave: 'convertidos', titulo: 'Convertidas', tipo: 'inteiro' }, { chave: 'conversao_pct', titulo: 'Conversão', tipo: 'pct' }, { chave: 'recuperado', titulo: 'Vendido no lugar', tipo: 'moeda' }],
    linhas: cats.map(x => ({ ...x, produtos_txt: `${int(x.produtos)} ${x.produtos === 1 ? 'produto' : 'produtos'}` })),
    totais: { registros: t.registros, pct_registros: t.registros ? 100 : null, unidades: t.unidades, procurado, perdido: t.perdido, pct_perdido: t.perdido ? 100 : null, convertidos: t.convertidos, conversao_pct: t.conversao_pct, recuperado: t.recuperado } })
  if (r.produtos.length) secoes.push({ nome: 'Produtos em falta', colunas: [
    { chave: 'descricao', titulo: 'Produto', tipo: 'texto', sub: 'setor' }, { chave: 'codigo', titulo: 'Cód.', tipo: 'texto' }, { chave: 'registros', titulo: 'Vezes', tipo: 'inteiro' },
    { chave: 'unidades', titulo: 'Unidades', tipo: 'numero' }, { chave: 'preco', titulo: 'Valor unitário', tipo: 'moeda' }, { chave: 'perdido', titulo: 'Deixou de vender', tipo: 'moeda' }, { chave: 'pct', titulo: '% do perdido', tipo: 'pct' },
    { chave: 'convertidos', titulo: 'Convertidas', tipo: 'inteiro' }, { chave: 'estoque', titulo: 'Estoque hoje', tipo: 'numero' }, { chave: 'ultima', titulo: 'Último pedido', tipo: 'texto' }],
    linhas: r.produtos.map(p => ({ codigo: String(p.id), descricao: p.descricao, setor: p.setor ?? 'Sem setor', registros: p.registros, unidades: p.unidades, preco: p.preco_unitario ?? null, perdido: p.perdido, pct: pctDe(p.perdido * 100, t.perdido * 100), convertidos: p.convertidos, estoque: p.estoque_atual, ultima: diaDe(p.ultima) })),
    totais: { registros: r.produtos.reduce((a, p) => a + p.registros, 0), unidades: r.produtos.reduce((a, p) => a + p.unidades, 0), perdido: somaC(r.produtos, p => p.perdido), convertidos: r.produtos.reduce((a, p) => a + p.convertidos, 0) } })
  if (r.sugestoes.length) secoes.push({ nome: 'Sugestões de produtos novos (a loja não vende)', colunas: [
    { chave: 'descricao', titulo: 'Produto pedido', tipo: 'texto', sub: 'obs' }, { chave: 'registros', titulo: 'Vezes', tipo: 'inteiro' }, { chave: 'unidades', titulo: 'Unidades', tipo: 'numero' },
    { chave: 'convertidos', titulo: 'Convertidas', tipo: 'inteiro' }, { chave: 'atendentes', titulo: 'Atendentes', tipo: 'texto' }, { chave: 'ultima', titulo: 'Último pedido', tipo: 'texto' }],
    linhas: r.sugestoes.map(p => ({ descricao: p.descricao, obs: p.observacoes.join(' · '), registros: p.registros, unidades: p.unidades, convertidos: p.convertidos, atendentes: p.atendentes.join(', '), ultima: diaDe(p.ultima) })),
    totais: { registros: r.sugestoes.reduce((a, p) => a + p.registros, 0), unidades: r.sugestoes.reduce((a, p) => a + p.unidades, 0), convertidos: r.sugestoes.reduce((a, p) => a + p.convertidos, 0) } })
  if (r.atendentes.length) secoes.push({ nome: 'Por atendente', colunas: [
    { chave: 'nome', titulo: 'Atendente', tipo: 'texto' }, { chave: 'registros', titulo: 'Registros', tipo: 'inteiro' }, { chave: 'pct_registros', titulo: '% registros', tipo: 'pct' },
    { chave: 'convertidos', titulo: 'Convertidas', tipo: 'inteiro' }, { chave: 'conversao_pct', titulo: 'Conversão', tipo: 'pct' }, { chave: 'recuperado', titulo: 'Vendido no lugar', tipo: 'moeda' },
    { chave: 'perdido', titulo: 'Deixou de vender', tipo: 'moeda' }, { chave: 'pct_perdido', titulo: '% do perdido', tipo: 'pct' }],
    linhas: r.atendentes.map(a => ({ ...a, pct_registros: pctDe(a.registros, t.registros), pct_perdido: pctDe(a.perdido * 100, t.perdido * 100) })),
    totais: { registros: t.registros, pct_registros: t.registros ? 100 : null, convertidos: t.convertidos, conversao_pct: t.conversao_pct, recuperado: t.recuperado, perdido: t.perdido, pct_perdido: t.perdido ? 100 : null } })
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
    { chave: 'cod_conv', titulo: 'Cód. conversão', tipo: 'texto' }, { chave: 'perdido', titulo: 'Deixou de vender', tipo: 'moeda' }],
    linhas: regs.map(x => ({ data: diaDe(x.criado_em), hora: hora(x.criado_em), atendente: x.vendedora_nome, codigo: x.idmercadoriavariacao ? String(x.idmercadoriavariacao) : '—', produto: x.descricao,
      detalhe: [x.observacao, (x.cliente_nome || x.cliente_whatsapp) && `cliente: ${[x.cliente_nome, x.cliente_whatsapp && fone(x.cliente_whatsapp)].filter(Boolean).join(' · ')}`].filter(Boolean).join(' · '),
      qtd: x.qtd, preco: x.preco_unitario || null, total: x.valor_total || null, conv_valor: x.convertido && x.conv_preco_unitario ? `${brl(x.conv_preco_unitario)} cada · total ${brl(x.conv_valor_total ?? 0)}` : '', conversao: x.convertido ? `Sim: ${dec(x.conv_qtd)}× ${x.conv_descricao ?? ''}` : 'Não', cod_conv: x.convertido && x.conv_idmercadoriavariacao ? String(x.conv_idmercadoriavariacao) : '—', perdido: x.perdido || null })),
    totais: { qtd: regs.reduce((a, x) => a + Number(x.qtd), 0), total: somaC(regs, x => x.valor_total ?? 0), perdido: t.perdido } })
  return {
    titulo: 'Vendas perdidas',
    subtitulo: [`Período: ${data(r.de)} a ${data(r.ate)}`, 'Registrado pelas atendentes no app da loja', 'Valor procurado = quantidade × preço de venda. Deixou de vender = só o que não foi convertido em outro produto.', 'Estoque hoje: posição atual do ERP'].join('\n'),
    secoes, arquivo: `vendas perdidas ${r.de} a ${r.ate}`,
  }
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
          <div className="custos-kpis">
            <div><span>Registros</span><b>{int(r.total.registros)}</b><small>{dec(r.total.unidades)} unidades procuradas</small></div>
            <div><span>Deixou de vender</span><b className="down">{brl(r.total.perdido)}</b><small>sem conversão, a preço de venda</small></div>
            <div><span>Sugestões de produtos novos</span><b>{int(r.sugestoes.length)}</b><small>{int(r.total.sem_cadastro)} pedidos de produtos que a loja não vende</small></div>
            <div><span>Conversão</span><b>{pct(r.total.conversao_pct)}</b><small>{int(r.total.convertidos)} convertidas · {brl(r.total.recuperado)} vendidos no lugar</small></div>
          </div>
          <div className="chips" role="group" aria-label="Ver por" style={{ margin: '12px 0' }}>
            {([['categorias', 'Por categoria'], ['produtos', 'Produtos em falta'], ['sugestoes', `Sugestões de produtos novos (${r.sugestoes.length})`], ['contatos', `Clientes para avisar (${contatos.length})`], ['atendentes', 'Por atendente'], ['registros', 'Todos os registros']] as const).map(([k, n]) => <button key={k} className="chip" aria-pressed={aba === k} onClick={() => setAba(k)}>{n}</button>)}
          </div>
          {!r.registros.length ? <Empty>Nenhum registro no período.</Empty> : aba === 'categorias' ? (
            <div className="table-wrap" tabIndex={0} role="region" aria-label="Vendas perdidas por categoria"><table>
              <caption className="sr-only">Vendas perdidas por categoria</caption>
              <thead><tr><th>Categoria</th><th className="r">Registros</th><th className="r">% dos registros</th><th className="r">Unidades</th><th className="r">Valor procurado</th><th className="r">Deixou de vender</th><th className="r">% do valor perdido</th><th className="r">Convertidas</th><th className="r">Vendido no lugar</th></tr></thead>
              <tbody>{(r.categorias ?? []).map(x => (
                <tr key={x.categoria}>
                  <td className="wrap"><b>{x.categoria}</b><small>{int(x.produtos)} {x.produtos === 1 ? 'produto' : 'produtos'}</small></td>
                  <td className="r">{int(x.registros)}</td>
                  <td className="r"><span className="cat-pct"><span className="cat-barra" aria-hidden><i style={{ width: `${x.pct_registros ?? 0}%` }} /></span>{pct(x.pct_registros)}</span></td>
                  <td className="r">{dec(x.unidades)}</td>
                  <td className="r money">{brl(x.procurado)}</td>
                  <td className="r money down">{brl(x.perdido)}</td>
                  <td className="r"><span className="cat-pct"><span className="cat-barra perdido" aria-hidden><i style={{ width: `${x.pct_perdido ?? 0}%` }} /></span>{pct(x.pct_perdido)}</span></td>
                  <td className="r">{int(x.convertidos)}<small>{pct(x.conversao_pct)}</small></td>
                  <td className="r money">{brl(x.recuperado)}</td>
                </tr>))}
              </tbody>
              <tfoot><tr><th>Total</th><td className="r">{int(r.total.registros)}</td><td className="r">{r.total.registros ? pct(100) : '—'}</td><td className="r">{dec(r.total.unidades)}</td><td className="r money">{brl(r.total_procurado ?? 0)}</td><td className="r money">{brl(r.total.perdido)}</td><td className="r">{r.total.perdido ? pct(100) : '—'}</td><td className="r">{int(r.total.convertidos)}</td><td className="r money">{brl(r.total.recuperado)}</td></tr></tfoot>
            </table>
            <p className="hint">Valor procurado = quantidade × preço de venda de tudo que foi pedido. Deixou de vender = só o que não foi convertido em outro produto. Produto novo (não cadastrado) não tem preço no ERP.</p></div>
          ) : aba === 'produtos' ? (
            <div className="table-wrap" tabIndex={0} role="region" aria-label="Produtos mais procurados"><table>
              <caption className="sr-only">Produtos mais procurados</caption>
              <thead><tr><th>Produto</th><th className="r">Vezes</th><th className="r">Unidades</th><th className="r">Valor unitário</th><th className="r">Deixou de vender</th><th className="r">Convertidas</th><th className="r">Estoque hoje</th><th className="r">Último pedido</th></tr></thead>
              <tbody>{r.produtos.map((p, i) => (
                <tr key={i}><td className="wrap">{p.id ? <ItemLink id={p.id}>{p.descricao}</ItemLink> : <>{p.descricao}<small>não cadastrado no ERP</small></>}{p.setor && <small>{p.setor}</small>}</td><td className="r">{int(p.registros)}</td><td className="r">{dec(p.unidades)}</td>
                  <td className="r money">{p.preco_unitario ? brl(p.preco_unitario) : '—'}</td><td className="r money">{brl(p.perdido)}</td><td className="r">{int(p.convertidos)}</td><td className="r">{p.estoque_atual === null ? '—' : dec(p.estoque_atual)}</td><td className="r">{data(p.ultima)}</td></tr>))}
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
              <thead><tr><th>Atendente</th><th className="r">Registros</th><th className="r">Convertidas</th><th className="r">Conversão</th><th className="r">Vendido no lugar</th><th className="r">Deixou de vender</th></tr></thead>
              <tbody>{r.atendentes.map(a => <tr key={a.nome}><td>{a.nome}</td><td className="r">{int(a.registros)}</td><td className="r">{int(a.convertidos)}</td><td className="r">{pct(a.conversao_pct)}</td><td className="r money">{brl(a.recuperado)}</td><td className="r money">{brl(a.perdido)}</td></tr>)}</tbody>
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
              <thead><tr><th>Quando</th><th>Atendente</th><th className="r">Cód.</th><th>Procurou</th><th className="r">Qtd</th><th className="r">Valor unitário</th><th className="r">Valor total</th><th>Conversão</th><th className="r">Cód. conversão</th><th className="r">Deixou de vender</th></tr></thead>
              <tbody>{r.registros.map(x => <tr key={x.id}><td>{dh(x.criado_em)}</td><td className="wrap">{x.vendedora_nome}</td><td className="r">{x.idmercadoriavariacao ?? '—'}</td><td className="wrap">{x.idmercadoriavariacao ? <ItemLink id={x.idmercadoriavariacao}>{x.descricao}</ItemLink> : x.descricao}{x.observacao && <small>{x.observacao}</small>}{(x.cliente_nome || x.cliente_whatsapp) && <small>cliente: {[x.cliente_nome, x.cliente_whatsapp && fone(x.cliente_whatsapp)].filter(Boolean).join(' · ')}</small>}</td>
                <td className="r">{dec(x.qtd)}</td><td className="r money">{x.preco_unitario ? brl(x.preco_unitario) : '—'}</td><td className="r money">{x.valor_total ? brl(x.valor_total) : '—'}</td><td className="wrap">{x.convertido ? <><span className="pill good">Sim: {dec(x.conv_qtd)}×</span> {x.conv_idmercadoriavariacao ? <ItemLink id={x.conv_idmercadoriavariacao}>{x.conv_descricao}</ItemLink> : x.conv_descricao}{x.conv_preco_unitario ? <small>{brl(x.conv_preco_unitario)} cada · total {brl(x.conv_valor_total ?? 0)}</small> : null}</> : <span className="pill bad">Não</span>}</td><td className="r">{x.convertido && x.conv_idmercadoriavariacao ? x.conv_idmercadoriavariacao : '—'}</td><td className="r money">{x.perdido ? brl(x.perdido) : '—'}</td></tr>)}</tbody>
            </table></div>
          )}
          <Pin definido={r.pin_definido} quando={r.pin_atualizado_em} onSalvou={reload} />
        </div>
      )}
    </>
  )
}
