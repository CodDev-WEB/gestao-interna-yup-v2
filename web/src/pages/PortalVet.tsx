// Portal do veterinário (/vet): tela própria da clínica, com acesso por código + PIN do veterinário.
// Catálogo com a disponibilidade da loja (sem custo), receita montada só com o que há em estoque e
// histórico das receitas emitidas (reimprimir, repetir ou cancelar enquanto a loja não separou).
import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, FileText, Boxes, Check, ClipboardList, FilePlus2, Home, LoaderCircle, LogOut, Minus, PawPrint, Plus, Printer, Repeat, Search, Trash2, X } from 'lucide-react'
import logo from '../assets/logo-yup.png'
import { DURACOES, INDICACAO_VAZIA, INTERVALOS, montarPosologia, totalTratamento, UNIDADES, VIAS, type Indicacao } from './posologia'
import { DISP, dataHora, telefone, imprimirReceita, ReceitaDoc, STATUS_RECEITA, type ConfigPub, type Disp, type MedicoPub, type Receita } from './ReceitaVet'

const CHAVE = 'yup.vet'
type FichaMed = { indicacoes: string | null; especies: string[]; dose: string | null; avisos: string | null }
type Prod = { ficha?: FichaMed | null; idmercadoriavariacao: number; descricao: string; codigobarras: string | null; grupo: string | null; setor: string | null; disponibilidade: Disp; estoque: number | null; preco: number | null; controlado: string | null }
type Linha = { idmercadoriavariacao: number; descricao: string; qtd: number; posologia: string; ind?: Indicacao; livre?: boolean; preco: number | null; controlado: string | null; disponibilidade: Disp; setor?: string | null; ficha?: FichaMed | null; estoque: number | null }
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
    // Se a loja trocar a visualização deste acesso (com receita / só estoque), o portal se ajusta sozinho.
    const atualizar = () => { if (document.visibilityState === 'visible') chamar<{ medico: MedicoPub; config: ConfigPub }>('eu', token).then(setEu).catch(e => { if (e instanceof Expirou) sair(e.message) }) }
    const t = setInterval(atualizar, 60000)
    document.addEventListener('visibilitychange', atualizar)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', atualizar) }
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
    <main className="pvs-entrar">
      <section className="pvs-entrar-marca">
        <img src={logo} alt="YUP" />
        <h1>Portal clínico</h1>
        <p>Estoque da loja em tempo real, receitas com indicação de uso e ficha de cada paciente, num só lugar.</p>
        <ul><li>Receite só o que a loja tem</li><li>Histórico do paciente</li><li>Receita pronta para imprimir</li></ul>
        <figure className="pvs-folha-ex" aria-hidden>
          <div className="pvs-folha-ex-cab"><span>Receita veterinária</span><b>R-7K3M9P</b></div>
          <p className="pvs-folha-ex-pac"><b>Rex</b> Cão, 12,5 kg</p>
          <div className="pvs-folha-ex-item"><b>Dipirona gotas 20 ml</b><span>10 gotas por via oral a cada 8 horas, durante 5 dias.</span><em>Disponível na loja</em></div>
          <div className="pvs-folha-ex-item"><b>Amoxicilina 250 mg</b><span>1 comprimido a cada 12 horas, durante 7 dias.</span><em>Disponível na loja</em></div>
        </figure>
      </section>
      <form className="pvs-entrar-form vp-form" onSubmit={entrar}>
        <div><h2>Entrar</h2><p className="vp-hint">Use o código e o PIN que a loja enviou.</p></div>
        <label className="vp-campo">Código de acesso
          <input className="vp-input pv-codigo" value={codigo} onChange={e => setCodigo(e.target.value.toUpperCase())} placeholder="VET0000" autoComplete="username" autoCapitalize="characters" required />
        </label>
        <label className="vp-campo">PIN
          <input className="vp-input vp-pin" type="password" inputMode="numeric" pattern="\d{6}" maxLength={6} value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, ''))} autoComplete="current-password" required />
        </label>
        {erro && <p className="vp-msg erro" role="alert">{erro}</p>}
        <button className="pvs-btn grande" disabled={ocupado || !codigo || pin.length !== 6}>{ocupado ? <Girando /> : 'Entrar'}</button>
        <p className="vp-hint">Sem código? Peça à loja o seu acesso.</p>
      </form>
    </main>
  )
}

type Pagina = 'inicio' | 'nova' | 'receitas' | 'pacientes' | 'estoque'
type PacienteLinha = { id: number; nome: string; especie: string | null; raca: string | null; idade: string | null; peso: string | null; tutor_nome: string; tutor_telefone: string; receitas: number; ultima_receita: string | null }
type Ficha = {
  paciente: { id: number; nome: string; especie: string | null; raca: string | null; idade: string | null; peso: string | null }
  tutor: { nome: string; telefone: string; email: string | null; aceita_ofertas: boolean } | null
  outros_pets: { id: number; nome: string; especie: string | null }[]
  receitas: (Receita & { medico_nome: string })[]
}
const TITULOS: Record<Pagina, string> = { inicio: 'Painel', nova: 'Nova receita', receitas: 'Receitas', pacientes: 'Pacientes', estoque: 'Estoque da loja' }
const saudacao = () => { const h = Number(new Date().toLocaleString('en-US', { hour: 'numeric', hour12: false, timeZone: 'America/Belem' })); return h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite' }
const hojeLongo = () => new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'America/Belem' })
const iniciais = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map(x => x[0]).join('').toUpperCase()

function Portal({ token, eu, sair }: { token: string; eu: { medico: MedicoPub; config: ConfigPub }; sair: (msg?: string) => void }) {
  const soEstoque = eu.medico.modo === 'estoque'
  const chaveRasc = `${CHAVE}.rascunho.${eu.medico.id}`
  const [pagina, setPagina] = useState<Pagina>(soEstoque ? 'estoque' : 'inicio')
  const [rasc, setRasc] = useState<Rascunho>(() => { try { return { ...VAZIO, ...JSON.parse(lerLocal(chaveRasc) ?? '{}') } } catch { return VAZIO } })
  useEffect(() => { gravarLocal(chaveRasc, JSON.stringify(rasc)) }, [rasc, chaveRasc])
  // Produtos separados no estoque para analisar antes de levar à receita.
  const chaveSel = `${CHAVE}.analise.${eu.medico.id}`
  const [sel, setSel] = useState<Prod[]>(() => { try { const v = JSON.parse(lerLocal(chaveSel) ?? '[]'); return Array.isArray(v) ? v : [] } catch { return [] } })
  useEffect(() => { gravarLocal(chaveSel, JSON.stringify(sel)) }, [sel, chaveSel])
  const [ver, setVer] = useState<Receita | null>(null), [fichaId, setFichaId] = useState<number | null>(null), [buscaPac, setBuscaPac] = useState('')
  const pedir = useCallback(async <T,>(rota: string, corpo?: object) => {
    try { return await chamar<T>(rota, token, corpo) } catch (e) { if (e instanceof Expirou) sair(e.message); throw e }
  }, [token, sair])
  const ir = (p: Pagina) => { setVer(null); setFichaId(null); setPagina(p); window.scrollTo(0, 0) }

  const adicionar = (p: Prod) => setRasc(r => r.itens.some(i => i.idmercadoriavariacao === p.idmercadoriavariacao) ? r
    : { ...r, itens: [...r.itens, { idmercadoriavariacao: p.idmercadoriavariacao, descricao: p.descricao, qtd: 1, posologia: '', ind: INDICACAO_VAZIA, livre: false, preco: p.preco, controlado: p.controlado, disponibilidade: p.disponibilidade, setor: p.setor, ficha: p.ficha ?? null, estoque: p.estoque }] })
  const naReceita = new Set(rasc.itens.map(i => i.idmercadoriavariacao))
  const repetir = (r: Receita) => {
    setRasc({ ...VAZIO, paciente_nome: r.paciente_nome, especie: r.especie ?? '', raca: r.raca ?? '', idade: r.idade ?? '', peso: r.peso ?? '', tutor_nome: r.tutor_nome, tutor_telefone: r.tutor_telefone ? mascaraTel(r.tutor_telefone) : '', tutor_email: r.tutor_email ?? '', observacao: r.observacao ?? '',
      itens: r.itens.map(i => ({ ...i, estoque: null, ind: i.indicacao ?? undefined, livre: !i.indicacao })) })
    ir('nova')
  }
  const novaPara = (f: Ficha) => {
    setRasc(r => ({ ...r, paciente_nome: f.paciente.nome, especie: f.paciente.especie ?? '', raca: f.paciente.raca ?? '', idade: f.paciente.idade ?? '', peso: f.paciente.peso ?? '',
      tutor_nome: f.tutor?.nome ?? '', tutor_telefone: f.tutor ? mascaraTel(f.tutor.telefone) : '', tutor_email: f.tutor?.email ?? '', aceita_ofertas: f.tutor?.aceita_ofertas ?? false }))
    ir('nova')
  }

  const menu: { id: Pagina; label: string; icon: typeof Home }[] = soEstoque ? [{ id: 'estoque', label: 'Estoque', icon: Boxes }] : [
    { id: 'inicio', label: 'Início', icon: Home }, { id: 'nova', label: 'Nova receita', icon: FilePlus2 }, { id: 'receitas', label: 'Receitas', icon: ClipboardList },
    { id: 'pacientes', label: 'Pacientes', icon: PawPrint }, { id: 'estoque', label: 'Estoque', icon: Boxes },
  ]
  const titulo = ver ? `Receita ${ver.codigo}` : fichaId ? 'Ficha do paciente' : TITULOS[pagina]
  let conteudo: React.ReactNode
  if (ver) conteudo = <VerReceita r={ver} eu={eu} pedir={pedir} voltar={() => setVer(null)} repetir={repetir} />
  else if (fichaId) conteudo = <FichaPaciente id={fichaId} pedir={pedir} voltar={() => setFichaId(null)} abrir={setVer} novaPara={novaPara} repetir={repetir} medicoId={eu.medico.id} />
  else if (pagina === 'inicio') conteudo = <Inicio eu={eu} pedir={pedir} ir={ir} abrir={setVer} rasc={rasc} />
  else if (pagina === 'nova') conteudo = <MontarReceita rasc={rasc} setRasc={setRasc} config={eu.config} medico={eu.medico} pedir={pedir} adicionar={adicionar} naReceita={naReceita} irCatalogo={() => ir('estoque')} emitida={r => { setRasc(VAZIO); setVer(r) }} />
  else if (pagina === 'receitas') conteudo = <Emitidas pedir={pedir} abrir={setVer} repetir={repetir} />
  else if (pagina === 'pacientes') conteudo = <Pacientes pedir={pedir} abrir={setFichaId} busca={buscaPac} setBusca={setBuscaPac} />
  else conteudo = <Catalogo config={eu.config} pedir={pedir} naReceita={naReceita} adicionar={adicionar} irReceita={() => ir('nova')} soVer={soEstoque} sel={sel} setSel={setSel} />

  return (
    <div className={`pvs${soEstoque ? ' so-estoque' : ''}`}>
      {!soEstoque && <aside className="pvs-lado" aria-label="Menu">
        <div className="pvs-marca"><img src={logo} alt="" /><span><b>Portal clínico</b><small>{eu.config.clinica_nome || 'Clínica veterinária'}</small></span></div>
        <nav className="pvs-menu">
          {menu.map(x => (
            <button key={x.id} aria-current={!ver && !fichaId && pagina === x.id ? 'page' : undefined} onClick={() => ir(x.id)}>
              <x.icon size={19} aria-hidden /><span>{x.label}</span>
              {x.id === 'nova' && rasc.itens.length > 0 && <span className="pv-badge">{rasc.itens.length}</span>}
              {x.id === 'estoque' && sel.length > 0 && <span className="pv-badge" title="Produtos em análise">{sel.length}</span>}
            </button>
          ))}
        </nav>
        <div className="pvs-usuario">
          <span className="pvs-avatar" aria-hidden>{iniciais(eu.medico.nome)}</span>
          <span><b>{soEstoque ? eu.medico.nome : `Dr(a). ${eu.medico.nome}`}</b><small>{eu.medico.crmv ? `CRMV-${eu.medico.uf} ${eu.medico.crmv}` : 'Consulta de estoque'}</small></span>
          <button className="pvs-sair" onClick={() => sair()} aria-label="Sair" title="Sair"><LogOut size={18} /></button>
        </div>
      </aside>}
      <div className="pvs-corpo">
        <header className="pvs-topo">
          {soEstoque ? (
            <div className="pvs-topo-marca"><img src={logo} alt="" /><div><small>{eu.config.clinica_nome || 'Consulta de estoque'}</small><h1>Estoque da loja</h1></div></div>
          ) : <div><small>Portal do veterinário</small><h1>{titulo}</h1></div>}
          {!soEstoque && (
            <div className="pvs-topo-acoes">
              <form className="pvs-busca" onSubmit={e => { e.preventDefault(); ir('pacientes') }} role="search">
                <Search size={16} aria-hidden /><input value={buscaPac} onChange={e => setBuscaPac(e.target.value)} placeholder="Buscar paciente ou tutor" aria-label="Buscar paciente ou tutor" />
              </form>
              <button className="pvs-btn" onClick={() => ir('nova')}><Plus size={17} aria-hidden />Nova receita</button>
            </div>
          )}
          {soEstoque && (
            <div className="pvs-topo-usuario">
              <span className="pvs-avatar" aria-hidden>{iniciais(eu.medico.nome)}</span>
              <b>{eu.medico.nome}</b>
              <button className="pvs-btn sec" onClick={() => sair()}><LogOut size={16} aria-hidden />Sair</button>
            </div>
          )}
          <button className="pvs-sair pvs-sair-topo" onClick={() => sair()} aria-label="Sair"><LogOut size={18} /></button>
        </header>
        <main className="pvs-conteudo">{conteudo}</main>
      </div>
      {menu.length > 1 && (
        <nav className="pvs-baixo" aria-label="Menu">
          {menu.map(x => <button key={x.id} aria-current={!ver && !fichaId && pagina === x.id ? 'page' : undefined} onClick={() => ir(x.id)}><x.icon size={20} aria-hidden /><span>{x.label}</span></button>)}
        </nav>
      )}
    </div>
  )
}

function Inicio({ eu, pedir, ir, abrir, rasc }: { eu: { medico: MedicoPub; config: ConfigPub }; pedir: Pedir; ir: (p: Pagina) => void; abrir: (r: Receita) => void; rasc: Rascunho }) {
  const [d, setD] = useState<{ hoje: number; mes: number; aguardando: number; retiradas_mes: number; ultimas: Receita[] } | null>(null), [erro, setErro] = useState<string | null>(null)
  useEffect(() => { pedir<NonNullable<typeof d>>('painel').then(setD).catch(e => setErro((e as Error).message)) }, [pedir])
  const emAndamento = rasc.itens.length > 0 || !!rasc.paciente_nome
  const numeros: [string, number | undefined, string][] = [
    ['Receitas hoje', d?.hoje, 'emitidas por você'], ['Receitas no mês', d?.mes, 'sem as canceladas'],
    ['Aguardando na loja', d?.aguardando, 'tutor ainda não retirou'], ['Retiradas no mês', d?.retiradas_mes, 'entregues no balcão'],
  ]
  return (
    <div className="pvs-pilha">
      <header className="pvs-ola">
        <div>
          <h2>{saudacao()}, Dr(a). {eu.medico.nome.split(' ')[0]}</h2>
          <p>{hojeLongo()}</p>
        </div>
        {emAndamento ? (
          <button type="button" className="pvs-rascunho" onClick={() => ir('nova')}>
            <span className="pvs-rascunho-txt"><b>Receita em andamento</b><span>{rasc.paciente_nome || 'Paciente sem nome'} · {rasc.itens.length} produto{rasc.itens.length === 1 ? '' : 's'}</span></span>
            <span className="pvs-rascunho-ir">Continuar</span>
          </button>
        ) : <button type="button" className="pvs-btn grande" onClick={() => ir('nova')}><FilePlus2 size={18} aria-hidden />Nova receita</button>}
      </header>
      {erro && <p className="vp-msg erro">{erro}</p>}
      <section className="pvs-faixa" aria-label="Seus números">
        {numeros.map(([l, v, ajuda]) => (
          <div key={l} className="pvs-faixa-item"><span>{l}</span><b>{v === undefined ? '–' : v}</b><small>{ajuda}</small></div>
        ))}
      </section>
      <section className="pvs-painel">
        <div className="pvs-painel-cab"><h2>Últimas receitas</h2><button className="vp-link" onClick={() => ir('receitas')}>Ver todas</button></div>
        {!d ? <p className="vp-hint"><Girando size={14} /> Carregando…</p> : !d.ultimas.length ? (
          <div className="pvs-vazio"><p>Você ainda não emitiu receitas por aqui.</p><button className="pvs-btn sec" onClick={() => ir('nova')}><FilePlus2 size={16} aria-hidden />Emitir a primeira</button></div>
        ) : <TabelaReceitas rows={d.ultimas} abrir={abrir} />}
      </section>
    </div>
  )
}

function TabelaReceitas({ rows, abrir, repetir }: { rows: (Receita & { medico_nome?: string })[]; abrir: (r: Receita) => void; repetir?: (r: Receita) => void }) {
  return (
    <div className="pvs-tabela"><table>
      <thead><tr><th>Código</th><th>Data</th><th>Paciente</th><th>Tutor</th><th>Produtos</th><th>Situação</th><th /></tr></thead>
      <tbody>{rows.map(r => (
        <tr key={r.id} onClick={() => abrir(r)}>
          <td data-label="Código"><b className="pvs-cod">{r.codigo}</b></td>
          <td data-label="Data">{dataHora(r.criado_em)}</td>
          <td data-label="Paciente"><span className="pvs-pac-cel"><b>{r.paciente_nome}</b>{r.especie ? <small>{r.especie}</small> : null}</span></td>
          <td data-label="Tutor">{r.tutor_nome}</td>
          <td data-label="Produtos"><span className="pvs-trunc" title={r.itens.map(i => i.descricao).join(', ')}>{r.itens.map(i => i.descricao).join(', ')}</span></td>
          <td data-label="Situação"><span className={`pill ${STATUS_RECEITA[r.status].tom}`}>{STATUS_RECEITA[r.status].label}</span></td>
          <td className="pvs-tabela-acoes" onClick={e => e.stopPropagation()}>
            {!repetir && <button className="pvs-btn sec peq" onClick={() => abrir(r)}>Abrir</button>}
            {repetir && <button className="pvs-btn sec peq" onClick={() => repetir(r)} title="Nova receita com os mesmos produtos"><Repeat size={14} aria-hidden />Repetir</button>}
          </td>
        </tr>
      ))}</tbody>
    </table></div>
  )
}

function Pacientes({ pedir, abrir, busca, setBusca }: { pedir: Pedir; abrir: (id: number) => void; busca: string; setBusca: (v: string) => void }) {
  const [rows, setRows] = useState<PacienteLinha[] | null>(null), [erro, setErro] = useState<string | null>(null)
  useEffect(() => {
    let vivo = true
    const t = setTimeout(() => { pedir<{ rows: PacienteLinha[] }>(`pacientes?${new URLSearchParams({ busca })}`).then(r => { if (vivo) setRows(r.rows) }).catch(e => { if (vivo) setErro((e as Error).message) }) }, busca ? 350 : 0)
    return () => { vivo = false; clearTimeout(t) }
  }, [busca, pedir])
  return (
    <section className="pvs-painel">
      <div className="pvs-painel-cab">
        <div className="pvs-busca larga"><Search size={16} aria-hidden /><input value={busca} onChange={e => setBusca(e.target.value)} placeholder="Nome do paciente, do tutor ou telefone" aria-label="Buscar paciente" /></div>
      </div>
      {erro && <p className="vp-msg erro">{erro}</p>}
      {rows === null ? <p className="vp-hint"><Girando size={14} /> Carregando…</p> : !rows.length ? <p className="vp-hint">{busca ? 'Nenhum paciente encontrado.' : 'Os pacientes aparecem aqui a partir da primeira receita.'}</p> : (
        <div className="pvs-tabela"><table>
          <thead><tr><th>Paciente</th><th>Espécie / raça</th><th>Tutor</th><th>Telefone</th><th>Receitas</th><th>Última receita</th></tr></thead>
          <tbody>{rows.map(p => (
            <tr key={p.id} onClick={() => abrir(p.id)} tabIndex={0} onKeyDown={e => { if (e.key === 'Enter') abrir(p.id) }}>
              <td data-label="Paciente"><span className="pvs-pac"><span className="pvs-pata" aria-hidden><PawPrint size={15} /></span><b>{p.nome}</b></span></td>
              <td data-label="Espécie / raça">{[p.especie, p.raca].filter(Boolean).join(' · ') || '—'}</td>
              <td data-label="Tutor">{p.tutor_nome}</td>
              <td data-label="Telefone">{telefone(p.tutor_telefone)}</td>
              <td data-label="Receitas">{p.receitas}</td>
              <td data-label="Última receita">{p.ultima_receita ? dataHora(p.ultima_receita) : '—'}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </section>
  )
}

function FichaPaciente({ id, pedir, voltar, abrir, novaPara, repetir, medicoId }: { id: number; pedir: Pedir; voltar: () => void; abrir: (r: Receita) => void; novaPara: (f: Ficha) => void; repetir: (r: Receita) => void; medicoId: number }) {
  const [f, setF] = useState<Ficha | null>(null), [erro, setErro] = useState<string | null>(null), [aberta, setAberta] = useState<number | null>(null)
  useEffect(() => { setF(null); pedir<Ficha>(`paciente?id=${id}`).then(setF).catch(e => setErro((e as Error).message)) }, [id, pedir])
  if (erro) return <p className="vp-msg erro">{erro}</p>
  if (!f) return <p className="vp-hint"><Girando size={14} /> Carregando…</p>
  const p = f.paciente
  return (
    <div className="pvs-pilha">
      <button className="vp-link pvs-voltar" onClick={voltar}><ArrowLeft size={16} aria-hidden /> Pacientes</button>
      <section className="pvs-painel pvs-ficha">
        <div className="pvs-ficha-pet">
          <span className="pvs-avatar grande" aria-hidden><PawPrint size={28} /></span>
          <div>
            <h2>{p.nome}</h2>
            <p>{[p.especie, p.raca, p.idade, p.peso && (/^\d+([.,]\d+)?$/.test(p.peso.trim()) ? `${p.peso.trim()} kg` : p.peso)].filter(Boolean).join(' · ') || 'Sem dados do animal'}</p>
          </div>
        </div>
        {f.tutor && (
          <div className="pvs-ficha-tutor">
            <small>Tutor</small><b>{f.tutor.nome}</b>
            <span>{telefone(f.tutor.telefone)}{f.tutor.email ? ` · ${f.tutor.email}` : ''}</span>
            {f.outros_pets.length > 0 && <span className="pvs-outros">Outros pets: {f.outros_pets.map(o => o.nome).join(', ')}</span>}
          </div>
        )}
        <button className="pvs-btn" onClick={() => novaPara(f)}><FilePlus2 size={17} aria-hidden />Nova receita para {p.nome}</button>
      </section>
      <section className="pvs-painel">
        <div className="pvs-painel-cab"><h2>Histórico de receitas ({f.receitas.length})</h2></div>
        {!f.receitas.length ? <p className="vp-hint">Nenhuma receita.</p> : (
          <ol className="pvs-linha-tempo">
            {f.receitas.map(r => (
              <li key={r.id}>
                <div className="pvs-lt-cab">
                  <span><b>{dataHora(r.criado_em)}</b> · <span className="pvs-cod">{r.codigo}</span> · Dr(a). {r.medico_nome}</span>
                  <span className={`pill ${STATUS_RECEITA[r.status].tom}`}>{STATUS_RECEITA[r.status].label}</span>
                </div>
                <ul className="pvs-lt-itens">{r.itens.map(i => <li key={i.idmercadoriavariacao}><b>{i.descricao}</b> · {i.qtd} un.{i.posologia ? <span> — {i.posologia}</span> : null}</li>)}</ul>
                {aberta === r.id && r.observacao && <p className="vp-hint">{r.observacao}</p>}
                <div className="pvs-lt-acoes">
                  {Number(r.medico_id) === medicoId && <button className="pvs-btn sec peq" onClick={() => abrir(r)}><Printer size={14} aria-hidden />Abrir / imprimir</button>}
                  <button className="pvs-btn sec peq" onClick={() => repetir(r)}><Repeat size={14} aria-hidden />Repetir</button>
                  {r.observacao && <button className="vp-link" onClick={() => setAberta(aberta === r.id ? null : r.id)}>{aberta === r.id ? 'Ocultar orientações' : 'Ver orientações'}</button>}
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  )
}

type Pedir = <T>(rota: string, corpo?: object) => Promise<T>

/** Carregando do portal: pegadas de pata aparecendo e sumindo, como um bicho andando. */
function Patinhas({ texto = 'Procurando na loja…', peq }: { texto?: string; peq?: boolean }) {
  return (
    <span className={`pvs-patinhas${peq ? ' peq' : ''}`} role="status">
      <span className="pvs-patinhas-trilha" aria-hidden>
        {[0, 1, 2, 3, 4].map(i => (
          <svg key={i} viewBox="0 0 24 24" style={{ animationDelay: `${i * 0.22}s` }}>
            <ellipse cx="12" cy="15.5" rx="5" ry="4.2" /><ellipse cx="5.6" cy="9.6" rx="2" ry="2.5" /><ellipse cx="9.6" cy="6" rx="2" ry="2.6" />
            <ellipse cx="14.4" cy="6" rx="2" ry="2.6" /><ellipse cx="18.4" cy="9.6" rx="2" ry="2.5" />
          </svg>
        ))}
      </span>
      {!peq && <span>{texto}</span>}
      {peq && <span className="sr-only">{texto}</span>}
    </span>
  )
}

function Disponibilidade({ p, config }: { p: { disponibilidade: Disp; estoque: number | null }; config: ConfigPub }) {
  const d = DISP[p.disponibilidade]
  return <span className={`pill ${d.tom}`}>{d.label}{config.mostrar_qtd && p.estoque !== null && p.disponibilidade !== 'falta' ? ` · ${p.estoque} un.` : ''}</span>
}

// Bula: consulta oficial de produtos veterinários do Ministério da Agricultura e Pecuária (MAPA).
// O nome do medicamento (o texto antes da dose e da forma) é copiado para colar na busca de lá.
const FORMAS = new Set(['GOTAS', 'GTS', 'COMP', 'COMPRIMIDO', 'COMPRIMIDOS', 'CP', 'CPS', 'CAPS', 'CAPSULA', 'CAPSULAS', 'CÁPSULAS', 'XAROPE', 'SUSP', 'SUSPENSAO', 'SUSPENSÃO', 'SOL', 'SOLUCAO', 'SOLUÇÃO', 'INJ', 'INJETAVEL', 'INJETÁVEL', 'POMADA', 'CREME', 'GEL', 'SPRAY', 'COLIRIO', 'COLÍRIO', 'ORAL', 'TOPICO', 'TÓPICO', 'FR', 'FRASCO', 'AMP', 'AMPOLA', 'ENV', 'BLISTER', 'C/', 'COM', 'UN', 'UND', 'VET', 'PET'])
export function nomeParaBula(descricao: string) {
  const out: string[] = []
  for (const w of descricao.toUpperCase().replace(/[()+,]/g, ' ').split(/\s+/).filter(Boolean)) {
    if (/\d/.test(w) || FORMAS.has(w)) break
    out.push(w)
  }
  return out.slice(0, 3).join(' ') || descricao.split(/\s+/)[0]
}
const MAPA_PRODUTOS_VET = 'https://www.gov.br/agricultura/pt-br/assuntos/insumos-agropecuarios/insumos-pecuarios/produtos-veterinarios'
const ehMedicamento = (p: { setor?: string | null }) => /farm|medic/i.test(p.setor ?? '')
function Bula({ descricao }: { descricao: string }) {
  const [copiado, setCopiado] = useState(false)
  const nome = nomeParaBula(descricao)
  return (
    <a className="est-bula" href={MAPA_PRODUTOS_VET} target="_blank" rel="noopener noreferrer" title={`Abre a consulta de produtos veterinários do Ministério da Agricultura e copia "${nome}" para colar na busca`}
      onClick={() => { void navigator.clipboard?.writeText(nome).then(() => { setCopiado(true); setTimeout(() => setCopiado(false), 2500) }).catch(() => undefined) }}>
      <FileText size={13} aria-hidden />{copiado ? `“${nome}” copiado` : 'Bula'}
    </a>
  )
}

const ESPECIES_FICHA = ['Cão', 'Gato', 'Ave', 'Roedor', 'Réptil', 'Peixe', 'Equino', 'Bovino', 'Outro']
/** Ficha do medicamento preenchida pela loja a partir da bula. */
function FichaTexto({ f }: { f: FichaMed }) {
  return (
    <dl className="ficha">
      {f.especies.length > 0 && <div><dt>Pode ser usado em</dt><dd className="ficha-esp">{f.especies.map(e => <span key={e}>{e}</span>)}</dd></div>}
      {f.indicacoes && <div><dt>Para que serve</dt><dd>{f.indicacoes}</dd></div>}
      {f.dose && <div><dt>Dose de referência</dt><dd>{f.dose}</dd></div>}
      {f.avisos && <div className="ficha-aviso"><dt>Avisos</dt><dd>{f.avisos}</dd></div>}
      <p className="ficha-fonte">Informações da bula registradas pela loja. Confira a bula antes de prescrever.</p>
    </dl>
  )
}
/** A espécie do paciente não está entre as da ficha. */
const foraDaFicha = (f: FichaMed | null | undefined, especie: string) => !!(f && especie && f.especies.length && !f.especies.includes(especie))

function Catalogo({ config, pedir, naReceita, adicionar, irReceita, soVer, sel, setSel }: { config: ConfigPub; pedir: Pedir; naReceita: Set<number>; adicionar: (p: Prod) => void; irReceita: () => void; soVer?: boolean; sel: Prod[]; setSel: React.Dispatch<React.SetStateAction<Prod[]>> }) {
  const [busca, setBusca] = useState(''), [setor, setSetor] = useState(''), [soDisp, setSoDisp] = useState(false), [especie, setEspecie] = useState(''), [fichaAberta, setFichaAberta] = useState<number | null>(null)
  const [rows, setRows] = useState<Prod[]>([]), [total, setTotal] = useState(0), [carregando, setCarregando] = useState(false), [erro, setErro] = useState<string | null>(null)
  const [alt, setAlt] = useState<{ id: number; grupo?: string | null; rows: Prod[] } | null>(null)
  const seq = useRef(0), [aberto, setAberto] = useState(false)
  const carregar = useCallback(async (offset: number) => {
    const n = ++seq.current
    setCarregando(true); setErro(null)
    const qs = new URLSearchParams({ busca, offset: String(offset), limit: '40', ...(setor ? { setor } : {}), ...(soDisp ? { so: 'disponivel' } : {}), ...(especie ? { especie } : {}) })
    try {
      const r = await pedir<{ rows: Prod[]; total: number }>(`catalogo?${qs}`)
      if (n !== seq.current) return
      setRows(v => offset ? [...v, ...r.rows] : r.rows); setTotal(r.total)
    } catch (e) { if (n === seq.current) setErro((e as Error).message) } finally { if (n === seq.current) setCarregando(false) }
  }, [busca, setor, soDisp, especie, pedir])
  useEffect(() => { setCarregando(true); const t = setTimeout(() => void carregar(0), busca ? 140 : 0); return () => clearTimeout(t) }, [carregar, busca])
  const termo = busca.trim()
  const realce = (txt: string) => {
    const i = termo.length >= 2 ? txt.toLowerCase().indexOf(termo.toLowerCase()) : -1
    return i < 0 ? txt : <>{txt.slice(0, i)}<mark>{txt.slice(i, i + termo.length)}</mark>{txt.slice(i + termo.length)}</>
  }
  async function alternativas(p: Prod) {
    if (alt?.id === p.idmercadoriavariacao) { setAlt(null); return }
    setAlt({ id: p.idmercadoriavariacao, rows: [] })
    try { const r = await pedir<{ grupo?: string | null; rows: Prod[] }>(`alternativas?id=${p.idmercadoriavariacao}`); setAlt({ id: p.idmercadoriavariacao, grupo: r.grupo, rows: r.rows }) } catch (e) { setErro((e as Error).message); setAlt(null) }
  }
  const selIds = new Set(sel.map(x => x.idmercadoriavariacao))
  const alternar = (p: Prod) => setSel(v => v.some(x => x.idmercadoriavariacao === p.idmercadoriavariacao) ? v.filter(x => x.idmercadoriavariacao !== p.idmercadoriavariacao) : [...v, p])
  const Acao = ({ p, marcado }: { p: Prod; marcado: boolean }) => p.disponibilidade === 'falta'
    ? <button type="button" className="est-btn" onClick={() => void alternativas(p)} aria-expanded={alt?.id === p.idmercadoriavariacao}>{alt?.id === p.idmercadoriavariacao ? 'Fechar alternativas' : 'Ver alternativas'}</button>
    : soVer ? null
    : naReceita.has(p.idmercadoriavariacao) ? <button type="button" className="est-btn ok" onClick={irReceita}><Check size={14} aria-hidden />Na receita</button>
    : <button type="button" className={`est-btn${marcado ? ' ativo' : ''}`} onClick={() => alternar(p)} aria-pressed={marcado}>{marcado ? <><Check size={14} aria-hidden />Selecionado</> : <><Plus size={14} aria-hidden />Selecionar</>}</button>
  const Linha = ({ p, sub }: { p: Prod; sub?: boolean }) => {
    const marcado = selIds.has(p.idmercadoriavariacao)
    return (
      <tr className={`${sub ? 'sub' : ''}${marcado ? ' marcado' : ''}`}>
        <td className="est-col-sel"><input type="checkbox" checked={marcado} onChange={() => alternar(p)} aria-label={`Selecionar ${p.descricao}`} /></td>
        <td className="est-col-prod">
          <b>{sub ? p.descricao : realce(p.descricao)}</b>
          <small><span>{p.grupo || 'Sem grupo'}</span>{p.codigobarras && <span className="est-cod">{p.codigobarras}</span>}{p.controlado ? <span className="est-tag">{p.controlado === 'antimicrobiano' ? 'Antimicrobiano' : 'Controlado'}</span> : null}{ehMedicamento(p) && <Bula descricao={p.descricao} />}</small>
          {p.ficha && (
            <span className="est-ficha-linha">
              {p.ficha.especies.length > 0 && <span className="est-esp">{p.ficha.especies.join(', ')}</span>}
              <button type="button" className="est-link" onClick={() => setFichaAberta(v => v === p.idmercadoriavariacao ? null : p.idmercadoriavariacao)} aria-expanded={fichaAberta === p.idmercadoriavariacao}>{fichaAberta === p.idmercadoriavariacao ? 'Fechar ficha' : 'Ver ficha'}</button>
            </span>
          )}
        </td>
        <td className="est-col-sit" data-label="Situação"><Disponibilidade p={p} config={config} /></td>
        {config.mostrar_preco && <td className="est-col-preco" data-label="Preço">{p.preco !== null ? brl(p.preco) : '–'}</td>}
        <td className="est-col-acao"><Acao p={p} marcado={marcado} /></td>
      </tr>
    )
  }
  const enviaveis = sel.filter(p => p.disponibilidade !== 'falta' && !naReceita.has(p.idmercadoriavariacao))
  const colunas = config.mostrar_preco ? 5 : 4
  return (
    <div className="est">
      <section className="est-principal" aria-label="Produtos da loja">
        <div className="est-barra">
          <div className="est-busca">
            <Search size={16} aria-hidden />
            <input type="search" value={busca} onChange={e => setBusca(e.target.value)} placeholder="Buscar por nome, princípio ativo, marca ou código de barras" aria-label="Buscar produto" autoComplete="off" autoFocus />
            {carregando && termo && <Patinhas peq />}
          </div>
          <select className="est-select" value={setor} onChange={e => setSetor(e.target.value)} aria-label="Setor">
            <option value="">Todos os setores</option>
            {config.setores.map(x => <option key={x} value={x}>{x}</option>)}
          </select>
          <select className="est-select" value={especie} onChange={e => setEspecie(e.target.value)} aria-label="Pode ser usado em">
            <option value="">Qualquer espécie</option>
            {ESPECIES_FICHA.map(x => <option key={x} value={x}>Pode ser usado em {x.toLowerCase()}</option>)}
          </select>
          <label className="est-check"><input type="checkbox" checked={soDisp} onChange={e => setSoDisp(e.target.checked)} />Só com estoque</label>
        </div>
        <div className="est-resumo" aria-live="polite">
          {carregando && !rows.length ? <Patinhas texto={termo ? `Procurando “${termo}” na loja…` : 'Carregando o estoque…'} />
            : carregando ? <span>Buscando “{termo}”…</span>
            : total ? <span><b>{total.toLocaleString('pt-BR')}</b> produto{total === 1 ? '' : 's'}{termo ? <> para “{termo}”</> : null}{setor ? <> em {setor}</> : null}{especie ? <> com ficha para {especie.toLowerCase()}</> : null}</span>
            : <span>{especie ? `Nenhum produto com ficha indicando ${especie.toLowerCase()}${termo ? ` para “${termo}”` : ''}. A ficha de cada medicamento é preenchida pela loja.` : termo ? `Nada encontrado para “${termo}”. Tente o princípio ativo, a marca ou o código de barras.` : 'Nenhum produto.'}</span>}
        </div>
        {erro && <p className="vp-msg erro est-erro" role="alert">{erro}</p>}
        {rows.length > 0 && (
          <div className="est-tabela-wrap">
            <table className="est-tabela" aria-busy={carregando}>
              <thead><tr><th className="est-col-sel"><span className="sr-only">Selecionar</span></th><th>Produto</th><th>Situação</th>{config.mostrar_preco && <th className="est-col-preco">Preço</th>}<th className="est-col-acao"><span className="sr-only">Ação</span></th></tr></thead>
              <tbody>
                {rows.map(p => (
                  <Fragment key={p.idmercadoriavariacao}>
                    <Linha p={p} />
                    {fichaAberta === p.idmercadoriavariacao && p.ficha && <tr className="sub ficha-linha"><td /><td colSpan={colunas - 1}><FichaTexto f={p.ficha} /></td></tr>}
                    {alt?.id === p.idmercadoriavariacao && (alt.grupo === undefined && !alt.rows.length
                      ? <tr className="sub info"><td /><td colSpan={colunas - 1}><Girando size={14} /> Procurando alternativas…</td></tr>
                      : !alt.rows.length ? <tr className="sub info"><td /><td colSpan={colunas - 1}>Nenhuma alternativa do mesmo grupo em estoque agora.</td></tr>
                      : <>
                        <tr className="sub info"><td /><td colSpan={colunas - 1}>Alternativas em estoque{alt.grupo ? ` no grupo ${alt.grupo}` : ''}</td></tr>
                        {alt.rows.map(a => <Linha key={`alt-${a.idmercadoriavariacao}`} p={a} sub />)}
                      </>)}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {rows.length < total && <div className="est-mais"><button type="button" className="est-btn" onClick={() => void carregar(rows.length)} disabled={carregando}>{carregando ? 'Carregando…' : `Mostrar mais (${(total - rows.length).toLocaleString('pt-BR')} restantes)`}</button></div>}
      </section>

      <aside className={`est-analise${aberto ? ' aberto' : ''}${sel.length ? '' : ' vazio'}`} aria-label="Produtos em análise">
        <header className="est-analise-cab">
          <button type="button" onClick={() => setAberto(a => !a)} aria-expanded={aberto}>
            <b>Em análise</b><span className="est-contador">{sel.length}</span>
          </button>
          {sel.length > 0 && <button type="button" className="est-link" onClick={() => setSel([])}>Limpar</button>}
        </header>
        {!sel.length ? <p className="est-analise-vazio">Marque a caixa ao lado de um produto para comparar aqui antes de decidir{soVer ? '.' : ' o que vai para a receita.'}</p> : (
          <>
            <ul className="est-analise-lista">
              {sel.map(p => {
                const na = naReceita.has(p.idmercadoriavariacao)
                return (
                  <li key={p.idmercadoriavariacao}>
                    <div className="est-analise-info">
                      <b>{p.descricao}</b>
                      <span><Disponibilidade p={p} config={config} />{config.mostrar_preco && p.preco !== null && <em>{brl(p.preco)}</em>}{ehMedicamento(p) && <Bula descricao={p.descricao} />}</span>
                      {p.ficha?.especies.length ? <small className="est-esp">Pode ser usado em: {p.ficha.especies.join(', ')}</small> : null}
                      {p.ficha?.dose && <small className="est-analise-dose">Dose: {p.ficha.dose}</small>}
                    </div>
                    <div className="est-analise-acoes">
                      {!soVer && (na ? <span className="est-ok"><Check size={14} aria-hidden />Na receita</span>
                        : p.disponibilidade === 'falta' ? <button type="button" className="est-link" onClick={() => void alternativas(p)}>Alternativas</button>
                        : <button type="button" className="est-btn" onClick={() => adicionar(p)}>Receitar</button>)}
                      <button type="button" className="est-x" onClick={() => alternar(p)} aria-label={`Tirar ${p.descricao} da análise`} title="Tirar da análise"><X size={15} /></button>
                    </div>
                  </li>
                )
              })}
            </ul>
            {!soVer && (
              <footer className="est-analise-rodape">
                <button type="button" className="est-btn primario" disabled={!enviaveis.length} onClick={() => { enviaveis.forEach(adicionar); setSel(v => v.filter(p => p.disponibilidade === 'falta')); irReceita() }}>
                  <FilePlus2 size={15} aria-hidden />{enviaveis.length ? `Levar ${enviaveis.length === 1 ? '1 produto' : `${enviaveis.length} produtos`} para a receita` : 'Nada disponível para a receita'}
                </button>
              </footer>
            )}
          </>
        )}
      </aside>
    </div>
  )
}

function MontarReceita({ rasc, setRasc, config, medico, pedir, adicionar, naReceita, irCatalogo, emitida }: { rasc: Rascunho; setRasc: React.Dispatch<React.SetStateAction<Rascunho>>; config: ConfigPub; medico: MedicoPub; pedir: Pedir; adicionar: (p: Prod) => void; naReceita: Set<number>; irCatalogo: () => void; emitida: (r: Receita) => void }) {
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
  // Prévia: a receita como vai sair, montada com o que já foi preenchido.
  const previa: Receita = {
    id: 0, codigo: 'PRÉVIA', medico_id: medico.id, tutor_nome: rasc.tutor_nome || 'Nome do tutor', tutor_telefone: rasc.tutor_telefone.replace(/\D/g, '') || null, tutor_email: rasc.tutor_email || null,
    paciente_nome: rasc.paciente_nome || 'Nome do paciente', especie: rasc.especie || null, raca: rasc.raca || null, idade: rasc.idade || null, peso: rasc.peso || null, observacao: rasc.observacao || null,
    itens: rasc.itens.map(i => ({ idmercadoriavariacao: i.idmercadoriavariacao, descricao: i.descricao, qtd: i.qtd, posologia: i.posologia || 'Indicação de uso a preencher', preco: i.preco, controlado: i.controlado, disponibilidade: i.disponibilidade })),
    status: 'emitida', criado_em: new Date().toISOString(), separada_em: null, separada_por: null, retirada_em: null, retirada_por: null, cancelada_em: null, cancelada_por: null, motivo_cancelamento: null, impressoes: 0,
  }
  const faltaIndicacao = rasc.itens.filter(i => !i.posologia.trim()).length
  return (
    <div className="pvs-compor">
    <form id="pv-form" className="pvs-painel vp-form pv-receita" onSubmit={emitir}>
      <h2><span className="pvs-passo" aria-hidden>1</span>Tutor</h2>
      <div className="pv-grade">
        <label className="vp-campo pv-largo">Telefone / WhatsApp<input className="vp-input" inputMode="tel" value={rasc.tutor_telefone} onChange={e => setRasc(r => ({ ...r, tutor_telefone: mascaraTel(e.target.value) }))} placeholder="(91) 98888-7777" required /></label>
        {conhecido?.telefone === digitos && <p className="vp-hint pv-largo">{conhecido.tutor ? 'Cliente já cadastrado: dados preenchidos.' : 'Cliente novo: o cadastro é criado ao emitir a receita.'}</p>}
        <label className="vp-campo pv-largo">Nome do tutor<input className="vp-input" {...campo('tutor_nome')} required maxLength={120} /></label>
        <label className="vp-campo pv-largo">E-mail (opcional)<input className="vp-input" type="email" inputMode="email" {...campo('tutor_email')} maxLength={120} /></label>
        <label className="pv-check pv-largo pv-consente"><input type="checkbox" checked={rasc.aceita_ofertas} onChange={e => setRasc(r => ({ ...r, aceita_ofertas: e.target.checked }))} />
          <span>O tutor autoriza receber ofertas e novidades da loja por WhatsApp e e-mail <small>(pergunte ao tutor; ele pode cancelar quando quiser)</small></span></label>
      </div>
      <h2><span className="pvs-passo" aria-hidden>2</span>Paciente</h2>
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

      <h2><span className="pvs-passo" aria-hidden>3</span>Produtos e indicação de uso</h2>
      <BuscaRapida pedir={pedir} config={config} adicionar={adicionar} naReceita={naReceita} />
      {!rasc.itens.length ? <p className="vp-hint">Nenhum produto ainda. Busque acima ou <button type="button" className="vp-link" onClick={irCatalogo}>veja o estoque completo</button>.</p> : (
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
                {ehMedicamento(i) && <Bula descricao={i.descricao} />}
              </div>
              {foraDaFicha(i.ficha, rasc.especie) && <p className="ficha-alerta" role="alert">A ficha deste medicamento não indica uso em {rasc.especie.toLowerCase()} (indica: {i.ficha!.especies.join(', ')}). Confira a bula.</p>}
              {i.ficha && (i.ficha.indicacoes || i.ficha.dose || i.ficha.avisos) && <details className="ficha-detalhes"><summary>Ficha do medicamento</summary><FichaTexto f={i.ficha} /></details>}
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
      <h2><span className="pvs-passo" aria-hidden>4</span>Orientações gerais</h2>
      <label className="vp-campo"><span className="pvs-opcional">Opcional. Saem na receita, abaixo dos produtos.</span>
        <textarea className="vp-input pv-texto" {...campo('observacao')} maxLength={1500} rows={3} placeholder="Ex.: retorno em 10 dias; manter em repouso." />
      </label>
    </form>
    <aside className="pvs-previa" aria-label="Prévia da receita">
      <div className="pvs-previa-cab"><b>Como a receita vai sair</b><span>Atualiza enquanto você preenche</span></div>
      <div className="pvs-previa-folha" aria-hidden><ReceitaDoc r={previa} medico={medico} config={config} /></div>
      <dl className="pvs-previa-resumo">
        <div><dt>Produtos</dt><dd>{rasc.itens.length}</dd></div>
        {config.mostrar_preco && <div><dt>Valor estimado na loja</dt><dd>{total > 0 ? brl(total) : '–'}</dd></div>}
      </dl>
      {faltaIndicacao > 0 && <p className="pvs-previa-aviso">Falta a indicação de uso em {faltaIndicacao} produto{faltaIndicacao === 1 ? '' : 's'}.</p>}
      {erro && <p className="vp-msg erro" role="alert">{erro}</p>}
      <button type="submit" form="pv-form" className="pvs-btn grande pvs-emitir" disabled={ocupado || !rasc.itens.length}>{ocupado ? <Girando /> : 'Emitir receita'}</button>
      {(rasc.itens.length > 0 || rasc.paciente_nome) && <button type="button" className="vp-link" onClick={() => { if (confirm('Limpar a receita em andamento?')) setRasc(VAZIO) }}>Limpar receita</button>}
    </aside>
    </div>
  )
}

function Emitidas({ pedir, abrir, repetir }: { pedir: Pedir; abrir: (r: Receita) => void; repetir: (r: Receita) => void }) {
  const [busca, setBusca] = useState(''), [status, setStatus] = useState(''), [rows, setRows] = useState<Receita[] | null>(null), [total, setTotal] = useState(0), [erro, setErro] = useState<string | null>(null)
  const carregar = useCallback(async (offset: number) => {
    setErro(null)
    try { const r = await pedir<{ rows: Receita[]; total: number }>(`receitas?${new URLSearchParams({ busca, offset: String(offset) })}`); setRows(v => offset && v ? [...v, ...r.rows] : r.rows); setTotal(r.total) } catch (e) { setErro((e as Error).message) }
  }, [busca, pedir])
  useEffect(() => { const t = setTimeout(() => void carregar(0), busca ? 350 : 0); return () => clearTimeout(t) }, [carregar, busca])
  const vis = rows ? (status ? rows.filter(r => r.status === status) : rows) : null
  return (
    <section className="pvs-painel">
      <div className="pvs-painel-cab pvs-filtros">
        <div className="pvs-busca larga"><Search size={16} aria-hidden /><input type="search" value={busca} onChange={e => setBusca(e.target.value)} placeholder="Código, paciente ou tutor" aria-label="Buscar receita" /></div>
        <div className="pv-chips" role="group" aria-label="Situação">
          <button aria-pressed={!status} onClick={() => setStatus('')}>Todas</button>
          {Object.entries(STATUS_RECEITA).map(([k, v]) => <button key={k} aria-pressed={status === k} onClick={() => setStatus(k)}>{v.label}</button>)}
        </div>
      </div>
      {erro && <p className="vp-msg erro" role="alert">{erro}</p>}
      {vis === null ? <p className="vp-hint"><Girando size={14} /> Carregando…</p> : !vis.length ? <p className="vp-hint">{busca || status ? 'Nenhuma receita encontrada.' : 'Nenhuma receita emitida ainda.'}</p> : <TabelaReceitas rows={vis} abrir={abrir} repetir={repetir} />}
      {rows && rows.length < total && <button className="vp-link" onClick={() => void carregar(rows.length)}>Mostrar mais</button>}
    </section>
  )
}

function VerReceita({ r: inicial, eu, pedir, voltar, repetir }: { r: Receita; eu: { medico: MedicoPub; config: ConfigPub }; pedir: Pedir; voltar: () => void; repetir: (r: Receita) => void }) {
  const [r, setR] = useState(inicial), [erro, setErro] = useState<string | null>(null), [cancelando, setCancelando] = useState(false), [motivo, setMotivo] = useState('')
  async function imprimir() { imprimirReceita(); void pedir('impressao', { codigo: r.codigo }).catch(() => undefined) }
  async function cancelar() {
    setErro(null)
    try { await pedir('cancelar', { codigo: r.codigo, motivo }); const n = await pedir<{ receita: Receita }>(`receita?codigo=${r.codigo}`); setR(n.receita); setCancelando(false) } catch (e) { setErro((e as Error).message) }
  }
  const st = STATUS_RECEITA[r.status]
  return (
    <div className="pv-ver">
      <div className="pvs-painel pv-ver-barra">
        <div className="pvs-painel-cab">
          <button className="vp-link" onClick={voltar}><X size={16} aria-hidden /> Fechar</button>
          <span className={`pill ${st.tom}`}>{st.label}</span>
        </div>
        {r.status === 'cancelada' && <p className="vp-msg erro">Cancelada{r.motivo_cancelamento ? `: ${r.motivo_cancelamento}` : ''}.</p>}
        <div className="pv-ver-acoes">
          <button className="pvs-btn" onClick={() => void imprimir()}><Printer size={17} aria-hidden /> Imprimir</button>
          <button className="pvs-btn sec" onClick={() => repetir(r)}><Repeat size={16} aria-hidden /> Repetir receita</button>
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

/** Busca de produto dentro da receita: adiciona sem sair da tela. */
function BuscaRapida({ pedir, config, adicionar, naReceita }: { pedir: Pedir; config: ConfigPub; adicionar: (p: Prod) => void; naReceita: Set<number> }) {
  const [q, setQ] = useState(''), [rows, setRows] = useState<Prod[]>([]), [buscando, setBuscando] = useState(false)
  useEffect(() => {
    if (q.trim().length < 2) { setRows([]); return }
    let vivo = true; setBuscando(true)
    const t = setTimeout(() => { pedir<{ rows: Prod[] }>(`catalogo?${new URLSearchParams({ busca: q, limit: '8' })}`).then(r => { if (vivo) setRows(r.rows) }).catch(() => undefined).finally(() => { if (vivo) setBuscando(false) }) }, 300)
    return () => { vivo = false; clearTimeout(t) }
  }, [q, pedir])
  return (
    <div className="pvs-rapida">
      <div className="pvs-busca larga"><Search size={16} aria-hidden /><input value={q} onChange={e => setQ(e.target.value)} placeholder="Adicionar produto: nome, marca ou código de barras" aria-label="Adicionar produto à receita" />{buscando && <Patinhas peq />}</div>
      {rows.length > 0 && (
        <ul className="pvs-rapida-lista">
          {rows.map(p => {
            const ja = naReceita.has(p.idmercadoriavariacao), falta = p.disponibilidade === 'falta'
            return (
              <li key={p.idmercadoriavariacao}>
                <button type="button" disabled={ja || falta} onClick={() => { adicionar(p); setQ('') }}>
                  <span><b>{p.descricao}</b><small>{p.grupo}</small></span>
                  <span className="pv-prod-tags"><Disponibilidade p={p} config={config} />{config.mostrar_preco && p.preco !== null && <span className="pv-preco">{brl(p.preco)}</span>}<span className="pvs-rapida-acao">{ja ? 'Na receita' : falta ? 'Em falta' : '+ Adicionar'}</span></span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
