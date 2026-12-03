// Coletor de prateleiras (celular): escolhe o módulo, o lado e o nível, marca se a posição é prateleira ou
// gancheira, lê o código de barras, confere a quantidade e salva: o produto fica ligado àquela prateleira com a
// contagem. Para a implantação (contagem inicial) e para conferências.
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, logout, useApi } from '../api'
import { dec } from '../format'
import { BLOCOS, CODIGOS, ILHAS, UNICOS, ZONAS } from '../mapaLayout'
import { gerarPrateleiras } from '../Prateleiras'
import { useParam, useParamsSet } from '../ui'
import logo from '../assets/logo-yup.png'
import { LoaderCircle } from 'lucide-react'

const LeitorCodigo = lazy(() => import('../LeitorCodigo'))

type ProdPrat = { idmercadoriavariacao: number; descricao: string | null; principal: boolean; saldo: number; deposito: number | null; estoque_erp: number | null }
type Prat = { id: number; codigo: string; lado: string; nivel: number | null; tipo: string; produtos: ProdPrat[] }
type Prod = { idmercadoriavariacao: number; descricao: string | null; codigobarras: string | null; estoque_atual: number | null }
type Lado = { id: string; nome: string; niveis: number[]; suf: (n: number) => string }

function ladosDo(modulo: string): Lado[] {
  const letra = modulo.charAt(0)
  if (UNICOS.has(letra)) return [{ id: 'unico', nome: 'Posição única', niveis: [0], suf: () => 'U' }]
  const l: Lado[] = [{ id: 'frente', nome: 'Frente', niveis: [1, 2, 3, 4], suf: n => `F${n}` }]
  if (ILHAS.has(letra)) l.push({ id: 'costas', nome: 'Costas', niveis: [1, 2, 3, 4], suf: n => `C${n}` })
  l.push({ id: 'topo', nome: 'Topo', niveis: [5], suf: () => 'T5' })
  if (ILHAS.has(letra)) l.push({ id: 'lateral_esq', nome: 'Lateral esq.', niveis: [0], suf: () => 'LE' }, { id: 'lateral_dir', nome: 'Lateral dir.', niveis: [0], suf: () => 'LD' })
  return l
}

export default function Coletor() {
  const [modulo] = useParam('modulo')
  const [ladoId] = useParam('lado', 'frente')
  const [nivelS, setNivel] = useParam('nivel', '1')
  const mudar = useParamsSet()
  const { data: r, error, reload } = useApi<{ prateleiras: Prat[] }>(modulo ? `dash/prateleiras?gondola=${modulo}` : null)
  const [criando, setCriando] = useState(false)
  const lados = modulo ? ladosDo(modulo) : []
  const lado = lados.find(l => l.id === ladoId) ?? lados[0]
  const nivel = lado && lado.niveis.includes(Number(nivelS)) ? Number(nivelS) : lado?.niveis[0] ?? 0
  const codigo = modulo && lado ? `${modulo}-${lado.suf(nivel)}` : ''
  const prat = r?.prateleiras.find(p => p.codigo === codigo) ?? null

  // Leitura e cadastro
  const [cod, setCod] = useState(''), [camera, setCamera] = useState(false), [achados, setAchados] = useState<Prod[] | null>(null), [prod, setProd] = useState<Prod | null>(null)
  const [buscando, setBuscando] = useState(false)
  const [qtd, setQtd] = useState(''), [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null), [salvando, setSalvando] = useState(false)
  const qtdRef = useRef<HTMLInputElement>(null), codRef = useRef<HTMLInputElement>(null)
  const limpar = () => { setCod(''); setAchados(null); setProd(null); setQtd(''); setTimeout(() => codRef.current?.focus(), 50) }

  const buscar = useCallback(async (c: string) => {
    const q = c.trim(); if (!q) return
    setCamera(false); setMsg(null); setProd(null); setCod(q); setBuscando(true)
    try {
      const res = await api<{ rows: Prod[] }>(`dash/produtos?busca=${encodeURIComponent(q)}&limit=8&offset=0`)
      const exato = res.rows.filter(p => p.codigobarras === q || String(p.idmercadoriavariacao) === q)
      const l = exato.length ? exato : res.rows
      setAchados(l)
      if (l.length === 1) { setProd(l[0]); setTimeout(() => qtdRef.current?.focus(), 50) }
      if (!l.length) setMsg({ ok: false, t: `Nenhum produto com o código ${q}.` })
    } catch (e) { setMsg({ ok: false, t: e instanceof Error ? e.message : String(e) }) } finally { setBuscando(false) }
  }, [])

  async function salvar() {
    if (!prat || !prod) return
    const n = Number(qtd.replace(',', '.'))
    if (!Number.isFinite(n) || n < 0) { setMsg({ ok: false, t: 'Digite a quantidade contada.' }); return }
    setSalvando(true); setMsg(null)
    try {
      if (!prat.produtos.some(p => p.idmercadoriavariacao === prod.idmercadoriavariacao))
        await api('dash/prateleiras/produto', { method: 'POST', body: JSON.stringify({ prateleira_id: prat.id, idmercadoriavariacao: prod.idmercadoriavariacao }) })
      await api('dash/prateleiras/mover', { method: 'POST', body: JSON.stringify({ prateleira_id: prat.id, idmercadoriavariacao: prod.idmercadoriavariacao, tipo: 'contagem', qtd: n, observacao: 'coletor' }) })
      setMsg({ ok: true, t: `${dec(n)} un. de ${prod.descricao ?? prod.idmercadoriavariacao} em ${prat.codigo}` }); try { navigator.vibrate?.([40, 40, 40]) } catch { /* */ }
      reload(); limpar()
    } catch (e) { setMsg({ ok: false, t: e instanceof Error ? e.message : String(e) }) } finally { setSalvando(false) }
  }
  async function tipo(t: 'nivel' | 'gancheira') { if (!prat) return; await api('dash/prateleiras/renomear', { method: 'POST', body: JSON.stringify({ id: prat.id, tipo: t }) }); reload() }
  async function editar(p: ProdPrat) { const v = prompt(`Quantidade de ${p.descricao ?? p.idmercadoriavariacao} em ${codigo}:`, String(p.saldo)); if (v === null || !prat) return; const n = Number(v.replace(',', '.')); if (!Number.isFinite(n) || n < 0) return; await api('dash/prateleiras/mover', { method: 'POST', body: JSON.stringify({ prateleira_id: prat.id, idmercadoriavariacao: p.idmercadoriavariacao, tipo: 'contagem', qtd: n, observacao: 'coletor' }) }); reload() }
  async function remover(p: ProdPrat) { if (!prat || !confirm(`Tirar ${p.descricao ?? p.idmercadoriavariacao} de ${codigo}?`)) return; await api('dash/prateleiras/produto', { method: 'POST', body: JSON.stringify({ prateleira_id: prat.id, idmercadoriavariacao: p.idmercadoriavariacao, remover: true }) }); reload() }
  function proxima() {
    if (!lado) return
    const i = lado.niveis.indexOf(nivel)
    if (i >= 0 && i < lado.niveis.length - 1) { setNivel(String(lado.niveis[i + 1])); return }
    const j = lados.indexOf(lado); const prox = lados[j + 1]
    if (prox) mudar({ lado: prox.id, nivel: String(prox.niveis[0]) })
  }
  useEffect(() => { limpar() }, [codigo]) // eslint-disable-line react-hooks/exhaustive-deps

  const grupos = useMemo(() => { const g = new Map<string, string[]>(); BLOCOS.forEach((b, i) => { const a = g.get(b.letra) ?? []; a.push(CODIGOS[i]); g.set(b.letra, a) }); return [...g.entries()] }, [])

  return (
    <div className="coletor">
      <header className="coletor-topo">
        <Link to="/loja" className="ver-mais">← Mapa</Link><b className="coletor-marca"><img src={logo} alt="" />Coletor de prateleiras</b><button type="button" className="ver-mais" onClick={logout}>Sair</button>
      </header>

      <label className="coletor-campo">Gôndola / módulo
        <select className="select" value={modulo} onChange={e => mudar({ modulo: e.target.value, lado: null, nivel: null })}>
          <option value="">Escolha…</option>
          {grupos.map(([l, cs]) => <optgroup key={l} label={`${l} · ${ZONAS[l].nome}`}>{cs.map(c => <option key={c} value={c}>{c}</option>)}</optgroup>)}
        </select>
      </label>

      {modulo && (error ? <p className="notice info" role="alert">{error}</p> : !r ? <p className="hint coletor-procurando"><LoaderCircle size={16} className="spin" aria-hidden />Carregando…</p> : !r.prateleiras.length ? (
        <div className="coletor-bloco"><p>As prateleiras da loja ainda não foram criadas.</p>
          <button type="button" className="btn" disabled={criando} onClick={async () => { setCriando(true); try { await gerarPrateleiras(); reload() } catch (e) { setMsg({ ok: false, t: e instanceof Error ? e.message : String(e) }) } finally { setCriando(false) } }}>Criar prateleiras padrão</button></div>
      ) : (
        <>
          <div className="coletor-chips" role="group" aria-label="Lado">{lados.map(l => <button key={l.id} className="chip" aria-pressed={lado?.id === l.id} onClick={() => mudar({ lado: l.id, nivel: String(l.niveis[0]) })}>{l.nome}</button>)}</div>
          {lado && lado.niveis.length > 1 && <div className="coletor-chips" role="group" aria-label="Nível">{lado.niveis.map(n => <button key={n} className="chip coletor-nivel" aria-pressed={nivel === n} onClick={() => setNivel(String(n))}>Nível {n}</button>)}</div>}

          <div className="coletor-pos">
            <span className="coletor-codigo">{codigo}</span>
            {prat && lado?.id !== 'unico' && (
              <div className="coletor-chips" role="group" aria-label="Tipo da posição">
                <button className="chip" aria-pressed={prat.tipo !== 'gancheira'} onClick={() => void tipo('nivel')}>Prateleira</button>
                <button className="chip" aria-pressed={prat.tipo === 'gancheira'} onClick={() => void tipo('gancheira')}>Gancheira (pendurar)</button>
              </div>
            )}
            {!prat && <p className="down">Posição {codigo} não existe. Use “Criar prateleiras padrão” no mapa.</p>}
          </div>

          {prat && (
            <>
              <form className="coletor-ler" onSubmit={e => { e.preventDefault(); void buscar(cod) }}>
                <input ref={codRef} className="input" inputMode="numeric" value={cod} onChange={e => setCod(e.target.value)} placeholder="Código de barras ou código do produto" aria-label="Código de barras" autoFocus />
                <button type="submit" className="btn secondary" disabled={buscando} aria-label={buscando ? 'Procurando' : 'Procurar'}>{buscando ? <LoaderCircle size={20} className="spin" aria-hidden /> : 'OK'}</button>
              </form>
              {buscando && <p className="hint coletor-procurando" role="status"><LoaderCircle size={16} className="spin" aria-hidden />Procurando o produto…</p>}
              <button type="button" className="btn coletor-camera" onClick={() => setCamera(true)}>📷 Ler código com a câmera</button>
              {camera && <Suspense fallback={<p className="hint">Abrindo câmera…</p>}><LeitorCodigo onLer={buscar} onFechar={() => setCamera(false)} /></Suspense>}

              {achados && achados.length > 1 && !prod && (
                <ul className="coletor-lista">{achados.map(p => <li key={p.idmercadoriavariacao}><button type="button" onClick={() => { setProd(p); setTimeout(() => qtdRef.current?.focus(), 50) }}><b>{p.idmercadoriavariacao}</b> {p.descricao}<small>{p.codigobarras ?? ''}</small></button></li>)}</ul>
              )}
              {prod && (
                <form className="coletor-bloco" onSubmit={e => { e.preventDefault(); void salvar() }}>
                  <p><b>{prod.idmercadoriavariacao}</b> · {prod.descricao}<small>código de barras {prod.codigobarras ?? '—'} · {dec(prod.estoque_atual)} un. no ERP</small></p>
                  <label className="coletor-campo">Quantidade contada nesta posição
                    <input ref={qtdRef} className="input coletor-qtd" inputMode="decimal" value={qtd} onChange={e => setQtd(e.target.value)} placeholder="0" />
                  </label>
                  <div className="coletor-acoes"><button type="submit" className="btn" disabled={salvando}>{salvando ? <><LoaderCircle size={18} className="spin" aria-hidden />Salvando…</> : `Salvar em ${codigo}`}</button><button type="button" className="btn secondary" onClick={limpar}>Cancelar</button></div>
                </form>
              )}
              {msg && <p className={`coletor-msg ${msg.ok ? 'ok' : 'erro'}`} role="status">{msg.ok ? '✔ ' : ''}{msg.t}</p>}

              <h2 className="coletor-sub">Itens em {codigo} ({prat.produtos.length})</h2>
              {!prat.produtos.length ? <p className="hint">Nenhum item cadastrado nesta posição ainda.</p> : (
                <ul className="coletor-itens">{prat.produtos.map(p => (
                  <li key={p.idmercadoriavariacao}><div><b>{p.idmercadoriavariacao}</b> {p.descricao}<small>{p.principal ? 'prateleira principal · ' : ''}depósito {p.deposito === null ? '—' : dec(p.deposito)}</small></div>
                    <button type="button" className="coletor-qtdbtn" onClick={() => void editar(p)} aria-label={`Alterar quantidade de ${p.descricao}`}>{dec(p.saldo)}</button>
                    <button type="button" className="ver-mais" onClick={() => void remover(p)}>tirar</button></li>))}
                </ul>
              )}
              <button type="button" className="btn secondary coletor-prox" onClick={proxima}>Próxima posição →</button>
            </>
          )}
        </>
      ))}
    </div>
  )
}
