// App das atendentes: registro de vendas perdidas (produto em falta). Tela própria, com acesso pelo código da loja;
// o aparelho guarda o nome da atendente (não precisa escolher de novo). Fluxo: procura o produto (nome, código ou
// código de barras) → quantidade que o cliente queria → conversão realizada? Se sim, o produto que levou no lugar.
import { useEffect, useRef, useState } from 'react'
import logo from '../assets/logo-yup.png'
import { LoaderCircle } from 'lucide-react'

// Bolinha girando do sistema (mesmo ícone e animação do aviso "Carregando…").
const Girando = ({ size = 20 }: { size?: number }) => <LoaderCircle size={size} className="spin" aria-hidden />

const CHAVE = 'yup.faltas'
type Sessao = { token: string; nome: string; dispositivo: string }
type Prod = { idmercadoriavariacao: number; descricao: string | null; codigobarras: string | null; estoque_atual: number | null; preco: number | null }
type Reg = { id: number; criado_em: string; descricao: string; qtd: number; convertido: boolean; conv_idmercadoriavariacao?: number | null; conv_descricao: string | null; conv_qtd: number | null }

const up = (v: string) => v.toLocaleUpperCase('pt-BR')
// O registro do aparelho (atendente + acesso) fica em dois lugares: no armazenamento do navegador e num cookie de
// longa duração. Se um for apagado, o outro restaura; a atendente só digita o código da loja e escolhe o nome uma vez.
const COOKIE = 'yup_faltas'
function lerCookie() { const m = document.cookie.split('; ').find(c => c.startsWith(`${COOKIE}=`)); try { return m ? decodeURIComponent(m.slice(COOKIE.length + 1)) : null } catch { return null } }
function gravarCookie(v: string | null) { document.cookie = v ? `${COOKIE}=${encodeURIComponent(v)}; max-age=${5 * 365 * 86400}; path=/; SameSite=Lax; Secure` : `${COOKIE}=; max-age=0; path=/` }
const ler = (): Sessao | null => {
  let v: string | null = null
  try { v = localStorage.getItem(CHAVE) } catch { /* sem storage */ }
  const c = lerCookie()
  if (!v && c) { v = c; try { localStorage.setItem(CHAVE, c) } catch { /* */ } }
  if (v && !c) gravarCookie(v)
  try { return v ? JSON.parse(v) as Sessao : null } catch { return null }
}
const gravar = (s: Sessao | null) => {
  const v = s ? JSON.stringify(s) : null
  try { if (v) localStorage.setItem(CHAVE, v); else localStorage.removeItem(CHAVE) } catch { /* sem storage */ }
  gravarCookie(v)
  if (v) void navigator.storage?.persist?.().catch(() => undefined) // pede ao celular para não apagar estes dados
}
const brl = (v: number | null) => (v === null ? '' : v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }))
const num = (v: number | null) => (v === null ? '—' : v.toLocaleString('pt-BR', { maximumFractionDigits: 3 }))
const hora = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Belem' })

/** (91) 98888-7777 enquanto digita. */
function mascaraZap(v: string) {
  const d = v.replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '').slice(0, 11)
  if (d.length <= 2) return d ? `(${d}` : ''
  const resto = d.slice(2), meio = resto.length > 8 ? 5 : 4
  return `(${d.slice(0, 2)}) ${resto.length > meio ? `${resto.slice(0, meio)}-${resto.slice(meio)}` : resto}`
}

async function chamar<T>(rota: string, s: Sessao | null, corpo?: object): Promise<T> {
  const r = await fetch(`/api/faltas/${rota}`, { method: corpo ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...(s ? { 'X-Faltas-Token': s.token } : {}) }, body: corpo ? JSON.stringify(corpo) : undefined })
  const j = await r.json().catch(() => ({})) as T & { ok?: boolean; error?: string }
  if (!r.ok) { const e = new Error(j.error ?? `Erro ${r.status}`) as Error & { status?: number }; e.status = r.status; throw e }
  return j
}

function Entrar({ onEntrou }: { onEntrou: (s: Sessao) => void }) {
  const [pin, setPin] = useState(''), [lista, setLista] = useState<{ id: number; nome: string }[] | null>(null), [filtro, setFiltro] = useState(''), [erro, setErro] = useState<string | null>(null), [ocupado, setOcupado] = useState(false)
  async function acesso() { setErro(null); setOcupado(true); try { const r = await chamar<{ atendentes: { id: number; nome: string }[] }>('acesso', null, { pin }); setLista(r.atendentes) } catch (e) { setErro((e as Error).message) } finally { setOcupado(false) } }
  async function escolher(id: number) {
    setErro(null); setOcupado(true)
    const dispositivo = (() => { try { return localStorage.getItem('yup.dispositivo') || crypto.randomUUID() } catch { return crypto.randomUUID() } })()
    try { localStorage.setItem('yup.dispositivo', dispositivo) } catch { /* */ }
    try { const r = await chamar<{ token: string; nome: string }>('entrar', null, { pin, vendedora_id: id, dispositivo }); const s = { token: r.token, nome: r.nome, dispositivo }; gravar(s); onEntrou(s) }
    catch (e) { setErro((e as Error).message) } finally { setOcupado(false) }
  }
  return (
    <div className="vp-card">
      {!lista ? (
        <form onSubmit={e => { e.preventDefault(); void acesso() }} className="vp-form">
          <img className="vp-logo-grande" src={logo} alt="Yup Petstore" />
          <h1>Vendas perdidas</h1>
          <p className="vp-hint">Digite o código da loja. Só na primeira vez neste aparelho.</p>
          <label className="vp-campo">Código da loja<input className="vp-input vp-pin" type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))} autoFocus /></label>
          <button className="vp-btn" disabled={ocupado || pin.length < 4}>{ocupado ? <><Girando />Conferindo…</> : 'Continuar'}</button>
        </form>
      ) : (
        <div className="vp-form">
          <h1>Quem é você?</h1>
          <p className="vp-hint">Toque no seu nome. O aparelho vai lembrar.</p>
          <input className="vp-input" placeholder="Filtrar nome" value={filtro} onChange={e => setFiltro(up(e.target.value))} aria-label="Filtrar nome" />
          {ocupado && <p className="vp-hint vp-procurando"><Girando size={16} />Entrando…</p>}
          <div className="vp-nomes">{lista.filter(a => up(a.nome).includes(filtro)).map(a => <button key={a.id} type="button" className="vp-nome" disabled={ocupado} onClick={() => void escolher(a.id)}>{up(a.nome)}</button>)}</div>
        </div>
      )}
      {erro && <p className="vp-msg erro" role="alert">{erro}</p>}
    </div>
  )
}

function Sugestao({ inicial, onPronto, onCancelar }: { inicial: string; onPronto: (p: { livre: string; sugestao: true }) => void; onCancelar: () => void }) {
  const [nome, setNome] = useState(inicial), [marca, setMarca] = useState(''), [det, setDet] = useState(''), [erro, setErro] = useState<string | null>(null)
  return (
    <div className="vp-sug">
      <b>Sugestão de produto novo</b>
      <small>O cliente pediu um produto que a loja não vende. Descreva para a compra avaliar.</small>
      <label className="vp-campo">Nome do produto *<input className="vp-input" value={nome} onChange={e => setNome(up(e.target.value))} placeholder="Ex.: RAÇÃO GRAN PLUS SÊNIOR" autoFocus /></label>
      <label className="vp-campo">Marca<input className="vp-input" value={marca} onChange={e => setMarca(up(e.target.value))} placeholder="Ex.: GRAN PLUS" /></label>
      <label className="vp-campo">Detalhe (peso, tamanho, sabor, espécie)<input className="vp-input" value={det} onChange={e => setDet(up(e.target.value))} placeholder="Ex.: 15 KG, CÃES, FRANGO" /></label>
      {erro && <p className="vp-msg erro" role="alert">{erro}</p>}
      <div className="vp-sug-acoes">
        <button type="button" className="vp-btn" onClick={() => { const n = nome.trim(); if (n.length < 3) { setErro('Escreva o nome do produto.'); return } onPronto({ livre: [n, marca.trim(), det.trim()].filter(Boolean).join(' · '), sugestao: true }) }}>Usar esta sugestão</button>
        <button type="button" className="vp-link" onClick={onCancelar}>voltar para a busca</button>
      </div>
    </div>
  )
}

function Busca({ s, rotulo, onEscolher, permitirLivre }: { s: Sessao; rotulo: string; onEscolher: (p: Prod | { livre: string; sugestao?: true }) => void; permitirLivre?: boolean }) {
  const [sugerir, setSugerir] = useState(false)
  const [q, setQ] = useState(''), [rows, setRows] = useState<Prod[] | null>(null), [busy, setBusy] = useState(false)
  useEffect(() => {
    const t = q.trim(); if (t.length < 2) { setRows(null); return }
    const id = setTimeout(async () => { setBusy(true); try { setRows((await chamar<{ rows: Prod[] }>(`produtos?busca=${encodeURIComponent(t)}`, s)).rows) } catch { setRows([]) } finally { setBusy(false) } }, 300)
    return () => clearTimeout(id)
  }, [q, s])
  if (sugerir) return <Sugestao inicial={q.trim()} onPronto={p => { onEscolher(p); setSugerir(false); setQ('') }} onCancelar={() => setSugerir(false)} />
  return (
    <div className="vp-busca">
      <label className="vp-campo">{rotulo}
        <span className="vp-input-icone">
          <input className="vp-input" value={q} onChange={e => setQ(up(e.target.value))} placeholder="Nome, código ou código de barras" autoComplete="off" aria-busy={busy || undefined} />
          {busy && <span className="vp-girando" role="status" aria-label="Procurando"><Girando /></span>}
        </span>
      </label>
      {busy && <p className="vp-hint vp-procurando"><Girando size={16} />Procurando…</p>}
      {rows && (
        <ul className="vp-lista">
          {rows.map(p => (
            <li key={p.idmercadoriavariacao}><button type="button" onClick={() => { onEscolher(p); setQ(''); setRows(null) }}>
              <b>{up(p.descricao ?? '')}</b><small>cód. {p.idmercadoriavariacao}{p.codigobarras ? ` · ${p.codigobarras}` : ''} · estoque {num(p.estoque_atual)}{p.preco ? ` · ${brl(p.preco)}` : ''}</small>
            </button></li>
          ))}
          {!rows.length && <li className="vp-hint">Nada encontrado.</li>}
        </ul>
      )}
      {permitirLivre && <button type="button" className="vp-sugerir" onClick={() => setSugerir(true)}>Não achou? Sugerir produto novo</button>}
    </div>
  )
}

function Qtd({ v, set }: { v: number; set: (n: number) => void }) {
  return (
    <div className="vp-qtd" role="group" aria-label="Quantidade">
      <button type="button" onClick={() => set(Math.max(1, v - 1))} aria-label="Menos">−</button>
      <input className="vp-input" inputMode="numeric" value={v} onChange={e => set(Math.max(1, Number(e.target.value.replace(/\D/g, '')) || 1))} aria-label="Quantidade" />
      <button type="button" onClick={() => set(v + 1)} aria-label="Mais">+</button>
    </div>
  )
}

type Escolha = Prod | { livre: string; sugestao?: true } | null
const nomeDe = (p: Escolha) => up(!p ? '' : 'livre' in p ? p.livre : p.descricao ?? `Item ${p.idmercadoriavariacao}`)

export default function Faltas() {
  const [s, setS] = useState<Sessao | null>(ler)
  const [prod, setProd] = useState<Escolha>(null), [qtd, setQtd] = useState(1), [conv, setConv] = useState<boolean | null>(null)
  const [cprod, setCprod] = useState<Prod | null>(null), [cqtd, setCqtd] = useState(1), [obs, setObs] = useState(''), [cliNome, setCliNome] = useState(''), [cliZap, setCliZap] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null), [salvando, setSalvando] = useState(false)
  const [hoje, setHoje] = useState<{ minhas: Reg[]; total_loja: number } | null>(null)
  const topo = useRef<HTMLDivElement>(null)
  const sair = () => { gravar(null); setS(null) }
  // Só sai do aparelho se o registro for inválido (401); erro de internet ou do servidor não apaga nada.
  async function carregar(x = s) {
    if (!x) return
    try { const r = await chamar<{ minhas: Reg[]; total_loja: number; token?: string | null }>('hoje', x); if (!Array.isArray(r?.minhas)) return; setHoje(r); if (r.token) { const n = { ...x, token: r.token }; gravar(n); setS(n) } }
    catch (e) { if ((e as { status?: number }).status === 401) sair() }
  }
  useEffect(() => { void carregar() }, [s]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!s) return <div className="vp"><Entrar onEntrou={setS} /></div>

  const limpar = () => { setProd(null); setQtd(1); setConv(null); setCprod(null); setCqtd(1); setObs(''); setCliNome(''); setCliZap('') }
  async function registrar() {
    setMsg(null)
    if (!prod) { setMsg({ ok: false, t: 'Escolha o produto que o cliente procurou.' }); return }
    if (conv === null) { setMsg({ ok: false, t: 'Responda: a conversão foi realizada?' }); return }
    if (conv && !cprod) { setMsg({ ok: false, t: 'Escolha o produto que o cliente levou no lugar.' }); return }
    const zap = cliZap.replace(/\D/g, '')
    if (zap && (zap.length < 10 || zap.length > 11)) { setMsg({ ok: false, t: 'WhatsApp incompleto: digite o DDD e o número.' }); return }
    setSalvando(true)
    try {
      await chamar('registrar', s, { idmercadoriavariacao: prod && !('livre' in prod) ? prod.idmercadoriavariacao : null, descricao: nomeDe(prod), qtd, convertido: conv,
        conv_idmercadoriavariacao: conv ? cprod?.idmercadoriavariacao : null, conv_descricao: conv && cprod ? up(cprod.descricao ?? '') : null, conv_qtd: conv ? cqtd : null, observacao: up(obs.trim()), cliente_nome: up(cliNome.trim()), cliente_whatsapp: cliZap.replace(/\D/g, ''), sugestao: !!prod && 'livre' in prod })
      setMsg({ ok: true, t: `Registrado: ${qtd}× ${nomeDe(prod)}${conv ? ` → vendeu ${cqtd}× ${up(cprod?.descricao ?? '')} (cód. ${cprod?.idmercadoriavariacao})` : ''}` })
      try { navigator.vibrate?.(60) } catch { /* */ }
      limpar(); void carregar(); topo.current?.scrollIntoView({ behavior: 'smooth' })
    } catch (e) { setMsg({ ok: false, t: (e as Error).message }); if ((e as { status?: number }).status === 401) sair() } finally { setSalvando(false) }
  }
  async function apagar(r: Reg) { if (!confirm(`Apagar o registro de ${r.descricao}?`)) return; try { await chamar('apagar', s, { id: r.id }); void carregar() } catch (e) { setMsg({ ok: false, t: (e as Error).message }) } }

  return (
    <div className="vp" ref={topo}>
      <header className="vp-topo"><img className="vp-logo" src={logo} alt="Yup Petstore" /><div><small>VENDAS PERDIDAS</small><b>{up(s.nome)}</b></div><button type="button" className="vp-link" onClick={() => { if (confirm('Trocar a atendente deste aparelho? Vai pedir o código da loja de novo.')) sair() }}>Trocar atendente</button></header>
      {msg && <p className={`vp-msg ${msg.ok ? 'ok' : 'erro'}`} role="status">{msg.ok ? '✔ ' : ''}{msg.t}</p>}
      <form className="vp-card vp-form" onSubmit={e => { e.preventDefault(); void registrar() }}>
        <h1>Produto em falta</h1>
        {!prod ? <Busca s={s} rotulo="1. Produto que o cliente procurou" onEscolher={setProd} permitirLivre /> : (
          <div className="vp-escolhido"><span><small>Cliente procurou</small><b>{nomeDe(prod)}</b>{'livre' in prod ? <small>sugestão de produto novo (a loja não vende)</small> : <small>cód. {prod.idmercadoriavariacao} · estoque {num(prod.estoque_atual)}{prod.preco ? ` · ${brl(prod.preco)}` : ''}</small>}</span><button type="button" className="vp-link" onClick={() => setProd(null)}>trocar</button></div>
        )}
        <div className="vp-campo">2. Quantidade que o cliente queria<Qtd v={qtd} set={setQtd} /></div>
        <div className="vp-campo">3. Conversão realizada?
          <div className="vp-simnao" role="group" aria-label="Conversão realizada?">
            <button type="button" aria-pressed={conv === true} onClick={() => setConv(true)}>Sim</button>
            <button type="button" aria-pressed={conv === false} onClick={() => { setConv(false); setCprod(null) }}>Não</button>
          </div>
        </div>
        {conv && (
          <div className="vp-conv">
            {!cprod ? <Busca s={s} rotulo="Produto que o cliente levou no lugar" onEscolher={p => { if (!('livre' in p)) setCprod(p) }} /> : (
              <div className="vp-escolhido"><span><small>Levou no lugar</small><b>{up(cprod.descricao ?? '')}</b><small>cód. {cprod.idmercadoriavariacao}{cprod.preco ? ` · ${brl(cprod.preco)}` : ''}</small></span><button type="button" className="vp-link" onClick={() => setCprod(null)}>trocar</button></div>
            )}
            <div className="vp-campo">Quantidade que levou<Qtd v={cqtd} set={setCqtd} /></div>
          </div>
        )}
        <div className="vp-contato">
          <p className="vp-hint">Para a loja avisar o cliente quando o produto chegar (opcional)</p>
          <label className="vp-campo">Nome do cliente<input className="vp-input" value={cliNome} onChange={e => setCliNome(up(e.target.value))} autoComplete="off" placeholder="Ex.: MARIA SILVA" /></label>
          <label className="vp-campo">WhatsApp<input className="vp-input" type="tel" inputMode="tel" autoComplete="off" value={cliZap} onChange={e => setCliZap(mascaraZap(e.target.value))} placeholder="(91) 98888-7777" /></label>
        </div>
        <label className="vp-campo">Observação (opcional)<input className="vp-input" value={obs} onChange={e => setObs(up(e.target.value))} placeholder="Ex.: cliente volta semana que vem" /></label>
        <button className="vp-btn" disabled={salvando}>{salvando ? <><Girando />Registrando…</> : 'Registrar'}</button>
      </form>
      <section className="vp-card">
        <h2>Seus registros de hoje {hoje ? `(${hoje.minhas.length})` : ''}</h2>
        {hoje && <p className="vp-hint">Loja hoje: {hoje.total_loja} {hoje.total_loja === 1 ? 'registro' : 'registros'}</p>}
        {!hoje ? <p className="vp-hint vp-procurando"><Girando size={16} />Carregando…</p> : !hoje.minhas.length ? <p className="vp-hint">Nenhum registro hoje.</p> : (
          <ul className="vp-regs">{hoje.minhas.map(r => (
            <li key={r.id}><div><b>{r.qtd}× {up(r.descricao)}</b><small>{hora(r.criado_em)} · {r.convertido ? `CONVERTIDO: ${r.conv_qtd}× ${up(r.conv_descricao ?? '')}${r.conv_idmercadoriavariacao ? ` (CÓD. ${r.conv_idmercadoriavariacao})` : ''}` : 'sem conversão'}</small></div><button type="button" className="vp-link" onClick={() => void apagar(r)}>apagar</button></li>))}
          </ul>
        )}
      </section>
    </div>
  )
}
