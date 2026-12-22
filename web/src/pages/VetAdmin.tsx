// Portal do veterinário, lado da loja: balcão (localizar a receita pelo código, separar e dar retirada),
// relatórios (o que mais se receita, o que os veterinários procuraram em falta), cadastro dos veterinários
// (código + PIN) e configuração do que o portal mostra.
import { useState } from 'react'
import { CheckCheck, ClipboardList, KeyRound, Mail, MessageCircle, PackageCheck, PawPrint, Printer, Search, Stethoscope, UserPlus, Users, X } from 'lucide-react'
import { api, useApi } from '../api'
import { brl, int } from '../format'
import { Empty, ErrorState, Loading, Metric, PageHead, Tabs, useParam } from '../ui'
import { dataHora, imprimirReceita, ReceitaDoc, STATUS_RECEITA, telefone, type ConfigPub, type MedicoPub, type Receita } from './ReceitaVet'

type Aba = 'receitas' | 'tutores' | 'medicos' | 'fichas' | 'config'
type ReceitaLinha = Receita & { medico_nome: string; valor: number }
type Relatorio = {
  total: number; por_status: Record<Receita['status'], number>; valor_receitado: number; valor_retirado: number; rows: ReceitaLinha[]
  top_itens: { idmercadoriavariacao: number; descricao: string; receitas: number; unidades: number; valor: number }[]
  faltas: { idmercadoriavariacao: number | null; descricao: string; vezes: number; ultima: string; medicos: string[]; estoque_atual: number | null }[]
  por_medico: { medico_id: number; nome: string; receitas: number; retiradas: number; valor: number }[]
  medicos: { id: number; nome: string }[]
}
type Medico = { modo: 'receita' | 'estoque'; id: number; nome: string; crmv: string; uf: string; telefone: string | null; codigo: string; ativo: boolean; bloqueado: boolean; pin_guardado?: boolean; ultimo_acesso: string | null; receitas: number; ultima_receita: string | null; criado_em: string }
type Config = ConfigPub & { limite_ultimas: number; atualizado_em?: string; atualizado_por?: string | null }
type CfgResp = { config: Config; setores_disponiveis: string[]; controlados: { idmercadoriavariacao: number; tipo: string; descricao: string; definido_por: string | null }[] }

const hoje = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10)
const menosDias = (d: string, n: number) => new Date(new Date(`${d}T12:00:00Z`).getTime() - n * 86400_000).toISOString().slice(0, 10)

export default function VetAdmin() {
  const [aba, setAba] = useParam('aba', 'receitas')
  return (
    <>
      <PageHead section="Vendas" title="Portal do veterinário"
        tabs={<Tabs abas label="Seções" value={aba as Aba} onChange={setAba} options={[{ id: 'receitas', label: 'Receitas e balcão' }, { id: 'tutores', label: 'Tutores' }, { id: 'medicos', label: 'Acessos' }, { id: 'fichas', label: 'Fichas de medicamentos' }, { id: 'config', label: 'Configuração' }]} />}>
        A clínica consulta o estoque e emite a receita só com o que a loja tem. Endereço do portal: <b>{location.origin}/vet</b>
      </PageHead>
      {aba === 'tutores' ? <Tutores /> : aba === 'medicos' ? <Medicos /> : aba === 'fichas' ? <Fichas /> : aba === 'config' ? <Configuracao /> : <Receitas />}
    </>
  )
}

// ---------- Fichas de medicamentos ----------
type FichaMed = { indicacoes: string | null; especies: string[]; dose: string | null; avisos: string | null; atualizado_em: string | null; atualizado_por: string | null }
type FichaLinha = { idmercadoriavariacao: number; descricao: string; grupo: string | null; setor: string | null; codigobarras: string | null; estoque: number; ficha: FichaMed | null }
type FichasResp = { rows: FichaLinha[]; total: number; com_ficha: number; setores: string[]; especies: string[] }

function Fichas() {
  const [busca, setBusca] = useState(''), [q, setQ] = useState(''), [setor, setSetor] = useState(''), [situacao, setSituacao] = useState('')
  const [offset, setOffset] = useState(0), [aberta, setAberta] = useState<number | null>(null)
  const qs = new URLSearchParams({ busca: q, offset: String(offset), ...(setor ? { setor } : {}), ...(situacao ? { situacao } : {}) })
  const { data, error, loading, reload } = useApi<FichasResp>(`dash/vet-fichas?${qs}`)
  return (
    <>
      <section className="panel" data-exportar="nao">
        <div className="panel-head"><h2>Ficha do medicamento</h2></div>
        <p className="muted">Preencha a partir da bula: para que serve, em quais espécies pode ser usado, a dose de referência e os avisos. O veterinário vê a ficha no portal, no estoque e na receita, e pode filtrar o estoque pela espécie do paciente.</p>
        <form className="vf-filtros" onSubmit={e => { e.preventDefault(); setOffset(0); setQ(busca.trim()) }}>
          <input className="input" value={busca} onChange={e => setBusca(e.target.value)} placeholder="Buscar produto por nome ou código de barras" aria-label="Buscar produto" />
          <select className="input" value={setor} onChange={e => { setOffset(0); setSetor(e.target.value) }} aria-label="Setor"><option value="">Todos os setores do portal</option>{data?.setores.map(x => <option key={x}>{x}</option>)}</select>
          <select className="input" value={situacao} onChange={e => { setOffset(0); setSituacao(e.target.value) }} aria-label="Situação da ficha"><option value="">Com e sem ficha</option><option value="sem">Sem ficha</option><option value="com">Com ficha</option></select>
          <button className="btn"><Search size={16} aria-hidden />Buscar</button>
        </form>
      </section>
      <section className="panel">
        <div className="panel-head"><h2>Produtos {data ? <small className="muted">· {int(data.total)} encontrados · {int(data.com_ficha)} com ficha</small> : null}</h2></div>
        {error ? <ErrorState message={error} onRetry={reload} /> : loading && !data ? <Loading /> : !data?.rows.length ? <Empty>Nenhum produto encontrado.</Empty> : (
          <div className="table-wrap cards-sm"><table className="vf-tabela">
            <thead><tr><th>Produto</th><th>Pode ser usado em</th><th>Para que serve</th><th className="right">Estoque</th><th /></tr></thead>
            <tbody>{data.rows.map(r => (
              <FichaRow key={`${r.idmercadoriavariacao}-${r.ficha?.atualizado_em ?? ""}`} r={r} especies={data.especies} aberta={aberta === r.idmercadoriavariacao} abrir={() => setAberta(a => a === r.idmercadoriavariacao ? null : r.idmercadoriavariacao)} salvo={() => { setAberta(null); reload() }} />
            ))}</tbody>
          </table></div>
        )}
        {data && data.total > 50 && (
          <div className="vf-paginas">
            <button className="btn secondary small" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 50))}>Anteriores</button>
            <span className="muted">{int(offset + 1)}–{int(Math.min(offset + 50, data.total))} de {int(data.total)}</span>
            <button className="btn secondary small" disabled={offset + 50 >= data.total} onClick={() => setOffset(offset + 50)}>Próximos</button>
          </div>
        )}
      </section>
    </>
  )
}

function FichaRow({ r, especies, aberta, abrir, salvo }: { r: FichaLinha; especies: string[]; aberta: boolean; abrir: () => void; salvo: () => void }) {
  const f = r.ficha
  const [ind, setInd] = useState(f?.indicacoes ?? ''), [esp, setEsp] = useState<string[]>(f?.especies ?? []), [dose, setDose] = useState(f?.dose ?? ''), [av, setAv] = useState(f?.avisos ?? '')
  const [msg, setMsg] = useState<string | null>(null), [ocupado, setOcupado] = useState(false)
  async function salvar(e: React.FormEvent) {
    e.preventDefault(); setMsg(null); setOcupado(true)
    try { await api('dash/vet/ficha', { method: 'POST', body: JSON.stringify({ id: r.idmercadoriavariacao, indicacoes: ind, especies: esp, dose, avisos: av }) }); salvo() }
    catch (x) { setMsg((x as Error).message) } finally { setOcupado(false) }
  }
  return (
    <>
      <tr className={aberta ? 'vf-aberta' : undefined}>
        <td data-label="Produto"><b>{r.descricao}</b><small className="muted vf-sub">{[r.grupo, r.codigobarras].filter(Boolean).join(' · ')}</small></td>
        <td data-label="Pode ser usado em">{f?.especies.length ? <span className="vf-esp">{f.especies.map(x => <span key={x} className="pill neutral">{x}</span>)}</span> : <span className="muted">–</span>}</td>
        <td data-label="Para que serve"><span className="vf-resumo">{f?.indicacoes ? f.indicacoes : <span className="muted">Sem ficha</span>}</span></td>
        <td data-label="Estoque" className="right">{int(r.estoque)}</td>
        <td className="right"><button className="btn secondary small" onClick={abrir} aria-expanded={aberta}>{aberta ? 'Fechar' : f ? 'Editar' : 'Preencher'}</button></td>
      </tr>
      {aberta && (
        <tr className="vf-editor"><td colSpan={5} data-label="">
          <form onSubmit={salvar} className="vf-form">
            <fieldset className="vf-especies"><legend>Pode ser usado em</legend>
              {especies.map(x => <label key={x} className="vf-chk"><input type="checkbox" checked={esp.includes(x)} onChange={e => setEsp(v => e.target.checked ? [...v, x] : v.filter(y => y !== x))} />{x}</label>)}
            </fieldset>
            <label>Para que serve (indicações)<textarea className="input" rows={3} maxLength={1500} value={ind} onChange={e => setInd(e.target.value)} placeholder="Como está na bula. Ex.: analgésico e antitérmico." /></label>
            <label>Dose de referência<textarea className="input" rows={3} maxLength={1500} value={dose} onChange={e => setDose(e.target.value)} placeholder="Como está na bula, por espécie e peso." /></label>
            <label>Avisos e contraindicações<textarea className="input" rows={2} maxLength={1500} value={av} onChange={e => setAv(e.target.value)} placeholder="Ex.: não usar em gestantes." /></label>
            {msg && <p className="notice error">{msg}</p>}
            <div className="vf-acoes">
              <button className="btn" disabled={ocupado}>{ocupado ? 'Salvando…' : 'Salvar ficha'}</button>
              <button type="button" className="btn secondary" onClick={abrir}>Cancelar</button>
              {f && <span className="muted">Atualizada {f.atualizado_em ? dataHora(f.atualizado_em) : ''}{f.atualizado_por ? ` por ${f.atualizado_por}` : ''}. Para apagar a ficha, esvazie os campos e salve.</span>}
            </div>
          </form>
        </td></tr>
      )}
    </>
  )
}

// ---------- Receitas e balcão ----------
function Receitas() {
  const [codigo, setCodigo] = useState(''), [aberta, setAberta] = useState<string | null>(null)
  const [de, setDe] = useParam('de', menosDias(hoje(), 29)), [ate, setAte] = useParam('ate', hoje())
  const [status, setStatus] = useParam('status', ''), [medico, setMedico] = useParam('medico', ''), [busca, setBusca] = useParam('busca', '')
  const qs = new URLSearchParams({ de, ate, ...(status ? { status } : {}), ...(medico ? { medico } : {}), ...(busca ? { busca } : {}) })
  const { data, error, loading, reload } = useApi<Relatorio>(`dash/vet-receitas?${qs}`)
  if (aberta) return <Balcao codigo={aberta} fechar={() => { setAberta(null); reload() }} />
  const rows = data ? (status ? data.rows.filter(r => r.status === status) : data.rows) : []
  return (
    <>
      <section className="panel pv-balcao" data-exportar="nao">
        <form onSubmit={e => { e.preventDefault(); if (codigo.trim()) setAberta(codigo.trim()) }} className="pv-balcao-form">
          <label htmlFor="pv-cod"><b>Balcão:</b> código da receita</label>
          <input id="pv-cod" className="input" value={codigo} onChange={e => setCodigo(e.target.value.toUpperCase())} placeholder="R-7K3M9P" autoComplete="off" />
          <button className="btn"><Search size={15} aria-hidden />Abrir receita</button>
        </form>
      </section>
      <section className="panel">
        <div className="filtros pv-filtros">
          <label>De <input className="input" type="date" value={de} onChange={e => setDe(e.target.value)} /></label>
          <label>Até <input className="input" type="date" value={ate} onChange={e => setAte(e.target.value)} /></label>
          <label>Situação <select className="input" value={status} onChange={e => setStatus(e.target.value)}><option value="">Todas</option>{Object.entries(STATUS_RECEITA).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></label>
          <label>Veterinário <select className="input" value={medico} onChange={e => setMedico(e.target.value)}><option value="">Todos</option>{data?.medicos.map(m => <option key={m.id} value={m.id}>{m.nome}</option>)}</select></label>
          <label>Busca <input className="input" value={busca} onChange={e => setBusca(e.target.value)} placeholder="Paciente, tutor ou código" /></label>
        </div>
      </section>
      {error ? <ErrorState message={error} onRetry={reload} /> : loading && !data ? <Loading rows={6} /> : data && (
        <>
          <div className="metrics">
            <Metric icon={<ClipboardList size={18} />} label="Receitas no período" value={int(data.total)} detail={`${int(data.por_status.cancelada ?? 0)} canceladas`} />
            <Metric icon={<Stethoscope size={18} />} tone="blue" label="Aguardando a loja" value={int(data.por_status.emitida ?? 0)} detail={`${int(data.por_status.separada ?? 0)} separadas`} />
            <Metric icon={<CheckCheck size={18} />} tone="green" label="Retiradas" value={int(data.por_status.retirada ?? 0)} detail={brl(data.valor_retirado)} />
            <Metric icon={<PackageCheck size={18} />} tone="gold" label="Valor receitado" value={brl(data.valor_receitado)} detail="pelo preço de venda na emissão; sem as canceladas" />
          </div>
          <section className="panel">
            <div className="panel-head"><h2>Receitas</h2></div>
            {!rows.length ? <Empty>Nenhuma receita no período.</Empty> : (
              <div className="table-wrap cards-sm"><table>
                <thead><tr><th>Código</th><th>Emitida</th><th>Veterinário</th><th>Paciente</th><th>Tutor</th><th className="right">Produtos</th><th className="right">Valor</th><th>Situação</th><th /></tr></thead>
                <tbody>{rows.map(r => (
                  <tr key={r.id}>
                    <td data-label="Código"><button className="link" onClick={() => setAberta(r.codigo)}><b>{r.codigo}</b></button></td>
                    <td data-label="Emitida">{dataHora(r.criado_em)}</td>
                    <td data-label="Veterinário">{r.medico_nome}</td>
                    <td data-label="Paciente">{r.paciente_nome}{r.especie ? ` (${r.especie})` : ''}</td>
                    <td data-label="Tutor">{r.tutor_nome}</td>
                    <td data-label="Produtos" className="right">{r.itens.length}</td>
                    <td data-label="Valor" className="right">{brl(r.valor)}</td>
                    <td data-label="Situação"><span className={`pill ${STATUS_RECEITA[r.status].tom}`}>{STATUS_RECEITA[r.status].label}</span></td>
                    <td><button className="btn secondary small" onClick={() => setAberta(r.codigo)}>Abrir</button></td>
                  </tr>
                ))}</tbody>
              </table></div>
            )}
            {data.rows.length >= 300 && <p className="muted">Mostrando as 300 mais recentes; filtre o período para ver as demais.</p>}
          </section>
          <div className="pv-relatorios">
            <section className="panel">
              <div className="panel-head"><h2>Mais receitados</h2></div>
              {!data.top_itens.length ? <Empty>Sem receitas no período.</Empty> : (
                <div className="table-wrap cards-sm"><table>
                  <thead><tr><th>Produto</th><th className="right">Receitas</th><th className="right">Unidades</th><th className="right">Valor</th></tr></thead>
                  <tbody>{data.top_itens.map(i => <tr key={i.idmercadoriavariacao}><td data-label="Produto">{i.descricao}</td><td data-label="Receitas" className="right">{int(i.receitas)}</td><td data-label="Unidades" className="right">{int(i.unidades)}</td><td data-label="Valor" className="right">{brl(i.valor)}</td></tr>)}</tbody>
                </table></div>
              )}
            </section>
            <section className="panel">
              <div className="panel-head"><h2>Procurados em falta</h2></div>
              <p className="muted">Produtos em falta que o veterinário abriu para ver alternativas: sinal de reposição.</p>
              {!data.faltas.length ? <Empty>Nenhuma procura de produto em falta no período.</Empty> : (
                <div className="table-wrap cards-sm"><table>
                  <thead><tr><th>Produto</th><th className="right">Vezes</th><th>Veterinários</th><th className="right">Estoque hoje</th></tr></thead>
                  <tbody>{data.faltas.map(f => <tr key={`${f.idmercadoriavariacao}-${f.descricao}`}><td data-label="Produto">{f.descricao}</td><td data-label="Vezes" className="right">{int(f.vezes)}</td><td data-label="Veterinários">{f.medicos.join(', ')}</td><td data-label="Estoque hoje" className="right">{f.estoque_atual === null ? '—' : int(f.estoque_atual)}</td></tr>)}</tbody>
                </table></div>
              )}
            </section>
            {data.por_medico.length > 0 && (
              <section className="panel">
                <div className="panel-head"><h2>Por veterinário</h2></div>
                <div className="table-wrap cards-sm"><table>
                  <thead><tr><th>Veterinário</th><th className="right">Receitas</th><th className="right">Retiradas</th><th className="right">Conversão</th><th className="right">Valor</th></tr></thead>
                  <tbody>{data.por_medico.map(m => <tr key={m.medico_id}><td data-label="Veterinário">{m.nome}</td><td data-label="Receitas" className="right">{int(m.receitas)}</td><td data-label="Retiradas" className="right">{int(m.retiradas)}</td><td data-label="Conversão" className="right">{m.receitas ? `${Math.round(m.retiradas * 100 / m.receitas)}%` : '—'}</td><td data-label="Valor" className="right">{brl(m.valor)}</td></tr>)}</tbody>
                </table></div>
              </section>
            )}
          </div>
        </>
      )}
    </>
  )
}

function Balcao({ codigo, fechar }: { codigo: string; fechar: () => void }) {
  const { data, error, loading, reload } = useApi<{ receita: Receita; medico: MedicoPub | null; config: ConfigPub }>(`dash/vet-receita?codigo=${encodeURIComponent(codigo)}`)
  const [msg, setMsg] = useState<{ tipo: 'ok' | 'error'; txt: string } | null>(null), [ocupado, setOcupado] = useState(false)
  async function mudar(status: string) {
    let motivo: string | null = null
    if (status === 'cancelada') { motivo = prompt('Motivo do cancelamento:'); if (!motivo) return }
    setOcupado(true); setMsg(null)
    try { await api('dash/vet/receita-status', { method: 'POST', body: JSON.stringify({ codigo: data!.receita.codigo, status, motivo }) }); setMsg({ tipo: 'ok', txt: 'Situação atualizada.' }); reload() }
    catch (e) { setMsg({ tipo: 'error', txt: (e as Error).message }) } finally { setOcupado(false) }
  }
  function imprimir() { imprimirReceita(); void api('dash/vet/impressao', { method: 'POST', body: JSON.stringify({ codigo: data!.receita.codigo }) }).catch(() => undefined) }
  if (error) return <><button className="btn secondary" onClick={fechar}><X size={15} aria-hidden />Voltar</button><ErrorState message={error} onRetry={reload} /></>
  if (loading && !data || !data) return <Loading rows={6} />
  const r = data.receita, st = STATUS_RECEITA[r.status]
  const falta = r.itens.filter(i => i.estoque_agora !== null && i.estoque_agora !== undefined && i.estoque_agora < i.qtd)
  return (
    <>
      <section className="panel" data-exportar="nao">
        <div className="pv-balcao-topo">
          <button className="btn secondary" onClick={fechar}><X size={15} aria-hidden />Voltar</button>
          <h2>{r.codigo}</h2>
          <span className={`pill ${st.tom}`}>{st.label}</span>
          <span className="muted">Dr(a). {data.medico?.nome ?? '—'} · {dataHora(r.criado_em)} · impressa {r.impressoes}×</span>
        </div>
        {msg && <p className={`notice ${msg.tipo}`}>{msg.txt}</p>}
        {r.status === 'cancelada' && <p className="notice error">Cancelada por {r.cancelada_por ?? '—'} em {r.cancelada_em ? dataHora(r.cancelada_em) : '—'}{r.motivo_cancelamento ? `: ${r.motivo_cancelamento}` : ''}.</p>}
        {falta.length > 0 && r.status !== 'retirada' && r.status !== 'cancelada' && <p className="notice error">Estoque de agora não cobre: {falta.map(i => `${i.descricao} (receitado ${i.qtd}, tem ${i.estoque_agora})`).join('; ')}.</p>}
        <div className="table-wrap cards-sm"><table>
          <thead><tr><th>Produto</th><th className="right">Receitado</th><th className="right">Estoque agora</th><th className="right">Preço na emissão</th><th>Indicação de uso</th></tr></thead>
          <tbody>{r.itens.map(i => (
            <tr key={i.idmercadoriavariacao}>
              <td data-label="Produto">{i.descricao}{i.controlado && <> <span className="pill neutral">{i.controlado === 'antimicrobiano' ? 'Antimicrobiano' : 'Controlado'}</span></>}</td>
              <td data-label="Receitado" className="right">{int(i.qtd)}</td>
              <td data-label="Estoque agora" className="right">{i.estoque_agora === null || i.estoque_agora === undefined ? '—' : int(i.estoque_agora)}</td>
              <td data-label="Preço" className="right">{i.preco === null ? '—' : brl(i.preco)}</td>
              <td data-label="Indicação de uso">{i.posologia || '—'}</td>
            </tr>
          ))}</tbody>
        </table></div>
        <p className="muted">Tutor: {r.tutor_nome}{r.tutor_telefone ? ` · ${telefone(r.tutor_telefone)}` : ''}
          {r.separada_em && ` · separada por ${r.separada_por ?? '—'} em ${dataHora(r.separada_em)}`}
          {r.retirada_em && ` · retirada (baixa por ${r.retirada_por ?? '—'}) em ${dataHora(r.retirada_em)}`}</p>
        <div className="pv-balcao-acoes">
          <button className="btn" onClick={imprimir}><Printer size={15} aria-hidden />Imprimir</button>
          {r.status === 'emitida' && <button className="btn secondary" disabled={ocupado} onClick={() => void mudar('separada')}><PackageCheck size={15} aria-hidden />Marcar como separada</button>}
          {(r.status === 'emitida' || r.status === 'separada') && <button className="btn secondary" disabled={ocupado} onClick={() => void mudar('retirada')}><CheckCheck size={15} aria-hidden />Tutor retirou</button>}
          {(r.status === 'separada' || r.status === 'retirada') && <button className="btn secondary small" disabled={ocupado} onClick={() => void mudar('emitida')}>Desfazer (voltar a aguardando)</button>}
          {r.status !== 'cancelada' && <button className="btn secondary small" disabled={ocupado} onClick={() => void mudar('cancelada')}>Cancelar receita</button>}
        </div>
      </section>
      <ReceitaDoc r={r} medico={data.medico} config={data.config} />
    </>
  )
}

// ---------- Tutores ----------
type TutorLinha = {
  id: number; nome: string; telefone: string; email: string | null; aceita_ofertas: boolean; consentimento_em: string | null; consentimento_origem: string | null; consentimento_por: string | null
  observacao: string | null; criado_em: string; ultima_receita_em: string | null; receitas: number; retiradas: number; valor: number
  pacientes: { nome: string; especie: string | null; raca: string | null; idade: string | null; peso: string | null }[]; produtos: { descricao: string; unidades: number }[]
}
const ORIGEM: Record<string, string> = { clinica: 'na clínica', loja: 'na loja' }

function Tutores() {
  const [busca, setBusca] = useParam('busca', ''), [ofertas, setOfertas] = useParam('ofertas', ''), [especie, setEspecie] = useParam('especie', '')
  const qs = new URLSearchParams({ ...(busca ? { busca } : {}), ...(ofertas ? { ofertas } : {}), ...(especie ? { especie } : {}) })
  const { data, error, loading, reload } = useApi<{ total: number; aceitam: number; com_email: number; rows: TutorLinha[] }>(`dash/vet-tutores?${qs}`)
  const [edit, setEdit] = useState<TutorLinha | null>(null), [msg, setMsg] = useState<{ tipo: 'ok' | 'error'; txt: string } | null>(null)
  async function salvar(e: React.FormEvent) {
    e.preventDefault(); if (!edit) return; setMsg(null)
    try { await api('dash/vet/tutor', { method: 'POST', body: JSON.stringify({ id: edit.id, nome: edit.nome, email: edit.email, observacao: edit.observacao, aceita_ofertas: edit.aceita_ofertas }) }); setMsg({ tipo: 'ok', txt: 'Tutor atualizado.' }); setEdit(null); reload() }
    catch (x) { setMsg({ tipo: 'error', txt: (x as Error).message }) }
  }
  const zap = (t: string) => `https://wa.me/55${t.replace(/\D/g, '')}`
  return (
    <>
      <section className="panel">
        <div className="pv-filtros" data-exportar="nao">
          <label>Busca <input className="input" value={busca} onChange={e => setBusca(e.target.value)} placeholder="Nome, telefone ou e-mail" /></label>
          <label>Ofertas <select className="input" value={ofertas} onChange={e => setOfertas(e.target.value)}><option value="">Todos</option><option value="1">Só quem autorizou</option></select></label>
          <label>Espécie <select className="input" value={especie} onChange={e => setEspecie(e.target.value)}><option value="">Todas</option>{['Cão', 'Gato', 'Ave', 'Roedor', 'Réptil', 'Peixe', 'Outro'].map(x => <option key={x}>{x}</option>)}</select></label>
        </div>
        <p className="muted">Cadastro feito pelas receitas do portal. Envie ofertas só para quem autorizou (LGPD): a autorização fica registrada com data, origem e quem anotou. Para a lista de campanha, filtre "Só quem autorizou" e use o botão Excel do topo.</p>
      </section>
      {msg && <p className={`notice ${msg.tipo}`}>{msg.txt}</p>}
      {edit && (
        <form className="panel" data-exportar="nao" onSubmit={salvar}>
          <div className="panel-head"><h2>Editar tutor · {telefone(edit.telefone)}</h2></div>
          <div className="pv-form-med">
            <label>Nome<input className="input" value={edit.nome} onChange={e => setEdit({ ...edit, nome: e.target.value })} required maxLength={120} /></label>
            <label>E-mail<input className="input" type="email" value={edit.email ?? ''} onChange={e => setEdit({ ...edit, email: e.target.value })} maxLength={120} /></label>
            <label>Observação<input className="input" value={edit.observacao ?? ''} onChange={e => setEdit({ ...edit, observacao: e.target.value })} maxLength={500} /></label>
            <label className="pv-check"><input type="checkbox" checked={edit.aceita_ofertas} onChange={e => setEdit({ ...edit, aceita_ofertas: e.target.checked })} /> Autoriza receber ofertas</label>
            <div className="pv-balcao-acoes"><button className="btn">Salvar</button><button type="button" className="btn secondary" onClick={() => setEdit(null)}>Cancelar</button></div>
          </div>
        </form>
      )}
      {error ? <ErrorState message={error} onRetry={reload} /> : loading && !data ? <Loading rows={6} /> : data && (
        <>
          <div className="metrics">
            <Metric icon={<Users size={18} />} label="Tutores cadastrados" value={int(data.total)} />
            <Metric icon={<MessageCircle size={18} />} tone="green" label="Autorizam ofertas" value={int(data.aceitam)} detail={data.total ? `${Math.round(data.aceitam * 100 / data.total)}% do cadastro` : undefined} />
            <Metric icon={<Mail size={18} />} tone="blue" label="Com e-mail (no filtro)" value={int(data.com_email)} />
            <Metric icon={<PawPrint size={18} />} tone="gold" label="Pets (no filtro)" value={int(data.rows.reduce((s, t) => s + t.pacientes.length, 0))} />
          </div>
          <section className="panel">
            <div className="panel-head"><h2>Tutores ({int(data.rows.length)})</h2></div>
            {!data.rows.length ? <Empty>Nenhum tutor encontrado.</Empty> : (
              <div className="table-wrap cards-sm"><table>
                <thead><tr><th>Tutor</th><th>Telefone</th><th>E-mail</th><th>Pets</th><th>Produtos receitados</th><th className="right">Receitas</th><th>Última receita</th><th>Ofertas</th><th /></tr></thead>
                <tbody>{data.rows.map(t => (
                  <tr key={t.id}>
                    <td data-label="Tutor">{t.nome}{t.observacao && <small className="muted"> · {t.observacao}</small>}</td>
                    <td data-label="Telefone">{telefone(t.telefone)}</td>
                    <td data-label="E-mail">{t.email ?? '—'}</td>
                    <td data-label="Pets">{t.pacientes.map(p => [p.nome, p.especie, p.raca].filter(Boolean).join(' · ')).join('; ') || '—'}</td>
                    <td data-label="Produtos">{t.produtos.map(p => `${p.descricao} (${int(p.unidades)})`).join('; ') || '—'}</td>
                    <td data-label="Receitas" className="right">{int(t.receitas)}{t.receitas > 0 && <small className="muted"> · {int(t.retiradas)} retirada{t.retiradas === 1 ? '' : 's'}</small>}</td>
                    <td data-label="Última receita">{t.ultima_receita_em ? dataHora(t.ultima_receita_em) : '—'}</td>
                    <td data-label="Ofertas">{t.aceita_ofertas
                      ? <span className="pill good" title={t.consentimento_em ? `Autorizado ${ORIGEM[t.consentimento_origem ?? ''] ?? ''} em ${dataHora(t.consentimento_em)} por ${t.consentimento_por ?? '—'}` : undefined}>Autoriza</span>
                      : <span className="pill neutral">Não autorizou</span>}</td>
                    <td className="pv-acoes-linha" data-exportar="nao">
                      {t.aceita_ofertas && <a className="btn secondary small" href={zap(t.telefone)} target="_blank" rel="noreferrer">WhatsApp</a>}
                      <button className="btn secondary small" onClick={() => setEdit(t)}>Editar</button>
                    </td>
                  </tr>
                ))}</tbody>
              </table></div>
            )}
          </section>
        </>
      )}
    </>
  )
}

// ---------- Veterinários ----------
function Medicos() {
  const { data, error, loading, reload } = useApi<{ rows: Medico[] }>('dash/vet-medicos')
  const vazio = { id: 0, nome: '', crmv: '', uf: 'PA', telefone: '', modo: 'receita' as 'receita' | 'estoque' }
  const [f, setF] = useState(vazio), [msg, setMsg] = useState<{ tipo: 'ok' | 'error'; txt: string } | null>(null), [acesso, setAcesso] = useState<{ nome: string; codigo: string; pin: string; guardado?: boolean } | null>(null)
  async function enviar(rota: string, corpo: object) {
    setMsg(null)
    try { const r = await api<{ codigo?: string; pin?: string }>(`dash/vet/${rota}`, { method: 'POST', body: JSON.stringify(corpo) }); reload(); return r }
    catch (e) { setMsg({ tipo: 'error', txt: (e as Error).message }); return null }
  }
  async function salvar(e: React.FormEvent) {
    e.preventDefault()
    const r = await enviar('medico', f)
    if (!r) return
    if (r.pin && r.codigo) setAcesso({ nome: f.nome, codigo: r.codigo, pin: r.pin }); else setMsg({ tipo: 'ok', txt: 'Cadastro atualizado.' })
    setF(vazio)
  }
  return (
    <>
      {acesso && (
        <section className="panel pv-acesso" data-exportar="nao">
          <h2><KeyRound size={18} aria-hidden /> Acesso de {acesso.nome}</h2>
          <p>Portal: <b>{location.origin}/vet</b></p>
          <p className="pv-acesso-cod">Código <b>{acesso.codigo}</b> · PIN <b>{acesso.pin}</b></p>
          <p className="muted">{acesso.guardado ? 'Envie ao veterinário. Você pode ver este PIN de novo quando precisar, no botão Ver PIN.' : 'Envie ao veterinário. Ele fica guardado: depois é só clicar em Ver PIN na lista de acessos.'}</p>
          <button className="btn secondary small" onClick={() => setAcesso(null)}>Fechar</button>
        </section>
      )}
      <section className="panel" data-exportar="nao">
        <div className="panel-head"><h2>{f.id ? 'Editar acesso' : 'Cadastrar acesso'}</h2></div>
        <p className="muted"><b>Sistema com receita:</b> consulta o estoque e emite receitas. <b>Apenas visualização de estoque:</b> só consulta o que a loja tem (sem receita), por exemplo para a recepção da clínica.</p>
        <form className="pv-form-med" onSubmit={salvar}>
          <label>Tipo de acesso<select className="input" value={f.modo} onChange={e => setF({ ...f, modo: e.target.value as 'receita' | 'estoque' })}>
            <option value="receita">Sistema com receita</option><option value="estoque">Apenas visualização de estoque</option></select></label>
          <label>Nome<input className="input" value={f.nome} onChange={e => setF({ ...f, nome: e.target.value })} required maxLength={120} /></label>
          <label>CRMV{f.modo === 'estoque' ? ' (opcional)' : ''}<input className="input" value={f.crmv} onChange={e => setF({ ...f, crmv: e.target.value })} required={f.modo === 'receita'} maxLength={20} /></label>
          <label>UF<input className="input" value={f.uf} onChange={e => setF({ ...f, uf: e.target.value.toUpperCase().slice(0, 2) })} required maxLength={2} /></label>
          <label>Telefone<input className="input" value={f.telefone} onChange={e => setF({ ...f, telefone: e.target.value })} maxLength={20} /></label>
          <div className="pv-balcao-acoes">
            <button className="btn"><UserPlus size={15} aria-hidden />{f.id ? 'Salvar' : 'Cadastrar e gerar acesso'}</button>
            {f.id > 0 && <button type="button" className="btn secondary" onClick={() => setF(vazio)}>Cancelar edição</button>}
          </div>
        </form>
        {msg && <p className={`notice ${msg.tipo}`}>{msg.txt}</p>}
      </section>
      <section className="panel">
        <div className="panel-head"><h2>Acessos</h2></div>
        {error ? <ErrorState message={error} onRetry={reload} /> : loading && !data ? <Loading /> : !data?.rows.length ? <Empty>Nenhum acesso cadastrado.</Empty> : (
          <div className="table-wrap cards-sm"><table>
            <thead><tr><th>Nome</th><th>Acesso</th><th>CRMV</th><th>Código</th><th>Situação</th><th>Último acesso</th><th className="right">Receitas</th><th /></tr></thead>
            <tbody>{data.rows.map(m => (
              <tr key={m.id}>
                <td data-label="Nome">{m.nome}{m.telefone ? <small className="muted"> · {telefone(m.telefone)}</small> : null}</td>
                <td data-label="Acesso">
                  <div className="vet-modo" role="group" aria-label={`Visualização de ${m.nome}`}>
                    {(['receita', 'estoque'] as const).map(v => (
                      <button key={v} type="button" aria-pressed={m.modo === v} disabled={m.modo === v}
                        onClick={async () => { if (await enviar('medico-modo', { id: m.id, modo: v })) setMsg({ tipo: 'ok', txt: `${m.nome}: agora ${v === 'estoque' ? 'só vê o estoque' : 'usa o sistema com receita'}. O portal dele muda sozinho em até 1 minuto, sem sair.` }) }}>
                        {v === 'estoque' ? 'Só estoque' : 'Com receita'}
                      </button>
                    ))}
                  </div>
                </td>
                <td data-label="CRMV">{m.crmv ? `${m.uf} ${m.crmv}` : '—'}</td>
                <td data-label="Código"><b>{m.codigo}</b></td>
                <td data-label="Situação">{!m.ativo ? <span className="pill neutral">Desativado</span> : m.bloqueado ? <span className="pill bad">Bloqueado (PIN errado)</span> : <span className="pill good">Ativo</span>}</td>
                <td data-label="Último acesso">{m.ultimo_acesso ? dataHora(m.ultimo_acesso) : 'Nunca'}</td>
                <td data-label="Receitas" className="right">{int(m.receitas)}</td>
                <td data-label="" className="pv-acoes-linha">
                  <button className="btn secondary small" onClick={() => setF({ id: m.id, nome: m.nome, crmv: m.crmv, uf: m.uf, telefone: m.telefone ?? '', modo: m.modo })}>Editar</button>
                  <button className="btn secondary small" title={m.pin_guardado ? 'Mostrar código e PIN' : 'PIN antigo: gere um novo uma vez para poder vê-lo depois'} onClick={async () => { const r = await enviar('medico-ver-pin', { id: m.id }); if (r?.pin && r.codigo) setAcesso({ nome: m.nome, codigo: r.codigo, pin: r.pin, guardado: true }) }}>Ver PIN</button>
                  <button className="btn secondary small" onClick={async () => {
                    const p = prompt(`Novo PIN para ${m.nome} (6 números). O PIN atual deixa de funcionar e ele precisa entrar de novo.`)?.replace(/\D/g, '')
                    if (!p) return
                    if (p.length !== 6) { setMsg({ tipo: 'error', txt: 'O PIN precisa ter exatamente 6 números.' }); return }
                    const r = await enviar('medico-pin', { id: m.id, pin: p }); if (r?.pin && r.codigo) setAcesso({ nome: m.nome, codigo: r.codigo, pin: r.pin })
                  }}>Definir PIN</button>
                  <button className="btn secondary small" onClick={async () => { if (!confirm(`Gerar novo PIN para ${m.nome}? O PIN atual deixa de funcionar.`)) return; const r = await enviar('medico-pin', { id: m.id }); if (r?.pin && r.codigo) setAcesso({ nome: m.nome, codigo: r.codigo, pin: r.pin }) }}>Novo PIN</button>
                  <button className="btn secondary small" onClick={() => void enviar('medico-ativo', { id: m.id, ativo: !m.ativo })}>{m.ativo ? 'Desativar' : 'Reativar'}</button>
                </td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </section>
    </>
  )
}

// ---------- Configuração ----------
function Configuracao() {
  const { data, error, loading, reload } = useApi<CfgResp>('dash/vet-config')
  if (error) return <ErrorState message={error} onRetry={reload} />
  if (loading && !data || !data) return <Loading />
  return <ConfigForm key={data.config.atualizado_em ?? ''} d={data} reload={reload} />
}

function ConfigForm({ d, reload }: { d: CfgResp; reload: () => void }) {
  const [c, setC] = useState(d.config), [msg, setMsg] = useState<{ tipo: 'ok' | 'error'; txt: string } | null>(null)
  const [busca, setBusca] = useState(''), [tipo, setTipo] = useState('antimicrobiano')
  const achados = useApi<{ rows: { idmercadoriavariacao: number; descricao: string }[] }>(busca.trim().length >= 3 ? `dash/produtos?busca=${encodeURIComponent(busca.trim())}&limit=8&offset=0` : null)
  async function post(rota: string, corpo: object, ok: string) {
    setMsg(null)
    try { await api(`dash/vet/${rota}`, { method: 'POST', body: JSON.stringify(corpo) }); setMsg({ tipo: 'ok', txt: ok }); reload() } catch (e) { setMsg({ tipo: 'error', txt: (e as Error).message }) }
  }
  const txt = (k: keyof Config) => ({ value: String(c[k] ?? ''), onChange: (e: React.ChangeEvent<HTMLInputElement>) => setC({ ...c, [k]: e.target.value }) })
  return (
    <>
      {msg && <p className={`notice ${msg.tipo}`}>{msg.txt}</p>}
      <form className="panel pv-config" data-exportar="nao" onSubmit={e => { e.preventDefault(); void post('config', c, 'Configuração salva.') }}>
        <div className="panel-head"><h2>O que o veterinário vê</h2></div>
        <fieldset><legend>Setores no catálogo</legend>
          <div className="pv-setores">{d.setores_disponiveis.map(s => (
            <label key={s} className="pv-check"><input type="checkbox" checked={c.setores.includes(s)} onChange={e => setC({ ...c, setores: e.target.checked ? [...c.setores, s] : c.setores.filter(x => x !== s) })} /> {s}</label>
          ))}</div>
        </fieldset>
        <div className="pv-form-med">
          <label className="pv-check"><input type="checkbox" checked={c.mostrar_preco} onChange={e => setC({ ...c, mostrar_preco: e.target.checked })} /> Mostrar o preço de venda</label>
          <label className="pv-check"><input type="checkbox" checked={c.mostrar_qtd} onChange={e => setC({ ...c, mostrar_qtd: e.target.checked })} /> Mostrar a quantidade em estoque</label>
          <label>"Últimas unidades" até<input className="input" type="number" min={0} max={100} value={c.limite_ultimas} onChange={e => setC({ ...c, limite_ultimas: Number(e.target.value) })} /></label>
          <label>Validade da receita (dias)<input className="input" type="number" min={1} max={365} value={c.validade_dias} onChange={e => setC({ ...c, validade_dias: Number(e.target.value) })} /></label>
        </div>
        <div className="panel-head"><h2>Cabeçalho e rodapé da receita</h2></div>
        <div className="pv-form-med">
          <label>Clínica<input className="input" {...txt('clinica_nome')} maxLength={200} /></label>
          <label>Endereço da clínica<input className="input" {...txt('clinica_endereco')} maxLength={200} /></label>
          <label>Telefone da clínica<input className="input" {...txt('clinica_telefone')} maxLength={200} /></label>
          <label>Loja<input className="input" {...txt('loja_nome')} maxLength={200} /></label>
          <label>Endereço da loja<input className="input" {...txt('loja_endereco')} maxLength={200} /></label>
          <label>Telefone da loja<input className="input" {...txt('loja_telefone')} maxLength={200} /></label>
        </div>
        <div className="pv-balcao-acoes"><button className="btn">Salvar configuração</button>{d.config.atualizado_por && <span className="muted">Última alteração: {d.config.atualizado_por}</span>}</div>
      </form>

      <section className="panel" data-exportar="nao">
        <div className="panel-head"><h2>Controlados e antimicrobianos</h2></div>
        <p className="muted">Produtos marcados aparecem com aviso no portal e na receita: a venda exige o receituário próprio (confirme a lista com o responsável técnico).</p>
        <div className="pv-form-med">
          <label>Produto<input className="input" value={busca} onChange={e => setBusca(e.target.value)} placeholder="Nome ou código de barras" /></label>
          <label>Tipo<select className="input" value={tipo} onChange={e => setTipo(e.target.value)}><option value="antimicrobiano">Antimicrobiano</option><option value="controlado">Controlado (Portaria 344)</option></select></label>
        </div>
        {achados.data && busca.trim().length >= 3 && (
          <ul className="pv-achados">{achados.data.rows.map(p => (
            <li key={p.idmercadoriavariacao}><span>{p.descricao}</span><button className="btn secondary small" onClick={() => { void post('controlado', { idmercadoriavariacao: p.idmercadoriavariacao, tipo }, 'Produto marcado.'); setBusca('') }}>Marcar</button></li>
          ))}</ul>
        )}
        {!d.controlados.length ? <Empty>Nenhum produto marcado.</Empty> : (
          <div className="table-wrap cards-sm"><table>
            <thead><tr><th>Produto</th><th>Tipo</th><th>Marcado por</th><th /></tr></thead>
            <tbody>{d.controlados.map(x => (
              <tr key={x.idmercadoriavariacao}><td data-label="Produto">{x.descricao}</td><td data-label="Tipo">{x.tipo === 'antimicrobiano' ? 'Antimicrobiano' : 'Controlado'}</td><td data-label="Marcado por">{x.definido_por ?? '—'}</td>
                <td><button className="btn secondary small" onClick={() => void post('controlado', { idmercadoriavariacao: x.idmercadoriavariacao, tipo: null }, 'Marcação removida.')}>Remover</button></td></tr>
            ))}</tbody>
          </table></div>
        )}
      </section>
    </>
  )
}
