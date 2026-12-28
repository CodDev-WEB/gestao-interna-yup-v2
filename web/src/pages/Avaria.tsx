// Controle de avaria (Estoque → Controle de avaria).
// Registro dos produtos avariados/vencidos que voltam ao fornecedor, o formulário de devolução (PDF), a coleta e o desfecho.
// Só grava nas tabelas do módulo (av_*); o ERP não é alterado.
import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ArrowLeft, Ban, CheckCircle2, ClipboardList, FileDown, Pencil, Inbox, PackageX, Plus, RotateCcw, Settings, Trash2, Truck, Wallet } from 'lucide-react'
import { api, useApi } from '../api'
import { brl, data, dec, int } from '../format'
import { bipe, useLeitorUsb } from '../leitorUsb'
import { baixarFormularioDevolucao, type EmpresaForm, type FornecedorForm, type Responsaveis } from '../formularioDevolucao'
import { Empty, ErrorState, Loading, Metric, PageHead, Tabs, useParam } from '../ui'

type Status = 'aberta' | 'aguardando_coleta' | 'enviada' | 'resolvida' | 'cancelada'
type Config = EmpresaForm & Responsaveis & { motivos: string[]; origem_xml?: boolean }
type DestXml = { cnpj: string; empresa: string; endereco: string; email: string; telefone: string }
type Resumo = { itens: number; unidades: number; valor: number; sem_custo: number; primeira: string | null }
type Dev = Resumo & {
  id: number; idfornecedor: number | null; fornecedor: string; status: Status; estoquista: string; motorista: string; coletado_em: string | null; nf_devolucao: string; forma_credito?: 'bonificacao' | 'boleto' | null
  resolucao: string | null; valor_resolvido: number | null; resolvido_em: string | null; observacao: string; criado_por: string | null; criado_em: string; atualizado_em: string
}
type Item = {
  id: number; devolucao_id: number; data: string; idmercadoriavariacao: number | null; descricao: string; codigobarras: string | null; codigo_fornecedor: string; iddocumento_entrada: number | null; nota: string
  recebimento_id: number | null; data_entrada: string | null; quantidade: number; motivo: string; custo_unitario: number | null; lote: string; validade: string | null; observacao: string; origem: string
  registrado_por: string | null; registrado_em: string; valor: number | null
}
type Grupo = { nome: string; itens: number; unidades: number; valor: number }
type Soma = { devolucoes: number; unidades: number; valor: number }
type Lista = { rows: Dev[]; painel: { total: Soma; pendentes: Soma; resolvidas: Soma & { recuperado: number; perda: number }; aguardando_coleta: Soma; enviadas_sem_desfecho: Soma; mais_antiga_pendente_dias: number | null; por_fornecedor: Grupo[]; por_motivo: Grupo[]; por_produto: Grupo[] } }
type Detalhe = { devolucao: Dev; itens: Item[]; historico: { id: number; acao: string; detalhe: string; por: string | null; em: string }[]; config: Config; fornecedor_dados?: FornecedorForm | null }
type Prod = { idmercadoriavariacao: number; descricao: string; codigobarras: string | null; estoque_atual: number | string | null }
type Entrada = { iddocumento: number; numero: string | null; datahora: string; idfornecedor: number | null; fornecedor: string | null; qtd: number | null; custo: number | null; lote: string; validade: string | null; codigo_fornecedor: string; recebimento_id: number | null }
type Pendente = { ref: string; auditoria_id: number; conferencia: string; idmercadoriavariacao: number | null; descricao: string; quantidade: number; nota: string; fornecedor: string | null; contado_por: string | null; contado_em: string; observacao: string }

const SIT: Record<Status, { rotulo: string; classe: string }> = {
  aberta: { rotulo: 'Aberta', classe: 'neutral' },
  aguardando_coleta: { rotulo: 'Aguardando coleta', classe: 'warn' },
  enviada: { rotulo: 'Enviada ao fornecedor', classe: 'info' },
  resolvida: { rotulo: 'Resolvida', classe: 'good' },
  cancelada: { rotulo: 'Cancelada', classe: 'bad' },
}
const RESOLUCAO: Record<string, string> = { credito: 'Crédito', troca: 'Troca', abatimento: 'Abatimento em boleto', reembolso: 'Reembolso', parcial: 'Parcial', recusada: 'Recusada pelo fornecedor' }
const hoje = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10)
const dataHora = (s: string | null) => (s ? new Date(s).toLocaleString('pt-BR', { timeZone: 'America/Belem', dateStyle: 'short', timeStyle: 'short' }) : '—')
const lerNum = (s: string) => Number(s.replace(/\./g, '').replace(',', '.'))
const qtdDe = (n: number, um: string, varios: string) => `${int(n)} ${n === 1 ? um : varios}`
const erroTxt = (e: unknown) => (e instanceof Error ? e.message : String(e))

export default function Avaria() {
  const [id, setId] = useParam('id')
  return id ? <DetalheDev id={Number(id)} voltar={() => setId('')} /> : <Principal abrir={x => setId(String(x))} />
}

// ───────────────────────────── Página principal ─────────────────────────────

function Principal({ abrir }: { abrir: (id: number) => void }) {
  const [aba, setAba] = useParam('aba', 'devolucoes')
  const [status, setStatus] = useParam('status', 'pendentes')
  const { data: d, error, loading, reload } = useApi<Lista>(`dash/av-lista?status=${status}`)
  const op = useApi<{ config: Config; xml?: DestXml | null; fornecedores: { id: number; nome: string }[] }>('dash/av-opcoes')
  const rec = useApi<{ pendentes: Pendente[] }>('dash/av-recebimento')
  const [cfg, setCfg] = useState(false)
  const [msg, setMsg] = useState<{ tipo: 'ok' | 'erro'; txt: string } | null>(null)
  const recarregar = () => { reload(); rec.reload() }

  return (
    <>
      <PageHead section="Estoque" title="Controle de avaria" actions={<button type="button" className="btn secondary small" onClick={() => setCfg(v => !v)} aria-expanded={cfg}><Settings size={15} aria-hidden />Dados do formulário</button>}
        tabs={<Tabs abas label="Seções" value={aba as 'devolucoes' | 'registrar' | 'painel'} onChange={setAba} options={[{ id: 'registrar', label: 'Registrar avaria' }, { id: 'devolucoes', label: 'Devoluções' }, { id: 'painel', label: 'Painel' }]} />}>
        Produtos avariados, vencidos ou com defeito que voltam ao fornecedor. Cada avaria entra na devolução aberta do fornecedor; dela sai o formulário de devolução (PDF), a coleta pelo motorista e o desfecho (crédito, troca, abatimento). O ERP não é alterado.
      </PageHead>
      {cfg && op.data && <ConfigForm config={op.data.config} xml={op.data.xml ?? null} fechar={() => { setCfg(false); op.reload() }} />}
      {msg && <div className={`notice ${msg.tipo === 'ok' ? 'ok' : 'error'}`} role="status">{msg.txt}</div>}
      {rec.data && rec.data.pendentes.length > 0 && <DoRecebimento pendentes={rec.data.pendentes} motivos={op.data?.config.motivos ?? ['Avaria']} pronto={(t, ok) => { setMsg({ tipo: ok ? 'ok' : 'erro', txt: t }); recarregar() }} />}
      {error ? <ErrorState message={error} onRetry={reload} /> : !d ? <Loading rows={6} /> : <>
        <Indicadores p={d.painel} />
        {aba === 'registrar' && op.data && <Registrar config={op.data.config} fornecedores={op.data.fornecedores} pronto={(t, dev) => { setMsg({ tipo: 'ok', txt: t }); reload(); if (dev) setStatus('pendentes') }} />}
        {aba === 'devolucoes' && <section className="panel av-sec">
          <div className="panel-head"><div><h2>Devoluções</h2><p>Uma devolução por fornecedor reúne os produtos até a coleta. Clique para abrir, imprimir o formulário e registrar coleta e desfecho.</p></div>
            <button type="button" className="btn small" onClick={() => setAba('registrar')}><Plus size={15} aria-hidden />Registrar avaria</button></div>
          <Tabs label="Situação" value={status as 'pendentes'} onChange={setStatus} options={[{ id: 'pendentes', label: 'Em andamento' }, { id: 'aberta', label: 'Abertas' }, { id: 'aguardando_coleta', label: 'Aguardando coleta' }, { id: 'enviada', label: 'Enviadas' }, { id: 'resolvida', label: 'Resolvidas' }, { id: 'cancelada', label: 'Canceladas' }, { id: 'todas', label: 'Todas' }] as { id: 'pendentes'; label: string }[]} />
          {loading && !d.rows.length ? <Loading /> : !d.rows.length ? <Empty>Nenhuma devolução nesta situação. Use "Registrar avaria" para começar.</Empty> : (
            <div className="table-wrap cards-sm"><table>
              <caption className="sr-only">Devoluções</caption>
              <thead><tr><th>Nº</th><th>Fornecedor</th><th>Situação</th><th className="r">Produtos</th><th className="r">Unidades</th><th className="r">Valor (custo)</th><th>Criada</th><th>Coleta</th><th>Desfecho</th></tr></thead>
              <tbody>{d.rows.map(r => (
                <tr key={r.id} className="av-linha" onClick={() => abrir(r.id)}>
                  <td data-label="Nº"><button type="button" className="link" onClick={e => { e.stopPropagation(); abrir(r.id) }}>#{r.id}</button></td>
                  <td data-label="Fornecedor" className="wrap"><b>{r.fornecedor}</b>{r.nf_devolucao && <small>NF de devolução {r.nf_devolucao}</small>}</td>
                  <td data-label="Situação"><span className={`pill ${SIT[r.status].classe}`}>{SIT[r.status].rotulo}</span></td>
                  <td data-label="Produtos" className="r">{int(r.itens)}</td>
                  <td data-label="Unidades" className="r">{dec(r.unidades)}</td>
                  <td data-label="Valor (custo)" className="r money">{brl(r.valor)}{r.sem_custo > 0 && <small>{r.sem_custo} sem custo</small>}</td>
                  <td data-label="Criada">{dataHora(r.criado_em)}<small>{r.criado_por ?? ''}</small></td>
                  <td data-label="Coleta">{r.coletado_em ? <>{dataHora(r.coletado_em)}<small>{r.motorista}</small></> : '—'}</td>
                  <td data-label="Desfecho">{r.resolucao ? <>{RESOLUCAO[r.resolucao]}<small className="av-nw">{r.resolucao !== 'recusada' ? `${brl(r.valor_resolvido)}${r.valor ? ` (${Math.round((r.valor_resolvido ?? 0) / r.valor * 100)}%)` : ''}` : ''}</small></> : '—'}</td>
                </tr>))}</tbody>
            </table></div>)}
        </section>}
        {aba === 'painel' && <Painel p={d.painel} />}
      </>}
    </>
  )
}

function Indicadores({ p }: { p: Lista['painel'] }) {
  return (
    <div className="metrics av-metrics">
      <Metric icon={<PackageX size={18} />} tone="red" label="Em andamento" value={brl(p.pendentes.valor)} detail={`${qtdDe(p.pendentes.devolucoes, 'devolução', 'devoluções')} · ${dec(p.pendentes.unidades)} unidades${p.mais_antiga_pendente_dias !== null ? ` · mais antiga há ${p.mais_antiga_pendente_dias} dia(s)` : ''}`} />
      <Metric icon={<Inbox size={18} />} tone="gold" label="Esperando coleta" value={brl(p.aguardando_coleta.valor)} detail={`${qtdDe(p.aguardando_coleta.devolucoes, 'devolução', 'devoluções')} ainda na loja`} />
      <Metric icon={<Truck size={18} />} tone="blue" label="Enviadas sem desfecho" value={brl(p.enviadas_sem_desfecho.valor)} detail={`${qtdDe(p.enviadas_sem_desfecho.devolucoes, 'devolução', 'devoluções')} com o fornecedor, sem crédito ou troca registrado`} />
      <Metric icon={<Wallet size={18} />} tone="green" label="Recuperado" value={brl(p.resolvidas.recuperado)} detail={`de ${brl(p.resolvidas.valor)} resolvidos · perda ${brl(p.resolvidas.perda)}`} />
    </div>
  )
}

function Painel({ p }: { p: Lista['painel'] }) {
  const tabela = (titulo: string, desc: string, gs: Grupo[], col: string) => {
    const max = Math.max(...gs.map(g => g.valor), 0.01)
    return <section className="panel av-sec"><h2>{titulo}</h2><p>{desc}</p>
      {!gs.length ? <Empty>Sem avarias no período.</Empty> : <div className="table-wrap"><table>
        <caption className="sr-only">{titulo}</caption>
        <thead><tr><th>{col}</th><th className="r">Registros</th><th className="r">Unidades</th><th className="r">Valor (custo)</th><th aria-hidden></th></tr></thead>
        <tbody>{gs.map(g => <tr key={g.nome}><td className="wrap">{g.nome}</td><td className="r">{int(g.itens)}</td><td className="r">{dec(g.unidades)}</td><td className="r money">{brl(g.valor)}</td><td className="av-barra-cel"><span className="av-barra" style={{ width: `${Math.max(2, g.valor / max * 100)}%` }} /></td></tr>)}</tbody>
      </table></div>}
    </section>
  }
  return <div className="av-painel">
    {tabela('Por fornecedor', 'Valor de custo das avarias (sem as canceladas) de cada fornecedor.', p.por_fornecedor, 'Fornecedor')}
    {tabela('Por motivo', 'O que mais causa devolução.', p.por_motivo, 'Motivo')}
    {tabela('Produtos que mais voltam', 'Os 15 produtos com maior valor devolvido: veja embalagem, transporte e armazenagem.', p.por_produto, 'Produto')}
  </div>
}

// ───────────────────────────── Registrar avaria ─────────────────────────────

function RegistrarProduto({ config, fornecedores, pronto, devolucao }: { config: Config; fornecedores: { id: number; nome: string }[]; pronto: (msg: string, dev?: number) => void; devolucao?: { id: number; fornecedor: string; idfornecedor: number | null } }) {
  const [busca, setBusca] = useState(''), [termo, setTermo] = useState('')
  const [prod, setProd] = useState<Prod | null>(null)
  const [entrada, setEntrada] = useState<number | ''>('')
  const [forn, setForn] = useState<{ id: number | null; nome: string }>(devolucao ? { id: devolucao.idfornecedor, nome: devolucao.fornecedor } : { id: null, nome: '' })
  const [qtd, setQtd] = useState('1'), [motivo, setMotivo] = useState(config.motivos[0] ?? 'Avaria'), [dia, setDia] = useState(hoje())
  const [custo, setCusto] = useState(''), [lote, setLote] = useState(''), [validade, setValidade] = useState(''), [nota, setNota] = useState(''), [obs, setObs] = useState(''), [codForn, setCodForn] = useState('')
  const [salvando, setSalvando] = useState(false), [erro, setErro] = useState('')
  const qtdRef = useRef<HTMLInputElement>(null)
  const r = useApi<{ rows: Prod[] }>(termo.trim().length >= 2 ? `dash/produtos?busca=${encodeURIComponent(termo.trim())}&limit=8&offset=0` : null)
  const ent = useApi<{ entradas: Entrada[] }>(prod ? `dash/av-entradas?id=${prod.idmercadoriavariacao}` : null)

  // Leitor USB: bipou, procura o produto; com um resultado só, já escolhe.
  useLeitorUsb(c => { setBusca(c); setTermo(c); setProd(null) })
  useEffect(() => { if (r.data && r.data.rows.length === 1 && /^\d{4,14}$/.test(termo.trim()) && !prod) { escolher(r.data.rows[0]); bipe(true) } }, [r.data]) // eslint-disable-line react-hooks/exhaustive-deps
  // Ao carregar as entradas, sugere a última nota (com o fornecedor dela e o custo).
  useEffect(() => {
    const es = ent.data?.entradas
    if (!es?.length) return
    const e = (devolucao?.idfornecedor ? es.find(x => x.idfornecedor === devolucao.idfornecedor) : undefined) ?? es[0]
    usarEntrada(e)
  }, [ent.data]) // eslint-disable-line react-hooks/exhaustive-deps

  function escolher(p: Prod) { setProd(p); setEntrada(''); setNota(''); setCusto(''); setLote(''); setValidade(''); setTimeout(() => qtdRef.current?.select(), 50) }
  function usarEntrada(e: Entrada | undefined) {
    if (!e) { setEntrada(''); return }
    setEntrada(e.iddocumento); setNota(e.numero ?? ''); setCodForn(e.codigo_fornecedor ?? ''); setCusto(e.custo !== null ? String(e.custo).replace('.', ',') : ''); setLote(e.lote); setValidade(e.validade ?? '')
    if (!devolucao && e.fornecedor) setForn({ id: e.idfornecedor, nome: e.fornecedor })
  }
  function limpar() { setCodForn(''); setProd(null); setBusca(''); setTermo(''); setQtd('1'); setObs(''); setEntrada(''); setNota(''); setCusto(''); setLote(''); setValidade(''); if (!devolucao) setForn({ id: null, nome: '' }) }

  async function salvar(e: React.FormEvent) {
    e.preventDefault(); setErro('')
    if (!prod) { setErro('Escolha o produto (procure ou bipe).'); return }
    if (!forn.nome.trim()) { setErro('Informe o fornecedor.'); return }
    const q = lerNum(qtd); if (!(q > 0)) { setErro('Quantidade precisa ser maior que zero.'); return }
    const e1 = ent.data?.entradas.find(x => x.iddocumento === entrada)
    setSalvando(true)
    try {
      const res = await api<{ devolucao_id: number; recebimento_id?: number; total?: number; somado_a?: number | null }>('dash/av/item', { method: 'POST', body: JSON.stringify({
        devolucao_id: devolucao?.id, fornecedor: forn.nome.trim(), idfornecedor: forn.id, data: dia, idmercadoriavariacao: prod.idmercadoriavariacao, descricao: prod.descricao,
        codigobarras: prod.codigobarras, codigo_fornecedor: codForn, iddocumento_entrada: e1?.iddocumento ?? null, nota, data_entrada: e1?.datahora ?? null, quantidade: q, motivo,
        custo_unitario: custo.trim() ? lerNum(custo) : null, lote, validade: validade || null, observacao: obs,
      }) })
      pronto(`${prod.descricao}: ${dec(q)} un. (${motivo}) registrado na devolução #${res.devolucao_id}${res.somado_a ? `, somado às ${dec(res.somado_a)} un. já registradas (total ${dec(res.total)})` : ''}.${res.recebimento_id ? ` A avaria também foi lançada na conferência de recebimento #${res.recebimento_id}.` : ''}`, res.devolucao_id)
      bipe(true); limpar()
    } catch (x) { setErro(erroTxt(x)); bipe(false) } finally { setSalvando(false) }
  }

  const entradas = ent.data?.entradas ?? []
  return (
    <section className="panel av-sec">
      <h2>{devolucao ? 'Incluir produto nesta devolução' : 'Registrar avaria'}</h2>
      <p>Procure pelo nome, código interno ou código de barras, ou bipe o produto com o leitor USB. A nota e o custo vêm da última entrada do produto no ERP; troque se a avaria for de outra nota.{!devolucao && ' O produto entra na devolução aberta do fornecedor (o sistema cria uma, se não houver).'}</p>
      <form className="av-form" onSubmit={salvar}>
        <div className="av-campo av-largo">
          <label htmlFor="av-busca">Produto</label>
          {prod ? <div className="av-escolhido"><div><b>{prod.descricao}</b><small>Cód. {prod.idmercadoriavariacao}{prod.codigobarras ? ` · EAN ${prod.codigobarras}` : ''}{prod.estoque_atual !== null ? ` · estoque ${dec(Number(prod.estoque_atual))}` : ''}</small></div><button type="button" className="btn secondary small" onClick={limpar}>Trocar</button></div>
            : <>
              <div className="av-busca"><input id="av-busca" className="input" value={busca} onChange={e => setBusca(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); setTermo(busca) } }} placeholder="Nome, código interno ou código de barras" autoComplete="off" />
                <button type="button" className="btn secondary small" onClick={() => setTermo(busca)}>Procurar</button></div>
              {r.loading && <small className="muted">Procurando…</small>}
              {r.data && termo && (r.data.rows.length ? <ul className="av-resultados">{r.data.rows.map(p => <li key={p.idmercadoriavariacao}><button type="button" onClick={() => escolher(p)}><b>{p.descricao}</b><small>Cód. {p.idmercadoriavariacao}{p.codigobarras ? ` · ${p.codigobarras}` : ''}</small></button></li>)}</ul> : <small className="muted">Nenhum produto encontrado.</small>)}
            </>}
        </div>
        {prod && <>
          <div className="av-campo av-largo">
            <label htmlFor="av-nota">Nota de entrada</label>
            <select id="av-nota" className="select" value={entrada} onChange={e => usarEntrada(entradas.find(x => x.iddocumento === Number(e.target.value)))}>
              <option value="">{ent.loading ? 'Carregando entradas…' : entradas.length ? 'Sem nota (digitar abaixo)' : 'Nenhuma entrada no ERP'}</option>
              {entradas.map(x => <option key={x.iddocumento} value={x.iddocumento}>NF {x.numero ?? '—'}{x.recebimento_id ? ' (na conferência de recebimento)' : ''} · {data(x.datahora)} · {x.fornecedor ?? 'fornecedor —'} · {dec(x.qtd)} un.{x.custo !== null ? ` · ${brl(x.custo)}/un.` : ''}</option>)}
            </select>
          </div>
          {(() => { const e1 = entradas.find(x => x.iddocumento === entrada); return e1?.recebimento_id ? <div className="notice info av-largo av-aviso"><span>Esta nota está na <a href={`/recebimento?id=${e1.recebimento_id}`}>conferência de recebimento #{e1.recebimento_id}</a>: a avaria entra lá também, no campo Avariado.</span></div> : null })()}
          <div className="av-campo"><label htmlFor="av-cod">Cód. interno (na NF)</label><input id="av-cod" className="input" value={codForn} onChange={e => setCodForn(e.target.value)} maxLength={60} placeholder="código do fornecedor" /></div>
          {!entrada && <div className="av-campo"><label htmlFor="av-nf">Nº da NF</label><input id="av-nf" className="input" value={nota} onChange={e => setNota(e.target.value)} maxLength={60} /></div>}
          <div className="av-campo av-largo">
            <label htmlFor="av-forn">Fornecedor</label>
            {devolucao ? <input id="av-forn" className="input" value={forn.nome} disabled />
              : <><input id="av-forn" className="input" list="av-fornecedores" value={forn.nome} onChange={e => { const f = fornecedores.find(x => x.nome === e.target.value); setForn({ id: f?.id ?? null, nome: e.target.value }) }} maxLength={200} />
                <datalist id="av-fornecedores">{fornecedores.map(f => <option key={f.id} value={f.nome} />)}</datalist></>}
          </div>
          <div className="av-campo"><label htmlFor="av-qtd">Quantidade</label><input id="av-qtd" ref={qtdRef} className="input" inputMode="decimal" value={qtd} onChange={e => setQtd(e.target.value.replace(/[^\d,.]/g, ''))} /></div>
          <div className="av-campo"><label htmlFor="av-motivo">Motivo</label><select id="av-motivo" className="select" value={motivo} onChange={e => setMotivo(e.target.value)}>{config.motivos.map(m => <option key={m}>{m}</option>)}</select></div>
          <div className="av-campo"><label htmlFor="av-data">Data</label><input id="av-data" type="date" className="input" value={dia} max={hoje()} onChange={e => setDia(e.target.value)} /></div>
          <div className="av-campo"><label htmlFor="av-custo">Custo un. (R$)</label><input id="av-custo" className="input" inputMode="decimal" value={custo} onChange={e => setCusto(e.target.value.replace(/[^\d,.]/g, ''))} placeholder="—" /></div>
          <div className="av-campo"><label htmlFor="av-lote">Lote</label><input id="av-lote" className="input" value={lote} onChange={e => setLote(e.target.value)} maxLength={60} /></div>
          <div className="av-campo"><label htmlFor="av-val">Validade</label><input id="av-val" type="date" className="input" value={validade} onChange={e => setValidade(e.target.value)} /></div>
          <div className="av-campo av-largo"><label htmlFor="av-obs">Observação</label><input id="av-obs" className="input" value={obs} onChange={e => setObs(e.target.value)} maxLength={500} placeholder="Ex.: saco rasgado no transporte" /></div>
        </>}
        {erro && <div className="notice error av-largo" role="alert">{erro}</div>}
        {prod && <div className="av-acoes av-largo">
          <span className="muted">{custo && lerNum(qtd) > 0 ? `Valor: ${brl(lerNum(custo) * lerNum(qtd))}` : 'Sem custo, o valor fica de fora dos totais.'}</span>
          <button type="submit" className="btn" disabled={salvando}><Plus size={16} aria-hidden />{salvando ? 'Registrando…' : 'Registrar avaria'}</button>
        </div>}
      </form>
    </section>
  )
}

type ItemNota = { chave: string; idmercadoriavariacao: number | null; descricao: string; codigo_fornecedor: string; codigobarras: string | null; qtd_nota: number | null; avariado: number | null; motivo: string | null; custo: number | null; nota?: string; devolucao: { id: number; status: Status; editavel: boolean } | null }
type NotasOp = { recebimento: { auditoria_id: number; numero: string | null; fornecedor: string | null; emissao: string | null; fechada: boolean }[]; erp: { iddocumento: number; numero: string | null; fornecedor: string | null; datahora: string }[] }
type NotaItens = { tipo: 'recebimento' | 'erp'; titulo?: string; fechada?: boolean; numero?: string | null; fornecedor?: string | null; notas?: { numero: string; fornecedor: string | null; emissao: string | null; lancada: boolean }[]; itens: ItemNota[] }

function Registrar(p: { config: Config; fornecedores: { id: number; nome: string }[]; pronto: (msg: string, dev?: number) => void; devolucao?: { id: number; fornecedor: string; idfornecedor: number | null } }) {
  const [modo, setModo] = useParam('modo', p.devolucao ? 'produto' : 'nota')
  return <>
    {!p.devolucao && <div className="av-modo"><Tabs label="Como registrar" value={modo as 'nota' | 'produto'} onChange={setModo} options={[{ id: 'nota', label: 'Pela nota fiscal' }, { id: 'produto', label: 'Por produto (bipar ou procurar)' }]} /></div>}
    {modo === 'nota' && !p.devolucao ? <RegistrarNota config={p.config} pronto={p.pronto} /> : <RegistrarProduto {...p} />}
  </>
}

/** Avaria pela nota fiscal: escolhe a nota, digita a quantidade avariada de cada produto. A mesma avaria da conferência de recebimento. */
function RegistrarNota({ config, pronto }: { config: Config; pronto: (msg: string, dev?: number) => void }) {
  const ops = useApi<NotasOp>('dash/av-notas')
  const [sel, setSel] = useState('')
  const [filtro, setFiltro] = useState('')
  const url = sel.startsWith('r') ? `dash/av-nota-itens?auditoria=${sel.slice(1)}` : sel.startsWith('e') ? `dash/av-nota-itens?doc=${sel.slice(1)}` : null
  const n = useApi<NotaItens>(url)
  const [qtds, setQtds] = useState<Record<string, string>>({}), [motivos, setMotivos] = useState<Record<string, string>>({})
  const [motivo, setMotivo] = useState(config.motivos[0] ?? 'Avaria'), [salvando, setSalvando] = useState(false), [erro, setErro] = useState('')
  useEffect(() => { setQtds({}); setMotivos({}); setErro('') }, [sel])
  const itens = n.data?.itens ?? []
  const valorDe = (i: ItemNota) => qtds[i.chave] ?? (i.avariado !== null ? String(i.avariado).replace('.', ',') : '')
  const mudados = itens.filter(i => (qtds[i.chave] !== undefined && (lerNum(qtds[i.chave] || '0') || 0) !== (i.avariado ?? 0)) || (motivos[i.chave] !== undefined && motivos[i.chave] !== i.motivo && (i.avariado || lerNum(qtds[i.chave] || '0'))))
  const visiveis = itens.filter(i => !filtro.trim() || `${i.descricao} ${i.codigo_fornecedor} ${i.codigobarras ?? ''} ${i.idmercadoriavariacao ?? ''}`.toLowerCase().includes(filtro.trim().toLowerCase()))
  // Leitor USB: bipou um produto da nota, vai para a quantidade dele.
  useLeitorUsb(c => {
    const semZ = c.replace(/^0+/, '')
    const i = itens.find(x => [x.codigobarras, x.codigo_fornecedor, String(x.idmercadoriavariacao ?? '')].some(k => k && k.replace(/^0+/, '') === semZ))
    if (!i) { bipe(false); return }
    bipe(true); setFiltro(''); setTimeout(() => { const el = document.getElementById(`avn-${i.chave}`) as HTMLInputElement | null; el?.focus(); el?.select() }, 30)
  }, !!itens.length)

  async function salvar() {
    setErro(''); setSalvando(true)
    try {
      const corpo = { ...(sel.startsWith('r') ? { auditoria_id: Number(sel.slice(1)) } : { iddocumento: Number(sel.slice(1)) }), motivo,
        itens: mudados.map(i => ({ chave: i.chave, quantidade: (qtds[i.chave] ?? String(i.avariado ?? '')).replace(',', '.'), motivo: motivos[i.chave] ?? i.motivo ?? motivo })) }
      const r = await api<{ incluidas: number; alteradas: number; retiradas: number; devolucoes: number[] }>('dash/av/nota', { method: 'POST', body: JSON.stringify(corpo) })
      const partes = [r.incluidas && `${r.incluidas} incluída(s)`, r.alteradas && `${r.alteradas} alterada(s)`, r.retiradas && `${r.retiradas} retirada(s)`].filter(Boolean)
      pronto(`Avarias da nota salvas: ${partes.join(', ') || 'nada mudou'}${r.devolucoes.length ? ` (devolução ${r.devolucoes.map(x => `#${x}`).join(', ')})` : ''}.${sel.startsWith('r') ? ` Lançadas também na conferência de recebimento #${sel.slice(1)}.` : ''}`, r.devolucoes[0])
      n.reload(); setQtds({}); setMotivos({})
    } catch (x) { setErro(erroTxt(x)) } finally { setSalvando(false) }
  }

  const o = ops.data
  return (
    <section className="panel av-sec">
      <h2>Registrar avaria pela nota fiscal</h2>
      <p>Escolha a nota que chegou com avaria e digite quantas unidades de cada produto vieram avariadas. Se a nota está numa conferência de recebimento, é a mesma avaria de lá: o campo Avariado da conferência é preenchido junto (e o que já foi anotado lá aparece aqui).</p>
      <div className="av-form">
        <div className="av-campo av-largo">
          <label htmlFor="avn-nota">Nota fiscal</label>
          <select id="avn-nota" className="select" value={sel} onChange={e => setSel(e.target.value)}>
            <option value="">{ops.loading ? 'Carregando notas…' : 'Escolha a nota'}</option>
            {o && o.recebimento.length > 0 && <optgroup label="Na conferência de recebimento (XML)">{o.recebimento.map(x => <option key={`r${x.auditoria_id}-${x.numero}`} value={`r${x.auditoria_id}`}>NF {x.numero ?? '—'} · {x.fornecedor ?? '—'}{x.emissao ? ` · ${data(x.emissao)}` : ''}{x.fechada ? ' · conferência fechada' : ''}</option>)}</optgroup>}
            {o && o.erp.length > 0 && <optgroup label="Entradas no ERP (últimos 60 dias)">{o.erp.map(x => <option key={`e${x.iddocumento}`} value={`e${x.iddocumento}`}>NF {x.numero ?? '—'} · {x.fornecedor ?? '—'} · {data(x.datahora)}</option>)}</optgroup>}
          </select>
        </div>
        <div className="av-campo"><label htmlFor="avn-motivo">Motivo (padrão)</label><select id="avn-motivo" className="select" value={motivo} onChange={e => setMotivo(e.target.value)}>{config.motivos.map(m => <option key={m}>{m}</option>)}</select></div>
        {itens.length > 6 && <div className="av-campo"><label htmlFor="avn-filtro">Procurar na nota</label><input id="avn-filtro" className="input" value={filtro} onChange={e => setFiltro(e.target.value)} placeholder="nome ou código" /></div>}
      </div>
      {n.error && <ErrorState message={n.error} onRetry={n.reload} />}
      {url && n.loading && !n.data && <Loading rows={4} />}
      {n.data && <>
        {n.data.fechada && <div className="notice av-aviso"><AlertTriangle size={18} aria-hidden /><div>A conferência de recebimento desta nota está fechada. Reabra-a na Conferência de recebimento para mudar as avarias.</div></div>}
        <p className="muted av-nota-info">{n.data.tipo === 'recebimento' ? `${n.data.titulo} · ${n.data.notas?.map(x => `NF ${x.numero}${x.lancada ? '' : ' (não lançada no ERP)'}`).join(', ')}` : `NF ${n.data.numero ?? '—'} · ${n.data.fornecedor ?? '—'}`} · {itens.length} produto(s). Bipe um produto para ir direto à quantidade dele.</p>
        <div className="table-wrap cards-sm"><table>
          <caption className="sr-only">Produtos da nota</caption>
          <thead><tr><th>Cód. interno</th><th>Produto</th><th className="r">Na nota</th><th className="r">Avariado</th><th>Motivo</th><th>Devolução</th></tr></thead>
          <tbody>{visiveis.map(i => {
            const trav = !!n.data!.fechada || (!!i.devolucao && !i.devolucao.editavel)
            const mud = mudados.includes(i)
            return <tr key={i.chave} className={mud ? 'av-mudou' : ''}>
              <td data-label="Cód. interno" className="av-nw">{i.codigo_fornecedor || '—'}<small>loja {i.idmercadoriavariacao ?? 'sem cadastro'}</small></td>
              <td data-label="Produto" className="wrap"><b>{i.descricao}</b>{i.codigobarras && <small>EAN {i.codigobarras}</small>}</td>
              <td data-label="Na nota" className="r">{dec(i.qtd_nota)}</td>
              <td data-label="Avariado" className="r"><input id={`avn-${i.chave}`} className="rec-in" inputMode="decimal" value={valorDe(i)} disabled={trav} placeholder="0" aria-label={`Avariado de ${i.descricao}`}
                onChange={e => setQtds(q => ({ ...q, [i.chave]: e.target.value.replace(/[^\d,.]/g, '') }))}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); const k = visiveis.indexOf(i); (document.getElementById(`avn-${visiveis[k + 1]?.chave}`) as HTMLInputElement | null)?.focus() } }} /></td>
              <td data-label="Motivo"><select className="select av-sel-mini" value={motivos[i.chave] ?? i.motivo ?? motivo} disabled={trav} onChange={e => setMotivos(m => ({ ...m, [i.chave]: e.target.value }))}>{config.motivos.map(m => <option key={m}>{m}</option>)}</select></td>
              <td data-label="Devolução">{i.devolucao ? <a href={`/avaria?id=${i.devolucao.id}`}>#{i.devolucao.id}<small>{SIT[i.devolucao.status].rotulo}</small></a> : '—'}</td>
            </tr>
          })}</tbody>
        </table></div>
        {erro && <div className="notice error" role="alert">{erro}</div>}
        <div className="av-acoes"><span className="muted">{mudados.length ? `${mudados.length} produto(s) alterado(s)` : 'Digite a quantidade avariada nos produtos que chegaram com problema.'}</span>
          <button type="button" className="btn" onClick={salvar} disabled={!mudados.length || salvando}><CheckCircle2 size={16} aria-hidden />{salvando ? 'Salvando…' : 'Salvar avarias da nota'}</button></div>
      </>}
    </section>
  )
}

// ───────────────────────────── Avarias da conferência de recebimento ─────────────────────────────

function DoRecebimento({ pendentes, motivos, pronto }: { pendentes: Pendente[]; motivos: string[]; pronto: (msg: string, ok: boolean) => void }) {
  const [aberto, setAberto] = useState(false)
  const [sel, setSel] = useState<Set<string>>(() => new Set(pendentes.map(p => p.ref)))
  const [motivo, setMotivo] = useState(motivos[0] ?? 'Avaria'), [enviando, setEnviando] = useState(false)
  async function importar() {
    setEnviando(true)
    try { const r = await api<{ importados: number }>('dash/av/importar', { method: 'POST', body: JSON.stringify({ refs: [...sel], motivo }) }); pronto(`${r.importados} avaria(s) da conferência de recebimento incluída(s) nas devoluções dos fornecedores.`, true); setAberto(false) }
    catch (e) { pronto(erroTxt(e), false) } finally { setEnviando(false) }
  }
  return (
    <div className="notice info av-rec">
      <AlertTriangle size={18} aria-hidden />
      <div className="av-rec-corpo">
        <b>{pendentes.length} avaria(s) anotada(s) na Conferência de recebimento antes da ligação automática ainda não estão aqui</b> ({dec(pendentes.reduce((a, p) => a + p.quantidade, 0))} unidades).
        {' '}<button type="button" className="link" onClick={() => setAberto(v => !v)} aria-expanded={aberto}>{aberto ? 'Fechar' : 'Ver e incluir'}</button>
        {aberto && <>
          <ul className="av-rec-lista">{pendentes.map(p => (
            <li key={p.ref}><label><input type="checkbox" checked={sel.has(p.ref)} onChange={e => setSel(s => { const n = new Set(s); if (e.target.checked) n.add(p.ref); else n.delete(p.ref); return n })} />
              <span><b>{p.descricao}</b>: {dec(p.quantidade)} un. · {p.fornecedor ?? 'fornecedor —'} · NF {p.nota || '—'}<small>{p.conferencia} · {p.contado_por ?? ''} {dataHora(p.contado_em)}{p.observacao ? ` · "${p.observacao}"` : ''}</small></span></label></li>))}</ul>
          <div className="av-acoes">
            <label className="av-inline">Motivo <select className="select" value={motivo} onChange={e => setMotivo(e.target.value)}>{motivos.map(m => <option key={m}>{m}</option>)}</select></label>
            <button type="button" className="btn small" onClick={importar} disabled={!sel.size || enviando}>{enviando ? 'Incluindo…' : `Incluir ${sel.size} nas devoluções`}</button>
          </div>
        </>}
      </div>
    </div>
  )
}

// ───────────────────────────── Dados da empresa e motivos ─────────────────────────────

function ConfigForm({ config, xml, fechar }: { config: Config; xml: DestXml | null; fechar: () => void }) {
  // O que estiver vazio já vem do XML da última nota recebida (a loja é a destinatária).
  const [c, setC] = useState<Config>(() => { const o = { ...config }; if (xml) for (const k of ['empresa', 'cnpj', 'endereco', 'email', 'telefone'] as const) if (!o[k]?.trim() && xml[k]) o[k] = xml[k]; return o })
  const puxar = () => xml && setC(v => ({ ...v, empresa: xml.empresa || v.empresa, cnpj: xml.cnpj || v.cnpj, endereco: xml.endereco || v.endereco, email: xml.email || v.email, telefone: xml.telefone || v.telefone }))
  const [motivos, setMotivos] = useState(config.motivos.join('\n'))
  const [erro, setErro] = useState(''), [salvando, setSalvando] = useState(false)
  const campo = (k: keyof EmpresaForm, rot: string, ph = '') => <div className="av-campo"><label htmlFor={`avc-${k}`}>{rot}</label><input id={`avc-${k}`} className="input" value={c[k]} placeholder={ph} onChange={e => setC({ ...c, [k]: e.target.value })} /></div>
  async function salvar(e: React.FormEvent) {
    e.preventDefault(); setSalvando(true); setErro('')
    try { await api('dash/av/config', { method: 'POST', body: JSON.stringify({ ...c, motivos: motivos.split('\n').map(m => m.trim()).filter(Boolean) }) }); fechar() }
    catch (x) { setErro(erroTxt(x)) } finally { setSalvando(false) }
  }
  return (
    <section className="panel av-sec">
      <h2>Dados do formulário</h2>
      <p>Saem no cabeçalho do formulário de devolução. Razão social, CNPJ, endereço, e-mail e telefone vêm do XML da nota que está sendo devolvida (a loja é a destinatária dela); o que você salvar aqui completa o que faltar no XML. O nome fantasia não vem na nota: digite aqui.</p>
      {xml && <div className="notice info"><span>XML da última nota recebida: <b>{xml.empresa}</b> · CNPJ {xml.cnpj}{xml.endereco ? ` · ${xml.endereco}` : ''}. <button type="button" className="link" onClick={puxar}>Usar estes dados</button></span></div>}
      <form className="av-form" onSubmit={salvar}>
        {campo('empresa', 'Empresa (razão social)')}{campo('fantasia', 'Nome fantasia')}{campo('cnpj', 'CNPJ', '00.000.000/0000-00')}
        <div className="av-campo av-largo"><label htmlFor="avc-endereco">Endereço</label><input id="avc-endereco" className="input" value={c.endereco} onChange={e => setC({ ...c, endereco: e.target.value })} /></div>
        {campo('email', 'E-mail')}{campo('telefone', 'Telefone')}
        <h3 className="av-largo av-sub-tit">Termo de compensação da avaria: responsáveis</h3>
        {([['resp_bonificacao_setor', 'Bonificação: setor', 'Compras'], ['resp_bonificacao_nome', 'Bonificação: responsável', 'Nome'], ['resp_boleto_setor', 'Boleto: setor', 'Financeiro'], ['resp_boleto_nome', 'Boleto: responsável', 'Nome']] as const).map(([k, rot, ph]) =>
          <div className="av-campo" key={k}><label htmlFor={`avc-${k}`}>{rot}</label><input id={`avc-${k}`} className="input" value={c[k] ?? ''} placeholder={ph} maxLength={120} onChange={e => setC({ ...c, [k]: e.target.value })} /></div>)}
        <div className="av-campo av-largo"><label htmlFor="avc-motivos">Motivos de devolução (um por linha)</label><textarea id="avc-motivos" className="input av-textarea" rows={5} value={motivos} onChange={e => setMotivos(e.target.value)} /></div>
        {erro && <div className="notice error av-largo" role="alert">{erro}</div>}
        <div className="av-acoes av-largo"><button type="button" className="btn secondary" onClick={fechar}>Cancelar</button><button type="submit" className="btn" disabled={salvando}>{salvando ? 'Salvando…' : 'Salvar'}</button></div>
      </form>
    </section>
  )
}

// ───────────────────────────── Uma devolução ─────────────────────────────

function DetalheDev({ id, voltar }: { id: number; voltar: () => void }) {
  const { data: d, error, reload } = useApi<Detalhe>(`dash/av-devolucao?id=${id}`)
  const op = useApi<{ config: Config; fornecedores: { id: number; nome: string }[] }>('dash/av-opcoes')
  const [msg, setMsg] = useState<{ tipo: 'ok' | 'erro'; txt: string } | null>(null)
  const [painel, setPainel] = useState<'' | 'incluir' | 'coleta' | 'desfecho'>('')
  const [comValores, setComValores] = useState(true)
  const [gerando, setGerando] = useState(false)

  async function acao(nome: string, corpo: Record<string, unknown>, ok: string) {
    try { await api(`dash/av/${nome}`, { method: 'POST', body: JSON.stringify(corpo) }); setMsg({ tipo: 'ok', txt: ok }); setPainel(''); reload(); return true }
    catch (e) { setMsg({ tipo: 'erro', txt: erroTxt(e) }); return false }
  }
  const head = <PageHead section="Estoque" title="Controle de avaria" semExportar />
  if (error) return <>{head}<ErrorState message={error} onRetry={reload} /><button type="button" className="btn secondary" onClick={voltar}><ArrowLeft size={15} aria-hidden />Voltar</button></>
  if (!d) return <>{head}<Loading rows={8} /></>
  const v = d.devolucao, editavel = v.status === 'aberta' || v.status === 'aguardando_coleta'

  async function pdf() {
    setGerando(true)
    try { await baixarFormularioDevolucao({ empresa: d!.config, fornecedor: d!.fornecedor_dados, devolucao: v, itens: d!.itens, comValores }) }
    catch (e) { setMsg({ tipo: 'erro', txt: `Não foi possível gerar o PDF: ${erroTxt(e)}` }) } finally { setGerando(false) }
  }
  async function excluir() {
    let confirmacao = ''
    if (v.status === 'enviada' || v.status === 'resolvida') {
      const t = prompt(`Excluir a devolução #${v.id} (${v.fornecedor})? Ela já foi enviada ao fornecedor. Os produtos e o histórico serão apagados de vez.\n\nDigite EXCLUIR para confirmar:`)
      if (t === null) return
      confirmacao = t
    } else if (!confirm(`Excluir a devolução #${v.id} (${v.fornecedor}) com ${v.itens} produto(s)?`)) return
    if (await acao('excluir', { id: v.id, confirmacao }, 'Devolução excluída.')) voltar()
  }
  async function editarItem(i: Item) {
    const q = prompt(`Quantidade de ${i.descricao}:`, String(i.quantidade).replace('.', ','))
    if (q === null) return
    await acao('item-editar', { id: i.id, quantidade: q }, 'Quantidade corrigida.')
  }

  return (
    <>
      <PageHead section="Estoque" title="Controle de avaria" actions={<>
        <button type="button" className="btn secondary small" onClick={voltar}><ArrowLeft size={15} aria-hidden />Devoluções</button>
        <button type="button" className="btn small" onClick={pdf} disabled={gerando || !d.itens.length}><FileDown size={15} aria-hidden />{gerando ? 'Gerando…' : 'Formulário de devolução (PDF)'}</button>
        <label className="av-inline av-check"><input type="checkbox" checked={comValores} onChange={e => setComValores(e.target.checked)} />com custo e valor total</label>
      </>}>
        Devolução de mercadoria ao fornecedor: produtos, formulário para o motorista levar, coleta e desfecho.
      </PageHead>

      <div className="rec-cab av-cab" data-exportar-titulo={`Devolução #${v.id} ${v.fornecedor}`}>
        <h2>#{v.id} · {v.fornecedor} <span className={`pill ${SIT[v.status].classe}`}>{SIT[v.status].rotulo}</span></h2>
        <p className="muted">Criada em {dataHora(v.criado_em)}{v.criado_por ? ` por ${v.criado_por}` : ''}{v.coletado_em ? ` · coletada em ${dataHora(v.coletado_em)} por ${v.motorista}` : ''}{v.nf_devolucao ? ` · NF de devolução ${v.nf_devolucao}` : ''}</p>
      </div>
      {msg && <div className={`notice ${msg.tipo === 'ok' ? 'ok' : 'error'}`} role="status">{msg.txt}</div>}
      {!d.config.empresa && !d.config.cnpj && <div className="notice"><AlertTriangle size={18} aria-hidden /><div>Não há XML de nota recebida para puxar os dados da empresa (razão social, CNPJ, endereço), e eles não foram preenchidos: o formulário sai sem eles. Envie o XML na Conferência de recebimento ou preencha em "Dados do formulário".</div></div>}

      <div className="metrics av-metrics">
        <Metric icon={<ClipboardList size={18} />} label="Produtos" value={int(v.itens)} detail={`${dec(v.unidades)} unidades`} />
        <Metric icon={<PackageX size={18} />} tone="red" label="Valor (custo)" value={brl(v.valor)} detail={v.sem_custo ? `${qtdDe(v.sem_custo, 'produto', 'produtos')} sem custo` : 'custo da nota de entrada'} />
        <Metric icon={<Truck size={18} />} tone="blue" label="Coleta" value={v.coletado_em ? data(v.coletado_em) : '—'} detail={v.coletado_em ? `motorista ${v.motorista} · estoquista ${v.estoquista}` : 'ainda na loja'} />
        <Metric icon={<Wallet size={18} />} tone="green" label="Desfecho" value={v.resolucao ? (v.resolucao === 'recusada' ? 'Recusada' : brl(v.valor_resolvido)) : '—'} detail={v.resolucao ? `${RESOLUCAO[v.resolucao]}${v.resolucao !== 'recusada' ? ` · ${v.valor ? Math.round((v.valor_resolvido ?? 0) / v.valor * 100) : 0}% do valor` : ''}` : 'sem desfecho'} />
      </div>

      <section className="panel av-sec">
        <div className="panel-head"><div><h2>Andamento</h2><p>Aberta → pronta para coleta → enviada (motorista levou) → resolvida (crédito, troca, abatimento) ou recusada.</p></div></div>
        <div className="av-botoes">
          {editavel && <button type="button" className="btn secondary small" onClick={() => setPainel(p => p === 'incluir' ? '' : 'incluir')}><Plus size={15} aria-hidden />Incluir produto</button>}
          {v.status === 'aberta' && <button type="button" className="btn secondary small" onClick={() => acao('status', { id: v.id, status: 'aguardando_coleta' }, 'Devolução pronta para coleta. Imprima o formulário para o motorista.')} disabled={!d.itens.length}><Inbox size={15} aria-hidden />Pronta para coleta</button>}
          {editavel && <button type="button" className="btn small" onClick={() => setPainel(p => p === 'coleta' ? '' : 'coleta')} disabled={!d.itens.length}><Truck size={15} aria-hidden />Registrar coleta</button>}
          {v.status === 'enviada' && <button type="button" className="btn small" onClick={() => setPainel(p => p === 'desfecho' ? '' : 'desfecho')}><CheckCircle2 size={15} aria-hidden />Registrar desfecho</button>}
          {(v.status === 'enviada' || v.status === 'resolvida' || v.status === 'cancelada' || v.status === 'aguardando_coleta') && <button type="button" className="btn secondary small" onClick={() => { const m = prompt('Motivo para reabrir (fica no histórico):'); if (m !== null) acao('status', { id: v.id, status: 'aberta', motivo: m }, 'Devolução reaberta.') }}><RotateCcw size={15} aria-hidden />Reabrir</button>}
          {v.status !== 'cancelada' && v.status !== 'resolvida' && <button type="button" className="btn secondary small" onClick={() => { const m = prompt('Motivo do cancelamento (fica no histórico):'); if (m) acao('status', { id: v.id, status: 'cancelada', motivo: m }, 'Devolução cancelada.') }}><Ban size={15} aria-hidden />Cancelar</button>}
          <button type="button" className="btn secondary small av-excluir" onClick={excluir} aria-label="Excluir devolução"><Trash2 size={15} aria-hidden />Excluir</button>
        </div>
        {painel === 'coleta' && <Coleta v={v} enviar={c => acao('status', { id: v.id, status: 'enviada', ...c }, 'Coleta registrada: devolução enviada ao fornecedor.')} />}
        {painel === 'desfecho' && <Desfecho v={v} enviar={c => acao('status', { id: v.id, status: 'resolvida', ...c }, 'Desfecho registrado.')} />}
      </section>

      {painel === 'incluir' && op.data && <Registrar config={op.data.config} fornecedores={op.data.fornecedores} devolucao={{ id: v.id, fornecedor: v.fornecedor, idfornecedor: v.idfornecedor }} pronto={t => { setMsg({ tipo: 'ok', txt: t }); reload() }} />}

      <section className="panel av-sec">
        <h2>Produtos devolvidos</h2>
        <p>As mesmas colunas do formulário de devolução. Valor = quantidade × custo da nota de entrada.</p>
        <div className="av-est" role="radiogroup" aria-label="Termo de compensação da avaria">
          <span className="av-est-rot">Compensação da avaria</span>
          {([['bonificacao', 'Bonificação', d.config.resp_bonificacao_setor || 'Compras', d.config.resp_bonificacao_nome], ['boleto', 'Boleto', d.config.resp_boleto_setor || 'Financeiro', d.config.resp_boleto_nome]] as const).map(([k, rot, setor, nome]) =>
            <label key={k} className="av-inline av-check"><input type="radio" name="av-forma" checked={v.forma_credito === k} onChange={() => acao('dados', { id: v.id, forma_credito: k }, `${rot} marcado no termo de compensação da avaria.`)} />{rot} <small className="muted">({setor}{nome ? ` · ${nome}` : ''})</small></label>)}
          {v.forma_credito && <button type="button" className="link" onClick={() => acao('dados', { id: v.id, forma_credito: '' }, 'Forma desmarcada: o termo sai com as duas caixas em branco.')}>desmarcar</button>}
          {!v.forma_credito && <small className="muted">Sem escolha, o termo sai com as duas caixas em branco para marcar à mão.</small>}
        </div>
        <EstoquistaCampo v={v} salvar={nome => acao('dados', { id: v.id, estoquista: nome }, nome ? `Estoquista: ${nome}. Vale para todos os produtos desta devolução e sai no formulário.` : 'Estoquista apagado: o formulário sai com o campo em branco.')} />
        {!d.itens.length ? <Empty>Nenhum produto. Use "Incluir produto".</Empty> : (
          <div className="table-wrap cards-sm"><table>
            <caption className="sr-only">Produtos devolvidos</caption>
            <thead><tr><th>Data</th><th>NF</th><th>Cód. interno</th><th>Produto</th><th className="r">Qtd.</th><th>Motivo</th><th className="r">Custo un.</th><th className="r">Valor</th>{editavel && <th><span className="sr-only">Ações</span></th>}</tr></thead>
            <tbody>{d.itens.map(i => (
              <tr key={i.id}>
                <td data-label="Data" className="av-nw">{data(i.data)}<small title={`registrado em ${dataHora(i.registrado_em)}`}>{(i.registrado_por ?? '—').split('@')[0]}</small></td>
                <td data-label="NF" className="av-nw">{i.nota || '—'}{i.data_entrada && <small>{data(i.data_entrada)}</small>}</td>
                <td data-label="Cód. interno">{i.codigo_fornecedor || '—'}<small>loja {i.idmercadoriavariacao ?? '—'}</small></td>
                <td data-label="Produto" className="wrap"><b>{i.descricao}</b>{i.recebimento_id && <a className="av-rec-tag" href={`/recebimento?id=${i.recebimento_id}`}>conferência de recebimento #{i.recebimento_id}</a>}<small>{[i.codigobarras && `EAN ${i.codigobarras}`, i.lote && `lote ${i.lote}`, i.validade && `val. ${data(i.validade)}`, i.observacao && `"${i.observacao}"`].filter(Boolean).join(' · ')}</small></td>
                <td data-label="Qtd." className="r"><b>{dec(i.quantidade)}</b></td>
                <td data-label="Motivo">{i.motivo}</td>
                <td data-label="Custo un." className="r money">{i.custo_unitario === null ? '—' : brl(i.custo_unitario)}</td>
                <td data-label="Valor" className="r money">{i.valor === null ? '—' : brl(i.valor)}</td>
                {editavel && <td data-label="" className="av-nw" data-exportar="nao">
                  <button type="button" className="icon-btn" aria-label={`Corrigir a quantidade de ${i.descricao}`} title="Corrigir quantidade" onClick={() => editarItem(i)}><Pencil size={15} aria-hidden /></button>
                  <button type="button" className="icon-btn" aria-label={`Retirar ${i.descricao}`} onClick={() => confirm(`Retirar ${i.descricao} desta devolução?`) && acao('item-excluir', { id: i.id }, 'Produto retirado.')}><Trash2 size={15} aria-hidden /></button>
                </td>}
              </tr>))}</tbody>
            <tfoot><tr><td colSpan={4}>{qtdDe(d.itens.length, 'produto', 'produtos')}</td><td className="r">{dec(v.unidades)}</td><td></td><td></td><td className="r money">{brl(v.valor)}</td>{editavel && <td></td>}</tr></tfoot>
          </table></div>)}
      </section>

      <DadosDev v={v} salvar={c => acao('dados', { id: v.id, ...c }, 'Dados salvos.')} />

      <section className="panel av-sec">
        <h2>Histórico</h2>
        {!d.historico.length ? <Empty>Sem registros.</Empty> : <ul className="av-hist">{d.historico.map(h => <li key={h.id}><b>{h.acao}</b>{h.detalhe && <> · {h.detalhe}</>}<small>{h.por ?? '—'} · {dataHora(h.em)}</small></li>)}</ul>}
      </section>
    </>
  )
}

/** Estoquista (quem conferiu): digitado uma vez, vale para todas as linhas do formulário. */
function EstoquistaCampo({ v, salvar }: { v: Dev; salvar: (nome: string) => Promise<boolean> }) {
  const [nome, setNome] = useState(v.estoquista)
  useEffect(() => setNome(v.estoquista), [v.estoquista])
  const [salvando, setSalvando] = useState(false)
  const mudou = nome.trim() !== v.estoquista
  return (
    <form className="av-est" onSubmit={async e => { e.preventDefault(); setSalvando(true); await salvar(nome.trim()); setSalvando(false) }}>
      <label htmlFor="av-est-nome">Estoquista (quem conferiu)</label>
      <input id="av-est-nome" className="input" value={nome} onChange={e => setNome(e.target.value)} maxLength={120} placeholder="Nome de quem conferiu a mercadoria" />
      <button type="submit" className="btn small" disabled={!mudou || salvando}>{salvando ? 'Salvando…' : 'Aplicar a todos'}</button>
      {!v.estoquista && <small className="muted">Sem nome, a coluna Estoquista sai em branco no formulário, para preencher à mão.</small>}
    </form>
  )
}

function Coleta({ v, enviar }: { v: Dev; enviar: (c: Record<string, unknown>) => void }) {
  const [motorista, setMotorista] = useState(v.motorista), [estoquista, setEstoquista] = useState(v.estoquista), [nf, setNf] = useState(v.nf_devolucao)
  const [quando, setQuando] = useState(() => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 16))
  return (
    <form className="av-form av-sub" onSubmit={e => { e.preventDefault(); enviar({ motorista, estoquista, nf_devolucao: nf, coletado_em: quando + ':00-03:00' }) }}>
      <div className="av-campo"><label htmlFor="col-mot">Motorista</label><input id="col-mot" className="input" value={motorista} onChange={e => setMotorista(e.target.value)} required maxLength={120} /></div>
      <div className="av-campo"><label htmlFor="col-est">Estoquista (entregou)</label><input id="col-est" className="input" value={estoquista} onChange={e => setEstoquista(e.target.value)} required maxLength={120} /></div>
      <div className="av-campo"><label htmlFor="col-nf">NF de devolução (se emitida)</label><input id="col-nf" className="input" value={nf} onChange={e => setNf(e.target.value)} maxLength={60} /></div>
      <div className="av-campo"><label htmlFor="col-qd">Data e hora da coleta</label><input id="col-qd" type="datetime-local" className="input" value={quando} onChange={e => setQuando(e.target.value)} required /></div>
      <div className="av-acoes av-largo"><button type="submit" className="btn"><Truck size={16} aria-hidden />Confirmar coleta</button></div>
    </form>
  )
}

function Desfecho({ v, enviar }: { v: Dev; enviar: (c: Record<string, unknown>) => void }) {
  const [res, setRes] = useState('credito'), [valor, setValor] = useState(String(v.valor).replace('.', ',')), [obs, setObs] = useState('')
  return (
    <form className="av-form av-sub" onSubmit={e => { e.preventDefault(); enviar({ resolucao: res, valor_resolvido: res === 'recusada' ? 0 : lerNum(valor), motivo: obs }) }}>
      <div className="av-campo"><label htmlFor="des-res">Como o fornecedor resolveu</label><select id="des-res" className="select" value={res} onChange={e => setRes(e.target.value)}>{Object.entries(RESOLUCAO).map(([k, r]) => <option key={k} value={k}>{r}</option>)}</select></div>
      {res !== 'recusada' && <div className="av-campo"><label htmlFor="des-val">Valor recebido (R$)</label><input id="des-val" className="input" inputMode="decimal" value={valor} onChange={e => setValor(e.target.value.replace(/[^\d,.]/g, ''))} required /><small className="muted">Devolvido a custo: {brl(v.valor)}</small></div>}
      <div className="av-campo av-largo"><label htmlFor="des-obs">Observação</label><input id="des-obs" className="input" value={obs} onChange={e => setObs(e.target.value)} maxLength={300} placeholder="Ex.: crédito no próximo pedido, nº do documento" /></div>
      <div className="av-acoes av-largo"><button type="submit" className="btn"><CheckCircle2 size={16} aria-hidden />Registrar desfecho</button></div>
    </form>
  )
}

function DadosDev({ v, salvar }: { v: Dev; salvar: (c: Record<string, unknown>) => void }) {
  const ini = useMemo(() => ({ estoquista: v.estoquista, motorista: v.motorista, nf_devolucao: v.nf_devolucao, observacao: v.observacao }), [v])
  const [c, setC] = useState(ini)
  useEffect(() => setC(ini), [ini])
  const mudou = (Object.keys(ini) as (keyof typeof ini)[]).some(k => ini[k] !== c[k])
  return (
    <section className="panel av-sec">
      <h2>Dados da devolução</h2>
      <p>Saem no formulário. O motorista pode ser preenchido antes da coleta, para já sair impresso.</p>
      <form className="av-form" onSubmit={e => { e.preventDefault(); salvar(c) }}>
        <div className="av-campo"><label htmlFor="dd-est">Estoquista</label><input id="dd-est" className="input" value={c.estoquista} onChange={e => setC({ ...c, estoquista: e.target.value })} maxLength={120} /></div>
        <div className="av-campo"><label htmlFor="dd-mot">Motorista</label><input id="dd-mot" className="input" value={c.motorista} onChange={e => setC({ ...c, motorista: e.target.value })} maxLength={120} /></div>
        <div className="av-campo"><label htmlFor="dd-nf">NF de devolução</label><input id="dd-nf" className="input" value={c.nf_devolucao} onChange={e => setC({ ...c, nf_devolucao: e.target.value })} maxLength={60} /></div>
        <div className="av-campo av-largo"><label htmlFor="dd-obs">Observação</label><input id="dd-obs" className="input" value={c.observacao} onChange={e => setC({ ...c, observacao: e.target.value })} maxLength={1000} /></div>
        <div className="av-acoes av-largo"><button type="submit" className="btn secondary" disabled={!mudou}>Salvar dados</button></div>
      </form>
    </section>
  )
}
