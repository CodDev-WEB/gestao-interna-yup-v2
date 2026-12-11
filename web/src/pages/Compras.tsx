import { useState } from 'react'
import { type Page, useApi } from '../api'
import { brl, data, dec, int, pct } from '../format'
import { AvisoCarga, type Carga, CLASSES, ClasseTag } from '../gestao'
import { ItemLink } from '../ProdutoPainel'
import { AlertTriangle, ShoppingCart, Star, Wallet } from 'lucide-react'
import { type Col, DataTable, Empty, ErrorState, Loading, Metric, PageHead, SearchBox, useParam, useTableState } from '../ui'

type Item = {
  idmercadoriavariacao: number; descricao: string | null; codigobarras: string | null; secao: string | null; classe: string
  estoque: number | string; custo: number | string | null; venda_media_diaria: number | string; desvio_diario: number | string
  estoque_seguranca: number | string; ponto_pedido: number | string; estoque_maximo: number | string; demanda_erratica: boolean
  em_ruptura: boolean; sugestao_compra: number | string; valor_sugestao: number | string | null; cobertura_dias: number | string | null
  ultimo_preco_compra: number | null; ultimo_fornecedor: string | null; ultima_compra: string | null; referencia: string
}
type Param = { classe: string; nivel_servico: number | string; prazo_entrega_dias: number; revisao_dias: number }
type Resp = Page<Item> & { carga: Carga; parametros: Param[] }
type Forn = { idfornecedor: number; nome: string; itens: number; valor: number; sem_custo: number; em_falta: number; classe_a: number }
type RespForn = { rows: Forn[]; itens: number; valor: number }


export default function Compras() {
  const [classe, setClasse] = useParam('classe')
  const [ruptura, setRuptura] = useParam('ruptura')
  const [busca, setBusca] = useParam('busca')
  const [forn, setForn] = useParam('fornecedor')
  const [verTodos, setVerTodos] = useState(false)
  // Sem ordem escolhida, a API ordena por prioridade: classe A primeiro, itens em falta, maior venda.
  const t = useTableState('prioridade')
  const qs = new URLSearchParams({ limit: String(t.pageSize), offset: String((t.page - 1) * t.pageSize), ordem: t.sort, dir: t.dir })
  const fs = new URLSearchParams()
  if (classe) fs.set('classe', classe); if (ruptura) fs.set('ruptura', '1'); if (busca) fs.set('busca', busca)
  fs.forEach((v, k) => qs.set(k, v))
  // Com um fornecedor escolhido, a lista dele vem inteira (vira o pedido ao exportar).
  if (forn) { qs.set('fornecedor', forn); qs.set('limit', '1000'); qs.set('offset', '0') }
  const { data: p, error, loading, reload } = useApi<Resp>(`dash/reposicao?${qs}`)
  const fr = useApi<RespForn>(`dash/reposicao-fornecedores?${fs}`)
  const fornecedores = fr.data?.rows ?? []
  const escolhido = fornecedores.find(f => String(f.idfornecedor) === forn)
  // setForn já volta para a página 1 (chamar t.onPage junto desfaria a escolha: as duas mudanças partem do mesmo endereço).
  const escolher = (id: string) => setForn(id)
  const visiveis = verTodos ? fornecedores : fornecedores.slice(0, 12)

  const cols: Col<Item>[] = [
    { key: 'descricao', label: 'Produto', wrap: true, sort: true, render: r => <><ItemLink id={r.idmercadoriavariacao}>{r.descricao || `Variação ${r.idmercadoriavariacao}`}</ItemLink><small>{r.codigobarras || 'sem código de barras'} · {r.secao || 'sem seção'}</small></> },
    { key: 'classe', label: 'Classe', sort: true, tipo: 'texto', render: r => <ClasseTag classe={r.classe} /> },
    { key: 'estoque', label: 'Estoque', right: true, sort: true, render: r => <>{r.em_ruptura ? <span className="status-bad">{dec(r.estoque)}</span> : dec(r.estoque)}{r.em_ruptura && <small>em falta</small>}</> },
    { key: 'venda_media_diaria', label: 'Venda por dia', right: true, sort: true, render: r => <>{dec(r.venda_media_diaria)}{r.demanda_erratica && <small>demanda irregular</small>}</> },
    { key: 'ponto_pedido', label: 'Ponto de pedido', right: true, sort: true, tipo: 'numero', render: r => <>{int(r.ponto_pedido)}<small>segurança {int(r.estoque_seguranca)}</small></> },
    { key: 'estoque_maximo', label: 'Máximo', right: true, sort: true, tipo: 'numero', sm: false, render: r => int(r.estoque_maximo) },
    { key: 'sugestao_compra', label: 'Comprar', right: true, sort: true, tipo: 'numero', className: 'money', render: r => int(r.sugestao_compra) },
    { key: 'valor_sugestao', label: 'Valor (custo)', right: true, sort: true, render: r => r.valor_sugestao === null ? <span className="muted">sem custo</span> : brl(r.valor_sugestao) },
    { key: 'compra', label: 'Última compra', right: true, sm: false, render: r => r.ultimo_preco_compra === null ? <span className="muted">—</span> : <>{brl(r.ultimo_preco_compra)}<small>{r.ultimo_fornecedor ?? '—'} · {data(r.ultima_compra)}</small></> },
  ]
  const param = (c: string) => p?.parametros.find(x => x.classe === c)

  return (
    <>
      <PageHead section="COMPRAS" title="Compras sugeridas">
        Itens que chegaram ao ponto de pedido: a venda esperada durante o prazo de entrega mais uma reserva para a variação da demanda. A quantidade leva o estoque até o máximo da classe.
      </PageHead>
      <AvisoCarga carga={p?.carga ?? null} oQue="A sugestão usa a venda dos últimos 90 dias carregados e o estoque de hoje, então vale como conferência, não como pedido, até a carga chegar a hoje." />
      <div className="controls">
        <div className="chips" role="group" aria-label="Classe">
          <button className="chip" aria-pressed={!classe} onClick={() => setClasse('')}>Todas as classes</button>
          {CLASSES.map(c => <button key={c.id} className="chip" aria-pressed={classe === c.id} onClick={() => setClasse(c.id)} title={c.desc}>{c.nome}</button>)}
        </div>
        <div className="chips" role="group" aria-label="Situação">
          <button className="chip" aria-pressed={!ruptura} onClick={() => setRuptura('')}>Tudo que chegou ao ponto</button>
          <button className="chip" aria-pressed={!!ruptura} onClick={() => setRuptura('1')}>Só os que estão em falta</button>
        </div>
        <label className="pager-size">Fornecedor
          <select className="select" value={forn} onChange={e => escolher(e.target.value)} aria-label="Fornecedor">
            <option value="">Todos os fornecedores{fr.data ? ` (${int(fornecedores.length)})` : ''}</option>
            {[...fornecedores].sort((x, y) => (x.idfornecedor === 0 ? 1 : 0) - (y.idfornecedor === 0 ? 1 : 0) || x.nome.localeCompare(y.nome, 'pt-BR')).map(f => <option key={f.idfornecedor} value={f.idfornecedor}>{f.nome}</option>)}
          </select>
        </label>
        <SearchBox value={busca} onChange={setBusca} placeholder="Buscar produto" />
      </div>
      {forn ? (
        // Um fornecedor escolhido: só os números dele (trocar pelo seletor acima).
        <section className="panel section" aria-labelledby="forn-h" data-exportar-titulo={escolhido?.nome ?? `Fornecedor ${forn}`}>
          <div className="group-title"><h2 id="forn-h">{escolhido?.nome ?? (fr.data ? 'Fornecedor sem itens com esses filtros' : 'Fornecedor')}</h2><button type="button" className="ver-mais" onClick={() => escolher('')}>ver todos os fornecedores</button></div>
          {fr.error ? <ErrorState message={fr.error} onRetry={fr.reload} /> : !fr.data ? <Loading rows={2} /> : escolhido ? (
            <div className="metrics">
              <Metric icon={<ShoppingCart size={16} />} label="Itens para comprar" value={int(escolhido.itens)} detail={escolhido.idfornecedor ? 'última compra foi com ele' : 'itens sem compra registrada'} />
              <Metric icon={<Wallet size={16} />} tone="green" label="Valor (custo)" value={brl(escolhido.valor)} detail={escolhido.sem_custo ? `${int(escolhido.sem_custo)} sem custo cadastrado` : `${pct(fr.data.valor ? escolhido.valor * 100 / fr.data.valor : 0)} do total sugerido`} />
              <Metric icon={<AlertTriangle size={16} />} tone="red" label="Em falta" value={int(escolhido.em_falta)} detail="estoque zerado hoje" />
              <Metric icon={<Star size={16} />} tone="purple" label="Classe A" value={int(escolhido.classe_a)} detail="os que mais vendem" />
            </div>
          ) : <Empty>Nenhum item deste fornecedor com esses filtros.</Empty>}
        </section>
      ) : (
        <section className="panel section" aria-labelledby="forn-h">
          <div className="group-title"><h2 id="forn-h">Sugestão por fornecedor</h2><span>{fr.data ? `${int(fr.data.itens)} itens · ${brl(fr.data.valor)} a custo · ${int(fornecedores.length)} fornecedores` : ''}</span></div>
          <p className="hint">Cada item conta no fornecedor da sua última compra. Clique num fornecedor para ver só os itens dele.</p>
          {fr.error ? <ErrorState message={fr.error} onRetry={fr.reload} /> : !fr.data ? <Loading rows={4} /> : fornecedores.length === 0 ? <Empty>Nenhum item precisa de compra com esses filtros.</Empty> : (
            <>
              <div className="table-wrap">
                <table>
                  <caption className="sr-only">Sugestão de compra por fornecedor</caption>
                  <thead><tr><th>Fornecedor</th><th className="r">Itens</th><th className="r">Em falta</th><th className="r">Classe A</th><th className="r">Valor (custo)</th></tr></thead>
                  <tbody>
                    {visiveis.map(f => (
                      <tr key={f.idfornecedor}>
                        <td className="wrap"><button type="button" className="vp-link" onClick={() => escolher(String(f.idfornecedor))}>{f.nome}</button></td>
                        <td className="r">{int(f.itens)}</td>
                        <td className="r">{f.em_falta ? <span className="status-bad">{int(f.em_falta)}</span> : '—'}</td>
                        <td className="r">{f.classe_a ? int(f.classe_a) : '—'}</td>
                        <td className="r money">{brl(f.valor)}{f.sem_custo > 0 && <small>{int(f.sem_custo)} sem custo</small>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {fornecedores.length > 12 && <button type="button" className="ver-mais" onClick={() => setVerTodos(v => !v)} aria-expanded={verTodos}>{verTodos ? 'mostrar só os 12 maiores' : `ver todos os ${int(fornecedores.length)} fornecedores`}</button>}
            </>
          )}
        </section>
      )}
      {error ? <ErrorState message={error} onRetry={reload} /> : !p ? <Loading /> : p.rows.length === 0 ? <Empty>Nenhum item precisa de compra com esses filtros.</Empty> : (
        <DataTable busy={loading} caption="Compras sugeridas" cols={cols} rows={p.rows} total={p.total} page={forn ? 1 : t.page} pageSize={forn ? Math.max(p.total, 1) : t.pageSize} onPage={t.onPage} onPageSize={forn ? undefined : t.onPageSize} sort={t.sort} dir={t.dir} onSort={t.onSort} rowKey={r => String(r.idmercadoriavariacao)} />
      )}
      {p && p.parametros.length > 0 && (
        <section className="panel section" aria-labelledby="param-h">
          <h2 id="param-h">Como a sugestão é calculada</h2>
          <p className="hint">Ponto de pedido = venda média diária × prazo de entrega + z × desvio diário × √prazo. Máximo = ponto de pedido + venda média × dias entre revisões. Itens com desvio maior que a média têm demanda irregular: confira antes de comprar. Venda dos 90 dias até {data(p.rows[0]?.referencia ?? null)}.</p>
          <div className="table-wrap">
            <table>
              <caption className="sr-only">Parâmetros por classe</caption>
              <thead><tr><th>Classe</th><th className="r">Nível de serviço</th><th className="r">Prazo de entrega</th><th className="r">Revisão</th></tr></thead>
              <tbody>
                {CLASSES.map(c => { const x = param(c.id); return x ? (
                  <tr key={c.id}><td><ClasseTag classe={c.id} /> {c.desc}</td><td className="r">{pct(Number(x.nivel_servico) * 100, 0)}</td><td className="r">{int(x.prazo_entrega_dias)} dias</td><td className="r">a cada {int(x.revisao_dias)} dias</td></tr>
                ) : null })}
              </tbody>
            </table>
          </div>
          <p className="hint" style={{ marginTop: 10 }}>O prazo de entrega padrão é de 7 dias. Para mudar por classe, edite a tabela <code>cfg_reposicao</code> no Supabase.</p>
        </section>
      )}
    </>
  )
}
