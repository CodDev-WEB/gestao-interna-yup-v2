// Conferência de recebimento: a nota inteira auditada no ato do recebimento, a partir do XML da NF-e.
// Lista de conferências → detalhe com etapas, achados (o que está errado, por que importa e como corrigir), contagem
// (recebido, avariado, físico × sistema), custo correto com a bonificação, preço/markup, lotes e o lançamento no ERP.
// O documento de auditoria sai pelos botões Excel/PDF do topo (lêem a tela inteira).

import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Boxes, FileText, CircleAlert, ClipboardCheck, FileUp, Gift, Link2, Lock, LockOpen, Percent, Printer, EyeOff, Receipt, Save, Search, Settings, Tag, Trash2, TrendingDown, TriangleAlert, Truck } from 'lucide-react'
import { api, useApi } from '../api'
import { brl, dec, int, pct } from '../format'
import { Empty, ErrorState, Loading, Metric, PageHead, useParam } from '../ui'
import { baixarFolhaConferencia } from '../folhaConferencia'

type Lote = { lote: string; qtd: number | null; validade: string | null; nota: string; bonificacao: boolean }
type Cont = { recebido: number | null; avariado: number | null; fisico: number | null; observacao: string; contado_por: string | null; contado_em: string }
type Reajuste = {
  lancado_em: string | null; antes: number | null; depois: number | null; alterado_em: string | null; alterado_por: string | null; alteracoes: number
  dias_apos_lancamento: number | null; antes_ref_pct: number | null; depois_ref_pct: number | null
  situacao: 'aguardando_lancamento' | 'ok_sem_reajuste' | 'nao_reajustado' | 'reajustado_ok' | 'reajustado_abaixo' | 'reajustado_acima' | 'baixou_preco' | 'sem_preco' | 'sem_referencia'
}
const SITUACAO_PRECO: Record<Reajuste['situacao'], { label: string; tom: 'good' | 'bad' | 'warn' | 'neutral' }> = {
  aguardando_lancamento: { label: 'Aguardando lançamento', tom: 'neutral' },
  ok_sem_reajuste: { label: 'Certo: preço já cobria', tom: 'good' },
  reajustado_ok: { label: 'Certo: reajustado', tom: 'good' },
  reajustado_acima: { label: 'Reajustado acima da ref.', tom: 'warn' },
  nao_reajustado: { label: 'Não reajustou', tom: 'bad' },
  reajustado_abaixo: { label: 'Reajuste abaixo da ref.', tom: 'bad' },
  baixou_preco: { label: 'Preço baixado', tom: 'bad' },
  sem_preco: { label: 'Sem preço', tom: 'bad' },
  sem_referencia: { label: 'Sem referência', tom: 'neutral' },
}
const pctRef = (v: number | null) => v === null ? '' : Math.abs(v) < 1 ? 'na referência' : `${v > 0 ? '+' : '−'}${Math.abs(v).toFixed(1).replace('.', ',')}% da ref.`
type Item = {
  chave: string; cprod: string; ean: string | null; emit_cnpj: string; descricao_nota: string; unidade: string; notas: string[]
  idmercadoriavariacao: number | null; produto: string | null; vinculo: 'ean' | 'manual' | 'erp' | null; fator: number; fator_origem: string
  qtd_faturada_nota: number; qtd_bonificada_nota: number; qtd_faturada: number; qtd_bonificada: number; qtd_total: number
  valor_faturado: number; valor_bonificado: number; custo_nota: number | null; custo_correto: number; desconto_bonif_pct: number | null; so_bonificado: boolean; mesmo_produto: boolean
  lotes: Lote[]; estoque_sistema: number | null; custo_medio: number | null; custo_medio_antes: number | null; novo_custo_medio: number | null; venda_dia: number; classe: string | null
  lancado: boolean; qtd_lancada: number; custo_lancado: number | null; lotes_lancados: string[]; validades_lancadas: string[]; sistema_sem_nota: number | null; estoque_antes: number | null; sistema_contagem: number | null; contagem_apos_lancamento: boolean
  preco_historico: { data: string; de: number; para: number; usuario: string | null }[]; preco_desde: string | null; preco_motivo: string | null; preco_dif_ref: number | null; preco_dif_ref_pct: number | null
  setor: string | null; markup_alvo: number | null; markup_origem: string | null; preco_venda: number | null; preco_ref: number | null; markup_atual: number | null; margem_real_pct: number | null; deixa_de_ganhar: number
  reajuste?: Reajuste | null
  ultimas_compras: { data: string; numero: string | null; custo: number; qtd: number }[]; menor_custo: number | null; pago_a_mais: number
  avaria?: { devolucao_id: number; status: string | null; quantidade: number; motivo: string } | null
  contagem: Cont | null; dif_fornecedor: number | null; dif_estoque: number | null; valor_dif_estoque: number | null; ajuste: number | null; sistema_gravado?: number | null; sistema_conferido_hist?: boolean; vendas_antes_contagem?: number | null; vendas_depois_contagem?: number | null; ajuste_avaria?: number | null; ajuste_fisico?: number | null; esperado_depois: number | null; sistema_depois: number | null
  nivel: 'erro' | 'atencao' | 'ok'
}
type Achado = { nivel: 'erro' | 'atencao' | 'info'; codigo: string; texto: string; item?: string; impacto?: number; acao?: string }
type Nota = {
  id: number; chave: string; numero: string; serie: string | null; emissao: string | null; saida: string | null; natureza: string; bonificacao: boolean
  emit: { cnpj: string | null; nome: string | null }; dest: { cnpj: string | null; nome: string | null }; pedido: string | null; autorizada: boolean; protocolo: string | null
  total: { vprod: number; vdesc: number; vst: number; vipi: number; vfrete: number; vnf: number }; itens: number; unidades: number
  erp: { iddocumento: number; data: string; status: string | null; natureza: number | null; financeiro: string | null; itens: number; total: number } | null
}
type Auditoria = { id: number; titulo: string; status: 'aberta' | 'fechada'; observacao: string; criado_por: string | null; criado_em: string; fechado_por: string | null; fechado_em: string | null }
type Total = {
  notas: number; produtos: number; unidades: number; valor_notas: number; valor_faturado: number; valor_bonificado: number; bonificacao_pct: number | null
  erros: number; atencoes: number; impacto_erros: number; pago_a_mais: number; deixa_de_ganhar: number; custo_indevido: number; contados: number
  falta_fornecedor: number; dif_estoque_valor: number; dif_estoque_falta: number; dif_estoque_sobra: number
  precos?: { certos: number; a_corrigir: number; aguardando: number; avaliados: number }
}
type Hist = { id: number; chave_item: string; campo: string; de: string | null; para: string | null; por: string | null; em: string }
type Detalhe = { historico_contagem?: Hist[]; erp_lido?: { historico_ate: string | null; vendas_ate: string | null }; auditoria: Auditoria; config: Config; notas: Nota[]; itens: Item[]; achados: Achado[]; etapas: { id: string; nome: string; ok: boolean; detalhe: string }[]; total: Total }
type SetorMk = { setor: string; itens: number; praticado: number | null; p25: number | null; p75: number | null; alvo: number | null; usado: number; origem: 'definido' | 'praticado' | 'padrao' }
type Config = { cnpj_loja: string[]; markup_padrao: number; setores: SetorMk[] }
type Lista = { config: Config; auditorias: (Auditoria & { notas: { id: number; numero: string; emit_nome: string | null; valor_total: number; bonificacao: boolean }[]; valor_total: number; contados: number })[] }
type Prod = { idmercadoriavariacao: number; descricao: string; codigobarras: string | null; estoque_atual: number | string | null }

const br = (iso: string | null | undefined) => iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '—'
const dataHora = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Belem', dateStyle: 'short', timeStyle: 'short' }) : '—'
const sinal = (v: number | null) => v === null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${dec(Math.abs(v))}`
const NATUREZA: Record<number, string> = { 4: 'Compra (no estado)', 5: 'Compra (fora do estado)', 10005: 'Bonificação (no estado)', 10006: 'Bonificação (fora do estado)' }

const ROTULO: Record<string, string> = {
  destinatario_errado: 'Nota para outro CNPJ', nao_autorizada: 'Nota sem autorização', total_nao_fecha: 'Total não fecha', cfop_bonificacao: 'CFOP de bonificação',
  nota_nao_lancada: 'Ainda não lançada no ERP', bonificacao_natureza: 'Bonificação lançada como compra', bonificacao_financeiro: 'Bonificação com conta a pagar',
  compra_como_bonificacao: 'Compra lançada como bonificação', status_r: 'Nota pendente no ERP', atraso: 'Lançamento com atraso', linha_sem_produto: 'Linha sem produto no ERP',
  total_lancado: 'Total lançado diferente', cnpj_loja: 'CNPJ da loja', fator_embalagem: 'Fator de embalagem', sem_cadastro: 'Produto sem cadastro', ean_duplicado: 'Código de barras repetido',
  qtd_lancada: 'Quantidade lançada errada', custo_lancado: 'Custo lançado errado', lote_generico: 'Lote genérico no ERP', lote_diferente: 'Lote diferente', validade_diferente: 'Validade diferente',
  validade_curta: 'Validade curta', preco_acima: 'Preço acima das últimas compras', markup_abaixo: 'Preço abaixo do markup', preco_nao_reajustado: 'Preço não reajustado no lançamento', reajuste_abaixo: 'Reajuste abaixo da referência', preco_baixado: 'Preço baixado depois da compra', reajuste_acima: 'Reajuste acima da referência', reajuste_atrasado: 'Reajuste feito dias depois do lançamento', sem_preco: 'Sem preço de venda',
  falta_fornecedor: 'Falta do fornecedor', sobra_fornecedor: 'Sobra do fornecedor', avaria_recebimento: 'Avaria no recebimento', divergencia_estoque: 'Estoque físico × sistema',
  contagem_pendente: 'Contagem pendente', entrada_manual: 'Entrada manual suspeita',
}
const EXPLICA: Record<string, string> = {
  destinatario_errado: 'Nota emitida para outro CNPJ não é da loja: dar entrada nela cria estoque e conta a pagar que não pertencem à loja.',
  bonificacao_natureza: 'Bonificação é mercadoria sem pagamento. Lançada como compra, gera conta a pagar que não existe e dá custo cheio aos itens: o custo médio sobe e a margem dos relatórios cai.',
  custo_lancado: 'O custo do item precisa ser o valor pago dividido por todas as unidades recebidas (faturadas + bonificadas). Custo maior que isso infla o custo médio e esconde lucro.',
  qtd_lancada: 'Quantidade diferente da nota (ou fator de embalagem errado) deixa o estoque do sistema diferente do físico desde o primeiro dia.',
  lote_generico: 'Lote "1" no ERP não identifica nada: o controle de validade, a venda do lote mais velho primeiro e um eventual recall dependem do lote certo.',
  divergencia_estoque: 'A contagem foi feita antes de guardar a mercadoria nova. A diferença entre o físico e o sistema já existia antes deste recebimento: é perda, venda errada ou entrada antiga mal lançada.',
  falta_fornecedor: 'Unidade cobrada e não entregue é dinheiro pago a mais. Precisa ser registrada no recebimento para o fornecedor reconhecer.',
  preco_nao_reajustado: 'Ao lançar a compra, o preço de venda precisa ser revisto com o custo novo. Se ficou o preço antigo e ele não cobre a referência, a loja vende a mercadoria nova com margem menor.',
  reajuste_abaixo: 'O preço foi mexido, mas não chegou ao custo desta compra × markup do setor.',
  preco_baixado: 'Uma compra não costuma justificar baixar o preço de venda; confirme o motivo com quem alterou.',
  reajuste_atrasado: 'Entre o lançamento e o reajuste, o estoque novo foi vendido pelo preço antigo.',
  markup_abaixo: 'O preço de venda deve cobrir o custo de reposição com o markup padrão. Abaixo disso a loja vende o estoque inteiro ganhando menos do que precisa.',
  preco_acima: 'O mesmo produto já foi comprado mais barato. A diferença, vezes a quantidade, é o quanto esta compra custou a mais.',
  fator_embalagem: 'Display/caixa vira várias unidades na prateleira. Lançado como 1, o estoque e o custo unitário ficam errados.',
  entrada_manual: 'Mercadoria de bonificação lançada por ajuste manual e depois pela nota entra duas vezes no estoque.',
  status_r: 'Nota em situação pendente pode já ter movimentado o estoque sem fechar custo e financeiro.',
  atraso: 'Enquanto a nota não entra, a mercadoria é vendida sem saldo: estoque negativo e custo médio errado.',
}

/** Lê os arquivos XML escolhidos (texto). */
const lerArquivos = (fs: FileList) => Promise.all(Array.from(fs).map(f => f.text()))

export default function Recebimento() {
  const [id, setId] = useParam('id')
  return id ? <DetalheRec id={Number(id)} voltar={() => setId('')} /> : <ListaRec abrir={x => setId(String(x))} />
}

function ListaRec({ abrir }: { abrir: (id: number) => void }) {
  const { data, error, loading, reload } = useApi<Lista>('dash/recebimentos')
  const [enviando, setEnviando] = useState(false)
  const [erro, setErro] = useState('')
  const [cfg, setCfg] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const enviar = async (fs: FileList | null) => {
    if (!fs?.length) return
    setEnviando(true); setErro('')
    try { const r = await api<{ id: number }>('dash/recebimento/novo', { method: 'POST', body: JSON.stringify({ xmls: await lerArquivos(fs) }) }); abrir(r.id) }
    catch (e) { setErro(e instanceof Error ? e.message : String(e)) }
    finally { setEnviando(false); if (input.current) input.current.value = '' }
  }
  return (
    <>
      <PageHead section="Estoque" title="Conferência de recebimento" semExportar actions={<button type="button" className="btn secondary small" onClick={() => setCfg(v => !v)} aria-expanded={cfg}><Settings size={15} aria-hidden />Configurar</button>}>
        Auditoria da nota inteira na chegada da mercadoria: suba o XML da NF-e (a faturada e a de bonificação), conte o que chegou e o que havia na loja, e o sistema confere quantidade, valor, bonificação (custo correto), preço, markup, lotes e o lançamento no ERP.
      </PageHead>
      {cfg && data && <ConfigPainel config={data.config} pronto={() => { setCfg(false); reload() }} />}
      <section className="panel rec-upload" data-exportar="nao">
        <div className="rec-drop" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); enviar(e.dataTransfer.files) }}>
          <FileUp size={28} aria-hidden />
          <div>
            <b>Nova conferência</b>
            <p className="muted">Escolha o XML da nota faturada e, se houver, o da bonificação (pode escolher os dois juntos). A conferência pode começar antes de a nota entrar no ERP.</p>
          </div>
          <label className="btn">
            <input ref={input} type="file" accept=".xml,text/xml,application/xml" multiple hidden onChange={e => enviar(e.target.files)} disabled={enviando} />
            {enviando ? 'Lendo…' : 'Escolher XML'}
          </label>
        </div>
        {erro && <p className="rec-erro" role="alert">{erro}</p>}
      </section>
      {loading && !data && <Loading rows={5} />}
      {error && <ErrorState message={error} onRetry={reload} />}
      {data && (data.auditorias.length === 0 ? <Empty>Nenhuma conferência ainda. Comece subindo o XML de uma nota.</Empty> : (
        <div className="table-wrap cards-sm">
          <table>
            <caption className="sr-only">Conferências</caption>
            <thead><tr><th>Nº</th><th>Conferência</th><th>Notas</th><th className="r">Valor</th><th className="r">Itens contados</th><th>Situação</th><th>Aberta em</th></tr></thead>
            <tbody>{data.auditorias.map(a => (
              <tr key={a.id} className="rec-linha" onClick={() => abrir(a.id)}>
                <td data-label="Nº"><button type="button" className="link" onClick={e => { e.stopPropagation(); abrir(a.id) }}>#{a.id}</button></td>
                <td data-label="Conferência" className="wrap">{a.titulo}<small>{a.criado_por ?? ''}</small></td>
                <td data-label="Notas" className="wrap">{a.notas.map(x => <span key={x.id} className={`pill ${x.bonificacao ? 'info' : 'neutral'} rec-pill`}>NF {x.numero}{x.bonificacao ? ' · bonif.' : ''}</span>)}</td>
                <td data-label="Valor" className="r money">{brl(a.valor_total)}</td>
                <td data-label="Itens contados" className="r">{int(a.contados)}</td>
                <td data-label="Situação"><span className={`pill ${a.status === 'fechada' ? 'good' : 'warn'}`}>{a.status === 'fechada' ? 'Fechada' : 'Aberta'}</span></td>
                <td data-label="Aberta em">{dataHora(a.criado_em)}</td>
              </tr>))}</tbody>
          </table>
        </div>))}
    </>
  )
}

function ConfigPainel({ config, pronto }: { config: Config; pronto: () => void }) {
  const [cnpj, setCnpj] = useState(config.cnpj_loja.join(', '))
  const [mk, setMk] = useState(String(config.markup_padrao).replace('.', ','))
  const [msg, setMsg] = useState('')
  const [alvos, setAlvos] = useState<Record<string, string>>(() => Object.fromEntries((config.setores ?? []).map(x => [x.setor, x.alvo ? String(x.alvo).replace('.', ',') : ''])))
  const salvar = async () => {
    const markups = (config.setores ?? []).filter(x => (alvos[x.setor] ?? '') !== (x.alvo ? String(x.alvo).replace('.', ',') : '')).map(x => ({ setor: x.setor, markup: alvos[x.setor] ? alvos[x.setor].replace(',', '.') : null }))
    try { await api('dash/recebimento/config', { method: 'POST', body: JSON.stringify({ cnpj_loja: cnpj.split(/[,;\s]+/).filter(Boolean), markup_padrao: mk.replace(',', '.'), markups }) }); pronto() }
    catch (e) { setMsg(e instanceof Error ? e.message : String(e)) }
  }
  return (
    <section className="panel rec-config" data-exportar="nao">
      <h2>Configuração da conferência</h2>
      <div className="rec-form">
        <label>CNPJ da loja (destinatário das notas)<input value={cnpj} onChange={e => setCnpj(e.target.value)} placeholder="só números; mais de um separado por vírgula" inputMode="numeric" /></label>
        <label>Markup geral (setor sem dados)<input value={mk} onChange={e => setMk(e.target.value)} inputMode="decimal" /></label>
        <button type="button" className="btn" onClick={salvar}><Save size={15} aria-hidden />Salvar</button>
      </div>
      <h3 className="rec-h">Markup por setor</h3>
      <p className="muted">Preço de referência = custo de reposição × markup do setor. Ex.: 1,40 = 40% sobre o custo (margem de 28,6% sobre o preço). Setor sem markup definido usa o praticado hoje (mediana de preço ÷ custo dos itens que venderam em 90 dias).</p>
      <div className="table-wrap cards-sm"><table>
        <caption className="sr-only">Markup por setor</caption>
        <thead><tr><th>Setor</th><th className="r">Itens</th><th className="r">Praticado hoje</th><th className="r">Faixa (metade dos itens)</th><th className="r">Markup alvo</th><th className="r">Em uso</th></tr></thead>
        <tbody>{(config.setores ?? []).map(x => {
          const v = alvos[x.setor] ?? '', usado = v ? Number(v.replace(',', '.')) : x.praticado ?? config.markup_padrao
          return <tr key={x.setor}>
            <td data-label="Setor" className="wrap">{x.setor}</td>
            <td data-label="Itens" className="r">{int(x.itens)}</td>
            <td data-label="Praticado hoje" className="r">{x.praticado ? <>{dec(x.praticado)}×<small>{pct((x.praticado - 1) * 100, 0)} s/ custo</small></> : '—'}</td>
            <td data-label="Faixa (metade dos itens)" className="r">{x.p25 && x.p75 ? `${dec(x.p25)}× a ${dec(x.p75)}×` : '—'}</td>
            <td data-label="Markup alvo" className="r"><input className="rec-in" inputMode="decimal" placeholder={x.praticado ? dec(x.praticado) : ''} aria-label={`Markup alvo de ${x.setor}`} value={v} onChange={e => setAlvos(a => ({ ...a, [x.setor]: e.target.value }))} /></td>
            <td data-label="Em uso" className="r">{Number.isFinite(usado) && usado > 1 ? <>{dec(usado)}×<small>{v ? 'definido' : x.praticado ? 'praticado' : 'geral'} · margem {pct((1 - 1 / usado) * 100, 1)}</small></> : '—'}</td>
          </tr>
        })}</tbody>
      </table></div>
      <p className="muted">Markup ideal = 1 ÷ [1 − (impostos + despesas + taxas + lucro)]. Deixe o alvo vazio para usar o praticado.</p>
      {msg && <p className="rec-erro" role="alert">{msg}</p>}
    </section>
  )
}

const CAMPO: Record<string, string> = { recebido: 'Recebido', avariado: 'Avariado', fisico: 'Físico na loja', observacao: 'Observação' }
/** Quem mudou o quê na contagem: a correção substitui o valor, o histórico guarda o valor anterior. */
function HistoricoItem({ linhas, nome }: { linhas: Hist[]; nome?: (chave: string) => string }) {
  const v = (x: string | null) => (x === null || x === '' ? 'vazio' : x.replace('.', ','))
  return (
    <div className="table-wrap"><table className="rec-hist-tab">
      <thead><tr><th>Quando</th>{nome && <th>Produto</th>}<th>Campo</th><th>De</th><th>Para</th><th>Quem</th></tr></thead>
      <tbody>{linhas.map(h => <tr key={h.id}>
        <td>{new Date(h.em).toLocaleString('pt-BR', { timeZone: 'America/Belem', dateStyle: 'short', timeStyle: 'medium' })}</td>
        {nome && <td>{nome(h.chave_item)}</td>}
        <td>{CAMPO[h.campo] ?? h.campo}</td><td className="rec-hist-de">{v(h.de)}</td><td><b>{v(h.para)}</b></td><td>{(h.por ?? '—').split('@')[0]}</td>
      </tr>)}</tbody>
    </table></div>
  )
}

type Edit = { recebido: string; avariado: string; fisico: string; observacao: string }
const paraTexto = (v: number | null | undefined) => v === null || v === undefined ? '' : String(v).replace('.', ',')

function DetalheRec({ id, voltar }: { id: number; voltar: () => void }) {
  const { data: d, error, loading, reload } = useApi<Detalhe>(`dash/recebimento?id=${id}`)
  const [edits, setEdits] = useState<Record<string, Edit>>({})
  const [salvando, setSalvando] = useState(false)
  const [msg, setMsg] = useState<{ tipo: 'ok' | 'erro'; txt: string } | null>(null)
  const [vincular, setVincular] = useState<string | null>(null)
  const [gerandoFolha, setGerandoFolha] = useState(false)
  const [obs, setObs] = useState<string | null>(null)
  const [histDe, setHistDe] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const fechada = d?.auditoria.status === 'fechada'
  const itemDe = useMemo(() => new Map((d?.itens ?? []).map(i => [i.chave, i])), [d])
  const nomeDe = (i: Item) => i.produto ?? i.descricao_nota

  const valor = (i: Item, k: keyof Edit) => edits[i.chave]?.[k] ?? (k === 'observacao' ? i.contagem?.observacao ?? '' : paraTexto(i.contagem?.[k] as number | null | undefined))
  const atual = (i: Item, e: Record<string, Edit>): Edit => e[i.chave] ?? { recebido: valor(i, 'recebido'), avariado: valor(i, 'avariado'), fisico: valor(i, 'fisico'), observacao: valor(i, 'observacao') }
  const mudar = (i: Item, k: keyof Edit, v: string) => setEdits(e => ({ ...e, [i.chave]: { ...atual(i, e), [k]: v } }))
  const enviados = useRef<Record<string, string>>({})
  const pendentes = Object.keys(edits).filter(k => enviados.current[k] !== JSON.stringify(edits[k])).length
  const acao = async (rota: string, corpo: unknown, ok?: string) => {
    setMsg(null)
    try {
      const r = await api<{ avarias?: { incluidas: number; alteradas: number; retiradas: number; devolucoes: number[] } }>(`dash/recebimento/${rota}`, { method: 'POST', body: JSON.stringify(corpo) })
      const av = r?.avarias, partes = av ? [av.incluidas && `${av.incluidas} incluída(s)`, av.alteradas && `${av.alteradas} alterada(s)`, av.retiradas && `${av.retiradas} retirada(s)`].filter(Boolean) : []
      if (ok) setMsg({ tipo: 'ok', txt: ok + (partes.length ? ` Avarias no Controle de avaria: ${partes.join(', ')}${av!.devolucoes.length ? ` (devolução ${av!.devolucoes.map(x => `#${x}`).join(', ')})` : ''}.` : '') })
      reload(); return true
    }
    catch (e) { setMsg({ tipo: 'erro', txt: e instanceof Error ? e.message : String(e) }); return false }
  }
  // Salvamento automático: cada produto digitado é gravado ~1 s depois da última tecla, sem clicar em salvar.
  const [autoSt, setAutoSt] = useState<{ tipo: 'salvando' | 'ok' | 'erro'; txt: string } | null>(null)
  const emAndamento = useRef(false)
  const salvar = async () => {
    if (emAndamento.current) return
    const novos = Object.entries(edits).filter(([k, e]) => enviados.current[k] !== JSON.stringify(e))
    if (!novos.length) return
    emAndamento.current = true; setSalvando(true); setAutoSt({ tipo: 'salvando', txt: `Salvando ${novos.length} produto(s)…` })
    try {
      const itens = novos.map(([chave_item, e]) => ({ chave_item, recebido: e.recebido.replace(',', '.'), avariado: e.avariado.replace(',', '.'), fisico: e.fisico.replace(',', '.'), observacao: e.observacao }))
      const r = await api<{ avarias?: { incluidas: number; alteradas: number; retiradas: number; devolucoes: number[] } }>('dash/recebimento/contagem', { method: 'POST', body: JSON.stringify({ auditoria_id: id, itens }) })
      for (const [k, e] of novos) enviados.current[k] = JSON.stringify(e)
      const av = r?.avarias, partes = av ? [av.incluidas && `${av.incluidas} incluída(s)`, av.alteradas && `${av.alteradas} alterada(s)`, av.retiradas && `${av.retiradas} retirada(s)`].filter(Boolean) : []
      setAutoSt({ tipo: 'ok', txt: `Salvo automaticamente às ${new Date().toLocaleTimeString('pt-BR', { timeZone: 'America/Belem', hour: '2-digit', minute: '2-digit', second: '2-digit' })}${partes.length ? ` · avarias no Controle de avaria: ${partes.join(', ')}${av!.devolucoes.length ? ` (devolução ${av!.devolucoes.map(x => `#${x}`).join(', ')})` : ''}` : ''}` })
      reload()
    } catch (e) { setAutoSt({ tipo: 'erro', txt: `Não salvou: ${e instanceof Error ? e.message : String(e)}. Corrija e digite de novo, ou clique em "Salvar agora".` }) }
    finally { emAndamento.current = false; setSalvando(false) }
  }
  useEffect(() => {
    if (fechada || !Object.keys(edits).some(k => enviados.current[k] !== JSON.stringify(edits[k]))) return
    const t = setTimeout(() => { void salvar() }, 1100)
    return () => clearTimeout(t)
  }, [edits, salvando, fechada]) // eslint-disable-line react-hooks/exhaustive-deps
  // Dados novos do servidor: descarta as edições que já foram gravadas e não mudaram desde então.
  useEffect(() => {
    setEdits(e => { const out: Record<string, Edit> = {}; for (const [k, v] of Object.entries(e)) if (enviados.current[k] !== JSON.stringify(v)) out[k] = v; return Object.keys(out).length === Object.keys(e).length ? e : out })
  }, [d])
  // Ao sair da página com algo ainda não gravado, avisa.
  useEffect(() => {
    const falta = Object.keys(edits).some(k => enviados.current[k] !== JSON.stringify(edits[k]))
    if (!falta) return
    const f = (ev: BeforeUnloadEvent) => { ev.preventDefault(); ev.returnValue = '' }
    window.addEventListener('beforeunload', f); return () => window.removeEventListener('beforeunload', f)
  }, [edits])
  const preencherNota = () => d && setEdits(e => {
    const out = { ...e }
    for (const i of d.itens) if (!valor(i, 'recebido')) out[i.chave] = { ...atual(i, e), recebido: paraTexto(i.qtd_total) }
    return out
  })
  const addXml = async (fs: FileList | null) => {
    if (!fs?.length) return
    await acao('novo', { auditoria_id: id, xmls: await lerArquivos(fs) }, 'XML recebido: nota incluída ou atualizada.')
    if (input.current) input.current.value = ''
  }

  if (loading && !d) return <><PageHead section="Estoque" title="Conferência de recebimento" semExportar /><Loading rows={8} /></>
  if (error || !d) return <><PageHead section="Estoque" title="Conferência de recebimento" semExportar /><ErrorState message={error ?? 'Não encontrada.'} onRetry={reload} /><button type="button" className="btn secondary" onClick={voltar}><ArrowLeft size={15} aria-hidden />Voltar</button></>

  const t = d.total
  const grupos = agrupar(d.achados)
  const comAjuste = d.itens.filter(i => i.ajuste !== null && Math.abs(i.ajuste) >= 0.001)
  return (
    <>
      <PageHead section="Estoque" title="Conferência de recebimento" actions={<>
        <button type="button" className="btn secondary small" onClick={voltar}><ArrowLeft size={15} aria-hidden />Conferências</button>
        {!fechada && <label className="btn secondary small"><input ref={input} type="file" accept=".xml,text/xml,application/xml" multiple hidden onChange={e => addXml(e.target.files)} /><FileUp size={15} aria-hidden />Incluir XML</label>}
        {fechada
          ? <button type="button" className="btn secondary small" onClick={() => acao('status', { id, status: 'aberta' }, 'Conferência reaberta.')}><LockOpen size={15} aria-hidden />Reabrir</button>
          : <button type="button" className="btn small" onClick={() => { if (!pendentes || confirm('Há contagem não salva. Fechar mesmo assim?')) acao('status', { id, status: 'fechada' }, 'Conferência fechada.') }}><Lock size={15} aria-hidden />Fechar conferência</button>}
        <button type="button" className="btn secondary small" onClick={async () => { if (confirm(`Excluir a conferência #${id} com as notas e a contagem? A contagem de estoque já registrada continua em Prevenção de perdas.`) && await acao('excluir', { id })) voltar() }} aria-label="Excluir conferência"><Trash2 size={15} aria-hidden /></button>
      </>}>
        Documento de auditoria do recebimento: nota (XML) × físico × sistema × lançamento no ERP, com o custo correto da bonificação, preço, markup e os erros encontrados. Os botões Excel e PDF geram o documento com tudo que está na tela.
      </PageHead>

      <div className="rec-cab" data-exportar-titulo={`#${d.auditoria.id} ${d.auditoria.titulo}`}>
        <h2>#{d.auditoria.id} · {d.auditoria.titulo} <span className={`pill ${fechada ? 'good' : 'warn'}`}>{fechada ? 'Fechada' : 'Aberta'}</span></h2>
        <p className="muted">Aberta por {d.auditoria.criado_por ?? '—'} em {dataHora(d.auditoria.criado_em)}{fechada ? ` · fechada por ${d.auditoria.fechado_por ?? '—'} em ${dataHora(d.auditoria.fechado_em)}` : ''}</p>
      </div>
      {msg && <div className={`notice ${msg.tipo === 'ok' ? 'ok' : 'error'}`} role="status" data-exportar="nao">{msg.txt}</div>}

      <ol className="rec-etapas" aria-label="Etapas">
        {d.etapas.map((e, k) => <li key={e.id} className={e.ok ? 'ok' : ''}><span className="rec-etapa-n" aria-hidden>{e.ok ? '✓' : k + 1}</span><div><b>{e.nome}</b><small>{e.detalhe}</small></div></li>)}
      </ol>

      <h2 className="rec-h">Resumo</h2>
      <div className="metrics">
        <Metric icon={<Receipt size={18} />} tone="blue" label="Valor das notas" value={brl(t.valor_notas)} detail={`${t.notas} nota(s) · ${int(t.produtos)} produtos · ${dec(t.unidades)} un.`} />
        <Metric icon={<Gift size={18} />} tone="purple" label="Bonificação" value={brl(t.valor_bonificado)} detail={t.bonificacao_pct !== null ? `${pct(t.bonificacao_pct, 2)} sobre ${brl(t.valor_faturado)} faturados` : 'sem nota faturada'} />
        <Metric icon={<CircleAlert size={18} />} tone="red" label="Erros" value={int(t.erros)} detail={`${int(t.atencoes)} pontos de atenção · impacto ${brl(t.impacto_erros)}`} />
        <Metric icon={<Percent size={18} />} tone="gold" label="Custo lançado a mais" value={brl(t.custo_indevido)} detail="custo no ERP acima do custo correto" />
        <Metric icon={<TrendingDown size={18} />} tone="gold" label="Pago a mais" value={brl(t.pago_a_mais)} detail="contra o menor preço das 3 últimas compras" />
        <Metric icon={<Percent size={18} />} tone="turquoise" label="Deixa de ganhar" value={brl(t.deixa_de_ganhar)} detail="preço abaixo do markup padrão × estoque" />
        {t.precos && <Metric icon={<Tag size={18} />} tone={t.precos.a_corrigir ? 'red' : 'green'} label="Preço após o lançamento" value={`${int(t.precos.certos)} certo(s)`} detail={`${int(t.precos.a_corrigir)} a corrigir · ${int(t.precos.aguardando)} aguardando lançamento`} />}
        <Metric icon={<Truck size={18} />} tone="red" label="Falta do fornecedor" value={brl(t.falta_fornecedor)} detail="cobrado e não entregue" />
        <Metric icon={<Boxes size={18} />} tone={t.dif_estoque_falta > 0 ? 'red' : 'green'} label="Físico × sistema" value={brl(t.dif_estoque_valor)} detail={`${int(t.contados)} de ${int(t.produtos)} contados · falta ${brl(t.dif_estoque_falta)} · sobra ${brl(t.dif_estoque_sobra)}`} />
      </div>

      <section className="panel rec-sec">
        <h2>Notas fiscais</h2>
        <div className="table-wrap cards-sm"><table>
          <caption className="sr-only">Notas fiscais</caption>
          <thead><tr><th>Nota</th><th>Emitente</th><th>Destinatário</th><th>Emissão / saída</th><th className="r">Itens</th><th className="r">Total</th><th>SEFAZ</th><th>No ERP</th><th /></tr></thead>
          <tbody>{d.notas.map(n => (
            <tr key={n.id}>
              <td data-label="Nota" className="wrap"><b>NF {n.numero}</b>{n.serie ? `-${n.serie}` : ''}<small>{n.bonificacao ? 'Bonificação' : 'Faturada'} · {n.natureza}{n.pedido ? ` · pedido ${n.pedido}` : ''}</small><small className="rec-chave">{n.chave}</small></td>
              <td data-label="Emitente" className="wrap">{n.emit.nome ?? '—'}<small>{n.emit.cnpj ?? ''}</small></td>
              <td data-label="Destinatário" className="wrap">{n.dest.nome ?? '—'}<small>{n.dest.cnpj ?? ''}{d.config.cnpj_loja.length && n.dest.cnpj && !d.config.cnpj_loja.includes(n.dest.cnpj) ? ' · NÃO É A LOJA' : ''}</small></td>
              <td data-label="Emissão / saída">{br(n.emissao?.slice(0, 10))}<small>saída {dataHora(n.saida)}</small></td>
              <td data-label="Itens" className="r">{int(n.itens)}<small>{dec(n.unidades)} un.</small></td>
              <td data-label="Total" className="r money">{brl(n.total.vnf)}{(n.total.vst > 0 || n.total.vipi > 0 || n.total.vdesc > 0) && <small>prod. {brl(n.total.vprod)}{n.total.vdesc ? ` − desc. ${brl(n.total.vdesc)}` : ''}{n.total.vst ? ` + ST ${brl(n.total.vst)}` : ''}{n.total.vipi ? ` + IPI ${brl(n.total.vipi)}` : ''}</small>}</td>
              <td data-label="SEFAZ">{n.autorizada ? <span className="pill good">Autorizada</span> : <span className="pill bad">Sem autorização</span>}</td>
              <td data-label="No ERP" className="wrap">{n.erp ? <>{dataHora(n.erp.data)}<small>{NATUREZA[n.erp.natureza ?? 0] ?? `natureza ${n.erp.natureza}`} · situação {n.erp.status ?? '—'}{n.erp.financeiro === 'P' ? ' · conta a pagar' : ''} · {n.erp.itens} linhas · {brl(n.erp.total)}</small></> : <span className="pill warn">Não lançada</span>}</td>
              <td data-exportar="nao" className="rec-nota-acoes"><a className="btn secondary small" href={`/nota-fiscal?id=${n.id}`} target="_blank" rel="noopener" title="Abre a nota numa nova aba"><FileText size={15} aria-hidden />Ver nota</a>{!fechada && <button type="button" className="icon-btn" aria-label={`Tirar a NF ${n.numero} da conferência`} onClick={() => confirm(`Tirar a NF ${n.numero} desta conferência?`) && acao('excluir', { id, nota_id: n.id })}><Trash2 size={15} /></button>}</td>
            </tr>))}</tbody>
        </table></div>
      </section>

      <section className="panel rec-sec">
        <h2>Erros e pontos de atenção</h2>
        {grupos.length === 0 ? <p className="muted">Nada encontrado.</p> : (
          <div className="bon-grupos">{grupos.map(g => (
            <section key={g.codigo} className={`bon-grupo bon-g-${g.nivel}`} aria-label={ROTULO[g.codigo] ?? g.codigo}>
              <header>
                {g.nivel === 'info' ? <CircleAlert size={16} aria-hidden /> : <TriangleAlert size={16} aria-hidden />}
                <strong>{ROTULO[g.codigo] ?? g.codigo}</strong>
                <span className={`bon-tag bon-tag-${g.nivel === 'info' ? 'ok' : g.nivel}`}>{g.nivel === 'erro' ? 'Erro' : g.nivel === 'atencao' ? 'Atenção' : 'Informação'}</span>
                {g.lista.length > 1 && <span className="muted">{g.lista.length} ocorrências</span>}
                {g.impacto > 0.005 && <span className="bon-impacto">Impacto: {brl(g.impacto)}</span>}
              </header>
              {EXPLICA[g.codigo] && <p className="bon-porque"><b>Por que importa:</b> {EXPLICA[g.codigo]}</p>}
              <ol className="bon-ocorr">{g.lista.map((x, k) => <li key={k}>{x.texto}{x.impacto !== undefined && x.impacto > 0.005 && g.lista.length > 1 && <span className="bon-impacto-li"> · {brl(x.impacto)}</span>}
                {g.acoes.length > 1 && x.acao && <span className="bon-acao-li"><b>Como corrigir:</b> {x.acao}</span>}
                {x.codigo === 'cnpj_loja' && <span data-exportar="nao"> {d.notas.filter(n => n.dest.cnpj).slice(0, 1).map(n => <button key={n.id} type="button" className="btn small" onClick={() => acao('config', { cnpj_loja: [n.dest.cnpj] }, 'CNPJ da loja salvo.')}>O CNPJ da loja é {n.dest.cnpj}</button>)}</span>}
              </li>)}</ol>
              {g.acoes.length === 1 && <p className="bon-acao"><b>Como corrigir:</b> {g.acoes[0]}</p>}
            </section>))}</div>)}
      </section>

      <section className="panel rec-sec">
        <div className="panel-head">
          <div><h2>Conferência física</h2><p><b>Nota</b>: o que a nota fiscal diz que vem. <b>Recebido</b>: o que chegou de verdade. <b>Avariado</b>: o que volta para o fornecedor (entra sozinho no Controle de avaria, na devolução do fornecedor). <b>Físico na loja</b>: o que há na loja hoje, <b>sem as avariadas</b> (o que entra na loja é recebido − avariado). Conte mesmo se a nota ainda não entrou no ERP: aí o sistema soma o físico com recebido − avariado. <b>Sistema na contagem</b>: o saldo do ERP gravado ao salvar (com a nota integral). <b>Ajuste no ERP</b>: o que lançar no ERP para conciliar: retira a avaria (que volta ao fornecedor) junto com a diferença do físico</p></div>
          <div className="rec-botoes" data-exportar="nao">
            {([false, true] as const).map(cega => (
            <button key={String(cega)} type="button" className="btn secondary small" disabled={gerandoFolha}
              title={cega ? 'Mesma folha, sem a quantidade da nota: quem confere conta sem saber quanto deveria ter.' : 'PDF com os produtos a conferir e espaços para anotar à mão (recebido, avariado, físico na loja, observação).'}
              onClick={async () => {
                setGerandoFolha(true)
                try {
                  await baixarFolhaConferencia({
                    id: d.auditoria.id, titulo: d.auditoria.titulo, cega,
                    notas: d.notas.map(n => ({ numero: n.numero, serie: n.serie, emissao: n.emissao, emitente: n.emit.nome, lancada: !!n.erp, bonificacao: n.bonificacao })),
                    itens: d.itens.map(i => ({ nome: nomeDe(i), codigo: i.idmercadoriavariacao, ean: i.ean, cprod: i.cprod, unidade: i.unidade, fator: i.fator,
                      qtd_total: i.qtd_total, qtd_faturada: i.qtd_faturada, qtd_bonificada: i.qtd_bonificada, qtd_faturada_nota: i.qtd_faturada_nota, qtd_bonificada_nota: i.qtd_bonificada_nota,
                      lotes: i.lotes, lancado: i.lancado, notas: i.notas })),
                  })
                } catch (e) { setMsg({ tipo: 'erro', txt: `Não foi possível gerar o PDF: ${e instanceof Error ? e.message : String(e)}` }) }
                finally { setGerandoFolha(false) }
              }}>{cega ? <><EyeOff size={15} aria-hidden />Folha às cegas</> : <><Printer size={15} aria-hidden />{gerandoFolha ? 'Gerando…' : 'Folha para conferir (PDF)'}</>}</button>))}
          {!fechada && <>
            <button type="button" className="btn secondary small" onClick={preencherNota} title="Preenche o recebido com a quantidade da nota nos itens ainda sem contagem">Recebido = nota</button>
            <button type="button" className="btn secondary small" onClick={salvar} disabled={!pendentes || salvando} title="A contagem já salva sozinha enquanto você digita; use para gravar na hora."><Save size={15} aria-hidden />{salvando ? 'Salvando…' : `Salvar agora${pendentes ? ` (${pendentes})` : ''}`}</button>
          </>}
          </div>
        </div>
        {!fechada && <p className={`rec-autosave ${autoSt?.tipo === 'erro' ? 'erro' : 'muted'}`} role="status" data-exportar="nao">{autoSt ? autoSt.txt : 'A contagem salva sozinha enquanto você digita. Se digitar errado, é só corrigir: a correção substitui o valor e a mudança fica no histórico.'}{pendentes > 0 && autoSt?.tipo !== 'salvando' ? ` · ${pendentes} produto(s) aguardando salvar` : ''}</p>}
        {d.erp_lido && (() => {
          const hora = (x: string | null) => x ? new Date(x).toLocaleString('pt-BR', { timeZone: 'America/Belem', dateStyle: 'short', timeStyle: 'short' }) : '—'
          const pendente = d.itens.some(i => i.contagem && i.contagem.fisico !== null && !i.sistema_conferido_hist)
          return <div className="notice info rec-sync" data-exportar="nao"><span>
            <b>O sistema do ERP não é em tempo real.</b> Estoque do ERP lido até <b>{hora(d.erp_lido.historico_ate)}</b>; vendas registradas até <b>{hora(d.erp_lido.vendas_ate)}</b>.
            {' '}Vendas e compras feitas durante a contagem podem ainda não estar no saldo gravado ao salvar. Quando o ERP alcança a hora da contagem, o sistema troca sozinho pelo saldo exato daquele instante (marcado "saldo conferido no ERP").
            {pendente ? ' Há produtos contados depois da última leitura do ERP: confira o resultado de novo mais tarde antes de fazer o ajuste.' : ''}
          </span></div>
        })()}
        <div className="table-wrap cards-sm"><table className="rec-tabela">
          <caption className="sr-only">Conferência física</caption>
          <thead><tr><th>Produto</th><th className="r">Nota (un.)</th><th className="r">Recebido</th><th className="r">Avariado</th><th className="r">Físico na loja</th><th className="r">Sistema na contagem</th><th className="r">Fornecedor</th><th className="r">Físico × sistema</th><th className="r">Ajuste no ERP</th><th>Obs.</th></tr></thead>
          <tbody>{d.itens.map(i => (
            <Fragment key={i.chave}>
              <tr className={`rec-${i.nivel}`}>
                <td data-label="Produto" className="wrap"><div className="log-cel">{nomeDe(i)}<small>{i.idmercadoriavariacao ? `cód. ${i.idmercadoriavariacao}` : <span className="bon-ruim">sem cadastro</span>} · fornecedor {i.cprod}{i.ean ? ` · ${i.ean}` : ''}{i.fator !== 1 ? ` · 1 ${i.unidade} = ${dec(i.fator)} un.` : ''}</small>
                  {!fechada && <button type="button" className="link rec-vinc" data-exportar="nao" onClick={() => setVincular(v => v === i.chave ? null : i.chave)}><Link2 size={13} aria-hidden />{i.idmercadoriavariacao ? 'Trocar vínculo / fator' : 'Vincular'}</button>}</div></td>
                <td data-label="Nota (un.)" className="r"><div className="log-cel"><b>{dec(i.qtd_total)}</b>{i.qtd_bonificada > 0 && <small>{dec(i.qtd_faturada)} fat. + {dec(i.qtd_bonificada)} bonif.</small>}</div></td>
                <td data-label="Recebido" className="r"><input className="rec-in" inputMode="decimal" aria-label={`Recebido de ${nomeDe(i)}`} value={valor(i, 'recebido')} onChange={e => mudar(i, 'recebido', e.target.value)} disabled={fechada} /></td>
                <td data-label="Avariado" className="r">{(() => {
                  const av = i.avaria, travada = !!av && av.status !== 'aberta' && av.status !== 'aguardando_coleta'
                  return <div className="log-cel"><input className="rec-in" inputMode="decimal" aria-label={`Avariado de ${nomeDe(i)}`} value={valor(i, 'avariado')} onChange={e => mudar(i, 'avariado', e.target.value)} disabled={fechada || travada}
                    title={travada ? `Já está na devolução #${av!.devolucao_id} ao fornecedor. Para mudar, reabra a devolução no Controle de avaria.` : 'Ao salvar, a avaria entra (ou é atualizada) no Controle de avaria, na devolução do fornecedor.'} />
                    {av && <a className="rec-av-link" href={`/avaria?id=${av.devolucao_id}`} data-exportar="nao">devolução #{av.devolucao_id}{travada ? ' (enviada)' : ''}</a>}</div>
                })()}</td>
                <td data-label="Físico na loja" className="r"><input className="rec-in" inputMode="decimal" aria-label={`Físico na loja de ${nomeDe(i)}`} value={valor(i, 'fisico')} onChange={e => mudar(i, 'fisico', e.target.value)} disabled={fechada} /></td>
                <td data-label="Sistema na contagem" className="r"><div className="log-cel">{i.sistema_contagem !== null ? <>{dec(i.sistema_contagem)}<small>{i.contagem_apos_lancamento ? 'com esta nota' : 'sem esta nota'} · {i.contagem ? new Date(i.contagem.contado_em).toLocaleString('pt-BR', { timeZone: 'America/Belem', dateStyle: 'short', timeStyle: 'short' }) : ''}</small>
                  {i.sistema_conferido_hist ? <small className="rec-ok">saldo conferido no ERP{i.sistema_gravado !== null && i.sistema_gravado !== undefined && Math.abs(i.sistema_gravado - i.sistema_contagem) > 0.001 ? ` (ao salvar estava ${dec(i.sistema_gravado)})` : ''}</small> : <small className="rec-aviso">aguardando o ERP alcançar a hora da contagem</small>}
                  {!!i.vendas_antes_contagem && <small className="rec-aviso">vendeu {dec(i.vendas_antes_contagem)} nas 2 h antes da contagem</small>}
                  {!!i.vendas_depois_contagem && <small>vendeu {dec(i.vendas_depois_contagem)} depois da contagem (não afeta)</small>}</> : i.estoque_sistema === null ? '—' : <>{dec(i.estoque_sistema)}<small>agora{i.lancado ? ' · nota já lançada: conte com a mercadoria nova' : ' · conte sem a mercadoria nova'}</small></>}</div></td>
                <td data-label="Fornecedor" className="r"><span className={i.dif_fornecedor ? 'bon-ruim' : ''}>{sinal(i.dif_fornecedor)}</span></td>
                <td data-label="Físico × sistema" className="r"><div className="log-cel"><span className={i.dif_estoque ? 'bon-ruim' : ''}>{sinal(i.dif_estoque)}</span>{i.valor_dif_estoque ? <small>{brl(i.valor_dif_estoque)}</small> : null}</div></td>
                <td data-label="Ajuste no ERP" className="r"><div className="log-cel"><b className={i.ajuste ? 'bon-ruim' : ''}>{sinal(i.ajuste)}</b>{i.ajuste_avaria ? <small>avaria {sinal(i.ajuste_avaria)} (volta ao fornecedor) · físico {sinal(i.ajuste_fisico ?? 0)}</small> : null}{i.esperado_depois !== null && <small>loja {dec(i.esperado_depois)} · sistema {i.sistema_depois === null ? '—' : dec(i.sistema_depois)}</small>}</div></td>
                <td data-label="Obs."><input className="rec-obs" aria-label={`Observação de ${nomeDe(i)}`} value={valor(i, 'observacao')} onChange={e => mudar(i, 'observacao', e.target.value)} disabled={fechada} maxLength={500} />
                  {(() => { const n = (d.historico_contagem ?? []).filter(h => h.chave_item === i.chave).length; return n > 1 ? <button type="button" className="link rec-hist-link" data-exportar="nao" onClick={() => setHistDe(h => h === i.chave ? null : i.chave)}>{n} alterações</button> : null })()}</td>
              </tr>
              {histDe === i.chave && <tr className="rec-vinc-linha" data-exportar="nao"><td colSpan={10}><HistoricoItem linhas={(d.historico_contagem ?? []).filter(h => h.chave_item === i.chave)} /></td></tr>}
              {vincular === i.chave && <tr className="rec-vinc-linha" data-exportar="nao"><td colSpan={10}><Vincular item={i} fechar={() => setVincular(null)} salvar={c => acao('vincular', c, 'Vínculo salvo.').then(ok => { if (ok) setVincular(null) })} /></td></tr>}
            </Fragment>))}</tbody>
        </table></div>
        {(d.historico_contagem?.length ?? 0) > 0 && <details className="rec-hist" data-exportar="nao"><summary>Histórico de alterações da contagem ({d.historico_contagem!.length})</summary>
          <HistoricoItem linhas={d.historico_contagem!} nome={k => { const it = itemDe.get(k); return it ? nomeDe(it) : k }} /></details>}
        {comAjuste.length > 0 && <div className="notice info rec-ajustes"><ClipboardCheck size={18} aria-hidden /><div><b>Ajustes a fazer no ERP depois do lançamento</b>
          <ul>{comAjuste.map(i => <li key={i.chave}>{nomeDe(i)}: {i.ajuste! > 0 ? 'entrada' : 'saída'} de {dec(Math.abs(i.ajuste!))} un. (sistema {dec(i.sistema_depois ?? 0)} → {dec(i.esperado_depois ?? 0)}{i.ajuste_avaria ? `: ${dec(-i.ajuste_avaria)} da avaria que volta ao fornecedor${i.ajuste_fisico ? ` e ${sinal(i.ajuste_fisico)} de diferença no físico` : ''}` : ''}){i.dif_fornecedor && i.dif_fornecedor < 0 ? ` · inclui ${dec(-i.dif_fornecedor)} que o fornecedor não entregou (cobrar)` : ''}</li>)}</ul></div></div>}
      </section>

      <section className="panel rec-sec">
        <h2>Custo e rateio da bonificação</h2>
        <p>Custo correto = valor pago ÷ (qtd faturada + qtd bonificada). Item que veio só na bonificação: custo zero. Custo médio correto = (estoque antes da nota × custo médio antes da nota + valor pago) ÷ (estoque antes + quantidade recebida). Estoque e custo médio de antes vêm do ERP no instante do lançamento (histórico de estoque e custo gravado na linha da nota). Em vermelho na coluna "Lançado no ERP": quanto o custo lançado ficou acima do custo correto, por unidade (ex.: +R$ 2,49/un = cada unidade entrou R$ 2,49 mais cara do que a loja realmente pagou).</p>
        <div className="table-wrap cards-sm"><table>
          <caption className="sr-only">Custo e rateio</caption>
          <thead><tr><th>Produto</th><th className="r">Faturado</th><th className="r">Bonificado</th><th className="r">Valor pago</th><th className="r">Custo na nota</th><th className="r">Custo correto</th><th className="r">Desconto da bonif.</th><th className="r">Lançado no ERP</th><th className="r" title="Custo médio de hoje no ERP e o custo médio que o item deveria ter com o custo correto desta nota">Custo médio no ERP → correto</th></tr></thead>
          <tbody>{d.itens.map(i => {
            const dif = i.custo_lancado !== null ? i.custo_lancado - i.custo_correto : null
            return <tr key={i.chave}>
              <td data-label="Produto" className="wrap">{nomeDe(i)}<small>{i.so_bonificado ? 'só na bonificação' : i.mesmo_produto ? 'faturado e bonificado' : 'só faturado'}{i.classe ? ` · curva ${i.classe}` : ''}</small></td>
              <td data-label="Faturado" className="r">{i.qtd_faturada ? dec(i.qtd_faturada) : '—'}</td>
              <td data-label="Bonificado" className="r"><div className="log-cel">{i.qtd_bonificada ? <b>{dec(i.qtd_bonificada)}</b> : '—'}{i.valor_bonificado > 0 && <small>{brl(i.valor_bonificado)} na nota</small>}</div></td>
              <td data-label="Valor pago" className="r money">{i.valor_faturado ? brl(i.valor_faturado) : '—'}</td>
              <td data-label="Custo na nota" className="r money">{i.custo_nota === null ? '—' : brl(i.custo_nota)}</td>
              <td data-label="Custo correto" className="r money"><div className="log-cel"><b>{brl(i.custo_correto)}</b>{i.mesmo_produto && <small>{brl(i.valor_faturado)} ÷ {dec(i.qtd_total)}</small>}</div></td>
              <td data-label="Desconto da bonif." className="r">{pct(i.desconto_bonif_pct, 1)}</td>
              <td data-label="Lançado no ERP" className="r money"><div className="log-cel">{i.custo_lancado === null ? (i.lancado ? '—' : 'não lançado') : brl(i.custo_lancado)}{dif !== null && Math.abs(dif) >= 0.02 && <small className={dif > 0 ? 'bon-ruim' : ''}>{dif > 0 ? '+' : '−'}{brl(Math.abs(dif))}/un</small>}</div></td>
              <td data-label="Custo médio no ERP → correto" className="r money"><div className="log-cel">{i.custo_medio === null ? '—' : brl(i.custo_medio)}{i.novo_custo_medio !== null && <small>→ {brl(i.novo_custo_medio)}</small>}{i.estoque_antes !== null && <small>antes da nota: {dec(i.estoque_antes)} un.{i.custo_medio_antes !== null ? ` a ${brl(i.custo_medio_antes)}` : ''}</small>}</div></td>
            </tr>
          })}</tbody>
        </table></div>
      </section>

      <section className="panel rec-sec">
        <h2>Preço, markup e margem</h2>
        <p>Custo de reposição = custo desta nota (sem a bonificação). Preço de referência = custo de reposição × markup do setor (definido em Configurar; sem definição, o praticado no setor). Margem real sobre o custo médio correto. Preço antes → depois: o preço que valia quando a nota foi lançada e o de agora, cada um comparado com a referência, com quem alterou e quando (auditoria do lançamento da compra). Embaixo de cada produto, o porquê do preço atual: última alteração (quem, quando, de quanto), o custo naquele dia e o custo de hoje. Pago a mais = (custo − menor das 3 últimas compras) × quantidade.</p>
        <div className="table-wrap cards-sm"><table>
          <caption className="sr-only">Preço e markup</caption>
          <thead><tr><th>Produto</th><th className="r">Custo de reposição</th><th>Últimas compras</th><th className="r">Pago a mais</th><th className="r">Preço antes → depois do lançamento</th><th>Situação do preço</th><th className="r">Markup</th><th className="r">Preço de referência</th><th className="r">Atual × referência</th><th className="r">Margem real</th><th className="r">Deixa de ganhar</th></tr></thead>
          <tbody>{d.itens.filter(i => i.idmercadoriavariacao).map(i => (
            <tr key={i.chave}>
              <td data-label="Produto" className="wrap"><div className="log-cel">{nomeDe(i)}{i.preco_motivo && <small className="rec-motivo">{i.preco_motivo}</small>}</div></td>
              <td data-label="Custo de reposição" className="r money">{i.custo_nota === null ? '—' : brl(i.custo_nota)}</td>
              <td data-label="Últimas compras" className="wrap"><div className="log-cel">{i.ultimas_compras.length ? i.ultimas_compras.map(u => <small key={`${u.data}${u.numero}`}>{br(u.data)} NF {u.numero ?? '—'}: {brl(u.custo)}</small>) : <span className="muted">sem compra anterior</span>}</div></td>
              <td data-label="Pago a mais" className="r money">{i.pago_a_mais > 0 ? <span className="bon-ruim">{brl(i.pago_a_mais)}</span> : '—'}</td>
              <td data-label="Preço antes → depois" className="r money"><div className="log-cel">{(() => {
                const r = i.reajuste
                if (!r || r.situacao === 'aguardando_lancamento') return <>{i.preco_venda === null ? <span className="bon-ruim">sem preço</span> : <b>{brl(i.preco_venda)}</b>}<small>{r ? 'nota ainda não lançada' : ''}</small></>
                const mudou = r.alteracoes > 0
                return <>
                  <span className="rec-preco-antes">Antes: {r.antes === null ? '—' : brl(r.antes)}<small className={r.antes_ref_pct !== null && r.antes_ref_pct < -1 ? 'bon-ruim' : ''}> {pctRef(r.antes_ref_pct)}</small></span>
                  <b className={r.depois_ref_pct !== null && r.depois_ref_pct < -1 ? 'bon-ruim' : ''}>Depois: {r.depois === null ? 'sem preço' : brl(r.depois)}{mudou && r.antes ? ` (${r.depois! >= r.antes ? '+' : '−'}${Math.abs((r.depois! / r.antes - 1) * 100).toFixed(1).replace('.', ',')}%)` : ''}</b>
                  <small>{pctRef(r.depois_ref_pct)}</small>
                  <small>{mudou ? `alterado em ${dataHora(r.alterado_em)}${r.alterado_por ? ` por ${r.alterado_por}` : ''}${r.alteracoes > 1 ? ` (${r.alteracoes} alterações)` : ''}` : 'sem alteração desde a compra'}</small>
                  <small>lançada em {dataHora(r.lancado_em)}{r.dias_apos_lancamento ? ` · reajuste ${r.dias_apos_lancamento} dia(s) depois` : ''}</small>
                </>
              })()}{i.preco_historico.length > 0 && <details className="rec-hist"><summary>Histórico de preço</summary>{i.preco_historico.map((h, k) => <small key={k}>{br(h.data.slice(0, 10))}: {brl(h.de)} → {brl(h.para)}{h.usuario ? ` · ${h.usuario}` : ''}</small>)}</details>}</div></td>
              <td data-label="Situação do preço">{i.reajuste ? <span className={`pill ${SITUACAO_PRECO[i.reajuste.situacao].tom}`}>{SITUACAO_PRECO[i.reajuste.situacao].label}</span> : '—'}</td>
              <td data-label="Markup" className="r"><div className="log-cel">{i.markup_atual === null ? '—' : <span className={i.markup_alvo && i.markup_atual < i.markup_alvo * 0.99 ? 'bon-ruim' : ''}>{dec(i.markup_atual)}×</span>}{i.markup_alvo && <small>alvo {dec(i.markup_alvo)}× · {i.setor}</small>}</div></td>
              <td data-label="Preço de referência" className="r money">{i.preco_ref === null ? '—' : brl(i.preco_ref)}</td>
              <td data-label="Atual × referência" className="r money"><div className="log-cel">{i.preco_dif_ref === null ? '—' : <span className={i.preco_dif_ref_pct !== null && i.preco_dif_ref_pct < -1 ? 'bon-ruim' : ''}>{i.preco_dif_ref > 0 ? '+' : i.preco_dif_ref < 0 ? '−' : ''}{brl(Math.abs(i.preco_dif_ref))}</span>}{i.preco_dif_ref_pct !== null && <small>{i.preco_dif_ref_pct > 0 ? '+' : ''}{pct(i.preco_dif_ref_pct, 1)}</small>}</div></td>
              <td data-label="Margem real" className="r">{pct(i.margem_real_pct, 1)}</td>
              <td data-label="Deixa de ganhar" className="r money">{i.deixa_de_ganhar > 0 ? <span className="bon-ruim">{brl(i.deixa_de_ganhar)}</span> : '—'}</td>
            </tr>))}</tbody>
        </table></div>
      </section>

      <section className="panel rec-sec">
        <h2>Lotes e validade</h2>
        <div className="table-wrap cards-sm"><table>
          <caption className="sr-only">Lotes e validade</caption>
          <thead><tr><th>Produto</th><th>Lotes no XML</th><th>Lançado no ERP</th><th className="r">Venda/dia</th></tr></thead>
          <tbody>{d.itens.map(i => (
            <tr key={i.chave}>
              <td data-label="Produto" className="wrap">{nomeDe(i)}</td>
              <td data-label="Lotes no XML" className="wrap"><div className="log-cel">{i.lotes.length ? i.lotes.map((l, k) => <small key={k}>{l.lote}{l.qtd !== null ? ` · ${dec(l.qtd)} ${i.unidade}` : ''} · val. {br(l.validade)} · NF {l.nota}{l.bonificacao ? ' (bonif.)' : ''}</small>) : <span className="muted">o XML não traz lote</span>}</div></td>
              <td data-label="Lançado no ERP" className="wrap">{i.lancado ? `lote ${i.lotes_lancados.join(', ') || '—'} · val. ${i.validades_lancadas.map(br).join(', ') || '—'}` : 'não lançado'}</td>
              <td data-label="Venda/dia" className="r">{i.venda_dia > 0 ? dec(i.venda_dia) : 'sem venda'}</td>
            </tr>))}</tbody>
        </table></div>
      </section>

      <section className="panel rec-sec">
        <h2>Observações da conferência</h2>
        <textarea className="rec-obs-geral" rows={3} maxLength={2000} value={obs ?? d.auditoria.observacao} onChange={e => setObs(e.target.value)} disabled={fechada} aria-label="Observações da conferência" placeholder="Ex.: caixa 3 chegou amassada; transportadora avisada." />
        {!fechada && obs !== null && obs !== d.auditoria.observacao && <button type="button" className="btn small" data-exportar="nao" onClick={async () => { if (await acao('status', { id, observacao: obs }, 'Observação salva.')) setObs(null) }}><Save size={15} aria-hidden />Salvar observação</button>}
        <p className="muted rec-assina">Conferido por: ____________________ &nbsp; Data: ___/___/______ &nbsp; Visto da gerência: ____________________</p>
      </section>
      {itemDe.size === 0 && <Empty>Sem itens.</Empty>}
    </>
  )
}

function agrupar(achados: Achado[]) {
  const m = new Map<string, { codigo: string; nivel: Achado['nivel']; lista: Achado[]; impacto: number; acoes: string[] }>()
  for (const a of achados) {
    const g = m.get(a.codigo) ?? { codigo: a.codigo, nivel: a.nivel, lista: [], impacto: 0, acoes: [] }
    g.lista.push(a); g.impacto += a.impacto ?? 0
    if (a.nivel === 'erro' || (a.nivel === 'atencao' && g.nivel === 'info')) g.nivel = a.nivel
    if (a.acao && !g.acoes.includes(a.acao)) g.acoes.push(a.acao)
    m.set(a.codigo, g)
  }
  const ordem = { erro: 0, atencao: 1, info: 2 }
  return [...m.values()].sort((a, b) => ordem[a.nivel] - ordem[b.nivel] || b.impacto - a.impacto)
}

function Vincular({ item, fechar, salvar }: { item: Item; fechar: () => void; salvar: (c: Record<string, unknown>) => void }) {
  const [busca, setBusca] = useState(item.ean ?? item.descricao_nota.split(' ').slice(0, 2).join(' '))
  const [termo, setTermo] = useState(busca)
  const [escolhido, setEscolhido] = useState<number | null>(item.idmercadoriavariacao)
  const [fator, setFator] = useState(String(item.fator).replace('.', ','))
  const r = useApi<{ rows: Prod[] }>(termo.trim().length >= 2 ? `dash/produtos?busca=${encodeURIComponent(termo.trim())}&limit=8&offset=0` : null)
  return (
    <div className="rec-vinc-box">
      <p><b>{item.descricao_nota}</b> <span className="muted">(código {item.cprod} do fornecedor{item.ean ? `, barras ${item.ean}` : ''}, unidade {item.unidade})</span></p>
      <form className="rec-form" onSubmit={e => { e.preventDefault(); setTermo(busca) }}>
        <label>Buscar produto da loja<input value={busca} onChange={e => setBusca(e.target.value)} placeholder="nome, código ou código de barras" /></label>
        <button type="submit" className="btn secondary small"><Search size={15} aria-hidden />Buscar</button>
        <label>Unidades por {item.unidade}<input value={fator} onChange={e => setFator(e.target.value)} inputMode="decimal" className="rec-in" /></label>
      </form>
      {r.loading && <p className="muted">Buscando…</p>}
      {r.data && (r.data.rows.length ? <ul className="rec-cands">{r.data.rows.map(p => (
        <li key={p.idmercadoriavariacao}><label><input type="radio" name={`v-${item.chave}`} checked={escolhido === p.idmercadoriavariacao} onChange={() => setEscolhido(p.idmercadoriavariacao)} /> {p.descricao} <small className="muted">cód. {p.idmercadoriavariacao}{p.codigobarras ? ` · ${p.codigobarras}` : ''} · estoque {dec(Number(p.estoque_atual ?? 0))}</small></label></li>))}</ul>
        : <p className="muted">Nenhum produto encontrado.</p>)}
      <div className="rec-botoes">
        <button type="button" className="btn small" onClick={() => salvar({ emit_cnpj: item.emit_cnpj, cprod: item.cprod, idmercadoriavariacao: escolhido, fator: fator.replace(',', '.') })}><Save size={15} aria-hidden />Salvar vínculo</button>
        <button type="button" className="btn secondary small" onClick={fechar}>Cancelar</button>
        <span className="muted"><TriangleAlert size={13} aria-hidden /> Vale para as próximas notas deste fornecedor.</span>
      </div>
    </div>
  )
}
