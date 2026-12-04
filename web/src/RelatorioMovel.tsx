// Relatório de um móvel do mapa da loja: o que está em cada prateleira, com o saldo na prateleira, no depósito e no
// ERP (prateleira + depósito = ERP), e a auditoria por amostra: sorteia produtos do móvel, a pessoa conta prateleira e
// depósito e o sistema mostra o que bate e o que diverge. As contagens da prateleira podem ser gravadas.
import { useMemo, useState } from 'react'
import { api, useApi } from './api'
import { type Documento, baixarExcel, baixarPdf } from './exportar'
import { brl, data, dec, int, pct } from './format'
import { ErrorState, Loading } from './ui'

type Linha = { prateleira_id: number; prateleira: string; modulo: string; lado: string; nivel: number | null; tipo: string; idmercadoriavariacao: number; descricao: string | null; principal: boolean; saldo: number; capacidade: number | null; deposito: number | null; estoque_erp: number | null; custo: number; atualizado_em: string }
type Resp = { codigo: string; prateleiras: number; modulos: string[]; linhas: Linha[]; total: { produtos: number; posicoes: number; unidades: number; valor: number; zerados: number; sem_produto: number } }
type Conta = { p: string; d: string }

const num = (s: string) => { const v = Number(s.replace(',', '.')); return s.trim() !== '' && Number.isFinite(v) && v >= 0 ? v : null }
const sortear = <T,>(l: T[], n: number) => { const a = [...l]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]] } return a.slice(0, n) }
const hoje = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10)

export function RelatorioMovel({ codigo, titulo, modulo, onModulo }: { codigo: string; titulo: string; modulo: string | null; onModulo: (m: string | null) => void }) {
  const { data: r, error, loading, reload } = useApi<Resp>(`dash/movel-relatorio?codigo=${codigo}`)
  const [aba, setAba] = useState<'conferencia' | 'auditoria'>('conferencia')
  const [qtd, setQtd] = useState(10), [amostra, setAmostra] = useState<Linha[] | null>(null), [contas, setContas] = useState<Record<number, Conta>>({})
  const [gravando, setGravando] = useState(false), [msg, setMsg] = useState<string | null>(null)
  const linhas = useMemo(() => (r?.linhas ?? []).filter(l => !modulo || l.modulo === modulo), [r, modulo])

  const audit = useMemo(() => (amostra ?? []).map((l, i) => {
    const c = contas[i] ?? { p: '', d: '' }, cp = num(c.p), cd = num(c.d)
    const difP = cp === null ? null : cp - l.saldo, difD = cd === null || l.deposito === null ? null : cd - l.deposito
    const pronto = cp !== null && (cd !== null || l.deposito === null)
    return { l, i, cp, cd, difP, difD, dif: pronto ? (difP ?? 0) + (difD ?? 0) : null }
  }), [amostra, contas])
  const conferidos = audit.filter(a => a.dif !== null), batem = conferidos.filter(a => Math.abs(a.dif!) < 0.001)
  const difUn = conferidos.reduce((s, a) => s + a.dif!, 0), difRs = conferidos.reduce((s, a) => s + a.dif! * a.l.custo, 0)

  if (error) return <ErrorState message={error} onRetry={reload} />
  if (!r) return <Loading rows={5} />

  const nomeLado = (l: Linha) => (l.lado === 'unico' ? 'Posição única' : l.prateleira.split('-')[1])
  function docConferencia(): Documento {
    return { titulo: `Conferência · ${titulo}`, subtitulo: `${modulo ? `Módulo ${modulo} · ` : ''}posição em ${data(hoje())}. Depósito = estoque do ERP menos todas as prateleiras.`, arquivo: `conferencia-${modulo ?? codigo}-${hoje()}`,
      secoes: [{ nome: 'Produtos', colunas: [{ chave: 'prateleira', titulo: 'Prateleira', tipo: 'texto' }, { chave: 'id', titulo: 'Código', tipo: 'inteiro' }, { chave: 'produto', titulo: 'Produto', tipo: 'texto' }, { chave: 'saldo', titulo: 'Prateleira', tipo: 'numero', direita: true }, { chave: 'deposito', titulo: 'Depósito', tipo: 'numero', direita: true }, { chave: 'erp', titulo: 'ERP', tipo: 'numero', direita: true }],
        linhas: linhas.map(l => ({ prateleira: l.prateleira, id: l.idmercadoriavariacao, produto: l.descricao ?? '', saldo: l.saldo, deposito: l.deposito, erp: l.estoque_erp })) }] }
  }
  function docAuditoria(): Documento {
    return { titulo: `Auditoria por amostra · ${titulo}`, subtitulo: `${data(hoje())} · ${conferidos.length} de ${audit.length} itens conferidos · ${batem.length} batem · acurácia ${conferidos.length ? pct(batem.length / conferidos.length * 100) : '—'}`, arquivo: `auditoria-${codigo}-${hoje()}`,
      secoes: [{ nome: 'Amostra', colunas: [{ chave: 'prateleira', titulo: 'Prateleira', tipo: 'texto' }, { chave: 'produto', titulo: 'Produto', tipo: 'texto' }, { chave: 'sp', titulo: 'Sistema prat.', tipo: 'numero', direita: true }, { chave: 'cp', titulo: 'Contado prat.', tipo: 'numero', direita: true }, { chave: 'sd', titulo: 'Sistema dep.', tipo: 'numero', direita: true }, { chave: 'cd', titulo: 'Contado dep.', tipo: 'numero', direita: true }, { chave: 'dif', titulo: 'Diferença', tipo: 'numero', direita: true }],
        linhas: audit.map(a => ({ prateleira: a.l.prateleira, produto: `${a.l.idmercadoriavariacao} · ${a.l.descricao ?? ''}`, sp: a.l.saldo, cp: a.cp, sd: a.l.deposito, cd: a.cd, dif: a.dif })) }] }
  }
  async function gravar() {
    const itens = audit.filter(a => a.cp !== null && a.difP !== 0)
    if (!itens.length) { setMsg('Nenhuma contagem de prateleira diferente do sistema para gravar.'); return }
    if (!confirm(`Gravar ${itens.length} contagem(ns) de prateleira? O saldo da prateleira passa a ser o contado (ajuste de contagem no histórico).`)) return
    setGravando(true); setMsg(null)
    try {
      for (const a of itens) await api('dash/prateleiras/mover', { method: 'POST', body: JSON.stringify({ prateleira_id: a.l.prateleira_id, idmercadoriavariacao: a.l.idmercadoriavariacao, tipo: 'contagem', qtd: a.cp }) })
      setMsg(`${itens.length} contagem(ns) gravada(s).`); reload()
    } catch (e) { setMsg(e instanceof Error ? e.message : String(e)) } finally { setGravando(false) }
  }

  return (
    <section className="rel-movel" aria-busy={loading || undefined}>
      <dl className="rel-totais">
        <div><dt>Prateleiras em uso</dt><dd>{int(r.prateleiras)}</dd></div>
        <div><dt>Produtos</dt><dd>{int(r.total.produtos)}</dd></div>
        <div><dt>Unidades nas prateleiras</dt><dd>{dec(r.total.unidades)}</dd></div>
        <div><dt>Valor a custo</dt><dd>{brl(r.total.valor)}</dd></div>
        <div><dt>Zerados</dt><dd>{int(r.total.zerados)}</dd></div>
        <div><dt>Prateleiras vazias</dt><dd>{int(r.total.sem_produto)}</dd></div>
      </dl>
      {r.modulos.length > 1 && (
        <div className="rel-mods" role="group" aria-label="Módulo">
          <button type="button" className="seg" aria-pressed={!modulo} onClick={() => onModulo(null)}>Todos</button>
          {r.modulos.map(m => <button key={m} type="button" className="seg" aria-pressed={modulo === m} onClick={() => onModulo(m)}>{m}</button>)}
        </div>
      )}
      <div className="rel-abas" role="tablist">
        <button type="button" role="tab" aria-selected={aba === 'conferencia'} onClick={() => setAba('conferencia')}>Conferência</button>
        <button type="button" role="tab" aria-selected={aba === 'auditoria'} onClick={() => setAba('auditoria')}>Auditoria por amostra</button>
      </div>

      {aba === 'conferencia' ? (
        <>
          <div className="rel-barra">
            <p className="hint">Prateleira + depósito = estoque do ERP. O depósito é o ERP menos o que está em todas as prateleiras da loja.</p>
            <span><button type="button" className="btn secondary" onClick={() => void baixarExcel(docConferencia())}>Excel</button> <button type="button" className="btn secondary" onClick={() => void baixarPdf(docConferencia())}>PDF</button></span>
          </div>
          {!linhas.length ? <p className="hint">Nenhum produto ligado às prateleiras {modulo ? `do módulo ${modulo}` : 'deste móvel'}.</p> : (
            <div className="table-wrap" tabIndex={0} role="region" aria-label="Produtos nas prateleiras"><table className="rel-tab">
              <thead><tr><th>Prateleira</th><th>Produto</th><th className="r">Prateleira</th><th className="r">Depósito</th><th className="r">ERP</th><th>Atualizado</th></tr></thead>
              <tbody>{linhas.map(l => (
                <tr key={`${l.prateleira_id}-${l.idmercadoriavariacao}`}>
                  <td>{l.modulo} · {nomeLado(l)}{l.tipo === 'gancheira' && <small> ganchos</small>}</td>
                  <td className="wrap">{l.idmercadoriavariacao} · {l.descricao ?? '—'}</td>
                  <td className={`r${l.saldo <= 0 ? ' down' : ''}`}>{dec(l.saldo)}</td><td className="r">{dec(l.deposito)}</td><td className="r">{dec(l.estoque_erp)}</td>
                  <td>{data(l.atualizado_em.slice(0, 10))}</td>
                </tr>))}
              </tbody>
            </table></div>
          )}
        </>
      ) : (
        <>
          <div className="rel-barra">
            <p className="hint">Sorteia produtos deste móvel{modulo ? ` (módulo ${modulo})` : ''}. Conte a prateleira e o depósito: a diferença compara o contado com o sistema.</p>
            <span className="rel-sorteio">
              <label>Itens <select className="input" value={qtd} onChange={e => setQtd(Number(e.target.value))}>{[5, 10, 20, 50].map(n => <option key={n} value={n}>{n}</option>)}<option value={9999}>Todos</option></select></label>
              <button type="button" className="btn" disabled={!linhas.length} onClick={() => { setAmostra(sortear(linhas, qtd)); setContas({}); setMsg(null) }}>{amostra ? 'Sortear de novo' : 'Sortear amostra'}</button>
            </span>
          </div>
          {!linhas.length ? <p className="hint">Sem produtos para sortear.</p> : amostra && (
            <>
              <dl className="rel-totais">
                <div><dt>Conferidos</dt><dd>{conferidos.length} de {audit.length}</dd></div>
                <div><dt>Batem</dt><dd>{batem.length}</dd></div>
                <div><dt>Acurácia</dt><dd>{conferidos.length ? pct(batem.length / conferidos.length * 100) : '—'}</dd></div>
                <div><dt>Diferença</dt><dd className={difUn ? 'down' : ''}>{dec(difUn)} un. · {brl(difRs)}</dd></div>
              </dl>
              <div className="table-wrap" tabIndex={0} role="region" aria-label="Amostra para contar"><table className="rel-tab">
                <thead><tr><th>Prateleira</th><th>Produto</th><th className="r">Sistema prat.</th><th>Contado prat.</th><th className="r">Sistema dep.</th><th>Contado dep.</th><th className="r">Diferença</th></tr></thead>
                <tbody>{audit.map(a => (
                  <tr key={a.i} className={a.dif === null ? '' : Math.abs(a.dif) < 0.001 ? 'ok' : 'diverge'}>
                    <td>{a.l.modulo} · {nomeLado(a.l)}</td><td className="wrap">{a.l.idmercadoriavariacao} · {a.l.descricao ?? '—'}</td>
                    <td className="r">{dec(a.l.saldo)}</td>
                    <td><input className="input rel-conta" inputMode="decimal" aria-label={`Contado na prateleira: ${a.l.descricao ?? a.l.idmercadoriavariacao}`} value={contas[a.i]?.p ?? ''} onChange={e => setContas({ ...contas, [a.i]: { p: e.target.value, d: contas[a.i]?.d ?? '' } })} /></td>
                    <td className="r">{dec(a.l.deposito)}</td>
                    <td><input className="input rel-conta" inputMode="decimal" aria-label={`Contado no depósito: ${a.l.descricao ?? a.l.idmercadoriavariacao}`} value={contas[a.i]?.d ?? ''} onChange={e => setContas({ ...contas, [a.i]: { p: contas[a.i]?.p ?? '', d: e.target.value } })} /></td>
                    <td className="r">{a.dif === null ? '—' : `${a.dif > 0 ? '+' : ''}${dec(a.dif)}`}</td>
                  </tr>))}
                </tbody>
              </table></div>
              <div className="rel-barra">
                <span><button type="button" className="btn" disabled={gravando} onClick={() => void gravar()}>{gravando ? 'Gravando…' : 'Gravar contagens da prateleira'}</button></span>
                <span><button type="button" className="btn secondary" onClick={() => void baixarExcel(docAuditoria())}>Excel</button> <button type="button" className="btn secondary" onClick={() => void baixarPdf(docAuditoria())}>PDF</button></span>
              </div>
              {msg && <p className="hint" role="status">{msg}</p>}
            </>
          )}
        </>
      )}
    </section>
  )
}
