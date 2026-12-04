// Prateleiras de uma gôndola (painel do mapa da loja) e o relatório de entradas e saídas das prateleiras.
import { useState } from 'react'
import { api, useApi } from './api'
import { data, dec, int } from './format'
import { ItemLink } from './ProdutoPainel'
import { prateleirasPadrao } from './mapaLayout'
import { Empty, ErrorState, Loading } from './ui'
import { LoaderCircle } from 'lucide-react'

type ProdPrat = { idmercadoriavariacao: number; descricao: string | null; principal: boolean; ordem: number; capacidade: number | null; saldo: number; deposito: number | null; estoque_erp: number | null; atualizado_em: string }
type Prat = { id: number; codigo: string; gondola: string; letra: string; lado: string; nivel: number | null; tipo: string; nome: string | null; ativo: boolean; produtos: ProdPrat[] }
const LADO: Record<string, string> = { frente: 'Frente', costas: 'Costas', topo: 'Topo (nível 5)', lateral_esq: 'Lateral esquerda (pendurar)', lateral_dir: 'Lateral direita (pendurar)', unico: 'Posição única' }

export async function gerarPrateleiras() { return api<{ criadas: number; ja_existiam: number }>('dash/prateleiras/gerar', { method: 'POST', body: JSON.stringify({ prateleiras: prateleirasPadrao() }) }) }

function Acao({ prat, p, onFeito }: { prat: Prat; p: ProdPrat; onFeito: () => void }) {
  const [tipo, setTipo] = useState<'' | 'reposicao' | 'contagem' | 'retirada'>(''), [qtd, setQtd] = useState(''), [erro, setErro] = useState<string | null>(null), [ocupado, setOcupado] = useState(false)
  async function enviar() {
    const q = Number(qtd.replace(',', '.'))
    if (!Number.isFinite(q) || q < 0) { setErro('Quantidade inválida.'); return }
    setOcupado(true); setErro(null)
    try { await api('dash/prateleiras/mover', { method: 'POST', body: JSON.stringify({ prateleira_id: prat.id, idmercadoriavariacao: p.idmercadoriavariacao, tipo, qtd: q }) }); setTipo(''); setQtd(''); onFeito() }
    catch (e) { setErro(e instanceof Error ? e.message : String(e)) } finally { setOcupado(false) }
  }
  if (!tipo) return (
    <span className="prat-acoes">
      <button type="button" className="btn" onClick={() => setTipo('reposicao')}>Repor</button>
      <button type="button" className="btn secondary" onClick={() => setTipo('contagem')}>Contar</button>
      <button type="button" className="btn secondary" onClick={() => setTipo('retirada')}>Retirar</button>
    </span>
  )
  return (
    <form className="prat-form" onSubmit={e => { e.preventDefault(); void enviar() }}>
      <label>{tipo === 'reposicao' ? 'Quantas unidades foram repostas?' : tipo === 'contagem' ? 'Quantas unidades tem na prateleira agora?' : 'Quantas unidades saíram da prateleira (voltaram ao depósito, avaria…)?'}
        <input className="input" inputMode="decimal" value={qtd} onChange={e => setQtd(e.target.value)} autoFocus />
      </label>
      <button type="submit" className="btn" disabled={ocupado}>Salvar</button><button type="button" className="btn secondary" onClick={() => setTipo('')}>Cancelar</button>
      {erro && <small className="down" role="alert">{erro}</small>}
    </form>
  )
}

function AdicionarProduto({ prat, onFeito }: { prat: Prat; onFeito: () => void }) {
  const [busca, setBusca] = useState(''), [q, setQ] = useState(''), [erro, setErro] = useState<string | null>(null)
  const { data: r, loading: buscando } = useApi<{ rows: { idmercadoriavariacao: number; descricao: string | null; estoque_atual: number | null }[] }>(q.length >= 2 ? `dash/produtos?busca=${encodeURIComponent(q)}&limit=8&offset=0` : null)
  async function add(id: number) {
    setErro(null)
    try { await api('dash/prateleiras/produto', { method: 'POST', body: JSON.stringify({ prateleira_id: prat.id, idmercadoriavariacao: id }) }); setBusca(''); setQ(''); onFeito() }
    catch (e) { setErro(e instanceof Error ? e.message : String(e)) }
  }
  return (
    <div className="prat-add">
      <form onSubmit={e => { e.preventDefault(); setQ(busca.trim()) }}>
        <label className="sr-only" htmlFor={`add-${prat.id}`}>Adicionar produto à prateleira {prat.codigo}</label>
        <input id={`add-${prat.id}`} className="input" value={busca} onChange={e => setBusca(e.target.value)} placeholder="Adicionar produto: código, nome ou código de barras" />
        <button type="submit" className="btn secondary" disabled={buscando}>{buscando ? <LoaderCircle size={18} className="spin" aria-label="Procurando" /> : 'Buscar'}</button>
      </form>
      {q && buscando && <small className="coletor-procurando"><LoaderCircle size={14} className="spin" aria-hidden />Procurando…</small>}
      {q && r && (r.rows.length ? <ul className="prat-busca">{r.rows.map(x => <li key={x.idmercadoriavariacao}><button type="button" className="ver-mais" onClick={() => void add(x.idmercadoriavariacao)}>{x.idmercadoriavariacao} · {x.descricao}</button> <small>{dec(x.estoque_atual)} un. no ERP</small></li>)}</ul> : <small className="muted">Nada encontrado.</small>)}
      {erro && <small className="down" role="alert">{erro}</small>}
    </div>
  )
}

export function PainelPrateleiras({ gondola, onGerou }: { gondola: string; onGerou?: () => void }) {
  const { data: r, error, reload } = useApi<{ prateleiras: Prat[] }>(`dash/prateleiras?gondola=${gondola}`)
  const [aberta, setAberta] = useState<number | null>(null), [gerando, setGerando] = useState(false), [msg, setMsg] = useState<string | null>(null)
  if (error) return <ErrorState message={error} onRetry={reload} />
  if (!r) return <Loading rows={3} />
  if (!r.prateleiras.length) return (
    <div><p className="hint">Esta gôndola ainda não tem prateleiras cadastradas.</p>
      <button type="button" className="btn" disabled={gerando} onClick={async () => { setGerando(true); try { const x = await gerarPrateleiras(); setMsg(`${x.criadas} prateleiras criadas na loja.`); reload(); onGerou?.() } catch (e) { setMsg(e instanceof Error ? e.message : String(e)) } finally { setGerando(false) } }}>Criar as prateleiras padrão da loja</button>
      {msg && <p className="hint" role="status">{msg}</p>}</div>
  )
  const ativas = r.prateleiras.filter(p => p.ativo !== false)
  if (!ativas.length) return <p className="hint">Este módulo está desmontado: nenhuma prateleira em uso.</p>
  const lados = [...new Set(ativas.map(p => p.lado))]
  async function principal(p: Prat, x: ProdPrat) { await api('dash/prateleiras/produto', { method: 'POST', body: JSON.stringify({ prateleira_id: p.id, idmercadoriavariacao: x.idmercadoriavariacao, principal: true }) }); reload() }
  async function remover(p: Prat, x: ProdPrat) { if (!confirm(`Tirar ${x.descricao ?? x.idmercadoriavariacao} da prateleira ${p.codigo}? O saldo dela volta a contar como depósito.`)) return; await api('dash/prateleiras/produto', { method: 'POST', body: JSON.stringify({ prateleira_id: p.id, idmercadoriavariacao: x.idmercadoriavariacao, remover: true }) }); reload() }
  return (
    <div className="prat-lista">
      {lados.map(l => (
        <section key={l}><h4>{LADO[l] ?? l}</h4>
          {ativas.filter(p => p.lado === l).sort((a, b) => (b.nivel ?? 0) - (a.nivel ?? 0)).map(p => {
            const vazio = p.produtos.filter(x => x.saldo <= 0).length
            return (
              <div key={p.id} className={`prat ${vazio ? 'prat-falta' : ''}`}>
                <button type="button" className="prat-cab" aria-expanded={aberta === p.id} onClick={() => setAberta(aberta === p.id ? null : p.id)}>
                  <b>{p.codigo}</b>{p.tipo === 'gancheira' && <span className="prat-tag">ganchos</span>}{p.nome && <span> · {p.nome}</span>}<small>{p.produtos.length ? `${p.produtos.length} ${p.produtos.length === 1 ? 'produto' : 'produtos'} · ${dec(p.produtos.reduce((a, x) => a + x.saldo, 0))} un.${vazio ? ` · ${vazio} zerado${vazio > 1 ? 's' : ''}` : ''}` : 'vazia'}</small>
                </button>
                {aberta === p.id && (
                  <div className="prat-corpo">
                    {p.produtos.map(x => (
                      <div key={x.idmercadoriavariacao} className="prat-prod">
                        <div><ItemLink id={x.idmercadoriavariacao}>{x.descricao ?? `Item ${x.idmercadoriavariacao}`}</ItemLink>
                          <small>Prateleira <b className={x.saldo <= 0 ? 'down' : ''}>{dec(x.saldo)}</b>{x.capacidade ? ` de ${dec(x.capacidade)}` : ''} · depósito {x.deposito === null ? '—' : dec(x.deposito)} · ERP {x.estoque_erp === null ? '—' : dec(x.estoque_erp)}{x.principal ? ' · prateleira principal' : ''}</small>
                          <span className="prat-links">{!x.principal && <button type="button" className="ver-mais" onClick={() => void principal(p, x)}>tornar principal</button>}<button type="button" className="ver-mais" onClick={() => void remover(p, x)}>tirar daqui</button></span>
                        </div>
                        <Acao prat={p} p={x} onFeito={reload} />
                      </div>
                    ))}
                    <AdicionarProduto prat={p} onFeito={reload} />
                  </div>
                )}
              </div>
            )
          })}
        </section>
      ))}
    </div>
  )
}

type Mov = { prateleira: string | null; nome_prateleira: string | null; gondola: string | null; idmercadoriavariacao: number; descricao: string | null; vendido: number; vendido_sem_saldo: number; reposto: number; reposicoes: number; ultima_reposicao: string | null; retirado: number; ajuste_contagem: number; saldo_prateleira: number; deposito: number | null; quem: string }
type RespMov = { de: string; ate: string; linhas: Mov[]; por_dia: { dia: string; vendido: number; reposto: number }[]; total: { vendido: number; vendido_sem_saldo: number; reposto: number; retirado: number; ajuste_contagem: number; produtos: number } }

// Período diário/semanal/mensal na URL (mesma ideia da tela de validades).
const iso = (d: Date) => d.toISOString().slice(0, 10)
const hoje = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10)
function periodo(tipo: string, ref: string): [string, string, string] {
  const d = new Date(`${ref}T12:00:00Z`)
  if (tipo === 'dia') return [ref, ref, data(ref)]
  if (tipo === 'sem') { const s = new Date(d); s.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); const f = new Date(s); f.setUTCDate(s.getUTCDate() + 6); return [iso(s), iso(f), `${data(iso(s))} a ${data(iso(f))}`] }
  const s = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)), f = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0))
  return [iso(s), iso(f), s.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' })]
}
function mover(tipo: string, ref: string, n: number) { const d = new Date(`${ref}T12:00:00Z`); if (tipo === 'dia') d.setUTCDate(d.getUTCDate() + n); else if (tipo === 'sem') d.setUTCDate(d.getUTCDate() + 7 * n); else d.setUTCMonth(d.getUTCMonth() + n, 1); return iso(d) }

export function MovPrateleiras({ gondola, tipo, refData: ref, setTipo, setRef }: { gondola: string | null; tipo: string; refData: string; setTipo: (t: string) => void; setRef: (r: string) => void }) {
  const r0 = ref || hoje(), [de, ate, rotulo] = periodo(tipo, r0)
  const { data: r, error, loading, reload } = useApi<RespMov>(`dash/prateleiras-mov?de=${de}&ate=${ate}${gondola ? `&gondola=${gondola}` : ''}`)
  return (
    <section className="aud-card section" aria-labelledby="mov-h">
      <h2 id="mov-h">Entradas e saídas das prateleiras{gondola ? ` · ${gondola}` : ''}</h2>
      <p className="hint">O que saiu da prateleira (vendas baixadas pelo sistema), o que foi reposto do depósito, contado e retirado, e o que ficou na prateleira e no depósito.</p>
      <div className="vence-periodo">
        <div className="chips" role="group" aria-label="Período">
          {[['dia', 'Diário'], ['sem', 'Semanal'], ['mes', 'Mensal']].map(([k, n]) => <button key={k} className="chip" aria-pressed={tipo === k} onClick={() => setTipo(k)}>{n}</button>)}
        </div>
        <div className="vence-nav">
          <button type="button" className="btn secondary icon" onClick={() => setRef(mover(tipo, r0, -1))} aria-label="Período anterior">‹</button>
          <b aria-live="polite">{rotulo}</b>
          <button type="button" className="btn secondary icon" onClick={() => setRef(mover(tipo, r0, 1))} aria-label="Próximo período">›</button>
          <button type="button" className="ver-mais" onClick={() => setRef('')}>hoje</button>
        </div>
      </div>
      {error ? <ErrorState message={error} onRetry={reload} /> : !r ? <Loading rows={4} /> : (
        <div aria-busy={loading || undefined}>
          <div className="custos-kpis">
            <div><span>Saiu (vendido)</span><b>{dec(r.total.vendido)} un.</b><small>{r.total.vendido_sem_saldo ? `+ ${dec(r.total.vendido_sem_saldo)} un. vendidas sem saldo na prateleira` : 'todas com saldo na prateleira'}</small></div>
            <div><span>Reposto</span><b>{dec(r.total.reposto)} un.</b><small>do depósito para a prateleira</small></div>
            <div><span>Retirado</span><b>{dec(r.total.retirado)} un.</b><small>ajuste das contagens {r.total.ajuste_contagem > 0 ? '+' : ''}{dec(r.total.ajuste_contagem)} un.</small></div>
            <div><span>Produtos movimentados</span><b>{int(r.total.produtos)}</b><small>{data(r.de)} a {data(r.ate)}</small></div>
          </div>
          {r.linhas.length === 0 ? <Empty>Nenhum movimento nas prateleiras neste período.</Empty> : (
            <div className="table-wrap" tabIndex={0} role="region" aria-label="Movimento por prateleira e produto"><table>
              <caption className="sr-only">Movimento por prateleira e produto</caption>
              <thead><tr><th>Prateleira</th><th>Produto</th><th className="r">Saiu</th><th className="r">Reposto</th><th className="r">Retirado</th><th className="r">Ajuste contagem</th><th className="r">Na prateleira</th><th className="r">No depósito</th><th>Quem repôs</th></tr></thead>
              <tbody>{r.linhas.map((l, i) => (
                <tr key={i}><td>{l.prateleira ?? '—'}{l.nome_prateleira && <small>{l.nome_prateleira}</small>}</td>
                  <td className="wrap"><ItemLink id={l.idmercadoriavariacao}>{l.descricao ?? `Item ${l.idmercadoriavariacao}`}</ItemLink></td>
                  <td className="r">{dec(l.vendido)}{l.vendido_sem_saldo > 0 && <small className="down">+{dec(l.vendido_sem_saldo)} sem saldo</small>}</td>
                  <td className="r">{dec(l.reposto)}{l.reposicoes > 0 && <small>{l.reposicoes} {l.reposicoes === 1 ? 'vez' : 'vezes'}</small>}</td>
                  <td className="r">{l.retirado ? dec(l.retirado) : '—'}</td><td className="r">{l.ajuste_contagem ? `${l.ajuste_contagem > 0 ? '+' : ''}${dec(l.ajuste_contagem)}` : '—'}</td>
                  <td className="r"><b className={l.saldo_prateleira <= 0 ? 'down' : ''}>{dec(l.saldo_prateleira)}</b></td><td className="r">{l.deposito === null ? '—' : dec(l.deposito)}</td><td className="wrap">{l.quem || '—'}</td></tr>))}
              </tbody>
            </table></div>
          )}
          <p className="hint">“Sem saldo na prateleira”: venda maior que o saldo da prateleira (reposição não registrada ou venda direto do depósito). Vendas entram nas prateleiras a cada 15 minutos.</p>
        </div>
      )}
    </section>
  )
}
