// Tributação (ICMS): como cada produto vendido no período está cadastrado no ERP para o cálculo do ICMS
// (Tributada, Isenta ou Substituída/ST), com CST, alíquota e redução da regra do Pará, o ICMS estimado pelo
// cadastro e os alertas de cadastro (mesmo NCM com tributação diferente, produto sem perfil).

import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { AlertTriangle, FileSpreadsheet, FileText, Landmark, Receipt, ShieldCheck } from 'lucide-react'
import { useApi } from '../api'
import { brl, data as fmtData, dec, haQuanto, int, pct } from '../format'
import { baixarExcel, baixarPdf, type Secao } from '../exportar'
import { ItemLink } from '../ProdutoPainel'
import { Empty, ErrorState, Loading, Metric, PageHead, SearchBox, Tabs } from '../ui'

type Regra = { perfil: number; natureza: number; classificacao: number; cst: number; pericms: number; pericmsst: number; permva: number; perreducaoicms: number; perreducaoicmsst: number; perfcep: number }
type Tupla = [number, string, string | null, number | null, number | null, number | null, number, number, number]
type Resp = { de: string; ate: string; completo: boolean; lido_em: string | null; produtos_lidos: number; perfis: { id: number; descricao: string; tipo: string }[]; regras: Regra[]; classificacoes: { id: number; descricao: string }[]; limitado: boolean; itens: Tupla[] }

const NOMES: Record<number, string> = { 0: 'Sem perfil', 1: 'Tributada', 2: 'Isenta', 3: 'Substituída (ST)' }
const CLS: Record<number, string> = { 0: 'bad', 1: 'info', 2: 'neutral', 3: 'warn' }
const ORIGEM: Record<string, string> = { empresa: 'Variação na empresa', variacao: 'Variação', mercadoria: 'Mercadoria', nenhum: '—' }
const PAG = 100

const hoje = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Belem' }).format(new Date())
const somaDias = (iso: string, d: number) => { const [y, m, dd] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd + d)).toISOString().slice(0, 10) }
function periodo(p: string): [string, string] {
  const h = hoje(), [y, m] = h.split('-').map(Number)
  const dow = (new Date(h + 'T12:00:00Z').getUTCDay() + 6) % 7 // segunda = 0
  switch (p) {
    case 'semana': return [somaDias(h, -dow), h]
    case 'semana_passada': return [somaDias(h, -dow - 7), somaDias(h, -dow - 1)]
    case 'mes_passado': return [new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10), new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10)]
    case 'ano': return [`${y}-01-01`, h]
    case 'ano_passado': return [`${y - 1}-01-01`, `${y - 1}-12-31`]
    default: return [`${h.slice(0, 8)}01`, h]
  }
}
const PERIODOS = [{ id: 'semana', label: 'Esta semana' }, { id: 'semana_passada', label: 'Semana passada' }, { id: 'mes', label: 'Este mês' }, { id: 'mes_passado', label: 'Mês passado' }, { id: 'ano', label: 'Este ano' }, { id: 'ano_passado', label: 'Ano passado' }]

function efetivo(pe: number | null, pv: number | null, pm: number | null) {
  if (pe === null && pv === null && pm === null) return { perfil: -1, origem: 'nao_lido' }
  if ((pe ?? 0) > 0) return { perfil: pe!, origem: 'empresa' }
  if ((pv ?? 0) > 0) return { perfil: pv!, origem: 'variacao' }
  if ((pm ?? 0) > 0) return { perfil: pm!, origem: 'mercadoria' }
  return { perfil: 0, origem: 'nenhum' }
}

export default function Tributacao() {
  const [sp, setSp] = useSearchParams()
  const set = (k: Record<string, string | null>) => setSp(prev => { const n = new URLSearchParams(prev); for (const [a, b] of Object.entries(k)) b === null || b === '' ? n.delete(a) : n.set(a, b); return n }, { replace: true })
  const p = sp.get('periodo') ?? 'mes'
  const [d0, a0] = periodo(p)
  const de = sp.get('de') ?? d0, ate = sp.get('ate') ?? a0
  const filtro = sp.get('perfil') ?? ''
  const busca = sp.get('busca') ?? ''
  const [pagina, setPagina] = useState(1)
  const { data: r, error, loading, reload } = useApi<Resp>(`dash/tributacao?de=${de}&ate=${ate}`)

  const nomePerfil = (id: number) => id === -1 ? 'Ainda não lido' : (NOMES[id] ?? r?.perfis.find(x => x.id === id)?.descricao ?? `Perfil ${id}`)
  // Regra do perfil para venda dentro do Pará: a da operação padrão (natureza 0), primeira classificação.
  const regraDe = useMemo(() => {
    const m = new Map<number, { regra: Regra | null; variacoes: number }>()
    for (const id of [1, 2, 3, ...(r?.regras ?? []).map(x => x.perfil)]) {
      const todas = (r?.regras ?? []).filter(x => x.perfil === id)
      const padrao = todas.filter(x => x.natureza === 0)
      const unicas = new Set(todas.map(x => `${x.cst}|${x.pericms}|${x.perreducaoicms}|${x.pericmsst}`)).size
      m.set(id, { regra: (padrao[0] ?? todas[0]) ?? null, variacoes: unicas })
    }
    return m
  }, [r])

  const linhas = useMemo(() => (r?.itens ?? []).map(([id, nome, ncm, pe, pv, pm, qtd, valor, vendas]) => {
    const e = efetivo(pe, pv, pm)
    const regra = regraDe.get(e.perfil)?.regra ?? null
    const icms = e.perfil === 1 && regra ? Math.round(valor * (1 - (regra.perreducaoicms || 0) / 100) * (regra.pericms || 0)) / 100 : 0
    return { id, nome, ncm, perfil: e.perfil, origem: e.origem, regra, qtd, valor, vendas, icms }
  }), [r, regraDe])

  // Mesmo NCM cadastrado com tributações diferentes: forte indício de cadastro errado.
  const conflitos = useMemo(() => {
    const por = new Map<string, typeof linhas>()
    for (const l of linhas) if (l.ncm && l.perfil > 0) por.set(l.ncm, [...(por.get(l.ncm) ?? []), l])
    return [...por.entries()].filter(([, ls]) => new Set(ls.map(x => x.perfil)).size > 1)
      .map(([ncm, ls]) => ({ ncm, ls, valor: ls.reduce((a, x) => a + x.valor, 0) })).sort((a, b) => b.valor - a.valor)
  }, [linhas])
  const idsConflito = useMemo(() => new Set(conflitos.flatMap(c => c.ls.map(x => x.id))), [conflitos])

  const visiveis = linhas.filter(l => (filtro === '' || (filtro === 'conflito' ? idsConflito.has(l.id) : String(l.perfil) === filtro)) && (!busca || l.nome.toUpperCase().includes(busca.toUpperCase()) || String(l.id) === busca || (l.ncm ?? '').startsWith(busca)))
  const paginas = Math.max(1, Math.ceil(visiveis.length / PAG))
  const resumo = [1, 3, 2, 0, -1].map(id => { const ls = linhas.filter(l => l.perfil === id); return { id, produtos: ls.length, valor: ls.reduce((a, l) => a + l.valor, 0), icms: ls.reduce((a, l) => a + l.icms, 0) } }).filter(x => x.produtos > 0 || x.id >= 1)
  const total = linhas.reduce((a, l) => a + l.valor, 0)
  const periodoTxt = `${fmtData(de)} a ${fmtData(ate)}`

  const secao = (ls: typeof linhas): Secao => ({
    nome: 'Produtos', colunas: [
      { chave: 'id', titulo: 'Código', tipo: 'texto' }, { chave: 'nome', titulo: 'Produto', tipo: 'texto' }, { chave: 'ncm', titulo: 'NCM', tipo: 'texto' },
      { chave: 'tributacao', titulo: 'Tributação', tipo: 'texto' }, { chave: 'origem', titulo: 'Definida na', tipo: 'texto' }, { chave: 'cst', titulo: 'CST', tipo: 'texto' },
      { chave: 'aliq', titulo: 'Alíquota ICMS', tipo: 'pct' }, { chave: 'red', titulo: 'Redução base', tipo: 'pct' }, { chave: 'qtd', titulo: 'Qtd vendida', tipo: 'numero' },
      { chave: 'valor', titulo: 'Valor vendido', tipo: 'moeda' }, { chave: 'icms', titulo: 'ICMS estimado', tipo: 'moeda' }],
    linhas: ls.map(l => ({ id: String(l.id), nome: l.nome, ncm: l.ncm ?? '', tributacao: nomePerfil(l.perfil), origem: ORIGEM[l.origem] ?? '', cst: l.regra ? String(l.regra.cst).padStart(2, '0') : '', aliq: l.regra?.pericms ?? null, red: l.regra?.perreducaoicms ?? null, qtd: l.qtd, valor: l.valor, icms: l.icms })),
    totais: { qtd: ls.reduce((a, l) => a + l.qtd, 0), valor: Math.round(ls.reduce((a, l) => a + l.valor, 0) * 100) / 100, icms: Math.round(ls.reduce((a, l) => a + l.icms, 0) * 100) / 100 },
  })
  const baixar = (tipo: 'xlsx' | 'pdf') => {
    const doc = { titulo: 'Tributação de ICMS dos produtos', subtitulo: `Vendas de ${periodoTxt} · ${filtro === '' ? 'todas as tributações' : filtro === 'conflito' ? 'mesmo NCM com tributação diferente' : nomePerfil(Number(filtro))} · regra de venda dentro do Pará · ICMS estimado pelo cadastro`,
      arquivo: `tributacao icms ${de} a ${ate}`, secoes: [
        { nome: 'Resumo', colunas: [{ chave: 'trib', titulo: 'Tributação', tipo: 'texto' as const }, { chave: 'produtos', titulo: 'Produtos', tipo: 'inteiro' as const }, { chave: 'valor', titulo: 'Valor vendido', tipo: 'moeda' as const }, { chave: 'part', titulo: '% do vendido', tipo: 'pct' as const }, { chave: 'icms', titulo: 'ICMS estimado', tipo: 'moeda' as const }],
          linhas: resumo.map(x => ({ trib: nomePerfil(x.id), produtos: x.produtos, valor: x.valor, part: total ? x.valor / total * 100 : null, icms: x.icms })) },
        secao(visiveis)] }
    return tipo === 'xlsx' ? baixarExcel(doc) : baixarPdf(doc)
  }

  return (
    <>
      <PageHead section="Análises" title="Tributação (ICMS)">
        Como cada produto vendido no período está cadastrado no ERP para o cálculo do ICMS: Tributada, Isenta ou Substituída (ICMS-ST), de onde vem essa definição (variação na empresa, variação ou mercadoria), o CST e a alíquota da regra de venda dentro do Pará. O ICMS estimado é calculado pelo cadastro (valor vendido × (1 − redução) × alíquota) só nos tributados; o valor oficial é o da nota fiscal. Alertas: mesmo NCM com tributação diferente e produtos sem perfil.
      </PageHead>
      <div className="toolbar">
        <Tabs label="Período" value={sp.get('de') ? 'livre' : p} onChange={v => { set({ periodo: v, de: null, ate: null }); setPagina(1) }} options={PERIODOS} />
        <label className="field-inline">De <input className="input" type="date" value={de} max={ate} onChange={e => e.target.value && set({ de: e.target.value, ate })} /></label>
        <label className="field-inline">Até <input className="input" type="date" value={ate} min={de} onChange={e => e.target.value && set({ de, ate: e.target.value })} /></label>
      </div>
      {error ? <ErrorState message={error} onRetry={reload} /> : !r ? <Loading rows={8} /> : (
        <div aria-busy={loading || undefined}>
          {!r.completo && <p className="hint aviso-carga"><AlertTriangle size={14} aria-hidden /> Lendo a tributação do ERP pela primeira vez: {int(r.produtos_lidos)} produtos lidos até agora (de cerca de 16 mil). Os que faltam aparecem como "Ainda não lido"; a leitura termina sozinha em alguns minutos.</p>}
          {r.completo && r.lido_em && <p className="hint">Tributação lida do ERP {haQuanto(r.lido_em)} (atualiza toda madrugada).</p>}
          <div className="metrics">
            {resumo.filter(x => x.id >= 0).slice(0, 4).map(x => (
              <Metric key={x.id} icon={x.id === 1 ? <Receipt size={18} /> : x.id === 3 ? <Landmark size={18} /> : x.id === 2 ? <ShieldCheck size={18} /> : <AlertTriangle size={18} />} tone={x.id === 1 ? 'turquoise' : x.id === 3 ? 'gold' : x.id === 2 ? 'blue' : 'red'}
                label={nomePerfil(x.id)} value={`${int(x.produtos)} produtos`} detail={`${brl(x.valor)} vendidos (${total ? pct(x.valor / total * 100) : '—'})${x.id === 1 ? ` · ICMS estimado ${brl(x.icms)}` : ''}`}
                onClick={() => { set({ perfil: filtro === String(x.id) ? null : String(x.id) }); setPagina(1) }} pressed={filtro === String(x.id)} />))}
          </div>

          <section className="aud-card" style={{ margin: '4px 0 18px' }}>
            <h3>Regras de ICMS do ERP para venda dentro do Pará</h3>
            <div className="table-wrap"><table><caption className="sr-only">Regras por perfil</caption>
              <thead><tr><th>Tributação</th><th className="r">CST</th><th className="r">Alíquota ICMS</th><th className="r">Redução da base</th><th className="r">FCP</th><th className="r">ICMS-ST</th><th className="r">MVA</th><th>Observação</th></tr></thead>
              <tbody>{[1, 2, 3].map(id => { const g = regraDe.get(id), x = g?.regra; return (
                <tr key={id}><td><span className={`pill ${CLS[id]}`}>{nomePerfil(id)}</span></td>
                  <td className="r">{x ? String(x.cst).padStart(2, '0') : '—'}</td><td className="r">{x ? pct(x.pericms) : '—'}</td><td className="r">{x ? pct(x.perreducaoicms) : '—'}</td>
                  <td className="r">{x ? pct(x.perfcep) : '—'}</td><td className="r">{x ? pct(x.pericmsst) : '—'}</td><td className="r">{x ? pct(x.permva) : '—'}</td>
                  <td>{!x ? 'Regra ainda não lida' : (g!.variacoes > 1 ? `${g!.variacoes} combinações conforme a operação/cliente; mostrada a padrão` : 'Regra única')}</td></tr>) })}</tbody>
            </table></div>
          </section>

          {conflitos.length > 0 && (
            <section className="aud-card" style={{ marginBottom: 18 }}>
              <h3><span className="aud-bad"><AlertTriangle size={16} aria-hidden /> {conflitos.length} NCMs com tributação diferente entre produtos</span></h3>
              <p className="hint">Produtos com o mesmo NCM normalmente seguem a mesma regra de ICMS. Confira o cadastro destes no ERP (perfil tributário estadual).</p>
              <button type="button" className="chip" aria-pressed={filtro === 'conflito'} onClick={() => { set({ perfil: filtro === 'conflito' ? null : 'conflito' }); setPagina(1) }}>Mostrar só esses produtos</button>
            </section>
          )}

          <div className="toolbar">
            <Tabs label="Tributação" value={filtro} onChange={v => { set({ perfil: v || null }); setPagina(1) }} options={[{ id: '', label: 'Todas' }, { id: '1', label: 'Tributada' }, { id: '3', label: 'Substituída (ST)' }, { id: '2', label: 'Isenta' }, { id: '0', label: 'Sem perfil' }, { id: 'conflito', label: 'NCM divergente' }]} />
            <SearchBox value={busca} onChange={v => { set({ busca: v }); setPagina(1) }} placeholder="Produto, código ou NCM" />
            <button type="button" className="btn secondary small" onClick={() => baixar('xlsx')}><FileSpreadsheet size={15} aria-hidden />Excel (lista completa)</button>
            <button type="button" className="btn secondary small" onClick={() => baixar('pdf')}><FileText size={15} aria-hidden />PDF (lista completa)</button>
          </div>
          {r.limitado && <p className="hint">O período tem mais de 5 mil produtos vendidos: mostrando os 5 mil de maior valor.</p>}
          {!visiveis.length ? <Empty>Nenhum produto com esses filtros no período.</Empty> : (
            <>
              <div className="table-wrap" tabIndex={0} role="region" aria-label="Tributação por produto"><table>
                <caption className="sr-only">Tributação por produto</caption>
                <thead><tr><th>Produto</th><th>NCM</th><th>Tributação</th><th>Definida na</th><th className="r">CST</th><th className="r">Alíquota</th><th className="r">Redução</th><th className="r">Qtd vendida</th><th className="r">Valor vendido</th><th className="r">ICMS estimado</th></tr></thead>
                <tbody>{visiveis.slice((pagina - 1) * PAG, pagina * PAG).map(l => (
                  <tr key={l.id}>
                    <td className="wrap"><ItemLink id={l.id}>{l.nome}</ItemLink>{idsConflito.has(l.id) && <small className="down">NCM com tributação diferente em outros produtos</small>}</td>
                    <td>{l.ncm ?? '—'}</td>
                    <td><span className={`pill ${l.perfil === -1 ? 'neutral' : CLS[l.perfil] ?? 'neutral'}`}>{nomePerfil(l.perfil)}</span></td>
                    <td>{ORIGEM[l.origem] ?? '—'}</td>
                    <td className="r">{l.regra ? String(l.regra.cst).padStart(2, '0') : '—'}</td>
                    <td className="r">{l.regra ? pct(l.regra.pericms) : '—'}</td>
                    <td className="r">{l.regra && l.regra.perreducaoicms ? pct(l.regra.perreducaoicms) : '—'}</td>
                    <td className="r">{dec(l.qtd)}</td>
                    <td className="r money">{brl(l.valor)}</td>
                    <td className="r money">{l.perfil === 1 ? brl(l.icms) : <span className="muted">{l.perfil === 3 ? 'retido (ST)' : '—'}</span>}</td>
                  </tr>))}</tbody>
                <tfoot><tr><td>Total ({int(visiveis.length)} produtos)</td><td /><td /><td /><td /><td /><td />
                  <td className="r">{dec(visiveis.reduce((a, l) => a + l.qtd, 0))}</td>
                  <td className="r money">{brl(visiveis.reduce((a, l) => a + Math.round(l.valor * 100), 0) / 100)}</td>
                  <td className="r money">{brl(visiveis.reduce((a, l) => a + Math.round(l.icms * 100), 0) / 100)}</td></tr></tfoot>
              </table></div>
              <div className="pager"><span>{int(visiveis.length)} produtos · {periodoTxt}</span>
                <span><button className="btn secondary" disabled={pagina <= 1} onClick={() => setPagina(x => x - 1)}>Anterior</button> {pagina} de {paginas} <button className="btn secondary" disabled={pagina >= paginas} onClick={() => setPagina(x => x + 1)}>Próxima</button></span></div>
            </>
          )}
        </div>
      )}
    </>
  )
}
