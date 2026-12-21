// Portal do veterinário (/vet): tela própria da clínica, com acesso por código + PIN do veterinário.
// Catálogo com a disponibilidade da loja (sem custo), receita montada só com o que há em estoque e
// histórico das receitas emitidas (reimprimir, repetir ou cancelar enquanto a loja não separou).
import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { ClipboardList, FilePlus2, LoaderCircle, LogOut, Minus, Plus, Printer, Repeat, Search, Trash2, X } from 'lucide-react'
import logo from '../assets/logo-yup.png'
import { DURACOES, INDICACAO_VAZIA, INTERVALOS, montarPosologia, totalTratamento, UNIDADES, VIAS, type Indicacao } from './posologia'
import { DISP, dataHora, imprimirReceita, ReceitaDoc, STATUS_RECEITA, type ConfigPub, type Disp, type MedicoPub, type Receita } from './ReceitaVet'

const CHAVE = 'yup.vet'
type Prod = { idmercadoriavariacao: number; descricao: string; codigobarras: string | null; grupo: string | null; setor: string | null; disponibilidade: Disp; estoque: number | null; preco: number | null; controlado: string | null }
type Linha = { idmercadoriavariacao: number; descricao: string; qtd: number; posologia: string; ind?: Indicacao; livre?: boolean; preco: number | null; controlado: string | null; disponibilidade: Disp; estoque: number | null }
type Pet = { nome: string; especie: string | null; raca: string | null; idade: string | null; peso: string | null }
type Rascunho = { paciente_nome: string; especie: string; raca: string; idade: string; peso: string; tutor_nome: string; tutor_telefone: string; tutor_email: string; aceita_ofertas: boolean; observacao: string; itens: Linha[] }
const VAZIO: Rascunho = { paciente_nome: '', especie: '', raca: '', idade: '', peso: '', tutor_nome: '', tutor_telefone: '', tutor_email: '', aceita_ofertas: false, observacao: '', itens: [] }
const ESPECIES = ['Cão', 'Gato', 'Ave', 'Roedor', 'Réptil', 'Peixe', 'Outro']

const brl = (v: number | null) => (v === null ? '' : v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }))
const Girando = ({ size = 18 }: { size?: number }) => <LoaderCircle size={size} className="spin" aria-hidden />
const lerLocal = (k: string) => { try { return localStorage.getItem(k) } catch { return null } }
const gravarLocal = (k: string, v: string | null) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v) } catch { /* sem storage */ } }

function mascaraTel(v: string) {
  const d = v.replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '').slice(0, 11)
  if (d.length <= 2) return d ? `(${d}` : ''
  const resto = d.slice(2), meio = resto.length > 8 ? 5 : 4
  return `(${d.slice(0, 2)}) ${resto.length > meio ? `${resto.slice(0, meio)}-${resto.slice(meio)}` : resto}`
}

class Expirou extends Error {}
async function chamar<T>(rota: string, token: string | null, corpo?: object): Promise<T> {
  const r = await fetch(`/api/vet/${rota}`, { method: corpo ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Vet-Token': token } : {}) }, body: corpo ? JSON.stringify(corpo) : undefined })
  const j = await r.json().catch(() => ({})) as T & { error?: string }
  if (r.status === 401 && token) throw new Expirou(j.error ?? 'Acesso expirado.')
  if (!r.ok) throw new Error(j.error ?? `Erro ${r.status}`)
  return j
}

export default function PortalVet() {
  const [token, setToken] = useState<string | null>(() => lerLocal(CHAVE))
  const [eu, setEu] = useState<{ medico: MedicoPub; config: ConfigPub } | null>(null)
  const [aviso, setAviso] = useState<string | null>(null)
  const sair = useCallback((msg?: string) => { gravarLocal(CHAVE, null); setToken(null); setEu(null); if (msg) setAviso(msg) }, [])
  useEffect(() => { document.title = 'Portal do veterinário' }, [])
  useEffect(() => {
    if (!token) return
    chamar<{ medico: MedicoPub; config: ConfigPub }>('eu', token).then(setEu).catch(e => { if (e instanceof Expirou) sair(e.message); else setAviso((e as Error).message) })
  }, [token, sair])
  if (!token) return <Entrar aviso={aviso} onEntrou={t => { gravarLocal(CHAVE, t); setAviso(null); setToken(t) }} />
  if (!eu) return <div className="pv-carregando">{aviso ? <p className="vp-msg erro">{aviso}</p> : <Girando size={28} />}</div>
  return <Portal token={token} eu={eu} sair={sair} />
}

function Entrar({ aviso, onEntrou }: { aviso: string | null; onEntrou: (t: string) => void }) {
  const [codigo, setCodigo] = useState(''), [pin, setPin] = useState(''), [erro, setErro] = useState<string | null>(aviso), [ocupado, setOcupado] = useState(false)
  async function entrar(e: React.FormEvent) {
    e.preventDefault(); setErro(null); setOcupado(true)
    try { onEntrou((await chamar<{ token: string }>('entrar', null, { codigo, pin })).token) } catch (x) { setErro((x as Error).message) } finally { setOcupado(false) }
  }
  return (
    <main className="vp pv-entrar">
      <img src={logo} alt="YUP" className="vp-logo-grande" />
      <form className="vp-card vp-form" onSubmit={entrar}>
        <div><h1>Portal do veterinário</h1><p className="vp-hint">Consulte o que a loja tem e emita a receita só com produtos disponíveis.</p></div>
        <label className="vp-campo">Código de acesso
          <input className="vp-input pv-codigo" value={codigo} onChange={e => setCodigo(e.target.value.toUpperCase())} placeholder="VET0000" autoComplete="username" autoCapitalize="characters" required />
        </label>
        <label className="vp-campo">PIN
          <input className="vp-input vp-pin" type="password" inputMode="numeric" pattern="\d{6}" maxLength={6} value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, ''))} autoComplete="current-password" required />
        </label>
        {erro && <p className="vp-msg erro" role="alert">{erro}</p>}
        <button className="vp-btn" disabled={ocupado || !codigo || pin.length !== 6}>{ocupado ? <Girando /> : 'Entrar'}</button>
        <p className="vp-hint">Sem código? Peça à loja o seu acesso.</p>
      </form>
    </main>
  )
}

type Aba = 'catalogo' | 'receita' | 'receitas'

function Portal({ token, eu, sair }: { token: string; eu: { medico: MedicoPub; config: ConfigPub }; sair: (msg?: string) => void }) {
  const chaveRasc = `${CHAVE}.rascunho.${eu.medico.id}`
  const [aba, setAba] = useState<Aba>('catalogo')
  const [rasc, setRasc] = useState<Rascunho>(() => { try { return { ...VAZIO, ...JSON.parse(lerLocal(chaveRasc) ?? '{}') } } catch { return VAZIO } })
  useEffect(() => { gravarLocal(chaveRasc, JSON.stringify(rasc)) }, [rasc, chaveRasc])
  const [ver, setVer] = useState<Receita | null>(null)
  const pedir = useCallback(async <T,>(rota: string, corpo?: object) => {
    try { return await chamar<T>(rota, token, corpo) } catch (e) { if (e instanceof Expirou) sair(e.message); throw e }
  }, [token, sair])

  const adicionar = (p: Prod) => setRasc(r => r.itens.some(i => i.idmercadoriavariacao === p.idmercadoriavariacao) ? r
    : { ...r, itens: [...r.itens, { idmercadoriavariacao: p.idmercadoriavariacao, descricao: p.descricao, qtd: 1, posologia: '', ind: INDICACAO_VAZIA, livre: false, preco: p.preco, controlado: p.controlado, disponibilidade: p.disponibilidade, estoque: p.estoque }] })
  const naReceita = new Set(rasc.itens.map(i => i.idmercadoriavariacao))

  const soEstoque = eu.medico.modo === 'estoque'
  if (ver) return <VerReceita r={ver} eu={eu} pedir={pedir} voltar={() => setVer(null)} />
  return (
    <div className="vp pv">
      {soEstoque ? (
        <>
          <header className="vp-topo">
            <div><small>Consulta de estoque</small><b>{eu.medico.nome}</b>{eu.medico.crmv && <small>CRMV-{eu.medico.uf} {eu.medico.crmv}</small>}</div>
            <button className="vp-link" onClick={() => sair()}><LogOut size={16} aria-hidden /> Sair</button>
          </header>
          <Catalogo config={eu.config} pedir={pedir} naReceita={naReceita} adicionar={adicionar} irReceita={() => undefined} soVer />
        </>
      ) : <>
      <header className="vp-topo">
        <div><small>Portal do veterinário</small><b>Dr(a). {eu.medico.nome}</b><small>CRMV-{eu.medico.uf} {eu.medico.crmv}</small></div>
        <button className="vp-link" onClick={() => sair()}><LogOut size={16} aria-hidden /> Sair</button>
      </header>
      <nav className="pv-abas" aria-label="Seções">
        <button aria-pressed={aba === 'catalogo'} onClick={() => setAba('catalogo')}><Search size={16} aria-hidden />Produtos</button>
        <button aria-pressed={aba === 'receita'} onClick={() => setAba('receita')}><FilePlus2 size={16} aria-hidden />Receita{rasc.itens.length > 0 && <span className="pv-badge">{rasc.itens.length}</span>}</button>
        <button aria-pressed={aba === 'receitas'} onClick={() => setAba('receitas')}><ClipboardList size={16} aria-hidden />Emitidas</button>
      </nav>
      {aba === 'catalogo' && <Catalogo config={eu.config} pedir={pedir} naReceita={naReceita} adicionar={adicionar} irReceita={() => setAba('receita')} />}
      {aba === 'receita' && <MontarReceita rasc={rasc} setRasc={setRasc} config={eu.config} pedir={pedir} irCatalogo={() => setAba('catalogo')} emitida={r => { setRasc(VAZIO); setVer(r) }} />}
      {aba === 'receitas' && <Emitidas pedir={pedir} abrir={setVer} repetir={r => {
        setRasc({ ...VAZIO, paciente_nome: r.paciente_nome, especie: r.especie ?? '', raca: r.raca ?? '', idade: r.idade ?? '', peso: r.peso ?? '', tutor_nome: r.tutor_nome, tutor_telefone: r.tutor_telefone ? mascaraTel(r.tutor_telefone) : '', tutor_email: r.tutor_email ?? '', observacao: r.observacao ?? '',
          itens: r.itens.map(i => ({ ...i, estoque: null, ind: i.indicacao ?? undefined, livre: !i.indicacao })) })
        setAba('receita')
      }} />}
      </>}
    </div>
  )
}

type Pedir = <T>(rota: string, corpo?: object) => Promise<T>

function Disponibilidade({ p, config }: { p: { disponibilidade: Disp; estoque: number | null }; config: ConfigPub }) {
  const d = DISP[p.disponibilidade]
  return <span className={`pill ${d.tom}`}>{d.label}{config.mostrar_qtd && p.estoque !== null && p.disponibilidade !== 'falta' ? ` · ${p.estoque} un.` : ''}</span>
}

function Catalogo({ config, pedir, naReceita, adicionar, irReceita, soVer }: { config: ConfigPub; pedir: Pedir; naReceita: Set<number>; adicionar: (p: Prod) => void; irReceita: () => void; soVer?: boolean }) {
  const [busca, setBusca] = useState(''), [setor, setSetor] = useState(''), [soDisp, setSoDisp] = useState(false)
  const [rows, setRows] = useState<Prod[]>([]), [total, setTotal] = useState(0), [carregando, setCarregando] = useState(false), [erro, setErro] = useState<string | null>(null)
  const [alt, setAlt] = useState<{ id: number; grupo?: string | null; rows: Prod[] } | null>(null)
  const seq = useRef(0)
  const carregar = useCallback(async (offset: number) => {
    const n = ++seq.current
    setCarregando(true); setErro(null)
    const qs = new URLSearchParams({ busca, offset: String(offset), limit: '40', ...(setor ? { setor } : {}), ...(soDisp ? { so: 'disponivel' } : {}) })
    try {
      const r = await pedir<{ rows: Prod[]; total: number }>(`catalogo?${qs}`)
      if (n !== seq.current) return
      setRows(v => offset ? [...v, ...r.rows] : r.rows); setTotal(r.total)
    } catch (e) { if (n === seq.current) setErro((e as Error).message) } finally { if (n === seq.current) setCarregando(false) }
  }, [busca, setor, soDisp, pedir])
  useEffect(() => { const t = setTimeout(() => void carregar(0), busca ? 350 : 0); return () => clearTimeout(t) }, [carregar, busca])
  async function alternativas(p: Prod) {
    if (alt?.id === p.idmercadoriavariacao) { setAlt(null); return }
    setAlt({ id: p.idmercadoriavariacao, rows: [] })
    try { const r = await pedir<{ grupo?: string | null; rows: Prod[] }>(`alternativas?id=${p.idmercadoriavariacao}`); setAlt({ id: p.idmercadoriavariacao, grupo: r.grupo, rows: r.rows }) } catch (e) { setErro((e as Error).message); setAlt(null) }
  }
  const Cartao = ({ p, sub }: { p: Prod; sub?: boolean }) => (
    <li className={sub ? 'pv-prod pv-alt' : 'pv-prod'}>
      <div className="pv-prod-info">
        <b>{p.descricao}</b>
        <small>{[p.grupo, p.codigobarras].filter(Boolean).join(' · ')}</small>
        <div className="pv-prod-tags">
          <Disponibilidade p={p} config={config} />
          {p.controlado && <span className="pill neutral">{p.controlado === 'antimicrobiano' ? 'Antimicrobiano' : 'Controlado'}</span>}
          {config.mostrar_preco && p.preco !== null && <span className="pv-preco">{brl(p.preco)}</span>}
        </div>
      </div>
      {p.disponibilidade === 'falta'
        ? <button className="pv-acao secundaria" onClick={() => void alternativas(p)} aria-expanded={alt?.id === p.idmercadoriavariacao}>{alt?.id === p.idmercadoriavariacao ? 'Fechar' : 'Ver alternativas'}</button>
        : soVer ? null
        : naReceita.has(p.idmercadoriavariacao)
          ? <button className="pv-acao feito" onClick={irReceita}>Na receita</button>
          : <button className="pv-acao" onClick={() => adicionar(p)}><Plus size={16} aria-hidden />Receitar</button>}
    </li>
  )
  return (
    <section className="vp-card pv-catalogo">
      <div className="vp-input-icone pv-busca">
        <Search size={18} aria-hidden />
        <input className="vp-input" type="search" value={busca} onChange={e => setBusca(e.target.value)} placeholder="Nome, princípio, marca ou código de barras" aria-label="Buscar produto" />
      </div>
      <div className="pv-chips" role="group" aria-label="Setor">
        <button aria-pressed={!setor} onClick={() => setSetor('')}>Todos</button>
        {config.setores.map(s => <button key={s} aria-pressed={setor === s} onClick={() => setSetor(s)}>{s}</button>)}
      </div>
      <label className="pv-check"><input type="checkbox" checked={soDisp} onChange={e => setSoDisp(e.target.checked)} /> Só o que tem em estoque</label>
      {erro && <p className="vp-msg erro" role="alert">{erro}</p>}
      <p className="vp-hint" aria-live="polite">{carregando && !rows.length ? 'Buscando…' : `${total.toLocaleString('pt-BR')} produto${total === 1 ? '' : 's'}`}</p>
      <ul className="pv-lista">
        {rows.map(p => (
          <Fragment key={p.idmercadoriavariacao}>
            <Cartao p={p} />
            {alt?.id === p.idmercadoriavariacao && (
              <li className="pv-alternativas">
                {!alt.rows.length && alt.grupo === undefined ? <p className="vp-hint"><Girando size={14} /> Procurando alternativas…</p>
                  : !alt.rows.length ? <p className="vp-hint">Nenhuma alternativa do mesmo grupo em estoque agora.</p>
                    : <><p className="vp-hint">Alternativas em estoque{alt.grupo ? ` (${alt.grupo})` : ''}:</p><ul className="pv-lista">{alt.rows.map(a => <Cartao key={a.idmercadoriavariacao} p={a} sub />)}</ul></>}
              </li>
            )}
          </Fragment>
        ))}
      </ul>
      {rows.length < total && <button className="vp-link" onClick={() => void carregar(rows.length)} disabled={carregando}>{carregando ? 'Carregando…' : 'Mostrar mais'}</button>}
    </section>
  )
}

function MontarReceita({ rasc, setRasc, config, pedir, irCatalogo, emitida }: { rasc: Rascunho; setRasc: React.Dispatch<React.SetStateAction<Rascunho>>; config: ConfigPub; pedir: Pedir; irCatalogo: () => void; emitida: (r: Receita) => void }) {
  const [erro, setErro] = useState<string | null>(null), [ocupado, setOcupado] = useState(false)
  // Tutor que já é cliente: ao completar o telefone, traz nome, e-mail, autorização e os pets cadastrados.
  const [conhecido, setConhecido] = useState<{ telefone: string; tutor: { nome: string; email: string | null; aceita_ofertas: boolean } | null; pacientes: Pet[] } | null>(null)
  const digitos = rasc.tutor_telefone.replace(/\D/g, '')
  useEffect(() => {
    if (digitos.length < 10 || conhecido?.telefone === digitos) return
    let vivo = true
    pedir<{ tutor: { nome: string; email: string | null; aceita_ofertas: boolean } | null; pacientes: Pet[] }>(`tutor?telefone=${digitos}`).then(r => {
      if (!vivo) return
      setConhecido({ telefone: digitos, ...r })
      if (r.tutor) setRasc(x => ({ ...x, tutor_nome: x.tutor_nome || r.tutor!.nome, tutor_email: x.tutor_email || r.tutor!.email || '', aceita_ofertas: r.tutor!.aceita_ofertas }))
    }).catch(() => undefined)
    return () => { vivo = false }
  }, [digitos, conhecido?.telefone, pedir, setRasc])
  const pets = conhecido?.telefone === digitos ? conhecido.pacientes : []
  const campo = (k: keyof Omit<Rascunho, 'itens' | 'aceita_ofertas'>) => ({ value: rasc[k], onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setRasc(r => ({ ...r, [k]: e.target.value })) })
  const mudarItem = (id: number, v: Partial<Linha>) => setRasc(r => ({ ...r, itens: r.itens.map(i => i.idmercadoriavariacao === id ? { ...i, ...v } : i) }))
  const total = rasc.itens.reduce((s, i) => s + (i.preco ?? 0) * i.qtd, 0)
  async function emitir(e: React.FormEvent) {
    e.preventDefault(); setErro(null); setOcupado(true)
    try {
      const r = await pedir<{ receita: Receita }>('receita', { ...rasc, itens: rasc.itens.map(i => ({ idmercadoriavariacao: i.idmercadoriavariacao, qtd: i.qtd, posologia: i.posologia, indicacao: i.livre ? null : i.ind ?? null })) })
      emitida(r.receita)
    } catch (x) { setErro((x as Error).message) } finally { setOcupado(false) }
  }
  return (
    <form className="vp-card vp-form pv-receita" onSubmit={emitir}>
      <h2>Tutor</h2>
      <div className="pv-grade">
        <label className="vp-campo pv-largo">Telefone / WhatsApp<input className="vp-input" inputMode="tel" value={rasc.tutor_telefone} onChange={e => setRasc(r => ({ ...r, tutor_telefone: mascaraTel(e.target.value) }))} placeholder="(91) 98888-7777" required /></label>
        {conhecido?.telefone === digitos && <p className="vp-hint pv-largo">{conhecido.tutor ? 'Cliente já cadastrado: dados preenchidos.' : 'Cliente novo: o cadastro é criado ao emitir a receita.'}</p>}
        <label className="vp-campo pv-largo">Nome do tutor<input className="vp-input" {...campo('tutor_nome')} required maxLength={120} /></label>
        <label className="vp-campo pv-largo">E-mail (opcional)<input className="vp-input" type="email" inputMode="email" {...campo('tutor_email')} maxLength={120} /></label>
        <label className="pv-check pv-largo pv-consente"><input type="checkbox" checked={rasc.aceita_ofertas} onChange={e => setRasc(r => ({ ...r, aceita_ofertas: e.target.checked }))} />
          <span>O tutor autoriza receber ofertas e novidades da loja por WhatsApp e e-mail <small>(pergunte ao tutor; ele pode cancelar quando quiser)</small></span></label>
      </div>
      <h2>Paciente</h2>
      {pets.length > 0 && (
        <div className="pv-chips" role="group" aria-label="Pets já cadastrados">
          {pets.map(p => <button type="button" key={p.nome} aria-pressed={rasc.paciente_nome.trim().toLowerCase() === p.nome.trim().toLowerCase()}
            onClick={() => setRasc(r => ({ ...r, paciente_nome: p.nome, especie: p.especie ?? '', raca: p.raca ?? '', idade: p.idade ?? '', peso: p.peso ?? '' }))}>{p.nome}{p.especie ? ` (${p.especie})` : ''}</button>)}
        </div>
      )}
      <div className="pv-grade">
        <label className="vp-campo pv-largo">Nome do paciente<input className="vp-input" {...campo('paciente_nome')} required maxLength={80} /></label>
        <label className="vp-campo">Espécie<select className="vp-input" {...campo('especie')}><option value="">—</option>{ESPECIES.map(s => <option key={s}>{s}</option>)}</select></label>
        <label className="vp-campo">Raça<input className="vp-input" {...campo('raca')} maxLength={60} /></label>
        <label className="vp-campo">Idade<input className="vp-input" {...campo('idade')} maxLength={30} placeholder="ex.: 3 anos" /></label>
        <label className="vp-campo">Peso<input className="vp-input" {...campo('peso')} maxLength={20} placeholder="ex.: 12,5 kg" /></label>
      </div>

      <h2>Produtos</h2>
      {!rasc.itens.length ? <p className="vp-hint">Nenhum produto ainda. <button type="button" className="vp-link" onClick={irCatalogo}>Buscar produtos</button></p> : (
        <ol className="pv-itens">
          {rasc.itens.map(i => (
            <li key={i.idmercadoriavariacao}>
              <div className="pv-item-topo">
                <b>{i.descricao}</b>
                <button type="button" className="icon-btn" aria-label={`Tirar ${i.descricao}`} onClick={() => setRasc(r => ({ ...r, itens: r.itens.filter(x => x.idmercadoriavariacao !== i.idmercadoriavariacao) }))}><Trash2 size={16} /></button>
              </div>
              <div className="pv-prod-tags">
                <Disponibilidade p={i} config={config} />
                {i.controlado && <span className="pill neutral">{i.controlado === 'antimicrobiano' ? 'Antimicrobiano: exige receituário próprio' : 'Controlado: exige receituário próprio'}</span>}
                {config.mostrar_preco && i.preco !== null && <span className="pv-preco">{brl(i.preco)} un.</span>}
              </div>
              <div className="pv-item-campos">
                <span className="pv-qtd-rot">Quantidade a retirar na loja</span>
                <div className="vp-qtd pv-qtd" role="group" aria-label="Quantidade">
                  <button type="button" onClick={() => mudarItem(i.idmercadoriavariacao, { qtd: Math.max(1, i.qtd - 1) })} aria-label="Menos"><Minus size={18} /></button>
                  <input className="vp-input" inputMode="numeric" value={i.qtd} onChange={e => mudarItem(i.idmercadoriavariacao, { qtd: Math.min(999, Math.max(1, Number(e.target.value.replace(/\D/g, '')) || 1)) })} aria-label="Quantidade" />
                  <button type="button" onClick={() => mudarItem(i.idmercadoriavariacao, { qtd: Math.min(999, i.qtd + 1) })} aria-label="Mais"><Plus size={18} /></button>
                </div>
              </div>
              <PosologiaCampos linha={i} mudar={v => mudarItem(i.idmercadoriavariacao, v)} />
            </li>
          ))}
        </ol>
      )}
      {rasc.itens.length > 0 && <button type="button" className="vp-link" onClick={irCatalogo}><Plus size={16} aria-hidden /> Adicionar outro produto</button>}
      {config.mostrar_preco && total > 0 && <p className="pv-total">Valor estimado na loja: <b>{brl(total)}</b></p>}

      <label className="vp-campo">Orientações gerais (opcional)
        <textarea className="vp-input pv-texto" {...campo('observacao')} maxLength={1500} rows={3} />
      </label>
      {erro && <p className="vp-msg erro" role="alert">{erro}</p>}
      <button className="vp-btn" disabled={ocupado || !rasc.itens.length}>{ocupado ? <Girando /> : 'Emitir receita'}</button>
      {(rasc.itens.length > 0 || rasc.paciente_nome) && <button type="button" className="vp-link" onClick={() => { if (confirm('Limpar a receita em andamento?')) setRasc(VAZIO) }}>Limpar receita</button>}
    </form>
  )
}

function Emitidas({ pedir, abrir, repetir }: { pedir: Pedir; abrir: (r: Receita) => void; repetir: (r: Receita) => void }) {
  const [busca, setBusca] = useState(''), [rows, setRows] = useState<Receita[] | null>(null), [total, setTotal] = useState(0), [erro, setErro] = useState<string | null>(null)
  const carregar = useCallback(async (offset: number) => {
    setErro(null)
    try { const r = await pedir<{ rows: Receita[]; total: number }>(`receitas?${new URLSearchParams({ busca, offset: String(offset) })}`); setRows(v => offset && v ? [...v, ...r.rows] : r.rows); setTotal(r.total) } catch (e) { setErro((e as Error).message) }
  }, [busca, pedir])
  useEffect(() => { const t = setTimeout(() => void carregar(0), busca ? 350 : 0); return () => clearTimeout(t) }, [carregar, busca])
  return (
    <section className="vp-card pv-emitidas">
      <div className="vp-input-icone pv-busca"><Search size={18} aria-hidden /><input className="vp-input" type="search" value={busca} onChange={e => setBusca(e.target.value)} placeholder="Código, paciente ou tutor" aria-label="Buscar receita" /></div>
      {erro && <p className="vp-msg erro" role="alert">{erro}</p>}
      {rows === null ? <p className="vp-hint"><Girando size={14} /> Carregando…</p> : !rows.length ? <p className="vp-hint">{busca ? 'Nenhuma receita encontrada.' : 'Nenhuma receita emitida ainda.'}</p> : (
        <ul className="pv-lista">
          {rows.map(r => (
            <li key={r.id} className="pv-rec">
              <button className="pv-rec-abrir" onClick={() => abrir(r)}>
                <span className="pv-rec-l"><b>{r.codigo}</b><span className={`pill ${STATUS_RECEITA[r.status].tom}`}>{STATUS_RECEITA[r.status].label}</span></span>
                <span>{r.paciente_nome} · tutor {r.tutor_nome}</span>
                <small>{dataHora(r.criado_em)} · {r.itens.length} produto{r.itens.length === 1 ? '' : 's'}</small>
              </button>
              <button className="pv-acao secundaria" onClick={() => repetir(r)} title="Nova receita com os mesmos produtos"><Repeat size={16} aria-hidden />Repetir</button>
            </li>
          ))}
        </ul>
      )}
      {rows && rows.length < total && <button className="vp-link" onClick={() => void carregar(rows.length)}>Mostrar mais</button>}
    </section>
  )
}

function VerReceita({ r: inicial, eu, pedir, voltar }: { r: Receita; eu: { medico: MedicoPub; config: ConfigPub }; pedir: Pedir; voltar: () => void }) {
  const [r, setR] = useState(inicial), [erro, setErro] = useState<string | null>(null), [cancelando, setCancelando] = useState(false), [motivo, setMotivo] = useState('')
  async function imprimir() { imprimirReceita(); void pedir('impressao', { codigo: r.codigo }).catch(() => undefined) }
  async function cancelar() {
    setErro(null)
    try { await pedir('cancelar', { codigo: r.codigo, motivo }); const n = await pedir<{ receita: Receita }>(`receita?codigo=${r.codigo}`); setR(n.receita); setCancelando(false) } catch (e) { setErro((e as Error).message) }
  }
  const st = STATUS_RECEITA[r.status]
  return (
    <div className="pv-ver">
      <div className="vp pv-ver-barra">
        <div className="vp-topo">
          <button className="vp-link" onClick={voltar}><X size={16} aria-hidden /> Fechar</button>
          <span className={`pill ${st.tom}`}>{st.label}</span>
        </div>
        {r.status === 'cancelada' && <p className="vp-msg erro">Cancelada{r.motivo_cancelamento ? `: ${r.motivo_cancelamento}` : ''}.</p>}
        <div className="pv-ver-acoes">
          <button className="vp-btn" onClick={() => void imprimir()}><Printer size={18} aria-hidden /> Imprimir</button>
          {r.status === 'emitida' && !cancelando && <button className="vp-link pv-perigo" onClick={() => setCancelando(true)}>Cancelar receita</button>}
        </div>
        {cancelando && (
          <div className="vp-contato">
            <label className="vp-campo">Motivo do cancelamento<input className="vp-input" value={motivo} onChange={e => setMotivo(e.target.value)} maxLength={300} /></label>
            <div className="pv-ver-acoes"><button className="vp-btn pv-btn-perigo" disabled={!motivo.trim()} onClick={() => void cancelar()}>Confirmar cancelamento</button><button className="vp-link" onClick={() => setCancelando(false)}>Voltar</button></div>
          </div>
        )}
        {erro && <p className="vp-msg erro" role="alert">{erro}</p>}
      </div>
      <ReceitaDoc r={r} medico={eu.medico} config={eu.config} />
    </div>
  )
}

/** Indicação de uso do item: campos que montam a frase, ou texto livre. */
function PosologiaCampos({ linha, mudar }: { linha: Linha; mudar: (v: Partial<Linha>) => void }) {
  const ind = linha.ind ?? INDICACAO_VAZIA
  const set = (v: Partial<Indicacao>) => { const n = { ...ind, ...v }; mudar({ ind: n, posologia: montarPosologia(n) }) }
  const total = totalTratamento(ind), u = UNIDADES.find(x => x.id === ind.unidade)
  if (linha.livre) return (
    <div className="pv-poso">
      <label className="vp-campo">Indicação de uso
        <textarea className="vp-input pv-texto" value={linha.posologia} onChange={e => mudar({ posologia: e.target.value })} maxLength={500} rows={2} required placeholder="ex.: 1 comprimido a cada 8 horas, durante 8 dias" />
      </label>
      <button type="button" className="vp-link" onClick={() => mudar({ livre: false, posologia: montarPosologia(ind) })}>Usar os campos</button>
    </div>
  )
  return (
    <fieldset className="pv-poso">
      <legend>Indicação de uso</legend>
      <div className="pv-poso-grade">
        <label className="vp-campo">Dose<input className="vp-input" value={ind.dose} onChange={e => set({ dose: e.target.value.replace(/[^\d.,/]/g, '').slice(0, 6) })} inputMode="decimal" placeholder="1" required /></label>
        <label className="vp-campo">Unidade<select className="vp-input" value={ind.unidade} onChange={e => set({ unidade: e.target.value })}>{UNIDADES.map(x => <option key={x.id} value={x.id}>{x.um}</option>)}</select></label>
        <label className="vp-campo">Via<select className="vp-input" value={ind.via} onChange={e => set({ via: e.target.value })}>{VIAS.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}</select></label>
        <label className="vp-campo">Frequência<select className="vp-input" value={ind.intervalo} onChange={e => set({ intervalo: e.target.value })} required><option value="">Escolha</option>{INTERVALOS.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}</select></label>
        {ind.intervalo !== 'unica' && <label className="vp-campo">Duração<select className="vp-input" value={ind.duracao} onChange={e => set({ duracao: e.target.value })}><option value="">Escolha</option>{DURACOES.filter(x => x.id).map(x => <option key={x.id} value={x.id}>{x.label}</option>)}</select></label>}
        <label className="vp-campo pv-poso-compl">Observação (opcional)<input className="vp-input" value={ind.complemento} onChange={e => set({ complemento: e.target.value.slice(0, 200) })} placeholder="ex.: dar após a refeição" /></label>
      </div>
      {linha.posologia && <p className="pv-poso-frase"><b>Na receita:</b> {linha.posologia}{total !== null && u ? <small> · tratamento usa {String(total).replace('.', ',')} {total > 1 ? u.varios : u.um} no total</small> : null}</p>}
      <button type="button" className="vp-link" onClick={() => mudar({ livre: true })}>Escrever de outro jeito</button>
    </fieldset>
  )
}
