// Cadastro e edição de uma nota do Controle por nota: empresa, fornecedor, número, data, produtos (do cadastro do
// sistema ou sem cadastro), quantidade, custo unitário e parcelas.
import { useEffect, useState } from 'react'
import { Plus, Trash2, X } from 'lucide-react'
import { api } from './api'
import { brl, dec } from './format'
import { ErrorState, Loading } from './ui'

type Item = { id: string; descricao: string; codigo_fornecedor: string; ean: string; qtd: string; custo: string }
type Parcela = { vencimento: string; valor: string }
type Achado = { idmercadoriavariacao: number; descricao: string | null; codigobarras: string | null; estoque_atual: number | string | null }
type Salva = {
  chave: string; empresa: string; fornecedor: string; numero?: string; entrada: string; destinatario?: string; observacao?: string; valor_nota?: number
  parcelas?: { vencimento: string; valor: number }[]; itens: { id: number | null; descricao: string; codigo_fornecedor?: string; ean?: string; qtd: number; custo: number }[]
}

const num = (v: string) => { const x = Number(v.replace(/\s/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.')); return Number.isFinite(x) ? x : NaN }
const txt = (v: number) => String(v).replace('.', ',')
const din = (v: number) => v.toFixed(2).replace('.', ',')
const hoje = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10)
const maisDias = (d: string, n: number) => new Date(new Date(`${d}T12:00:00Z`).getTime() + n * 86400_000).toISOString().slice(0, 10)

export default function NotaForm({ chave, empresaPadrao, empresas, onSalvo, onCancelar }: {
  chave: string | null; empresaPadrao: string | null; empresas: string[]; onSalvo: (chave: string, empresa: string) => void; onCancelar: () => void
}) {
  const [carregando, setCarregando] = useState(!!chave)
  const [erroCarga, setErroCarga] = useState('')
  const [empresa, setEmpresa] = useState(empresaPadrao ?? '')
  const [fornecedor, setFornecedor] = useState('')
  const [numero, setNumero] = useState('')
  const [entrada, setEntrada] = useState(hoje())
  const [destinatario, setDestinatario] = useState('')
  const [observacao, setObservacao] = useState('')
  const [valorNota, setValorNota] = useState('')
  const [itens, setItens] = useState<Item[]>([])
  const [parcelas, setParcelas] = useState<Parcela[]>([])
  const [q, setQ] = useState('')
  const [achados, setAchados] = useState<Achado[]>([])
  const [gerar, setGerar] = useState({ n: '1', primeira: maisDias(hoje(), 30), intervalo: '30' })
  const [erro, setErro] = useState('')
  const [salvando, setSalvando] = useState(false)

  useEffect(() => {
    if (!chave) return
    api<Salva>(`dash/controle-nota-cadastro?nota=${encodeURIComponent(chave)}`).then(n => {
      setEmpresa(n.empresa); setFornecedor(n.fornecedor); setNumero(n.numero ?? ''); setEntrada(n.entrada); setDestinatario(n.destinatario ?? ''); setObservacao(n.observacao ?? '')
      setValorNota(n.valor_nota !== undefined ? din(n.valor_nota) : '')
      setItens(n.itens.map(i => ({ id: i.id === null ? '' : String(i.id), descricao: i.descricao, codigo_fornecedor: i.codigo_fornecedor ?? '', ean: i.ean ?? '', qtd: txt(i.qtd), custo: din(i.custo) })))
      setParcelas((n.parcelas ?? []).map(p => ({ vencimento: p.vencimento, valor: din(p.valor) })))
    }).catch(e => setErroCarga(e.message)).finally(() => setCarregando(false))
  }, [chave])

  // Busca de produto do cadastro (nome, código ou código de barras).
  useEffect(() => {
    const t = q.trim()
    if (t.length < 2) { setAchados([]); return }
    const h = setTimeout(() => { api<{ rows: Achado[] }>(`dash/produtos?busca=${encodeURIComponent(t)}&limit=8&offset=0`).then(r => setAchados(r.rows)).catch(() => setAchados([])) }, 300)
    return () => clearTimeout(h)
  }, [q])

  if (carregando) return <Loading rows={6} />
  if (erroCarga) return <ErrorState message={erroCarga} onRetry={onCancelar} />

  const muda = (k: number, campo: keyof Item, v: string) => setItens(l => l.map((x, i) => (i === k ? { ...x, [campo]: v } : x)))
  const total = itens.reduce((a, i) => a + (num(i.qtd) || 0) * (num(i.custo) || 0), 0)
  const valor = valorNota.trim() ? num(valorNota) : total
  const somaParc = parcelas.reduce((a, p) => a + (num(p.valor) || 0), 0)
  const adicionar = (a: Achado) => {
    setItens(l => [...l, { id: String(a.idmercadoriavariacao), descricao: a.descricao ?? `Produto ${a.idmercadoriavariacao}`, codigo_fornecedor: '', ean: a.codigobarras ?? '', qtd: '1', custo: '' }])
    setQ(''); setAchados([])
  }
  const gerarParcelas = () => {
    const n = Math.max(1, Math.min(60, Math.round(num(gerar.n) || 1))), passo = Math.max(1, Math.round(num(gerar.intervalo) || 30))
    if (!(valor > 0)) { setErro('Informe os produtos (ou o valor da nota) antes de gerar as parcelas.'); return }
    const base = Math.floor(valor * 100 / n) / 100, resto = Math.round((valor - base * n) * 100) / 100
    setParcelas(Array.from({ length: n }, (_, i) => ({ vencimento: maisDias(gerar.primeira, i * passo), valor: din(Math.round((base + (i === n - 1 ? resto : 0)) * 100) / 100) })))
    setErro('')
  }
  const salvar = async () => {
    setErro(''); setSalvando(true)
    try {
      const r = await api<{ chave: string; empresa: string }>('dash/controle-nota', { method: 'POST', body: JSON.stringify({
        chave, empresa, fornecedor, numero, entrada, destinatario, observacao, valor_nota: valorNota.trim() ? num(valorNota) : null,
        itens: itens.map(i => ({ id: i.id.trim() ? Number(i.id) : null, descricao: i.descricao, codigo_fornecedor: i.codigo_fornecedor, ean: i.ean, qtd: num(i.qtd), custo: num(i.custo) })),
        parcelas: parcelas.map(p => ({ vencimento: p.vencimento, valor: num(p.valor) })),
      }) })
      onSalvo(r.chave, r.empresa)
    } catch (e) { setErro(e instanceof Error ? e.message : String(e)); setSalvando(false) }
  }

  return (
    <section className="panel section nf" aria-labelledby="nf-h">
      <div className="group-title"><h2 id="nf-h">{chave ? 'Editar nota' : 'Nova nota de entrada'}</h2><button type="button" className="ver-mais" onClick={onCancelar}><X size={14} aria-hidden /> cancelar</button></div>
      <div className="nf-grid">
        <label>Empresa<input className="input" list="nf-empresas" value={empresa} onChange={e => setEmpresa(e.target.value)} placeholder="Empresa parceira" /></label>
        <datalist id="nf-empresas">{empresas.map(e => <option key={e} value={e} />)}</datalist>
        <label>Fornecedor<input className="input" value={fornecedor} onChange={e => setFornecedor(e.target.value)} placeholder="Razão social do fornecedor" /></label>
        <label>Número da nota<input className="input" value={numero} onChange={e => setNumero(e.target.value)} placeholder="Ex.: NF-e 123456" /></label>
        <label>Data de entrada<input className="input" type="date" value={entrada} onChange={e => setEntrada(e.target.value)} /></label>
        <label>Destinatário (opcional)<input className="input" value={destinatario} onChange={e => setDestinatario(e.target.value)} placeholder="Quem aparece na nota" /></label>
        <label>Valor da nota<input className="input" inputMode="decimal" value={valorNota} onChange={e => setValorNota(e.target.value)} placeholder={`${brl(total)} (soma dos produtos)`} /></label>
        <label className="nf-largo">Observação<input className="input" value={observacao} onChange={e => setObservacao(e.target.value)} placeholder="Ex.: giro de capital, número do pedido" /></label>
      </div>

      <h3 className="nf-sub">Produtos ({itens.length})</h3>
      <div className="nf-busca">
        <input className="input" type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Buscar produto do sistema: nome, código ou código de barras" aria-label="Buscar produto para a nota" />
        {achados.length > 0 && (
          <ul className="nf-achados" role="listbox">
            {achados.map(a => <li key={a.idmercadoriavariacao}><button type="button" onClick={() => adicionar(a)}><b>{a.idmercadoriavariacao}</b> {a.descricao}<small>estoque {dec(a.estoque_atual ?? 0)}</small></button></li>)}
          </ul>
        )}
        <button type="button" className="btn secondary small" onClick={() => setItens(l => [...l, { id: '', descricao: q.trim().toUpperCase(), codigo_fornecedor: '', ean: '', qtd: '1', custo: '' }])}><Plus size={14} aria-hidden />Produto sem cadastro</button>
      </div>
      {itens.length > 0 && (
        <div className="table-wrap">
          <table className="nf-tabela">
            <caption className="sr-only">Produtos da nota</caption>
            <thead><tr><th>Código</th><th>Descrição</th><th>Cód. fornecedor</th><th className="r">Qtd</th><th className="r">Custo unit.</th><th className="r">Total</th><th><span className="sr-only">Remover</span></th></tr></thead>
            <tbody>
              {itens.map((i, k) => (
                <tr key={k}>
                  <td><input className="input nf-cod" inputMode="numeric" value={i.id} onChange={e => muda(k, 'id', e.target.value.replace(/\D/g, ''))} placeholder="sem" aria-label="Código no sistema" /></td>
                  <td><input className="input" value={i.descricao} onChange={e => muda(k, 'descricao', e.target.value)} aria-label="Descrição" /></td>
                  <td><input className="input nf-cod" value={i.codigo_fornecedor} onChange={e => muda(k, 'codigo_fornecedor', e.target.value)} aria-label="Código do fornecedor" /></td>
                  <td className="r"><input className="input nf-num" inputMode="decimal" value={i.qtd} onChange={e => muda(k, 'qtd', e.target.value)} aria-label="Quantidade" /></td>
                  <td className="r"><input className="input nf-num" inputMode="decimal" value={i.custo} onChange={e => muda(k, 'custo', e.target.value)} placeholder="0,00" aria-label="Custo unitário" /></td>
                  <td className="r money">{brl((num(i.qtd) || 0) * (num(i.custo) || 0))}</td>
                  <td><button type="button" className="icon-btn" onClick={() => setItens(l => l.filter((_, x) => x !== k))} aria-label={`Remover ${i.descricao}`}><Trash2 size={15} /></button></td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr><td colSpan={5}>Soma dos produtos</td><td className="r money">{brl(total)}</td><td></td></tr></tfoot>
          </table>
        </div>
      )}
      <p className="hint">Código = código do produto no sistema (é por ele que as vendas são contadas). Sem código, o produto fica na nota, mas a saída dele não é contada até você preencher o código.</p>

      <h3 className="nf-sub">Parcelas ({parcelas.length})</h3>
      <div className="nf-gerar">
        <label>Quantas<input className="input nf-num" inputMode="numeric" value={gerar.n} onChange={e => setGerar(g => ({ ...g, n: e.target.value }))} /></label>
        <label>1º vencimento<input className="input" type="date" value={gerar.primeira} onChange={e => setGerar(g => ({ ...g, primeira: e.target.value }))} /></label>
        <label>A cada (dias)<input className="input nf-num" inputMode="numeric" value={gerar.intervalo} onChange={e => setGerar(g => ({ ...g, intervalo: e.target.value }))} /></label>
        <button type="button" className="btn secondary small" onClick={gerarParcelas}>Gerar parcelas de {brl(valor || 0)}</button>
        <button type="button" className="btn secondary small" onClick={() => setParcelas(l => [...l, { vencimento: maisDias(l[l.length - 1]?.vencimento ?? entrada, 30), valor: '' }])}><Plus size={14} aria-hidden />Parcela</button>
      </div>
      {parcelas.length > 0 && (
        <div className="table-wrap">
          <table className="nf-tabela">
            <caption className="sr-only">Parcelas da nota</caption>
            <thead><tr><th>Parcela</th><th>Vencimento</th><th className="r">Valor</th><th><span className="sr-only">Remover</span></th></tr></thead>
            <tbody>
              {parcelas.map((p, k) => (
                <tr key={k}>
                  <td>{k + 1}ª</td>
                  <td><input className="input" type="date" value={p.vencimento} onChange={e => setParcelas(l => l.map((x, i) => (i === k ? { ...x, vencimento: e.target.value } : x)))} aria-label={`Vencimento da parcela ${k + 1}`} /></td>
                  <td className="r"><input className="input nf-num" inputMode="decimal" value={p.valor} onChange={e => setParcelas(l => l.map((x, i) => (i === k ? { ...x, valor: e.target.value } : x)))} aria-label={`Valor da parcela ${k + 1}`} /></td>
                  <td><button type="button" className="icon-btn" onClick={() => setParcelas(l => l.filter((_, x) => x !== k))} aria-label={`Remover parcela ${k + 1}`}><Trash2 size={15} /></button></td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr><td colSpan={2}>Soma das parcelas</td><td className={`r money ${Math.abs(somaParc - valor) > 0.05 ? 'down' : ''}`}>{brl(somaParc)}</td><td></td></tr></tfoot>
          </table>
        </div>
      )}
      {parcelas.length > 0 && Math.abs(somaParc - valor) > 0.05 && <p className="hint down">A soma das parcelas ({brl(somaParc)}) é diferente do valor da nota ({brl(valor)}).</p>}

      {erro && <p className="notice error" role="alert">{erro}</p>}
      <div className="nf-rodape">
        <button type="button" className="btn" disabled={salvando} onClick={salvar}>{salvando ? 'Salvando…' : chave ? 'Salvar alterações' : 'Cadastrar nota'}</button>
        <button type="button" className="btn secondary" onClick={onCancelar}>Cancelar</button>
      </div>
    </section>
  )
}
