// Log de modificações dos itens: cada mudança de saldo (venda, entrada, saída, ajuste, devolução, ajuste de lote) e de preço,
// com quem lançou, data e hora, documento, saldo antes e depois e valor. Usado na ficha do item (aba Log) e na
// página Log de movimentações (todos os itens, com filtros).

import { useEffect, useState } from 'react'
import { api } from './api'
import { brl, dec } from './format'
import { ItemLink } from './ProdutoPainel'
import { Empty, ErrorState, Loading } from './ui'

export type Mov = {
  id: string; origem: 'estoque' | 'preco' | 'lote'; datahora: string; idmercadoriavariacao: number; produto: string | null; tipo: string; operacao: string; cancelado: boolean | null
  antes: number | null; depois: number | null; quantidade: number | null; iddocumento: number | null; documento: string | null
  idusuario: number | null; usuario: string | null; idpessoa: number | null; pessoa: string | null; valor: number | null; vendedora: string | null; registros: number | null
  /** Lote(s) envolvidos (ajuste de lote ou movimento com lote informado no ERP). */
  lote?: string | null
  modelo?: string | null; custo_unit?: number | null; valor_custo?: number | null
  /** Mudança de preço: estoque no momento e o valor desse estoque no preço antigo e no novo. */
  estoque_momento?: number | null; valor_estoque_antes?: number | null; valor_estoque_depois?: number | null
  /** Lançamento feito à mão (ajuste, lançamento manual, implantação, ajuste de lote, saldo sem documento). */
  manual?: boolean; alerta?: Alerta | null
  /** Grupo de ajuste: lançamentos manuais do mesmo produto (e do cadastro B.O dele) em sequência, até 2 h entre um e outro. */
  grupo?: string | null; grupo_lancamentos?: number | null; grupo_inicio?: string | null; grupo_fim?: string | null
  grupo_liquido?: number | null; grupo_saiu?: number | null; grupo_entrou?: number | null; grupo_valor?: number | null
  grupo_itens?: number | null; grupo_bo?: boolean | null; grupo_liquido_bo?: number | null; item_bo?: boolean | null
}
export type Alerta = 'compensado' | 'saida_sem_par' | 'entrada_sem_par' | 'sem_documento'
export type ResumoManual = {
  manuais: number; grupos?: number; compensados: number; sem_documento: number
  saidas_sem_par: number; saidas_sem_par_qtd: number; saidas_sem_par_valor: number
  entradas_sem_par: number; entradas_sem_par_qtd: number; entradas_sem_par_valor: number
  por_usuario: { usuario: string; idusuario: number | null; lancamentos: number; compensados: number; saidas: number; saidas_qtd: number; saidas_valor: number; entradas: number; entradas_qtd: number; entradas_valor: number }[]
}
export type RespLog = { linhas: Mov[]; total: number; manuais?: ResumoManual | null }

/** O que cada alerta de lançamento manual quer dizer. */
export const ALERTAS: Record<Alerta, { nome: string; cls: string; texto: string }> = {
  compensado: { nome: 'Compensado', cls: 'good', texto: 'Os lançamentos manuais deste produto feitos em sequência se anulam (troca de lote, correção ou passagem para o cadastro B.O): o estoque não perdeu nada.' },
  saida_sem_par: { nome: 'Falta no ajuste', cls: 'bad', texto: 'Os lançamentos manuais deste produto tiraram mais do que puseram de volta. Confirme o motivo (avaria, vencimento, consumo, perda); sem motivo registrado, pode ser desvio.' },
  entrada_sem_par: { nome: 'Sobra sem nota', cls: 'warn', texto: 'Os lançamentos manuais deste produto puseram mais do que tiraram, sem nota. Confira a origem (sobra de contagem, compra sem nota); entrada sem origem pode encobrir venda sem registro.' },
  sem_documento: { nome: 'Sem documento', cls: 'bad', texto: 'O saldo mudou sem nenhum documento no ERP. Investigue quem alterou.' },
}

export const TIPOS_LOG: { id: string; nome: string; cls: string }[] = [
  { id: 'venda', nome: 'Venda', cls: 'info' },
  { id: 'entrada', nome: 'Entrada (compra)', cls: 'good' },
  { id: 'devolucao', nome: 'Devolução', cls: 'warn' },
  { id: 'ajuste', nome: 'Ajuste de estoque', cls: 'bad' },
  { id: 'ajuste_lote', nome: 'Ajuste de lote', cls: 'warn' },
  { id: 'outra_entrada', nome: 'Outra entrada', cls: 'good' },
  { id: 'outra_saida', nome: 'Outra saída', cls: 'bad' },
  { id: 'implantacao', nome: 'Implantação', cls: 'neutral' },
  { id: 'preco', nome: 'Preço', cls: 'neutral' },
  { id: 'outro', nome: 'Outro', cls: 'neutral' },
]
const tipoDe = (t: string) => TIPOS_LOG.find(x => x.id === t) ?? { id: t, nome: t, cls: 'neutral' }

export const quando = (v: string) => {
  const d = new Date(v)
  return { data: d.toLocaleDateString('pt-BR', { timeZone: 'America/Belem' }), hora: d.toLocaleTimeString('pt-BR', { timeZone: 'America/Belem', hour: '2-digit', minute: '2-digit', second: '2-digit' }) }
}
const sinal = (n: number | null) => n === null ? '—' : `${n > 0 ? '+' : ''}${dec(n)}`

const hm = (v: string) => quando(v).hora.slice(0, 5)
/** O ajuste do qual o lançamento faz parte, em palavras: o que saiu, o que entrou e o que sobrou ou faltou. */
function descreverGrupo(m: Mov) {
  const n = m.grupo_lancamentos ?? 1, liq = m.grupo_liquido ?? 0
  const janela = n > 1 && m.grupo_inicio && m.grupo_fim ? `${n} lançamentos entre ${hm(m.grupo_inicio)} e ${hm(m.grupo_fim)}` : 'lançamento isolado'
  const movs = `saíram ${dec(m.grupo_saiu ?? 0)}, entraram ${dec(m.grupo_entrou ?? 0)}`
  const bo = m.grupo_bo && (m.grupo_itens ?? 1) > 1 ? ` · ${dec(Math.max(m.grupo_liquido_bo ?? 0, 0))} un. passaram para o cadastro B.O (avaria/vencido)` : ''
  if (m.item_bo && liq < 0 && !(m.grupo_itens && m.grupo_itens > 1)) return `Baixa do cadastro B.O (${janela}): ${movs}. Produto avariado ou vencido saiu do estoque, faltam ${dec(-liq)} un. (${brl(m.grupo_valor ?? null)} a custo). Confirme o descarte.`
  if (liq === 0) return `Ajuste com ${janela}: ${movs}, saldo líquido zero${bo}.`
  return liq < 0
    ? `Ajuste com ${janela}: ${movs}${bo}. Faltam ${dec(-liq)} un. (${brl(m.grupo_valor ?? null)} a custo).`
    : `Ajuste com ${janela}: ${movs}${bo}. Sobram ${dec(liq)} un. sem nota (${brl(m.grupo_valor ?? null)} a custo).`
}

/** Uma linha do log, para a tabela (célula a célula). */
export function celulas(m: Mov, comProduto: boolean) {
  const t = tipoDe(m.tipo), q = quando(m.datahora), preco = m.origem === 'preco'
  return {
    quando: <><span className="title">{q.data}</span><small>{q.hora}</small></>,
    operacao: <div className="log-cel">
      <span className={`pill ${t.cls}`}>{t.nome}</span>{m.cancelado && <span className="pill neutral" style={{ marginLeft: 4 }}>cancelado</span>}
      <small>{m.operacao}{m.documento ? ` · ${m.documento}` : ''}</small>
      {m.lote && m.origem !== 'lote' && m.tipo !== 'ajuste_lote' && <small>lote {m.lote}</small>}
      {m.pessoa && <small>{m.pessoa}</small>}
      {m.alerta && <span className={`pill ${ALERTAS[m.alerta].cls}`} title={ALERTAS[m.alerta].texto} style={{ marginTop: 4 }}>{ALERTAS[m.alerta].nome}</span>}
      {m.grupo && <small className={m.alerta === 'compensado' ? undefined : 'log-alerta'}>{descreverGrupo(m)}</small>}
      {(m.alerta === 'saida_sem_par' || m.alerta === 'entrada_sem_par' || m.alerta === 'sem_documento') && <small className="log-alerta">{ALERTAS[m.alerta].texto}</small>}
    </div>,
    produto: comProduto ? <ItemLink id={m.idmercadoriavariacao}>{m.produto ?? `Item ${m.idmercadoriavariacao}`}</ItemLink> : null,
    movimento: preco
      ? <div className="log-cel"><b>{brl(m.depois)}</b><small>preço antes {brl(m.antes)}</small>
        {m.estoque_momento !== null && m.estoque_momento !== undefined && <>
          <small>estoque no momento: {dec(m.estoque_momento)} un. (antes e depois iguais)</small>
          <small title="Estoque no momento × preço de venda">valor do estoque {brl(m.valor_estoque_antes ?? null)} → {brl(m.valor_estoque_depois ?? null)}</small>
        </>}</div>
      : <div className="log-cel"><b className={m.quantidade !== null && m.quantidade < 0 ? 'down' : 'up'}>{sinal(m.quantidade)} un.</b><small>{m.origem === 'lote' ? 'saldo do lote' : 'saldo'} {dec(m.antes)} → {dec(m.depois)}</small>{(m.registros ?? 1) > 1 && <small title="O ERP grava um registro por bipe ou alteração; aqui eles aparecem somados.">{m.registros} lançamentos no ERP</small>}</div>,
    valor: m.valor !== null ? brl(m.valor)
      : m.manual && m.valor_custo ? <div className="log-cel"><span>{brl(m.valor_custo)}</span><small>a custo ({brl(m.custo_unit ?? null)}/un.)</small></div>
        : <span className="muted">—</span>,
    quem: m.usuario ? <>{m.usuario}{m.vendedora && m.vendedora !== m.usuario && <small>vendedora: {m.vendedora}</small>}</> : <span className="muted">{preco ? 'ainda não lido do ERP' : '—'}</span>,
  }
}

/** Log de um item, mais recente primeiro, carregando de 30 em 30. */
export function LogItem({ variacao }: { variacao: number }) {
  const [linhas, setLinhas] = useState<Mov[]>([])
  const [total, setTotal] = useState<number | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [carregando, setCarregando] = useState(false)
  const carregar = async (offset: number) => {
    setCarregando(true); setErro(null)
    try {
      const r = await api<RespLog>(`dash/log?variacao=${variacao}&limit=30&offset=${offset}`)
      setLinhas(l => offset ? [...l, ...r.linhas] : r.linhas); setTotal(r.total)
    } catch (e) { setErro(e instanceof Error ? e.message : String(e)) } finally { setCarregando(false) }
  }
  useEffect(() => { setLinhas([]); setTotal(null); carregar(0) }, [variacao]) // eslint-disable-line react-hooks/exhaustive-deps
  if (erro) return <ErrorState message={erro} onRetry={() => carregar(linhas.length)} />
  if (total === null) return <Loading rows={6} />
  if (!linhas.length) return <Empty>Nenhuma movimentação registrada para este item.</Empty>
  return (
    <>
      <p className="hint">Cada mudança de saldo, de lote e de preço do item, da mais recente para a mais antiga: quem lançou no ERP, quando, o documento e o saldo antes e depois. Quando o ERP registra um item várias vezes no mesmo documento (cada unidade bipada, por exemplo), aparece uma linha só com o total.</p>
      <div className="table-wrap cards-sm"><table>
        <caption className="sr-only">Log de modificações do item</caption>
        <thead><tr><th>Quando</th><th>Operação</th><th className="r">Movimento</th><th className="r">Valor</th><th>Quem lançou</th></tr></thead>
        <tbody>{linhas.map(m => { const c = celulas(m, false); return (
          <tr key={m.id}>
            <td data-label="Quando">{c.quando}</td>
            <td data-label="Operação" className="col-op">{c.operacao}</td>
            <td className="r" data-label="Movimento">{c.movimento}</td>
            <td className="r money" data-label="Valor">{c.valor}</td>
            <td data-label="Quem lançou">{c.quem}</td>
          </tr>) })}</tbody>
      </table></div>
      <div className="pager"><span>{linhas.length} de {total.toLocaleString('pt-BR')} registros</span>
        {linhas.length < total && <button type="button" className="btn secondary" disabled={carregando} onClick={() => carregar(linhas.length)}>{carregando ? 'Carregando…' : 'Mostrar mais'}</button>}
      </div>
    </>
  )
}
