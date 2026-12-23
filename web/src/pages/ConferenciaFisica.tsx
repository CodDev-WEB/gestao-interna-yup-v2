// Conferência física de estoque: lista e criação de conferências (a partir das entradas: nota, fornecedor, período,
// categoria ou produtos), tela de contagem (quantidade física manual ou por leitor de código), painel com os
// indicadores e gráficos da conferência, histórico de alterações e o relatório gerencial por período.
// A quantidade esperada é o saldo do ERP no instante em que cada produto foi contado (só leitura do ERP); ela aparece
// depois da contagem, para a contagem ser feita às cegas. Nada aqui altera o estoque, as notas ou o ERP.

import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { NavLink } from 'react-router-dom'
import { ArrowLeft, Camera, Minus, ShoppingBag, Usb, CheckCircle2, ClipboardList, Lock, Plus, Printer, Scale, Search, Trash2, TrendingDown, TrendingUp } from 'lucide-react'
import { Bar, BarChart, CartesianGrid, Cell, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { api, useApi } from '../api'
import { SUBABAS_CF } from '../nav'
import { bipe, useLeitorUsb } from '../leitorUsb'
import { brl, dec, int, pct } from '../format'
import { Empty, ErrorState, Loading, Metric, PageHead, Tabs, useParam, useParamsSet } from '../ui'

const LeitorCodigo = lazy(() => import('../LeitorCodigo'))

function SubAbas() {
  return <nav className="sub-tabs" aria-label="Subabas da conferência física">{SUBABAS_CF.map(s => <NavLink key={s.to} to={s.to} end={s.end}>{s.label}</NavLink>)}</nav>
}

type Situacao = 'conforme' | 'falta' | 'sobra' | 'pendente' | 'sem_saldo'
type Status = 'nao_iniciada' | 'em_andamento' | 'finalizada' | 'finalizada_divergencias'
type Item = {
  id: number; conferencia_id: number; idmercadoriavariacao: number; descricao: string | null; codigobarras: string | null; grupo: string | null; setor: string | null
  idfornecedor: number | null; fornecedor: string | null; iddocumento_entrada: number | null; nota: string | null; data_entrada: string | null; qtd_recebida: number | null
  qtd_fisica: number | null; contado_em: string | null; contado_por: string | null; qtd_esperada: number | null; saldo_fonte: string | null; saldo_provisorio: boolean
  custo_unitario: number | null; titulo: string; status: Status; situacao: Situacao; diferenca: number | null; valor_diferenca: number | null
  vendido_qtd?: number | null; vendido_valor?: number | null; devolvido_qtd?: number | null; vendas_qtd_docs?: number | null
  saldo_antes_entrada?: number | null; deveria_ter?: number | null; outras_mov?: number | null; entrada_anterior_em?: string | null; entrada_anterior_qtd?: number | null
  saldo_antes_anterior?: number | null; vendido_entre_entradas?: number | null; entradas_12m?: number | null; qtd_entrada_12m?: number | null
  observacao?: string | null; observacao_por?: string | null; observacao_em?: string | null
}
type Conf = {
  id: number; titulo: string; origem: Record<string, unknown>; status: Status; criado_por: string | null; criado_em: string; iniciado_em: string | null
  finalizado_em: string | null; finalizado_por: string | null; observacao: string | null; itens: number; contados: number; pendentes: number; conformes: number
  faltas: number; sobras: number; unidades_falta: number; unidades_sobra: number; valor_diferenca: number; ultima_contagem: string | null
}
type Alteracao = { id: number; item_id: number | null; campo: string; anterior: string | null; novo: string | null; motivo: string | null; por: string | null; em: string }

export const NOME_STATUS: Record<Status, string> = { nao_iniciada: 'Não iniciada', em_andamento: 'Em andamento', finalizada: 'Finalizada', finalizada_divergencias: 'Finalizada com divergências' }
const COR_STATUS: Record<Status, string> = { nao_iniciada: 'neutral', em_andamento: 'info', finalizada: 'good', finalizada_divergencias: 'warn' }
const NOME_SIT: Record<Situacao, string> = { conforme: 'Conforme', falta: 'Falta', sobra: 'Sobra', pendente: 'Pendente', sem_saldo: 'Sem saldo no ERP' }
const COR_GRAFICO: Record<string, string> = { conforme: '#2f9e5b', falta: '#d64545', sobra: '#e8871e', pendente: '#9aa5ad' }

const dataHora = (s: string | null) => s ? new Date(s).toLocaleString('pt-BR', { timeZone: 'America/Belem', day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'
const data = (s: string | null) => s ? new Date(s).toLocaleDateString('pt-BR', { timeZone: 'America/Belem' }) : '—'
const qtdTxt = (v: number | null) => v === null ? '—' : dec(v)
const difTxt = (v: number | null) => v === null ? '—' : v > 0 ? `+${dec(v)}` : dec(v)
const lerNumero = (s: string) => { const t = s.trim().replace(/\./g, '').replace(',', '.'); if (t === '') return null; const n = Number(t); return Number.isFinite(n) ? n : NaN }
const hoje = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Belem' }).format(new Date())
const somaDias = (iso: string, d: number) => { const [y, m, dd] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd + d)).toISOString().slice(0, 10) }

/** Vendido entre a entrada e a contagem (ou até agora, se ainda não contado). */
function Vendido({ i }: { i: Item }) {
  if (i.vendido_qtd === null || i.vendido_qtd === undefined) return <span className="cf-sub">sem entrada</span>
  const temAntes = i.saldo_antes_entrada !== null && i.saldo_antes_entrada !== undefined
  const base = (i.qtd_recebida ?? 0) + (temAntes ? Math.max(0, i.saldo_antes_entrada as number) : 0)
  const pctRec = base ? i.vendido_qtd / base * 100 : null
  return (
    <span title={`Da entrada (${data(i.data_entrada)}) até ${i.contado_em ? `a contagem (${dataHora(i.contado_em)})` : 'agora (ainda não contado)'}${i.devolvido_qtd ? ` · ${dec(i.devolvido_qtd)} devolvido(s) por clientes já descontado(s)` : ''}`}>
      <strong>{dec(i.vendido_qtd)}</strong>
      <small className="cf-sub">{brl(i.vendido_valor ?? 0)} · {int(i.vendas_qtd_docs ?? 0)} venda{i.vendas_qtd_docs === 1 ? '' : 's'}</small>
      {pctRec !== null && <small className="cf-sub">{pct(pctRec, 0)} {temAntes ? 'do disponível' : 'do recebido'}{i.qtd_fisica === null ? ' · até agora' : ''}</small>}
    </span>
  )
}

/** Justificativa do colaborador para o produto: clica, escreve e sai do campo (ou Enter) para salvar. Fica no histórico. */
function Observacao({ i, onSalvo }: { i: Item; onSalvo: () => void }) {
  const [editando, setEditando] = useState(false), [v, setV] = useState(i.observacao ?? ''), [estado, setEstado] = useState<'' | 'salvando' | 'erro'>('')
  useEffect(() => { if (!editando) setV(i.observacao ?? '') }, [i.observacao, editando])
  async function salvar() {
    const t = v.trim()
    if (t === (i.observacao ?? '')) { setEditando(false); return }
    setEstado('salvando')
    try { await api('dash/cf/observacao-item', { method: 'POST', body: JSON.stringify({ item: i.id, texto: t }) }); setEstado(''); setEditando(false); onSalvo() }
    catch { setEstado('erro') }
  }
  if (editando) return (
    <span className="cf-obs-edit">
      <textarea className="input cf-obs-input" autoFocus rows={2} maxLength={500} value={v} placeholder="Ex.: 2 avariadas separadas; caixa aberta no depósito"
        aria-label={`Observação de ${i.descricao ?? i.idmercadoriavariacao}`} onChange={e => setV(e.target.value)} onBlur={salvar}
        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); salvar() } if (e.key === 'Escape') { setV(i.observacao ?? ''); setEditando(false) } }} />
      {estado === 'salvando' && <small className="cf-sub">salvando…</small>}
      {estado === 'erro' && <small className="cf-sub cf-txt-falta" role="alert">Não salvou. Tente de novo.</small>}
    </span>
  )
  return i.observacao ? (
    <button type="button" className="cf-obs-txt" onClick={() => setEditando(true)} title={`${i.observacao_por ?? ''}${i.observacao_em ? ` em ${dataHora(i.observacao_em)}` : ''} · clique para editar`}>
      {i.observacao}<small className="cf-sub">{i.observacao_por ?? ''}</small>
    </button>
  ) : <button type="button" className="link cf-obs-add" onClick={() => setEditando(true)}>+ Observação</button>
}

function Situ({ s }: { s: Situacao }) {
  return <span className={`cf-sit cf-sit-${s}`}>{NOME_SIT[s]}</span>
}

/** Exclui uma conferência. Com produtos contados, pede para digitar EXCLUIR. Devolve true se excluiu. */
async function excluirConferencia(c: { id: number; titulo: string; contados: number; status: Status }) {
  const fechada = c.status === 'finalizada' || c.status === 'finalizada_divergencias'
  let confirmacao = ''
  if (c.contados > 0) {
    const t = prompt(`Excluir “${c.titulo}”?\n\nEla tem ${c.contados} produto(s) contado(s)${fechada ? ' e já foi finalizada' : ''}. A conferência, as contagens e o histórico dela serão apagados de vez${fechada ? ' (o que já foi para a Conciliação continua lá)' : ''}. O ERP não é alterado.\n\nDigite EXCLUIR para confirmar:`)
    if (t === null) return false
    if (t.trim().toUpperCase() !== 'EXCLUIR') { alert('Não excluída: a confirmação precisa ser a palavra EXCLUIR.'); return false }
    confirmacao = 'EXCLUIR'
  } else if (!confirm(`Excluir “${c.titulo}”? Nenhum produto foi contado nela.`)) return false
  try { await api('dash/cf/excluir', { method: 'POST', body: JSON.stringify({ id: c.id, confirmacao }) }); return true }
  catch (e) { alert(e instanceof Error ? e.message : String(e)); return false }
}

// ───────────────────────────── Página principal: lista ou uma conferência ─────────────────────────────

export default function ConferenciaFisica() {
  const [id] = useParam('id')
  return id ? <Detalhe id={Number(id)} /> : <Lista />
}

type Bipe = { codigo: string; produtos: (ProdBusca & { codigobarras: string | null })[]; conferencias: { id: number; titulo: string; status: Status; idmercadoriavariacao: number; contado: boolean }[] }

function Lista() {
  const [status, setStatus] = useParam('status')
  const [nova, setNova] = useState(false)
  const [prodsNova, setProdsNova] = useState<ProdBusca[]>([])
  const [bip, setBip] = useState<Bipe | null>(null), [bipErro, setBipErro] = useState<string | null>(null), [buscando, setBuscando] = useState(false)
  const set = useParamsSet()
  const { data: r, error, reload } = useApi<{ rows: Conf[] }>(`dash/cf-lista${status ? `?status=${status}` : ''}`)
  const novaRef = useRef(nova); novaRef.current = nova

  // Bipe na lista: com a nova conferência aberta, o produto entra nela; senão, mostra o produto e as conferências abertas que o têm.
  useLeitorUsb(async codigo => {
    setBuscando(true); setBipErro(null)
    try {
      const x = await api<Omit<Bipe, 'codigo'>>(`dash/cf-bipe?codigo=${encodeURIComponent(codigo)}`)
      if (!x.produtos.length) { bipe(false); setBip(null); setBipErro(`O código ${codigo} não está cadastrado no ERP.`); return }
      bipe(true)
      if (novaRef.current) { setProdsNova(ps => [...ps, ...x.produtos.filter(p => !ps.some(q => q.idmercadoriavariacao === p.idmercadoriavariacao))]); setBip(null); return }
      setBip({ codigo, ...x })
    } catch (e) { bipe(false); setBipErro(e instanceof Error ? e.message : String(e)) }
    finally { setBuscando(false) }
  })
  function novaCom(ps: ProdBusca[]) { setProdsNova(ps); setNova(true); setBip(null) }

  return (
    <>
      <PageHead section="Estoque" title="Conferência física" tabs={<SubAbas />}
        actions={<button type="button" className="btn" onClick={() => setNova(v => !v)}><Plus size={16} aria-hidden /> Nova conferência</button>}>
        Conte o estoque da loja e compare com o saldo do ERP no mesmo instante. A conferência nasce de uma nota de entrada, de um fornecedor, de um período de
        entradas, de uma categoria ou de uma lista de produtos. A quantidade esperada é o saldo do ERP no momento em que cada produto foi contado, com todas as
        vendas, compras, devoluções e ajustes já aplicados pelo ERP. Este módulo só consulta o ERP: nada do estoque, das notas ou das movimentações é alterado.
      </PageHead>
      <div className="cf-leitor" data-exportar="nao">
        <span className="cf-leitor-tit"><Usb size={16} aria-hidden /> Leitor USB pronto</span>
        <span className="cf-sub">{nova ? 'Cada produto bipado entra na lista da nova conferência.' : 'Bipe um produto para abrir a conferência dele ou começar uma nova.'}{buscando ? ' Procurando…' : ''}</span>
      </div>
      {bipErro && <p className="cf-erro" role="alert">{bipErro}</p>}
      {bip && (
        <section className="aud-card cf-bip" aria-label="Produto bipado">
          {bip.produtos.map(p => {
            const confs = bip.conferencias.filter(c => c.idmercadoriavariacao === p.idmercadoriavariacao)
            return (
              <div key={p.idmercadoriavariacao} className="cf-bip-prod">
                <div><strong>{p.descricao ?? '—'}</strong>
                  <small className="cf-sub">Cód. {p.idmercadoriavariacao} · EAN {p.codigobarras ?? '—'} · saldo no ERP {p.estoque_atual === null || p.estoque_atual === undefined ? '—' : dec(p.estoque_atual)}</small></div>
                {confs.length ? (
                  <div className="cf-bip-confs">{confs.map(c => (
                    <button key={c.id} type="button" className="btn" onClick={() => set({ id: String(c.id), codigo: bip.codigo })}>Contar em “{c.titulo}”{c.contado ? ' (já contado)' : ''}</button>))}</div>
                ) : <span className="cf-sub">Não está em nenhuma conferência aberta.</span>}
              </div>
            )
          })}
          <div className="cf-botoes">
            <button type="button" className={bip.conferencias.length ? 'btn secondary' : 'btn'} onClick={() => novaCom(bip.produtos)}><Plus size={16} aria-hidden /> Nova conferência com {bip.produtos.length > 1 ? 'estes produtos' : 'este produto'}</button>
            <button type="button" className="btn secondary" onClick={() => setBip(null)}>Fechar</button>
          </div>
          <p className="hint">Na nova conferência, continue bipando: cada produto bipado entra na lista.</p>
        </section>
      )}
      {nova && <NovaConferencia onCriada={id => set({ id: String(id) })} onCancelar={() => { setNova(false); setProdsNova([]) }} prods={prodsNova} setProds={setProdsNova} />}
      <div className="toolbar">
        <Tabs label="Situação da conferência" value={status} onChange={setStatus}
          options={[{ id: '', label: 'Todas' }, { id: 'nao_iniciada', label: 'Não iniciadas' }, { id: 'em_andamento', label: 'Em andamento' }, { id: 'finalizada', label: 'Finalizadas' }, { id: 'finalizada_divergencias', label: 'Com divergências' }]} />
      </div>
      {error ? <ErrorState message={error} onRetry={reload} /> : !r ? <Loading rows={6} /> : r.rows.length === 0 ? (
        <Empty>Nenhuma conferência{status ? ' nesta situação' : ''}. Use “Nova conferência” para começar.</Empty>
      ) : (
        <div className="table-wrap cards-sm"><table>
          <thead><tr><th>Conferência</th><th>Situação</th><th className="r">Produtos</th><th className="r">Contados</th><th className="r">Conformidade</th><th className="r">Faltas</th><th className="r">Sobras</th><th className="r">Valor das diferenças</th><th>Criada</th><th>Finalizada</th><th><span className="sr-only">Ações</span></th></tr></thead>
          <tbody>{r.rows.map(c => {
            const conf = c.contados ? c.conformes / c.contados * 100 : null
            return (
              <tr key={c.id} className="cf-linha-click" onClick={() => set({ id: String(c.id) })}>
                <td data-label="Conferência"><button type="button" className="link" onClick={e => { e.stopPropagation(); set({ id: String(c.id) }) }}><strong>{c.titulo}</strong></button><small className="cf-sub">nº {c.id}</small></td>
                <td data-label="Situação"><span className={`pill ${COR_STATUS[c.status]}`}>{NOME_STATUS[c.status]}</span></td>
                <td data-label="Produtos" className="r">{int(c.itens)}</td>
                <td data-label="Contados" className="r">{int(c.contados)}<small className="cf-sub">{c.itens ? pct(c.contados / c.itens * 100, 0) : '—'}</small></td>
                <td data-label="Conformidade" className="r">{conf === null ? '—' : pct(conf)}</td>
                <td data-label="Faltas" className="r cf-txt-falta">{int(c.faltas)}<small className="cf-sub">{dec(c.unidades_falta)} un.</small></td>
                <td data-label="Sobras" className="r cf-txt-sobra">{int(c.sobras)}<small className="cf-sub">{dec(c.unidades_sobra)} un.</small></td>
                <td data-label="Valor das diferenças" className="r">{brl(c.valor_diferenca)}</td>
                <td data-label="Criada">{dataHora(c.criado_em)}<small className="cf-sub">{c.criado_por ?? ''}</small></td>
                <td data-label="Finalizada">{c.finalizado_em ? <>{dataHora(c.finalizado_em)}<small className="cf-sub">{c.finalizado_por ?? ''}</small></> : '—'}</td>
                <td data-label="" className="cf-nw"><button type="button" className="icon-btn cf-excluir" aria-label={`Excluir ${c.titulo}`} title="Excluir conferência"
                  onClick={async e => { e.stopPropagation(); if (await excluirConferencia(c)) reload() }}><Trash2 size={16} aria-hidden /></button></td>
              </tr>
            )
          })}</tbody>
        </table></div>
      )}
    </>
  )
}

// ───────────────────────────── Nova conferência ─────────────────────────────

type Opcoes = { notas: { id: number; numero: string | null; datahora: string; fornecedor: string | null; idfornecedor: number | null }[]; fornecedores: { id: number; nome: string }[]; grupos: { id: number; nome: string }[]; setores: string[] }
type Origem = 'nota' | 'fornecedor' | 'periodo' | 'categoria' | 'produtos'
type ProdBusca = { idmercadoriavariacao: number; descricao: string | null; codigobarras?: string | null; estoque_atual?: number | null }

function NovaConferencia({ onCriada, onCancelar, prods, setProds }: { onCriada: (id: number) => void; onCancelar: () => void; prods: ProdBusca[]; setProds: (p: ProdBusca[]) => void }) {
  const { data: op, error } = useApi<Opcoes>('dash/cf-opcoes')
  const [origem, setOrigem] = useState<Origem>(prods.length ? 'produtos' : 'nota')
  useEffect(() => { if (prods.length) setOrigem('produtos') }, [prods.length])
  const [titulo, setTitulo] = useState(''), [nota, setNota] = useState(''), [buscaNota, setBuscaNota] = useState('')
  const [forn, setForn] = useState(''), [de, setDe] = useState(somaDias(hoje(), -30)), [ate, setAte] = useState(hoje())
  const [grupo, setGrupo] = useState(''), [setor, setSetor] = useState(''), [soSaldo, setSoSaldo] = useState(true)
  const [codigos, setCodigos] = useState('')
  const [enviando, setEnviando] = useState(false), [msg, setMsg] = useState<string | null>(null)

  const notas = useMemo(() => {
    const t = buscaNota.trim().toLowerCase()
    return (op?.notas ?? []).filter(n => !t || (n.numero ?? '').includes(t) || (n.fornecedor ?? '').toLowerCase().includes(t)).slice(0, 80)
  }, [op, buscaNota])

  async function criar(e: React.FormEvent) {
    e.preventDefault(); setMsg(null)
    const n = op?.notas.find(x => String(x.id) === nota)
    const sugestao = origem === 'nota' && n ? `NF ${n.numero ?? n.id} · ${n.fornecedor ?? ''}`.trim()
      : origem === 'fornecedor' ? `${op?.fornecedores.find(f => String(f.id) === forn)?.nome ?? 'Fornecedor'} · ${data(de + 'T12:00')} a ${data(ate + 'T12:00')}`
      : origem === 'periodo' ? `Entradas de ${data(de + 'T12:00')} a ${data(ate + 'T12:00')}`
      : origem === 'categoria' ? (op?.grupos.find(g => String(g.id) === grupo)?.nome ?? setor ?? 'Categoria')
      : 'Produtos selecionados'
    const b: Record<string, unknown> = { titulo: titulo.trim() || sugestao, so_com_saldo: soSaldo }
    if (origem === 'nota') { if (!nota) return setMsg('Escolha a nota fiscal.'); b.nota = Number(nota); b.so_com_saldo = false }
    if (origem === 'fornecedor') { if (!forn) return setMsg('Escolha o fornecedor.'); Object.assign(b, { fornecedor: Number(forn), de, ate }) }
    if (origem === 'periodo') Object.assign(b, { de, ate })
    if (origem === 'categoria') { if (!grupo && !setor) return setMsg('Escolha o grupo ou o setor.'); if (grupo) b.grupo = Number(grupo); if (setor) b.setor = setor }
    if (origem === 'produtos') {
      const extras: number[] = []
      for (const c of codigos.split(/[\s,;]+/).map(x => x.trim()).filter(Boolean)) {
        if (/^\d{8,14}$/.test(c)) {
          const r = await api<{ rows: ProdBusca[] }>(`dash/produtos?busca=${encodeURIComponent(c)}&limit=1`).catch(() => ({ rows: [] }))
          if (r.rows[0]) extras.push(r.rows[0].idmercadoriavariacao); else return setMsg(`Código ${c} não encontrado.`)
        } else if (/^\d{1,7}$/.test(c)) extras.push(Number(c))
      }
      const ids = [...new Set([...prods.map(p => p.idmercadoriavariacao), ...extras])]
      if (!ids.length) return setMsg('Adicione ao menos um produto.')
      b.ids = ids; b.so_com_saldo = false
    }
    setEnviando(true)
    try { const r = await api<{ id: number; itens: number }>('dash/cf/criar', { method: 'POST', body: JSON.stringify(b) }); onCriada(r.id) }
    catch (err) { setMsg(err instanceof Error ? err.message : String(err)) }
    finally { setEnviando(false) }
  }

  return (
    <section className="aud-card cf-nova" aria-label="Nova conferência">
      <h3>Nova conferência</h3>
      {error ? <ErrorState message={error} /> : !op ? <Loading rows={3} /> : (
        <form onSubmit={criar}>
          <Tabs label="Origem da conferência" value={origem} onChange={v => setOrigem(v as Origem)}
            options={[{ id: 'nota', label: 'Nota fiscal' }, { id: 'fornecedor', label: 'Fornecedor' }, { id: 'periodo', label: 'Período de entradas' }, { id: 'categoria', label: 'Categoria' }, { id: 'produtos', label: 'Produtos' }]} />
          <div className="cf-form">
            {origem === 'nota' && (<>
              <label className="cf-campo">Procurar nota <input className="input" value={buscaNota} onChange={e => setBuscaNota(e.target.value)} placeholder="Número ou fornecedor" /></label>
              <label className="cf-campo cf-largo">Nota fiscal de entrada (últimos 180 dias)
                <select className="input" value={nota} onChange={e => setNota(e.target.value)} required>
                  <option value="">Escolha</option>
                  {notas.map(n => <option key={n.id} value={n.id}>NF {n.numero ?? '—'} · {data(n.datahora)} · {n.fornecedor ?? 'sem fornecedor'}</option>)}
                </select>
              </label>
            </>)}
            {origem === 'fornecedor' && (
              <label className="cf-campo cf-largo">Fornecedor
                <select className="input" value={forn} onChange={e => setForn(e.target.value)} required>
                  <option value="">Escolha</option>
                  {op.fornecedores.map(f => <option key={f.id} value={f.id}>{f.nome}</option>)}
                </select>
              </label>
            )}
            {(origem === 'fornecedor' || origem === 'periodo') && (<>
              <label className="cf-campo">Entradas de <input className="input" type="date" value={de} max={ate} onChange={e => setDe(e.target.value)} required /></label>
              <label className="cf-campo">até <input className="input" type="date" value={ate} min={de} onChange={e => setAte(e.target.value)} required /></label>
            </>)}
            {origem === 'categoria' && (<>
              <label className="cf-campo">Grupo do ERP
                <select className="input" value={grupo} onChange={e => setGrupo(e.target.value)}>
                  <option value="">Qualquer</option>{op.grupos.map(g => <option key={g.id} value={g.id}>{g.nome}</option>)}
                </select>
              </label>
              <label className="cf-campo">Setor da loja
                <select className="input" value={setor} onChange={e => setSetor(e.target.value)}>
                  <option value="">Qualquer</option>{op.setores.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
              </label>
            </>)}
            {origem === 'produtos' && <EscolherProdutos prods={prods} setProds={setProds} codigos={codigos} setCodigos={setCodigos} />}
            <label className="cf-campo cf-largo">Nome da conferência (opcional) <input className="input" value={titulo} onChange={e => setTitulo(e.target.value)} maxLength={120} placeholder="Se ficar vazio, o sistema dá um nome pela origem" /></label>
            {(origem === 'fornecedor' || origem === 'periodo' || origem === 'categoria') && (
              <label className="cf-check"><input type="checkbox" checked={soSaldo} onChange={e => setSoSaldo(e.target.checked)} /> Só produtos com saldo no ERP</label>
            )}
          </div>
          {msg && <p className="cf-erro" role="alert">{msg}</p>}
          <div className="cf-botoes">
            <button type="submit" className="btn" disabled={enviando}>{enviando ? 'Criando…' : 'Criar conferência'}</button>
            <button type="button" className="btn secondary" onClick={onCancelar}>Cancelar</button>
          </div>
        </form>
      )}
    </section>
  )
}

function EscolherProdutos({ prods, setProds, codigos, setCodigos }: { prods: ProdBusca[]; setProds: (p: ProdBusca[]) => void; codigos: string; setCodigos: (s: string) => void }) {
  const [q, setQ] = useState(''), [res, setRes] = useState<ProdBusca[]>([])
  useEffect(() => {
    const t = q.trim(); if (t.length < 2) { setRes([]); return }
    const h = setTimeout(() => { api<{ rows: ProdBusca[] }>(`dash/produtos?busca=${encodeURIComponent(t)}&limit=12`).then(r => setRes(r.rows)).catch(() => setRes([])) }, 250)
    return () => clearTimeout(h)
  }, [q])
  return (
    <div className="cf-largo cf-produtos">
      <label className="cf-campo">Procurar produto <input className="input" value={q} onChange={e => setQ(e.target.value)} placeholder="Nome, código interno ou código de barras" /></label>
      {res.length > 0 && <ul className="cf-resultados">{res.map(p => (
        <li key={p.idmercadoriavariacao}><button type="button" onClick={() => { if (!prods.some(x => x.idmercadoriavariacao === p.idmercadoriavariacao)) setProds([...prods, p]); setQ('') }}>
          <Plus size={14} aria-hidden /> {p.descricao} <small>Cód. {p.idmercadoriavariacao}{p.estoque_atual !== undefined && p.estoque_atual !== null ? ` · saldo ${dec(p.estoque_atual)}` : ''}</small></button></li>))}</ul>}
      {prods.length > 0 && <ul className="cf-escolhidos">{prods.map(p => (
        <li key={p.idmercadoriavariacao}>{p.descricao} <small>Cód. {p.idmercadoriavariacao}</small>
          <button type="button" className="icon-btn" aria-label={`Tirar ${p.descricao}`} onClick={() => setProds(prods.filter(x => x.idmercadoriavariacao !== p.idmercadoriavariacao))}><Trash2 size={14} aria-hidden /></button></li>))}</ul>}
      <label className="cf-campo">Ou cole uma lista de códigos internos ou de barras <textarea className="input" rows={3} value={codigos} onChange={e => setCodigos(e.target.value)} placeholder="Um por linha, ou separados por vírgula" /></label>
    </div>
  )
}

// ───────────────────────────── Uma conferência ─────────────────────────────

type Detalhe = { conferencia: Conf; itens: Item[]; alteracoes: Alteracao[]; estoque_lido_em: string | null; vendas_ate?: string | null }

function Detalhe({ id }: { id: number }) {
  const [codigoInicial] = useParam('codigo')
  const set = useParamsSet()
  const { data: r, error, reload } = useApi<Detalhe>(`dash/cf-conferencia?id=${id}`)
  const [aba, setAba] = useState<'contagem' | 'painel' | 'historico'>('contagem')
  const [msg, setMsg] = useState<{ tipo: 'ok' | 'erro'; texto: string } | null>(null)
  const [finalizando, setFinalizando] = useState(false)
  if (error) return <><PageHead section="Estoque" title="Conferência física" tabs={<SubAbas />} /><ErrorState message={error} onRetry={reload} /></>
  if (!r) return <><PageHead section="Estoque" title="Conferência física" tabs={<SubAbas />} /><Loading rows={8} /></>
  const c = r.conferencia
  const fechada = c.status === 'finalizada' || c.status === 'finalizada_divergencias'
  const provisorios = r.itens.filter(i => i.qtd_fisica !== null && i.saldo_provisorio).length

  async function finalizar() {
    if (!confirm(`Finalizar “${c.titulo}”? Depois de finalizada, qualquer correção precisa de motivo e fica registrada.`)) return
    setFinalizando(true); setMsg(null)
    try { const x = await api<{ divergencias: number }>('dash/cf/finalizar', { method: 'POST', body: JSON.stringify({ id: c.id }) }); setMsg({ tipo: 'ok', texto: x.divergencias ? `Finalizada com ${x.divergencias} divergência(s).` : 'Finalizada sem divergências.' }); reload() }
    catch (e) { setMsg({ tipo: 'erro', texto: e instanceof Error ? e.message : String(e) }) }
    finally { setFinalizando(false) }
  }
  async function excluir() { if (await excluirConferencia(c)) set({ id: null }) }

  return (
    <>
      <PageHead section="Estoque" title={c.titulo} tabs={<SubAbas />}
        actions={<div className="cf-acoes" data-exportar="nao">
          <button type="button" className="btn secondary" onClick={() => set({ id: null })}><ArrowLeft size={16} aria-hidden /> Conferências</button>
          <button type="button" className="btn secondary cf-excluir" onClick={excluir}><Trash2 size={16} aria-hidden /> Excluir</button>
          {!fechada && <button type="button" className="btn" onClick={finalizar} disabled={finalizando || c.pendentes > 0}
            title={c.pendentes > 0 ? `Faltam ${c.pendentes} produtos para contar` : undefined}><Lock size={16} aria-hidden /> {finalizando ? 'Finalizando…' : 'Finalizar'}</button>}
        </div>}>
        Conferência nº {c.id}, criada por {c.criado_por ?? '—'} em {dataHora(c.criado_em)}. A quantidade esperada é o saldo do ERP no instante em que o produto foi contado
        e aparece depois da contagem.
      </PageHead>
      <div className="cf-cabecalho">
        <span className={`pill ${COR_STATUS[c.status]}`}>{NOME_STATUS[c.status]}</span>
        <span className="cf-sub">{int(c.contados)} de {int(c.itens)} contados{c.iniciado_em ? ` · início ${dataHora(c.iniciado_em)}` : ''}{c.finalizado_em ? ` · finalizada ${dataHora(c.finalizado_em)} por ${c.finalizado_por ?? '—'}` : ''}</span>
        {r.estoque_lido_em && <span className="cf-sub">Estoque do ERP lido em {dataHora(r.estoque_lido_em)}</span>}
        {r.vendas_ate && <span className="cf-sub">Vendas carregadas até {dataHora(r.vendas_ate)}</span>}
      </div>
      {msg && <p className={msg.tipo === 'ok' ? 'cf-ok' : 'cf-erro'} role={msg.tipo === 'erro' ? 'alert' : 'status'}>{msg.texto}</p>}
      {!fechada && provisorios > 0 && <p className="hint cf-aviso">{provisorios} produto(s) foram contados depois da última leitura do estoque do ERP. A quantidade esperada deles é provisória e se confirma na próxima sincronização (até 30 minutos).</p>}
      <Indicadores itens={r.itens} />
      <div className="toolbar" data-exportar="nao">
        <Tabs label="Parte da conferência" value={aba} onChange={v => setAba(v as typeof aba)} options={[{ id: 'contagem', label: 'Contagem' }, { id: 'painel', label: 'Painel' }, { id: 'historico', label: `Histórico (${r.alteracoes.length})` }]} />
      </div>
      {aba === 'contagem' && <Contagem itens={r.itens} fechada={fechada} recarregar={reload} codigoInicial={codigoInicial} />}
      {aba === 'painel' && <Painel itens={r.itens} />}
      {aba === 'historico' && <Historico alt={r.alteracoes} itens={r.itens} />}
    </>
  )
}

function resumo(itens: Item[]) {
  const s = { total: itens.length, contados: 0, pendentes: 0, conformes: 0, faltas: 0, sobras: 0, uf: 0, us: 0, valor: 0, semSaldo: 0, vendido: 0, vendidoValor: 0, recebido: 0, restou: 0 }
  for (const i of itens) {
    if (i.vendido_qtd !== null && i.vendido_qtd !== undefined) { s.vendido += i.vendido_qtd; s.vendidoValor += i.vendido_valor ?? 0; s.recebido += i.qtd_recebida ?? 0; s.restou += i.saldo_antes_entrada ?? 0 }
    if (i.situacao === 'pendente') { s.pendentes++; continue }
    s.contados++
    if (i.situacao === 'sem_saldo') { s.semSaldo++; continue }
    if (i.situacao === 'conforme') s.conformes++
    if (i.situacao === 'falta') { s.faltas++; s.uf += -(i.diferenca ?? 0) }
    if (i.situacao === 'sobra') { s.sobras++; s.us += i.diferenca ?? 0 }
    s.valor += i.valor_diferenca ?? 0
  }
  return s
}

function Indicadores({ itens }: { itens: Item[] }) {
  const s = resumo(itens)
  const comparaveis = s.conformes + s.faltas + s.sobras
  return (
    <div className="metrics cf-metrics">
      <Metric icon={<ClipboardList size={18} />} label="Produtos" value={int(s.total)} detail={`${int(s.contados)} conferidos · ${int(s.pendentes)} pendentes`} />
      <Metric icon={<CheckCircle2 size={18} />} tone="green" label="Conformes" value={int(s.conformes)} detail={`Conformidade ${comparaveis ? pct(s.conformes / comparaveis * 100) : '—'}`} />
      <Metric icon={<TrendingDown size={18} />} tone="red" label="Falta" value={`${int(s.faltas)} produtos`} detail={`${dec(s.uf)} unidades a menos`} />
      <Metric icon={<TrendingUp size={18} />} tone="gold" label="Sobra" value={`${int(s.sobras)} produtos`} detail={`${dec(s.us)} unidades a mais`} />
      <Metric icon={<Scale size={18} />} tone="blue" label="Valor das diferenças" value={brl(s.valor)} detail="Diferença × custo médio no momento da contagem" />
      <Metric icon={<ShoppingBag size={18} />} tone="purple" label="Vendido no período" value={`${dec(s.vendido)} un.`}
        detail={<>{brl(s.vendidoValor)} entre a entrada e a contagem · base: {dec(s.restou)} que restavam + {dec(s.recebido)} recebidos{s.recebido + s.restou ? ` (vendeu ${pct(s.vendido / (s.recebido + s.restou) * 100, 0)})` : ''}</>} />
    </div>
  )
}

type FiltroSit = '' | 'pendente' | 'divergencia' | 'conforme' | 'falta' | 'sobra' | 'observacao'

const semZeros = (c: string) => c.trim().replace(/^0+/, '')

function Contagem({ itens, fechada, recarregar, codigoInicial }: { itens: Item[]; fechada: boolean; recarregar: () => void; codigoInicial?: string }) {
  const [busca, setBusca] = useState(''), [sit, setSit] = useState<FiltroSit>(fechada ? '' : 'pendente')
  const [forn, setForn] = useState(''), [nota, setNota] = useState(''), [grupo, setGrupo] = useState('')
  const [camera, setCamera] = useState(false), [aviso, setAviso] = useState<string | null>(null)
  const [movs, setMovs] = useState<Item | null>(null)
  const refs = useRef(new Map<number, HTMLInputElement>())
  // Leitor USB: "ir" leva o cursor à quantidade do produto; "somar" conta 1 unidade a cada bipe e salva sozinho.
  const [modo, setModoSt] = useState<'ir' | 'somar'>(() => (localStorage.getItem('cf.modoLeitor') === 'somar' ? 'somar' : 'ir'))
  const setModo = (m: 'ir' | 'somar') => { setModoSt(m); localStorage.setItem('cf.modoLeitor', m) }
  const [lido, setLido] = useState<{ id: number; descricao: string; total: number; estado: 'salvando' | 'salvo' | 'erro'; erro?: string } | null>(null)
  const somados = useRef(new Map<number, number>())
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>())
  useEffect(() => () => { timers.current.forEach(t => clearTimeout(t)) }, [])
  const opcoes = useMemo(() => ({
    forn: [...new Set(itens.map(i => i.fornecedor).filter((x): x is string => !!x))].sort(),
    nota: [...new Set(itens.map(i => i.nota).filter((x): x is string => !!x))].sort(),
    grupo: [...new Set(itens.map(i => i.grupo).filter((x): x is string => !!x))].sort(),
  }), [itens])
  const visiveis = useMemo(() => {
    const t = busca.trim().toLowerCase()
    return itens.filter(i =>
      (!t || (i.descricao ?? '').toLowerCase().includes(t) || String(i.idmercadoriavariacao) === t || (i.codigobarras ?? '') === t || (i.codigobarras ?? '').includes(t))
      && (!forn || i.fornecedor === forn) && (!nota || i.nota === nota) && (!grupo || i.grupo === grupo)
      && (!sit || (sit === 'divergencia' ? i.situacao === 'falta' || i.situacao === 'sobra' : sit === 'observacao' ? !!i.observacao : i.situacao === sit)))
  }, [itens, busca, sit, forn, nota, grupo])

  // Leitor de código (teclado/pistola ou câmera): acha o produto e leva o cursor para a quantidade física dele.
  function irPara(codigo: string) {
    const c = codigo.trim()
    const it = achar(c)
    if (!it) { setAviso(`O código ${c} não está nesta conferência.`); return }
    setAviso(null); setSit(''); setBusca(''); setForn(''); setNota(''); setGrupo('')
    setTimeout(() => { const el = refs.current.get(it.id); el?.scrollIntoView({ block: 'center' }); el?.focus(); el?.select() }, 60)
  }
  function achar(c: string) {
    const z = semZeros(c)
    return itens.find(i => !!i.codigobarras && semZeros(i.codigobarras) === z) ?? itens.find(i => String(i.idmercadoriavariacao) === c.trim())
  }
  const abriu = useRef(false)
  useEffect(() => { if (codigoInicial && !abriu.current && itens.length) { abriu.current = true; irPara(codigoInicial) } }) // eslint-disable-line react-hooks/exhaustive-deps
  function somar(it: Item, delta: number) {
    const base = somados.current.get(it.id) ?? it.qtd_fisica ?? 0
    const total = Math.max(0, Math.round((base + delta) * 1000) / 1000)
    somados.current.set(it.id, total)
    setLido({ id: it.id, descricao: it.descricao ?? String(it.idmercadoriavariacao), total, estado: 'salvando' })
    const t = timers.current.get(it.id); if (t) clearTimeout(t)
    timers.current.set(it.id, setTimeout(async () => {
      timers.current.delete(it.id)
      try {
        await api('dash/cf/contar', { method: 'POST', body: JSON.stringify({ item: it.id, qtd: total }) })
        setLido(l => l && l.id === it.id && l.total === total ? { ...l, estado: 'salvo' } : l)
        recarregar()
      } catch (e) {
        somados.current.delete(it.id); bipe(false)
        setLido(l => l && l.id === it.id ? { ...l, estado: 'erro', erro: e instanceof Error ? e.message : String(e) } : l)
      }
    }, 700))
  }
  function leitura(codigo: string) {
    const c = codigo.trim(); if (!c) return
    if (camera) return
    const it = achar(c)
    if (!it) { bipe(false); setAviso(`O código ${c} não está nesta conferência.`); return }
    if (modo === 'somar') {
      if (fechada) { bipe(false); setAviso('Conferência finalizada: para corrigir, use “Corrigir” na linha do produto.'); return }
      bipe(true); setAviso(null); somar(it, 1)
      setTimeout(() => document.getElementById(`cf-linha-${it.id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 30)
      return
    }
    bipe(true); irPara(c)
  }
  useLeitorUsb(leitura, !movs)

  function proximo(id: number) {
    const ordem = visiveis.filter(i => i.qtd_fisica === null && i.id !== id)
    const idx = visiveis.findIndex(i => i.id === id)
    const depois = ordem.find(i => visiveis.indexOf(i) > idx) ?? ordem[0]
    if (depois) setTimeout(() => refs.current.get(depois.id)?.focus(), 30)
  }

  return (
    <section>
      <div className="cf-filtros" data-exportar="nao">
        <form className="cf-busca" onSubmit={e => { e.preventDefault(); if (/^\d{4,14}$/.test(busca.trim())) irPara(busca) }}>
          <Search size={16} aria-hidden />
          <input className="input" value={busca} onChange={e => setBusca(e.target.value)} placeholder="Procurar produto por nome, código interno ou código de barras" aria-label="Pesquisar produto" autoFocus={!fechada} />
        </form>
        {!fechada && <button type="button" className="btn secondary" onClick={() => setCamera(true)}><Camera size={16} aria-hidden /> Ler pela câmera</button>}
      </div>
      <div className="cf-leitor" data-exportar="nao">
        <span className="cf-leitor-tit"><Usb size={16} aria-hidden /> Leitor USB pronto</span>
        <span className="cf-sub">Pode bipar a qualquer momento, sem clicar em nada.</span>
        {!fechada && <Tabs label="O que o bipe faz" value={modo} onChange={v => setModo(v as 'ir' | 'somar')}
          options={[{ id: 'ir', label: 'Bipe leva à quantidade' }, { id: 'somar', label: 'Cada bipe soma 1 unidade' }]} />}
      </div>
      {lido && modo === 'somar' && (
        <div className={`cf-lido cf-lido-${lido.estado}`} role="status" aria-live="polite">
          <div className="cf-lido-txt"><strong>{lido.descricao}</strong>
            <small className="cf-sub">{lido.estado === 'salvando' ? 'salvando…' : lido.estado === 'salvo' ? 'salvo' : lido.erro}</small></div>
          <span className="cf-lido-num">{dec(lido.total)}</span>
          <button type="button" className="btn secondary" aria-label="Tirar 1 unidade" onClick={() => { const it = itens.find(i => i.id === lido.id); if (it) somar(it, -1) }}><Minus size={16} aria-hidden /> 1</button>
        </div>
      )}
      <div className="cf-filtros" data-exportar="nao">
        <Tabs label="Situação do produto" value={sit} onChange={v => setSit(v as FiltroSit)}
          options={[{ id: '', label: 'Todos' }, { id: 'pendente', label: 'Pendentes' }, { id: 'divergencia', label: 'Divergências' }, { id: 'falta', label: 'Faltas' }, { id: 'sobra', label: 'Sobras' }, { id: 'conforme', label: 'Conformes' }, { id: 'observacao', label: 'Com observação' }]} />
        {opcoes.forn.length > 1 && <select className="input cf-sel" value={forn} onChange={e => setForn(e.target.value)} aria-label="Fornecedor"><option value="">Todos os fornecedores</option>{opcoes.forn.map(x => <option key={x}>{x}</option>)}</select>}
        {opcoes.nota.length > 1 && <select className="input cf-sel" value={nota} onChange={e => setNota(e.target.value)} aria-label="Nota fiscal"><option value="">Todas as notas</option>{opcoes.nota.map(x => <option key={x} value={x}>NF {x}</option>)}</select>}
        {opcoes.grupo.length > 1 && <select className="input cf-sel" value={grupo} onChange={e => setGrupo(e.target.value)} aria-label="Grupo"><option value="">Todos os grupos</option>{opcoes.grupo.map(x => <option key={x}>{x}</option>)}</select>}
      </div>
      {aviso && <p className="cf-erro" role="alert">{aviso}</p>}
      {camera && <Suspense fallback={null}><LeitorCodigo onLer={c => { setCamera(false); irPara(c) }} onFechar={() => setCamera(false)} /></Suspense>}
      <p className="hint">{int(visiveis.length)} de {int(itens.length)} produtos.{!fechada && (modo === 'somar' ? ' Bipe cada unidade: a quantidade física soma sozinha e é salva. Para caixa fechada, digite a quantidade no campo.' : ' Bipe o produto (ou procure), digite a quantidade e tecle Enter para salvar e ir ao próximo pendente. Aceita decimais (ex.: 2,5) e zero.')}</p>
      {visiveis.length === 0 ? <Empty>{sit === 'pendente' ? 'Nenhum produto pendente. Confira as divergências e finalize.' : 'Nenhum produto com esses filtros.'}</Empty> : (
        <div className="table-wrap cards-sm cf-tabela-wrap"><table className="cf-tabela">
          <thead><tr>
            <th>Código / EAN</th><th>Produto</th><th>Fornecedor</th><th>Nota e entrada</th><th className="r">Recebida</th><th className="r" title="Vendido (menos devoluções de clientes) entre a entrada e a contagem">Vendido no período</th>
            <th className="r">Física</th><th className="r">Esperada</th><th className="r">Diferença</th><th>Observação</th><th>Situação</th>
          </tr></thead>
          <tbody>{visiveis.map(i => (
            <tr key={i.id} id={`cf-linha-${i.id}`} className={`cf-tr-${i.situacao}${lido?.id === i.id && modo === 'somar' ? ' cf-tr-lido' : ''}`}>
              <td data-label="Código / EAN" className="cf-cod">{i.idmercadoriavariacao}<small className="cf-sub">{i.codigobarras ?? 'sem EAN'}</small></td>
              <td data-label="Produto" className="cf-prod"><strong>{i.descricao ?? '—'}</strong><small className="cf-sub">{[i.grupo, i.setor].filter(Boolean).join(' · ')}</small></td>
              <td data-label="Fornecedor">{i.fornecedor ?? '—'}</td>
              <td data-label="Nota e entrada" className="cf-nw">{i.nota ? `NF ${i.nota}` : '—'}<small className="cf-sub">{data(i.data_entrada)}</small></td>
              <td data-label="Recebida" className="r">{qtdTxt(i.qtd_recebida)}{i.saldo_antes_entrada !== null && i.saldo_antes_entrada !== undefined && <small className="cf-sub" title="Saldo que restava das entradas anteriores quando esta nota entrou">+ {dec(i.saldo_antes_entrada)} de antes</small>}</td>
              <td data-label="Vendido no período" className="r"><Vendido i={i} /></td>
              <td data-label="Física" className="r"><CampoFisico item={i} fechada={fechada} refFn={el => { if (el) refs.current.set(i.id, el); else refs.current.delete(i.id) }} onSalvo={prox => { somados.current.delete(i.id); recarregar(); if (prox) proximo(i.id) }} /></td>
              <td data-label="Esperada" className="r">
                {i.qtd_fisica === null ? <span className="cf-sub">após contar</span> : (
                  <button type="button" className="link" onClick={() => setMovs(i)} title="Ver como foi calculada">{qtdTxt(i.qtd_esperada)}</button>)}
                {i.qtd_fisica !== null && i.saldo_provisorio && <small className="cf-sub cf-txt-sobra">provisória</small>}
                {i.qtd_esperada !== null && i.qtd_esperada < 0 && <small className="cf-sub cf-txt-falta">saldo negativo no ERP</small>}
              </td>
              <td data-label="Diferença" className={`r cf-dif ${i.situacao === 'falta' ? 'cf-txt-falta' : i.situacao === 'sobra' ? 'cf-txt-sobra' : ''}`}>{difTxt(i.diferenca)}</td>
              <td data-label="Observação" className="cf-obs"><Observacao i={i} onSalvo={recarregar} /></td>
              <td data-label="Situação" className="cf-nw" title={i.contado_em ? `Contado em ${dataHora(i.contado_em)} por ${i.contado_por ?? '—'}` : undefined}><Situ s={i.situacao} />{i.contado_em && <small className="cf-sub">{dataHora(i.contado_em)}</small>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {movs && <Movimentos item={movs} onFechar={() => setMovs(null)} />}
    </section>
  )
}

function CampoFisico({ item, fechada, refFn, onSalvo }: { item: Item; fechada: boolean; refFn: (el: HTMLInputElement | null) => void; onSalvo: (proximo: boolean) => void }) {
  const inicial = item.qtd_fisica === null ? '' : String(item.qtd_fisica).replace('.', ',')
  const [v, setV] = useState(inicial), [estado, setEstado] = useState<'' | 'salvando' | 'erro'>(''), [erro, setErro] = useState('')
  // Observação escrita junto com a quantidade (a mesma da coluna Observação).
  const [obsAberta, setObsAberta] = useState(false), [obs, setObs] = useState(item.observacao ?? '')
  const enviado = useRef<{ qtd: number | null } | null>(null)
  useEffect(() => { setV(inicial); enviado.current = null }, [inicial])
  useEffect(() => { if (!obsAberta) setObs(item.observacao ?? '') }, [item.observacao, obsAberta])
  async function salvarObs() {
    const t = obs.trim()
    if (t === (item.observacao ?? '')) return false
    await api('dash/cf/observacao-item', { method: 'POST', body: JSON.stringify({ item: item.id, texto: t }) })
    return true
  }
  async function salvar(proximo: boolean) {
    const n = lerNumero(v)
    if (n !== null && (Number.isNaN(n) || n < 0)) { setEstado('erro'); setErro('Use um número igual ou maior que zero.'); return }
    const mudouQtd = !((n ?? null) === item.qtd_fisica || (enviado.current && enviado.current.qtd === n))
    setEstado('salvando'); setErro('')
    try {
      if (mudouQtd) { enviado.current = { qtd: n }; await api('dash/cf/contar', { method: 'POST', body: JSON.stringify({ item: item.id, qtd: n }) }) }
      const mudouObs = obsAberta ? await salvarObs() : false
      setEstado('')
      if (proximo) setObsAberta(false)
      if (mudouQtd || mudouObs || proximo) onSalvo(proximo)
    } catch (e) { enviado.current = null; setEstado('erro'); setErro(e instanceof Error ? e.message : String(e)) }
  }
  async function corrigir() {
    const novo = prompt(`Corrigir a quantidade física de ${item.descricao ?? item.idmercadoriavariacao} (atual: ${qtdTxt(item.qtd_fisica)}):`, inicial)
    if (novo === null) return
    const n = lerNumero(novo)
    if (n === null || Number.isNaN(n) || n < 0) { alert('Use um número igual ou maior que zero.'); return }
    const motivo = prompt('Motivo da correção (fica registrado no histórico):')
    if (!motivo || !motivo.trim()) { alert('A correção precisa de motivo.'); return }
    try { await api('dash/cf/contar', { method: 'POST', body: JSON.stringify({ item: item.id, qtd: n, motivo }) }); onSalvo(false) }
    catch (e) { alert(e instanceof Error ? e.message : String(e)) }
  }
  if (fechada) return <span className="cf-fisico-fixo">{qtdTxt(item.qtd_fisica)} <button type="button" className="link cf-corrigir" onClick={corrigir}>Corrigir</button></span>
  return (
    <span className="cf-fisico">
      <input ref={refFn} className={`input cf-input ${estado === 'erro' ? 'cf-input-erro' : ''}`} inputMode="decimal" value={v} aria-label={`Quantidade física de ${item.descricao ?? item.idmercadoriavariacao}`}
        onChange={e => { setV(e.target.value.replace(/[^\d,.]/g, '')); setEstado('') }}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); salvar(true) } }}
        onBlur={e => { if (e.relatedTarget instanceof HTMLElement && e.relatedTarget.dataset.obsDe === String(item.id)) return; if (v !== inicial) salvar(false) }}
        disabled={estado === 'salvando'} placeholder="—" />
      {obsAberta ? (
        <textarea className="input cf-obs-input cf-obs-fisico" data-obs-de={item.id} autoFocus rows={2} maxLength={500} value={obs}
          placeholder="Observação (opcional): ex.: 2 avariadas separadas" aria-label={`Observação de ${item.descricao ?? item.idmercadoriavariacao}`}
          onChange={e => setObs(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); salvar(true) } if (e.key === 'Escape') { setObs(item.observacao ?? ''); setObsAberta(false) } }}
          onBlur={e => { if (e.relatedTarget instanceof HTMLElement && e.relatedTarget === e.currentTarget.previousElementSibling) return; salvar(false) }} />
      ) : (
        <button type="button" className="link cf-obs-btn" data-obs-de={item.id} onClick={() => setObsAberta(true)}>{item.observacao ? 'editar observação' : '+ observação'}</button>
      )}
      {estado === 'salvando' && <small className="cf-sub">salvando…</small>}
      {estado === 'erro' && <small className="cf-sub cf-txt-falta" role="alert">{erro}</small>}
    </span>
  )
}

function Movimentos({ item, onFechar }: { item: Item; onFechar: () => void }) {
  const { data: r, error } = useApi<{ resumo: { tipo: string; movimentos: number; quantidade: number }[]; movimentos: { tipo: string; operacao: string | null; datahora: string; quantidade: number; antes: number | null; depois: number | null; documento: string | null }[] }>(`dash/cf-movimentos?id=${item.id}`)
  const fonte = item.saldo_fonte === 'movimento_anterior' ? 'novo saldo do último movimento do ERP até a contagem'
    : item.saldo_fonte === 'movimento_posterior' ? 'saldo anterior do primeiro movimento do ERP depois da contagem'
    : item.saldo_fonte === 'saldo_atual' ? 'saldo atual do ERP (o produto não teve movimento registrado)' : 'sem saldo no ERP'
  return (
    <div className="cf-modal" role="dialog" aria-modal="true" aria-label="Como a quantidade esperada foi calculada" onClick={onFechar}>
      <div className="cf-modal-caixa" onClick={e => e.stopPropagation()}>
        <h3>{item.descricao}</h3>
        <p className="hint">Esperada {qtdTxt(item.qtd_esperada)} em {dataHora(item.contado_em)}: {fonte}. O ERP já aplicou nesse saldo cada movimento abaixo, uma vez só.</p>
        {error ? <ErrorState message={error} /> : !r ? <Loading rows={3} /> : (<>
          <h4>Desde a entrada{item.data_entrada ? ` de ${data(item.data_entrada)}` : ' (últimos 30 dias)'} até a contagem</h4>
          {r.resumo.length === 0 ? <p className="hint">Nenhum movimento no período.</p> : (
            <div className="table-wrap"><table><thead><tr><th>Tipo</th><th className="r">Movimentos</th><th className="r">Quantidade</th></tr></thead>
              <tbody>{r.resumo.map(x => <tr key={x.tipo}><td>{x.tipo.replace('_', ' ')}</td><td className="r">{int(x.movimentos)}</td><td className="r">{difTxt(Number(x.quantidade))}</td></tr>)}</tbody></table></div>)}
          {r.movimentos.length > 0 && (
            <div className="table-wrap cf-movs"><table><thead><tr><th>Quando</th><th>Operação</th><th>Documento</th><th className="r">Qtd.</th><th className="r">Saldo</th></tr></thead>
              <tbody>{r.movimentos.map((m, k) => <tr key={k}><td>{dataHora(m.datahora)}</td><td>{m.operacao ?? m.tipo}</td><td>{m.documento ?? '—'}</td><td className="r">{difTxt(Number(m.quantidade))}</td><td className="r">{qtdTxt(m.antes === null ? null : Number(m.antes))} → {qtdTxt(m.depois === null ? null : Number(m.depois))}</td></tr>)}</tbody></table></div>)}
        </>)}
        <div className="cf-botoes"><button type="button" className="btn secondary" onClick={onFechar}>Fechar</button></div>
      </div>
    </div>
  )
}

function Painel({ itens }: { itens: Item[] }) {
  const s = resumo(itens)
  const dist = [{ nome: 'Conforme', k: 'conforme', v: s.conformes }, { nome: 'Falta', k: 'falta', v: s.faltas }, { nome: 'Sobra', k: 'sobra', v: s.sobras }, { nome: 'Pendente', k: 'pendente', v: s.pendentes }]
  const faltas = itens.filter(i => i.situacao === 'falta').sort((a, b) => (a.diferenca ?? 0) - (b.diferenca ?? 0)).slice(0, 10)
  const sobras = itens.filter(i => i.situacao === 'sobra').sort((a, b) => (b.diferenca ?? 0) - (a.diferenca ?? 0)).slice(0, 10)
  const nome = (i: Item) => (i.descricao ?? String(i.idmercadoriavariacao)).slice(0, 34)
  return (
    <div className="cf-painel">
      <section className="aud-card">
        <h3>Distribuição</h3>
        <div className="cf-grafico"><ResponsiveContainer width="100%" height={220}>
          <BarChart data={dist} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid vertical={false} stroke="#e6ebee" /><XAxis dataKey="nome" tickLine={false} axisLine={false} /><YAxis allowDecimals={false} tickLine={false} axisLine={false} width={36} />
            <Tooltip formatter={v => [int(Number(v)), 'Produtos']} />
            <Bar dataKey="v" radius={[4, 4, 0, 0]}>{dist.map(d => <Cell key={d.k} fill={COR_GRAFICO[d.k]} />)}</Bar>
          </BarChart>
        </ResponsiveContainer></div>
      </section>
      <TopLista titulo="Maiores faltas" itens={faltas} nome={nome} cor={COR_GRAFICO.falta} />
      <TopLista titulo="Maiores sobras" itens={sobras} nome={nome} cor={COR_GRAFICO.sobra} />
      <section className="aud-card cf-largo">
        <h3>Entradas, vendas e contagem</h3>
        <p className="hint">Base da análise: o que <b>restou</b> das entradas anteriores quando a nota mais recente chegou, mais o que essa nota trouxe, menos o que foi
          <b> vendido</b> dela até a contagem, dá quanto o produto <b>deveria ter</b>. “Outras movimentações” é o que mexeu no estoque do ERP no mesmo período sem ser
          compra nem venda (ajustes, perdas, trocas, transferências). A coluna “Entrada anterior” mostra a nota de antes e quanto dela foi vendido até a mais recente:
          o que não vendeu é o que restou.</p>
        <div className="table-wrap cards-sm"><table className="cf-analise">
          <thead><tr>
            <th>Produto</th><th className="r">Entrada anterior</th><th className="r">Restou na chegada</th><th className="r">Entrada mais recente</th>
            <th className="r">Vendido até a contagem</th><th className="r">Deveria ter</th><th className="r">Outras mov. (ERP)</th><th className="r">Esperada (ERP)</th><th className="r">Física</th><th className="r">Diferença</th>
          </tr></thead>
          <tbody>{[...itens].sort((a, b) => Math.abs(b.diferenca ?? 0) - Math.abs(a.diferenca ?? 0) || (b.vendido_qtd ?? -1) - (a.vendido_qtd ?? -1)).map(i => {
            const contado = i.qtd_fisica !== null
            const vsDeveria = contado && i.deveria_ter !== null && i.deveria_ter !== undefined ? (i.qtd_fisica as number) - i.deveria_ter : null
            return (
              <tr key={i.id}>
                <td data-label="Produto" className="cf-prod">{i.descricao}<small className="cf-sub">Cód. {i.idmercadoriavariacao}</small>{i.entradas_12m ? <small className="cf-sub">{int(i.entradas_12m)} entradas em 12 meses · {dec(i.qtd_entrada_12m ?? 0)} un.</small> : null}</td>
                <td data-label="Entrada anterior" className="r">{i.entrada_anterior_em ? <>
                  <span className="cf-nw">{data(i.entrada_anterior_em)} · +{dec(i.entrada_anterior_qtd ?? 0)}</span>
                  {i.saldo_antes_anterior !== null && i.saldo_antes_anterior !== undefined && <small className="cf-sub">tinha {dec(i.saldo_antes_anterior)} antes</small>}
                  {i.vendido_entre_entradas !== null && i.vendido_entre_entradas !== undefined && <small className="cf-sub">vendeu {dec(i.vendido_entre_entradas)} até a próxima</small>}
                </> : <span className="cf-sub">nenhuma em 12 meses</span>}</td>
                <td data-label="Restou na chegada" className="r">{i.saldo_antes_entrada === null || i.saldo_antes_entrada === undefined ? <span className="cf-sub">sem histórico</span> : <strong>{dec(i.saldo_antes_entrada)}</strong>}</td>
                <td data-label="Entrada mais recente" className="r">{i.data_entrada ? <><span className="cf-nw">{data(i.data_entrada)} · +{qtdTxt(i.qtd_recebida)}</span><small className="cf-sub">{i.nota ? `NF ${i.nota}` : ''}</small></> : '—'}</td>
                <td data-label="Vendido até a contagem" className="r"><Vendido i={i} /></td>
                <td data-label="Deveria ter" className="r">{i.deveria_ter === null || i.deveria_ter === undefined ? '—' : <><strong>{dec(i.deveria_ter)}</strong>{vsDeveria !== null && vsDeveria !== 0 && <small className={`cf-sub ${vsDeveria < 0 ? 'cf-txt-falta' : 'cf-txt-sobra'}`}>contou {difTxt(vsDeveria)}</small>}</>}</td>
                <td data-label="Outras mov. (ERP)" className="r">{i.outras_mov === null || i.outras_mov === undefined ? '—' : i.outras_mov === 0 ? '0' : <span className={i.outras_mov < 0 ? 'cf-txt-falta' : 'cf-txt-sobra'}>{difTxt(i.outras_mov)}</span>}</td>
                <td data-label="Esperada (ERP)" className="r">{contado ? qtdTxt(i.qtd_esperada) : '—'}</td>
                <td data-label="Física" className="r">{qtdTxt(i.qtd_fisica)}</td>
                <td data-label="Diferença" className={`r cf-dif ${i.situacao === 'falta' ? 'cf-txt-falta' : i.situacao === 'sobra' ? 'cf-txt-sobra' : ''}`}>{difTxt(i.diferenca)}</td>
              </tr>
            )
          })}</tbody>
          <tfoot><tr>
            <td data-label="">Total</td>
            <td data-label="Entrada anterior" className="r">{dec(itens.reduce((a, i) => a + (i.entrada_anterior_qtd ?? 0), 0))}</td>
            <td data-label="Restou na chegada" className="r">{dec(itens.reduce((a, i) => a + (i.saldo_antes_entrada ?? 0), 0))}</td>
            <td data-label="Entrada mais recente" className="r">{dec(itens.reduce((a, i) => a + (i.qtd_recebida ?? 0), 0))}</td>
            <td data-label="Vendido até a contagem" className="r">{dec(itens.reduce((a, i) => a + (i.vendido_qtd ?? 0), 0))}</td>
            <td data-label="Deveria ter" className="r">{dec(itens.reduce((a, i) => a + (i.deveria_ter ?? 0), 0))}</td>
            <td data-label="Outras mov. (ERP)" className="r">{difTxt(itens.reduce((a, i) => a + (i.outras_mov ?? 0), 0))}</td>
            <td data-label="Esperada (ERP)" className="r">{dec(itens.reduce((a, i) => a + (i.qtd_fisica !== null ? i.qtd_esperada ?? 0 : 0), 0))}</td>
            <td data-label="Física" className="r">{dec(itens.reduce((a, i) => a + (i.qtd_fisica ?? 0), 0))}</td>
            <td data-label="Diferença" className="r">{difTxt(itens.reduce((a, i) => a + (i.diferenca ?? 0), 0))}</td>
          </tr></tfoot>
        </table></div>
      </section>
    </div>
  )
}

function TopLista({ titulo, itens, nome, cor }: { titulo: string; itens: Item[]; nome: (i: Item) => string; cor: string }) {
  return (
    <section className="aud-card">
      <h3>{titulo}</h3>
      {itens.length === 0 ? <p className="hint">Nenhum produto.</p> : (
        <div className="cf-grafico"><ResponsiveContainer width="100%" height={Math.max(120, itens.length * 30)}>
          <BarChart data={itens.map(i => ({ nome: nome(i), v: Math.abs(i.diferenca ?? 0), valor: i.valor_diferenca }))} layout="vertical" margin={{ top: 0, right: 16, left: 0, bottom: 0 }}>
            <XAxis type="number" hide /><YAxis type="category" dataKey="nome" width={190} tickLine={false} axisLine={false} tick={{ fontSize: 12 }} />
            <Tooltip formatter={(v, _n, p) => [`${dec(Number(v))} un. · ${brl((p?.payload as { valor: number | null }).valor)}`, 'Diferença']} />
            <Bar dataKey="v" fill={cor} radius={[0, 4, 4, 0]} />
          </BarChart>
        </ResponsiveContainer></div>
      )}
    </section>
  )
}

const NOME_CAMPO: Record<string, string> = { qtd_fisica: 'Quantidade física', criacao: 'Conferência criada', finalizacao: 'Conferência finalizada', observacao: 'Observação da conferência', observacao_item: 'Observação do produto' }

function Historico({ alt, itens }: { alt: Alteracao[]; itens: Item[] }) {
  const nome = new Map(itens.map(i => [i.id, i.descricao ?? String(i.idmercadoriavariacao)]))
  if (!alt.length) return <Empty>Nenhuma alteração registrada.</Empty>
  return (
    <div className="table-wrap cards-sm"><table>
      <thead><tr><th>Quando</th><th>Quem</th><th>O quê</th><th>Produto</th><th className="r">Antes</th><th className="r">Depois</th><th>Motivo</th></tr></thead>
      <tbody>{alt.map(a => (
        <tr key={a.id}>
          <td data-label="Quando">{dataHora(a.em)}</td><td data-label="Quem">{a.por ?? '—'}</td><td data-label="O quê">{NOME_CAMPO[a.campo] ?? a.campo}</td>
          <td data-label="Produto">{a.item_id ? nome.get(a.item_id) ?? `Item ${a.item_id}` : '—'}</td>
          <td data-label="Antes" className="r">{a.anterior ?? '—'}</td><td data-label="Depois" className="r">{a.novo ?? '—'}</td><td data-label="Motivo">{a.motivo ?? '—'}</td>
        </tr>
      ))}</tbody>
    </table></div>
  )
}

// ───────────────────────────── Relatório ─────────────────────────────

type GrupoRel = { chave: string; conferidos: number; conformes: number; faltas: number; sobras: number; unidades_falta: number; unidades_sobra: number; valor: number; conformidade: number | null }
type Rel = {
  de: string; ate: string; indicadores: GrupoRel & { pendentes: number }; evolucao: GrupoRel[]; fornecedores: GrupoRel[]; grupos: GrupoRel[]; responsaveis_resumo: GrupoRel[]
  ranking: { id: number; descricao: string | null; codigobarras: string | null; vezes: number; divergencias: number; unidades_falta: number; unidades_sobra: number; valor: number; pct_divergencia: number; ultima_divergencia: string | null }[]
  itens: Item[]; itens_total: number; responsaveis: string[]
}

const PERIODOS = [
  { id: 'hoje', label: 'Hoje' }, { id: '7', label: '7 dias' }, { id: '15', label: '15 dias' }, { id: '30', label: '30 dias' },
  { id: 'semana', label: 'Semana atual' }, { id: 'semana_ant', label: 'Semana anterior' }, { id: 'mes', label: 'Mês atual' }, { id: 'mes_ant', label: 'Mês anterior' },
]
function intervalo(p: string, mesSel: string): [string, string] {
  const h = hoje(), [y, m] = h.split('-').map(Number)
  const dow = (new Date(h + 'T12:00:00Z').getUTCDay() + 6) % 7
  const fimMes = (yy: number, mm: number) => new Date(Date.UTC(yy, mm, 0)).toISOString().slice(0, 10)
  switch (p) {
    case 'hoje': return [h, h]
    case '7': return [somaDias(h, -6), h]
    case '15': return [somaDias(h, -14), h]
    case '30': return [somaDias(h, -29), h]
    case 'semana': return [somaDias(h, -dow), h]
    case 'semana_ant': return [somaDias(h, -dow - 7), somaDias(h, -dow - 1)]
    case 'mes_ant': { const yy = m === 1 ? y - 1 : y, mm = m === 1 ? 12 : m - 1; return [`${yy}-${String(mm).padStart(2, '0')}-01`, fimMes(yy, mm)] }
    case 'mes_sel': if (/^\d{4}-\d{2}$/.test(mesSel)) { const [yy, mm] = mesSel.split('-').map(Number); return [`${mesSel}-01`, fimMes(yy, mm)] } return [`${h.slice(0, 7)}-01`, h]
    default: return [`${h.slice(0, 7)}-01`, h]
  }
}
/** Período anterior equivalente (mesmo tamanho, logo antes); para mês inteiro, o mês anterior. */
function anterior(de: string, ate: string): [string, string] {
  if (de.endsWith('-01')) {
    const [y, m] = de.split('-').map(Number), fim = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
    if (ate === fim || ate.slice(0, 7) === de.slice(0, 7)) { const yy = m === 1 ? y - 1 : y, mm = m === 1 ? 12 : m - 1; return [`${yy}-${String(mm).padStart(2, '0')}-01`, new Date(Date.UTC(yy, mm, 0)).toISOString().slice(0, 10)] }
  }
  const dias = Math.round((Date.parse(ate) - Date.parse(de)) / 86400_000) + 1
  return [somaDias(de, -dias), somaDias(de, -1)]
}

export function RelatorioConferencia() {
  const [p, setP] = useParam('periodo', 'mes'), [mesSel, setMesSel] = useParam('mes', hoje().slice(0, 7))
  const [deQ, setDeQ] = useParam('de'), [ateQ, setAteQ] = useParam('ate')
  const [forn, setForn] = useParam('fornecedor'), [grupo, setGrupo] = useParam('grupo'), [resp, setResp] = useParam('responsavel')
  const [sit, setSit] = useParam('situacao'), [status, setStatus] = useParam('status'), [prod, setProd] = useParam('produto')
  const [comparar, setComparar] = useParam('comparar')
  const [cde] = useParam('cde'), [cateQ, setCateQ] = useParam('cate')
  const set = useParamsSet()
  const [de, ate] = p === 'livre' && deQ && ateQ ? [deQ, ateQ] : intervalo(p, mesSel)
  const filtros = new URLSearchParams({ de, ate })
  if (forn) filtros.set('fornecedor', forn); if (grupo) filtros.set('grupo', grupo); if (resp) filtros.set('responsavel', resp)
  if (sit) filtros.set('situacao', sit); if (status) filtros.set('status', status); if (prod) filtros.set('produto', prod)
  const { data: r, error, loading, reload } = useApi<Rel>(`dash/cf-relatorio?${filtros}`)
  const [pde, pate] = comparar === 'livre' && cde && cateQ ? [cde, cateQ] : anterior(de, ate)
  const fc = new URLSearchParams(filtros); fc.set('de', pde); fc.set('ate', pate)
  const { data: rc } = useApi<Rel>(comparar ? `dash/cf-relatorio?${fc}` : null)
  const { data: op } = useApi<Opcoes>('dash/cf-opcoes')
  const [ordem, setOrdem] = useState<{ col: keyof Item | 'diferenca'; dir: 1 | -1 }>({ col: 'contado_em', dir: -1 })
  const linhas = useMemo(() => {
    const l = [...(r?.itens ?? [])]
    l.sort((a, b) => { const x = a[ordem.col], y = b[ordem.col]; if (x === y) return 0; if (x === null || x === undefined) return 1; if (y === null || y === undefined) return -1; return (x > y ? 1 : -1) * ordem.dir })
    return l
  }, [r, ordem])
  const th = (col: keyof Item, label: string, cls = '') => (
    <th className={cls} aria-sort={ordem.col === col ? (ordem.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="cf-th" onClick={() => setOrdem(o => ({ col, dir: o.col === col ? (o.dir === 1 ? -1 : 1) : 1 }))}>{label}{ordem.col === col ? (ordem.dir === 1 ? ' ▲' : ' ▼') : ''}</button>
    </th>
  )
  const periodoTxt = `${data(de + 'T12:00')} a ${data(ate + 'T12:00')}`
  const ind = r?.indicadores, indc = rc?.indicadores
  const delta = (a: number | null | undefined, b: number | null | undefined, inverso = false, fmt: (n: number) => string = int) => {
    if (!comparar || a === null || a === undefined || b === null || b === undefined) return null
    const d = a - b; if (d === 0) return <span className="cf-sub"> · igual ao período anterior</span>
    const bom = inverso ? d < 0 : d > 0
    return <span className={`cf-sub ${bom ? 'cf-txt-bom' : 'cf-txt-falta'}`}> · {d > 0 ? '+' : ''}{fmt(d)} vs. anterior</span>
  }
  const recorrentes = useMemo(() => {
    if (!r || !rc) return []
    const antes = new Set(rc.ranking.map(x => x.id))
    return r.ranking.filter(x => antes.has(x.id))
  }, [r, rc])

  return (
    <>
      <PageHead section="Estoque" title="Relatório de conferência física" tabs={<SubAbas />}
        actions={<button type="button" className="btn secondary" onClick={() => window.print()} data-exportar="nao"><Printer size={16} aria-hidden /> Imprimir</button>}>
        Todas as contagens do período, pela data em que cada produto foi contado. Indicadores, gráficos e tabelas seguem os filtros. Os botões Excel e PDF exportam o
        que está na tela: para exportar só as divergências ou só os conformes, escolha a situação antes.
      </PageHead>
      <div className="toolbar cf-rel-filtros" data-exportar="nao">
        <Tabs label="Período" value={p} onChange={v => set({ periodo: v, de: null, ate: null })} options={[...PERIODOS, { id: 'mes_sel', label: 'Mês' }, { id: 'livre', label: 'Personalizado' }]} />
        {p === 'mes_sel' && <label className="field-inline">Mês <input className="input" type="month" value={mesSel} onChange={e => setMesSel(e.target.value)} /></label>}
        {p === 'livre' && <>
          <label className="field-inline">De <input className="input" type="date" value={deQ || de} max={ateQ || ate} onChange={e => { setDeQ(e.target.value); if (!ateQ) setAteQ(ate) }} /></label>
          <label className="field-inline">Até <input className="input" type="date" value={ateQ || ate} min={deQ || de} onChange={e => { setAteQ(e.target.value); if (!deQ) setDeQ(de) }} /></label>
        </>}
      </div>
      <div className="toolbar cf-rel-filtros" data-exportar="nao">
        <select className="input cf-sel" value={forn} onChange={e => setForn(e.target.value)} aria-label="Fornecedor"><option value="">Todos os fornecedores</option>{op?.fornecedores.map(f => <option key={f.id} value={f.id}>{f.nome}</option>)}</select>
        <select className="input cf-sel" value={grupo} onChange={e => setGrupo(e.target.value)} aria-label="Categoria"><option value="">Todas as categorias</option>{op?.grupos.map(g => <option key={g.id} value={g.nome}>{g.nome}</option>)}</select>
        <select className="input cf-sel" value={resp} onChange={e => setResp(e.target.value)} aria-label="Responsável"><option value="">Todos os responsáveis</option>{r?.responsaveis.map(x => <option key={x}>{x}</option>)}</select>
        <select className="input cf-sel" value={sit} onChange={e => setSit(e.target.value)} aria-label="Situação do produto">
          <option value="">Todas as situações</option><option value="divergencia">Só divergências</option><option value="falta">Falta</option><option value="sobra">Sobra</option><option value="conforme">Conforme</option><option value="pendente">Pendente</option><option value="observacao">Com observação</option>
        </select>
        <select className="input cf-sel" value={status} onChange={e => setStatus(e.target.value)} aria-label="Situação da conferência">
          <option value="">Conferências em qualquer situação</option>{(Object.keys(NOME_STATUS) as Status[]).map(s => <option key={s} value={s}>{NOME_STATUS[s]}</option>)}
        </select>
        <input className="input cf-sel" value={prod} onChange={e => setProd(e.target.value.replace(/\D/g, ''))} placeholder="Código do produto" aria-label="Código do produto" inputMode="numeric" />
        <select className="input cf-sel" value={comparar} onChange={e => set({ comparar: e.target.value || null })} aria-label="Comparar com">
          <option value="">Sem comparação</option><option value="anterior">Comparar com o período anterior</option><option value="livre">Comparar com outro período</option>
        </select>
        {comparar === 'livre' && <>
          <label className="field-inline">De <input className="input" type="date" value={cde} onChange={e => set({ cde: e.target.value })} /></label>
          <label className="field-inline">Até <input className="input" type="date" value={cateQ} onChange={e => setCateQ(e.target.value)} /></label>
        </>}
      </div>
      <p className="hint">Período: {periodoTxt}{comparar && rc ? ` · comparado com ${data(pde + 'T12:00')} a ${data(pate + 'T12:00')}` : ''}. Gerado em {new Date().toLocaleString('pt-BR', { timeZone: 'America/Belem' })}.</p>
      {error ? <ErrorState message={error} onRetry={reload} /> : !r || !ind ? <Loading rows={8} /> : (
        <div aria-busy={loading || undefined}>
          <div className="metrics cf-metrics">
            <Metric icon={<ClipboardList size={18} />} label="Produtos conferidos" value={int(ind.conferidos)} detail={<>{int(ind.pendentes)} pendentes em conferências do período{delta(ind.conferidos, indc?.conferidos)}</>} />
            <Metric icon={<CheckCircle2 size={18} />} tone="green" label="Conformidade" value={ind.conformidade === null ? '—' : pct(ind.conformidade)} detail={<>{int(ind.conformes)} conformes{delta(ind.conformidade, indc?.conformidade, false, n => `${dec(n)} p.p.`)}</>} />
            <Metric icon={<TrendingDown size={18} />} tone="red" label="Falta" value={`${int(ind.faltas)} produtos`} detail={<>{dec(ind.unidades_falta)} unidades{delta(ind.faltas, indc?.faltas, true)}</>} />
            <Metric icon={<TrendingUp size={18} />} tone="gold" label="Sobra" value={`${int(ind.sobras)} produtos`} detail={<>{dec(ind.unidades_sobra)} unidades{delta(ind.sobras, indc?.sobras, true)}</>} />
            <Metric icon={<Scale size={18} />} tone="blue" label="Valor das divergências" value={brl(ind.valor)} detail={<>Diferença × custo médio{delta(ind.valor, indc?.valor, false, n => brl(n))}</>} />
          </div>

          {r.evolucao.length > 0 && (
            <section className="aud-card cf-bloco">
              <h3>Evolução das divergências e da conformidade</h3>
              <div className="cf-grafico"><ResponsiveContainer width="100%" height={260}>
                <ComposedChart data={r.evolucao.map(e => ({ dia: data(e.chave + 'T12:00').slice(0, 5), faltas: e.faltas, sobras: e.sobras, conf: e.conformidade }))} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid vertical={false} stroke="#e6ebee" /><XAxis dataKey="dia" tickLine={false} axisLine={false} />
                  <YAxis yAxisId="q" allowDecimals={false} tickLine={false} axisLine={false} width={36} />
                  <YAxis yAxisId="p" orientation="right" domain={[0, 100]} tickFormatter={v => `${v}%`} tickLine={false} axisLine={false} width={44} />
                  <Tooltip formatter={(v, n) => n === 'conf' ? [pct(Number(v)), 'Conformidade'] : [int(Number(v)), n === 'faltas' ? 'Faltas' : 'Sobras']} />
                  <Bar yAxisId="q" dataKey="faltas" stackId="d" fill={COR_GRAFICO.falta} />
                  <Bar yAxisId="q" dataKey="sobras" stackId="d" fill={COR_GRAFICO.sobra} radius={[4, 4, 0, 0]} />
                  <Line yAxisId="p" type="monotone" dataKey="conf" stroke="#0b7f89" strokeWidth={2} dot={{ r: 3 }} />
                </ComposedChart>
              </ResponsiveContainer></div>
            </section>
          )}

          <div className="cf-duas">
            <TabelaGrupo titulo="Fornecedores com mais divergências" linhas={r.fornecedores} anterior={rc?.fornecedores} />
            <TabelaGrupo titulo="Categorias com mais divergências" linhas={r.grupos} anterior={rc?.grupos} />
          </div>

          <section className="aud-card cf-bloco">
            <h3>Ranking de divergências por produto</h3>
            {comparar && rc && <p className="hint">{recorrentes.length ? `${recorrentes.length} produto(s) tiveram divergência nos dois períodos (marcados como recorrentes).` : 'Nenhum produto teve divergência nos dois períodos.'}</p>}
            {r.ranking.length === 0 ? <p className="hint">Nenhuma divergência no período.</p> : (
              <div className="table-wrap cards-sm"><table>
                <thead><tr><th>Código</th><th>Produto</th><th className="r">Vezes conferido</th><th className="r">Com divergência</th><th className="r">% divergência</th><th className="r">Unid. em falta</th><th className="r">Unid. em sobra</th><th className="r">Valor</th><th>Última divergência</th></tr></thead>
                <tbody>{r.ranking.map(x => (
                  <tr key={x.id}>
                    <td data-label="Código" className="cf-cod">{x.id}<small className="cf-sub">{x.codigobarras ?? ''}</small></td>
                    <td data-label="Produto">{x.descricao}{recorrentes.some(y => y.id === x.id) && <small className="cf-sub cf-txt-falta">recorrente</small>}</td>
                    <td data-label="Vezes conferido" className="r">{int(x.vezes)}</td><td data-label="Com divergência" className="r">{int(x.divergencias)}</td>
                    <td data-label="% divergência" className="r">{pct(x.pct_divergencia)}</td>
                    <td data-label="Unid. em falta" className="r cf-txt-falta">{dec(x.unidades_falta)}</td><td data-label="Unid. em sobra" className="r cf-txt-sobra">{dec(x.unidades_sobra)}</td>
                    <td data-label="Valor" className="r">{brl(x.valor)}</td><td data-label="Última divergência">{dataHora(x.ultima_divergencia)}</td>
                  </tr>))}</tbody>
              </table></div>
            )}
          </section>

          <section className="aud-card cf-bloco">
            <h3>Contagens do período{sit ? ` · ${sit === 'divergencia' ? 'só divergências' : NOME_SIT[sit as Situacao] ?? sit}` : ''}</h3>
            <p className="hint">{int(r.itens_total)} linhas{r.itens_total > r.itens.length ? ` (mostrando ${int(r.itens.length)})` : ''}. Clique no título da coluna para ordenar.</p>
            {linhas.length === 0 ? <p className="hint">Nenhuma contagem com esses filtros.</p> : (
              <div className="table-wrap cards-sm"><table className="cf-tabela">
                <thead><tr>
                  {th('contado_em', 'Data e responsável')}{th('descricao', 'Produto')}{th('fornecedor', 'Fornecedor')}{th('nota', 'Nota fiscal')}
                  {th('vendido_qtd', 'Vendido', 'r')}{th('qtd_esperada', 'Esperada', 'r')}{th('qtd_fisica', 'Física', 'r')}{th('diferenca', 'Diferença', 'r')}{th('valor_diferenca', 'Valor', 'r')}{th('observacao', 'Observação')}{th('situacao', 'Situação')}
                </tr></thead>
                <tbody>{linhas.map(i => (
                  <tr key={i.id} className={`cf-tr-${i.situacao}`}>
                    <td data-label="Data e responsável" title={`Conferência: ${i.titulo}`}><span className="cf-nw">{dataHora(i.contado_em)}</span><small className="cf-sub">{i.contado_por ?? '—'}</small></td>
                    <td data-label="Produto">{i.descricao}<small className="cf-sub">Cód. {i.idmercadoriavariacao}{i.codigobarras ? ` · EAN ${i.codigobarras}` : ''}</small></td><td data-label="Fornecedor">{i.fornecedor ?? '—'}</td>
                    <td data-label="Nota fiscal">{i.nota ? `NF ${i.nota}` : '—'}</td>
                    <td data-label="Vendido" className="r">{i.vendido_qtd === null || i.vendido_qtd === undefined ? '—' : dec(i.vendido_qtd)}</td>
                    <td data-label="Qtd. esperada" className="r">{qtdTxt(i.qtd_esperada)}</td><td data-label="Qtd. física" className="r">{qtdTxt(i.qtd_fisica)}</td>
                    <td data-label="Diferença" className={`r ${i.situacao === 'falta' ? 'cf-txt-falta' : i.situacao === 'sobra' ? 'cf-txt-sobra' : ''}`}>{difTxt(i.diferenca)}</td>
                    <td data-label="Valor" className="r cf-nw">{i.valor_diferenca === null ? '—' : brl(i.valor_diferenca)}</td>
                    <td data-label="Observação" className="cf-obs">{i.observacao ? <>{i.observacao}<small className="cf-sub">{i.observacao_por ?? ''}</small></> : '—'}</td>
                    <td data-label="Situação"><Situ s={i.situacao} /></td>
                  </tr>))}</tbody>
                <tfoot><tr>
                  <td data-label="">Total</td><td data-label="">{int(linhas.length)} contagens</td><td data-label="" /><td data-label="" />
                  <td data-label="Vendido" className="r">{dec(linhas.reduce((s, i) => s + (i.vendido_qtd ?? 0), 0))}</td>
                  <td data-label="Qtd. esperada" className="r">{dec(linhas.reduce((s, i) => s + (i.qtd_esperada ?? 0), 0))}</td>
                  <td data-label="Qtd. física" className="r">{dec(linhas.reduce((s, i) => s + (i.qtd_fisica ?? 0), 0))}</td>
                  <td data-label="Diferença" className="r">{difTxt(linhas.reduce((s, i) => s + (i.diferenca ?? 0), 0))}</td>
                  <td data-label="Valor" className="r">{brl(linhas.reduce((s, i) => s + (i.valor_diferenca ?? 0), 0))}</td><td data-label="">{int(linhas.filter(i => i.observacao).length)} com observação</td><td data-label="" />
                </tr></tfoot>
              </table></div>
            )}
          </section>
          {r.responsaveis_resumo.length > 0 && <TabelaGrupo titulo="Por responsável" linhas={r.responsaveis_resumo} />}
        </div>
      )}
    </>
  )
}

function TabelaGrupo({ titulo, linhas, anterior }: { titulo: string; linhas: GrupoRel[]; anterior?: GrupoRel[] }) {
  const ant = new Map((anterior ?? []).map(a => [a.chave, a]))
  return (
    <section className="aud-card cf-bloco">
      <h3>{titulo}</h3>
      {linhas.length === 0 ? <p className="hint">Sem contagens.</p> : (
        <div className="table-wrap"><table>
          <thead><tr><th>Nome</th><th className="r">Conferidos</th><th className="r">Faltas / sobras</th><th className="r">Conformidade</th>{anterior && <th className="r">Período anterior</th>}<th className="r">Valor</th></tr></thead>
          <tbody>{linhas.slice(0, 15).map(l => {
            const a = ant.get(l.chave)
            return (
              <tr key={l.chave}>
                <td>{l.chave}</td><td className="r">{int(l.conferidos)}</td><td className="r cf-nw"><span className="cf-txt-falta">{int(l.faltas)}</span> / <span className="cf-txt-sobra">{int(l.sobras)}</span></td>
                <td className="r">{l.conformidade === null ? '—' : pct(l.conformidade)}</td>
                {anterior && <td className="r">{a?.conformidade === null || a?.conformidade === undefined ? '—' : pct(a.conformidade)}</td>}
                <td className="r cf-nw">{brl(l.valor)}</td>
              </tr>
            )
          })}</tbody>
        </table></div>
      )}
    </section>
  )
}
