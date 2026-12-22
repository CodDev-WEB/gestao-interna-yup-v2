// Visualização da NF-e no formato da DANFE (retrato, A4), montada a partir do XML importado na conferência.
import { useEffect, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Printer, X } from 'lucide-react'
import { useApi } from '../api'
import { ErrorState, Loading } from '../ui'
import { abrirXml, notaDoXml, rotulo, valorLegivel } from './nfeXml'

type End = { lgr: string | null; nro: string | null; cpl: string | null; bairro: string | null; mun: string | null; uf: string | null; cep: string | null; fone: string | null }
type Item = {
  n: number; cprod: string; ean: string | null; descricao: string; ncm: string | null; cfop: string; unidade: string; qtd: number; vunit: number; vprod: number; vdesc: number
  vipi: number; vicms: number; lotes: { lote: string; qtd: number | null; validade: string | null }[]; info: string | null
  fiscal?: { orig: string | null; cst: string | null; vbc: number; picms: number; pipi: number }
  /** Informações do item que a DANFE imprime embaixo da descrição (lidas do XML no navegador). */
  extras?: string[]
}
type Nota = {
  chave: string; numero: string; serie: string | null; emissao: string | null; saida: string | null; natureza: string; protocolo: string | null; autorizada: boolean
  emit: { cnpj: string | null; nome: string | null; uf: string | null }; dest: { cnpj: string | null; nome: string | null }
  /** Campos extras lidos do XML no navegador. */
  mais?: { im: string | null; cnae: string | null; finalidade: string | null; entrega: string | null; retirada: string | null; contingencia: string | null; obs: string[]; issqn: { vserv: number; vbc: number; viss: number } | null; dest_im: string | null; dest_suframa: string | null }
  total: { vprod: number; vdesc: number; vfrete: number; vseg: number; voutro: number; vst: number; vipi: number; vnf: number; vicms: number }
  itens: Item[]
  danfe?: {
    tpnf: string | null
    emit: { fantasia: string | null; ie: string | null; iest: string | null; crt: string | null; end: End }
    dest: { ie: string | null; email: string | null; end: End }
    transp: { modfrete: string | null; nome: string | null; doc: string | null; ie: string | null; end: string | null; mun: string | null; uf: string | null; placa: string | null; placa_uf: string | null
      vols: { qtd: number | null; esp: string | null; marca: string | null; nvol: string | null; pesol: number | null; pesob: number | null }[] }
    fatura: { nfat: string | null; vorig: number; vdesc: number; vliq: number } | null
    dups: { n: string | null; venc: string | null; valor: number }[]
    pag: { forma: string | null; valor: number }[]
    totais: { vbc: number; vbcst: number; vii: number; vpis: number; vcofins: number; vtottrib: number; vicmsdeson: number; vfcp: number; vfcpst: number }
    infcpl: string | null; infadfisco: string | null; protocolo_em: string | null
  }
}

// ---- Código de barras CODE-128 (conjunto C), o mesmo padrão da chave de acesso na DANFE.
const C128 = '212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112'.split(' ')
export function code128c(digitos: string): number[] {
  const vals = [105]
  for (let i = 0; i < digitos.length; i += 2) vals.push(Number(digitos.slice(i, i + 2)))
  vals.push(vals.reduce((s, v, i) => s + v * (i || 1), 0) % 103, 106)
  return vals.flatMap(v => [...C128[v]].map(Number))
}
function Barras({ valor }: { valor: string }) {
  const larguras = code128c(valor), total = larguras.reduce((s, w) => s + w, 0)
  let x = 0
  return (
    <svg className="danfe-barras" viewBox={`0 0 ${total} 40`} preserveAspectRatio="none" role="img" aria-label={`Código de barras da chave ${valor}`}>
      {larguras.map((w, i) => { const r = i % 2 === 0 ? <rect key={i} x={x} y={0} width={w} height={40} /> : null; x += w; return r })}
    </svg>
  )
}

const f2 = (v: number | null | undefined) => (v ?? 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const f4 = (v: number | null | undefined) => (v ?? 0).toLocaleString('pt-BR', { minimumFractionDigits: 4, maximumFractionDigits: 4 })
const fq = (v: number | null | undefined) => (v ?? 0).toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 4 })
const dia = (iso: string | null | undefined) => iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : ''
const hora = (iso: string | null | undefined) => iso && iso.length > 16 ? iso.slice(11, 19) : ''
const doc = (d: string | null | undefined) => !d ? '' : d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : d.length === 11 ? d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4') : d
const cep = (c: string | null | undefined) => c && c.length === 8 ? `${c.slice(0, 5)}-${c.slice(5)}` : c ?? ''
const fone = (f: string | null | undefined) => { const d = (f ?? '').replace(/\D/g, ''); return d.length === 10 ? `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}` : d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : f ?? '' }
const chaveFmt = (c: string) => c.replace(/(\d{4})(?=\d)/g, '$1 ')
const linhaEnd = (e?: End) => e ? [[e.lgr, e.nro].filter(Boolean).join(', '), e.cpl].filter(Boolean).join(' - ') : ''
const FRETE: Record<string, string> = { '0': '0 - Por conta do emitente', '1': '1 - Por conta do destinatário', '2': '2 - Por conta de terceiros', '3': '3 - Próprio, por conta do remetente', '4': '4 - Próprio, por conta do destinatário', '9': '9 - Sem frete' }
const PAG: Record<string, string> = { '01': 'Dinheiro', '02': 'Cheque', '03': 'Cartão de crédito', '04': 'Cartão de débito', '05': 'Crédito loja', '10': 'Vale alimentação', '11': 'Vale refeição', '12': 'Vale presente', '13': 'Vale combustível', '15': 'Boleto bancário', '16': 'Depósito bancário', '17': 'PIX', '18': 'Transferência', '19': 'Fidelidade', '90': 'Sem pagamento', '99': 'Outros' }

/** Campo da DANFE: rótulo pequeno em cima e o valor embaixo. */
const F = ({ l, v, cls, r }: { l: string; v: React.ReactNode; cls?: string; r?: boolean }) => <div className={`danfe-f${cls ? ` ${cls}` : ''}${r ? ' r' : ''}`}><span>{l}</span><b>{v || '\u00a0'}</b></div>

export function DanfeDoc({ nota: n }: { nota: Nota }) {
  const d = n.danfe, t = n.total, tt = d?.totais
  const vol = d?.transp.vols ?? []
  const somaVol = (k: 'qtd' | 'pesol' | 'pesob') => vol.some(v => v[k] !== null) ? vol.reduce((s, v) => s + (v[k] ?? 0), 0) : null
  const emitEnd = d?.emit.end
  return (
    <article className="danfe">
      <div className="danfe-canhoto">
        <div className="danfe-canhoto-txt">
          <F l="" v={<>RECEBEMOS DE {n.emit.nome} OS PRODUTOS E/OU SERVIÇOS CONSTANTES DA NOTA FISCAL ELETRÔNICA INDICADA AO LADO. EMISSÃO: {dia(n.emissao)} · VALOR TOTAL: R$ {f2(t.vnf)} · DESTINATÁRIO: {n.dest.nome}</>} cls="danfe-canhoto-msg" />
          <div className="danfe-linha"><F l="Data de recebimento" v="" cls="w30" /><F l="Identificação e assinatura do recebedor" v="" cls="cresce" /></div>
        </div>
        <div className="danfe-canhoto-nf"><b>NF-e</b><span>Nº {n.numero.padStart(9, '0').replace(/(\d{3})(\d{3})(\d{3})/, '$1.$2.$3')}</span><span>Série {n.serie ?? ''}</span></div>
      </div>
      <div className="danfe-corte" aria-hidden />

      <div className="danfe-cab">
        <div className="danfe-emit">
          <b className="danfe-emit-nome">{n.emit.nome}</b>
          {d?.emit.fantasia && <small>{d.emit.fantasia}</small>}
          {emitEnd && <span>{linhaEnd(emitEnd)}<br />{[emitEnd.bairro, cep(emitEnd.cep)].filter(Boolean).join(' - ')}<br />{[emitEnd.mun, emitEnd.uf].filter(Boolean).join(' - ')}{emitEnd.fone ? ` · Fone ${fone(emitEnd.fone)}` : ''}</span>}
        </div>
        <div className="danfe-tit">
          <b>DANFE</b>
          <small>Documento Auxiliar da Nota Fiscal Eletrônica</small>
          <div className="danfe-tipo"><span>0 - Entrada<br />1 - Saída</span><b>{d?.tpnf ?? '1'}</b></div>
          <b className="danfe-num">Nº {n.numero.padStart(9, '0').replace(/(\d{3})(\d{3})(\d{3})/, '$1.$2.$3')}</b>
          <span>Série {n.serie ?? ''}</span>
        </div>
        <div className="danfe-chave">
          <Barras valor={n.chave} />
          <F l="Chave de acesso" v={chaveFmt(n.chave)} cls="danfe-chave-num" />
          <p>Consulta de autenticidade no portal nacional da NF-e www.nfe.fazenda.gov.br/portal ou no site da Sefaz autorizadora</p>
        </div>
      </div>
      <div className="danfe-linha">
        <F l="Natureza da operação" v={n.natureza} cls="cresce" />
        <F l="Protocolo de autorização de uso" v={n.protocolo ? `${n.protocolo}${d?.protocolo_em ? ` - ${dia(d.protocolo_em)} ${hora(d.protocolo_em)}` : ''}` : n.autorizada ? '' : 'SEM AUTORIZAÇÃO NO XML'} cls="w40" />
      </div>
      <div className="danfe-linha">
        <F l="Inscrição estadual" v={d?.emit.ie} cls="cresce" />
        <F l="Insc. estadual do subst. trib." v={d?.emit.iest} cls="cresce" />
        {n.mais?.im && <F l="Inscrição municipal" v={n.mais.im} cls="cresce" />}
        {n.mais?.cnae && <F l="CNAE" v={n.mais.cnae} cls="w12" />}
        <F l="CNPJ / CPF" v={doc(n.emit.cnpj)} cls="cresce" />
      </div>
      {(n.mais?.finalidade || n.mais?.contingencia) && <div className="danfe-linha">{n.mais.finalidade && <F l="Finalidade" v={n.mais.finalidade} cls="cresce" />}{n.mais.contingencia && <F l="Contingência" v={n.mais.contingencia} cls="cresce" />}</div>}

      <h3>Destinatário / remetente</h3>
      <div className="danfe-linha">
        <F l="Nome / razão social" v={n.dest.nome} cls="cresce" />
        <F l="CNPJ / CPF" v={doc(n.dest.cnpj)} cls="w25" />
        <F l="Data da emissão" v={dia(n.emissao)} cls="w15" />
      </div>
      <div className="danfe-linha">
        <F l="Endereço" v={linhaEnd(d?.dest.end)} cls="cresce" />
        <F l="Bairro / distrito" v={d?.dest.end.bairro} cls="w20" />
        <F l="CEP" v={cep(d?.dest.end.cep)} cls="w12" />
        <F l="Data da saída / entrada" v={dia(n.saida)} cls="w15" />
      </div>
      <div className="danfe-linha">
        <F l="Município" v={d?.dest.end.mun} cls="cresce" />
        <F l="Fone / fax" v={fone(d?.dest.end.fone)} cls="w20" />
        <F l="UF" v={d?.dest.end.uf} cls="w6" />
        <F l="Inscrição estadual" v={d?.dest.ie} cls="w20" />
        <F l="Hora da saída / entrada" v={hora(n.saida)} cls="w15" />
      </div>

      {n.mais?.retirada && <><h3>Local de retirada</h3><div className="danfe-linha"><F l="Retirada" v={n.mais.retirada} cls="cresce" /></div></>}
      {n.mais?.entrega && <><h3>Local de entrega</h3><div className="danfe-linha"><F l="Entrega" v={n.mais.entrega} cls="cresce" /></div></>}
      {d && (d.dups.length > 0 || d.fatura || d.pag.length > 0) && <>
        <h3>Fatura / duplicatas</h3>
        <div className="danfe-linha danfe-dups">
          {d.dups.length ? d.dups.map((x, i) => <F key={i} l={`Duplicata ${x.n ?? i + 1}`} v={<>Venc. {dia(x.venc)}<br />R$ {f2(x.valor)}</>} cls="danfe-dup" />)
            : d.fatura ? <F l={`Fatura ${d.fatura.nfat ?? ''}`} v={`Original R$ ${f2(d.fatura.vorig)} · Desconto R$ ${f2(d.fatura.vdesc)} · Líquido R$ ${f2(d.fatura.vliq)}`} cls="cresce" />
              : <F l="Pagamento" v={d.pag.map(p => `${PAG[p.forma ?? ''] ?? p.forma ?? ''} R$ ${f2(p.valor)}`).join(' · ')} cls="cresce" />}
        </div>
      </>}

      <h3>Cálculo do imposto</h3>
      <div className="danfe-linha">
        <F l="Base de cálc. do ICMS" v={f2(tt?.vbc)} r cls="cresce" />
        <F l="Valor do ICMS" v={f2(t.vicms)} r cls="cresce" />
        <F l="Base de cálc. ICMS S.T." v={f2(tt?.vbcst)} r cls="cresce" />
        <F l="Valor do ICMS subst." v={f2(t.vst)} r cls="cresce" />
        <F l="V. imp. importação" v={f2(tt?.vii)} r cls="cresce" />
        <F l="V. FCP" v={f2(tt?.vfcp)} r cls="cresce" />
        <F l="Valor total dos produtos" v={f2(t.vprod)} r cls="cresce" />
      </div>
      <div className="danfe-linha">
        <F l="Valor do frete" v={f2(t.vfrete)} r cls="cresce" />
        <F l="Valor do seguro" v={f2(t.vseg)} r cls="cresce" />
        <F l="Desconto" v={f2(t.vdesc)} r cls="cresce" />
        <F l="Outras despesas" v={f2(t.voutro)} r cls="cresce" />
        <F l="Valor total do IPI" v={f2(t.vipi)} r cls="cresce" />
        <F l="V. tot. tributos" v={f2(tt?.vtottrib)} r cls="cresce" />
        <F l="Valor total da nota" v={f2(t.vnf)} r cls="cresce danfe-forte" />
      </div>

      <h3>Transportador / volumes transportados</h3>
      <div className="danfe-linha">
        <F l="Nome / razão social" v={d?.transp.nome} cls="cresce" />
        <F l="Frete" v={FRETE[d?.transp.modfrete ?? ''] ?? d?.transp.modfrete} cls="w20" />
        <F l="Placa do veículo" v={d?.transp.placa} cls="w12" />
        <F l="UF" v={d?.transp.placa_uf} cls="w6" />
        <F l="CNPJ / CPF" v={doc(d?.transp.doc)} cls="w20" />
      </div>
      <div className="danfe-linha">
        <F l="Endereço" v={d?.transp.end} cls="cresce" />
        <F l="Município" v={d?.transp.mun} cls="w25" />
        <F l="UF" v={d?.transp.uf} cls="w6" />
        <F l="Inscrição estadual" v={d?.transp.ie} cls="w20" />
      </div>
      <div className="danfe-linha">
        <F l="Quantidade" v={somaVol('qtd') === null ? '' : fq(somaVol('qtd'))} r cls="cresce" />
        <F l="Espécie" v={[...new Set(vol.map(v => v.esp).filter(Boolean))].join(', ')} cls="cresce" />
        <F l="Marca" v={[...new Set(vol.map(v => v.marca).filter(Boolean))].join(', ')} cls="cresce" />
        <F l="Numeração" v={[...new Set(vol.map(v => v.nvol).filter(Boolean))].join(', ')} cls="cresce" />
        <F l="Peso bruto" v={somaVol('pesob') === null ? '' : f4(somaVol('pesob')).replace(/0+$/, '').replace(/,$/, ',0')} r cls="cresce" />
        <F l="Peso líquido" v={somaVol('pesol') === null ? '' : f4(somaVol('pesol')).replace(/0+$/, '').replace(/,$/, ',0')} r cls="cresce" />
      </div>

      <h3>Dados dos produtos / serviços</h3>
      <table className="danfe-itens">
        <thead><tr>
          <th>Código</th><th className="danfe-desc">Descrição do produto / serviço</th><th>NCM/SH</th><th>O/CST</th><th>CFOP</th><th>Un.</th>
          <th className="r">Quant.</th><th className="r">Valor unit.</th><th className="r">Valor total</th><th className="r">Desc.</th><th className="r">B. cálc. ICMS</th><th className="r">Valor ICMS</th><th className="r">Valor IPI</th><th className="r">Alíq. ICMS</th><th className="r">Alíq. IPI</th>
        </tr></thead>
        <tbody>{n.itens.map(i => (
          <tr key={i.n}>
            <td>{i.cprod}</td>
            <td className="danfe-desc">{i.descricao}{i.extras ? i.extras.map((x, k) => <small key={k}><br />{x}</small>) : <>{i.ean ? <small> · EAN {i.ean}</small> : null}{i.lotes.length > 0 && <small><br />{i.lotes.map(l => `Lote ${l.lote}${l.qtd !== null ? ` qtd ${fq(l.qtd)}` : ''}${l.validade ? ` val. ${dia(l.validade)}` : ''}`).join(' · ')}</small>}{i.info && !i.lotes.length ? <small><br />{i.info}</small> : null}</>}</td>
            <td>{i.ncm}</td>
            <td>{i.fiscal ? `${i.fiscal.orig ?? ''}${i.fiscal.cst ?? ''}` : ''}</td>
            <td>{i.cfop}</td>
            <td>{i.unidade}</td>
            <td className="r">{f4(i.qtd)}</td>
            <td className="r">{f4(i.vunit)}</td>
            <td className="r">{f2(i.vprod)}</td>
            <td className="r">{f2(i.vdesc)}</td>
            <td className="r">{f2(i.fiscal?.vbc)}</td>
            <td className="r">{f2(i.vicms)}</td>
            <td className="r">{f2(i.vipi)}</td>
            <td className="r">{f2(i.fiscal?.picms)}</td>
            <td className="r">{f2(i.fiscal?.pipi)}</td>
          </tr>
        ))}</tbody>
      </table>

      {n.mais?.issqn && <><h3>Cálculo do ISSQN</h3><div className="danfe-linha"><F l="Valor total dos serviços" v={f2(n.mais.issqn.vserv)} r cls="cresce" /><F l="Base de cálculo do ISSQN" v={f2(n.mais.issqn.vbc)} r cls="cresce" /><F l="Valor do ISSQN" v={f2(n.mais.issqn.viss)} r cls="cresce" /></div></>}
      <h3>Dados adicionais</h3>
      <div className="danfe-linha danfe-adic">
        <F l="Informações complementares" v={<span className="danfe-pre">{[d?.infcpl, ...(n.mais?.obs ?? [])].filter(Boolean).join('\n')}</span>} cls="cresce" />
        <F l="Reservado ao fisco" v={<span className="danfe-pre">{d?.infadfisco ?? ''}</span>} cls="w30" />
      </div>
      <p className="danfe-rodape">Representação da NF-e gerada pelo YUP Intelligence a partir do XML importado na conferência de recebimento.</p>
    </article>
  )
}

/** Tela cheia com a DANFE e o botão de imprimir. */
/** Todas as informações do XML, grupo por grupo, com o nome de cada campo em português. */
function Grupo({ e, nivel }: { e: Element; nivel: number }) {
  const els = [...e.children], attrs = [...e.attributes].filter(a => !a.name.startsWith('xmlns'))
  const folhas = els.filter(c => c.children.length === 0), grupos = els.filter(c => c.children.length > 0)
  const nome = rotulo(e.localName)
  const titulo = e.localName === 'det' ? `Item ${e.getAttribute('nItem') ?? ''} · ${[...e.getElementsByTagNameNS('*', 'xProd')][0]?.textContent ?? ''}`
    : e.localName === 'dup' ? `Duplicata ${[...e.children].find(c => c.localName === 'nDup')?.textContent ?? ''}` : nome
  return (
    <details className={`nfe-grupo n${Math.min(nivel, 4)}`} open>
      <summary>{titulo}{titulo.toLowerCase() !== e.localName.toLowerCase() && <small>{e.localName}</small>}</summary>
      {(attrs.length > 0 || folhas.length > 0) && (
        <dl className="nfe-campos">
          {attrs.map(a => <div key={`@${a.name}`}><dt>{rotulo(a.name)}{rotulo(a.name) !== a.name && <small>{a.name}</small>}</dt><dd>{valorLegivel(a.name, a.value)}</dd></div>)}
          {folhas.map((c, k) => <div key={k}><dt>{rotulo(c.localName)}{rotulo(c.localName).toLowerCase() !== c.localName.toLowerCase() && <small>{c.localName}</small>}</dt><dd>{valorLegivel(c.localName, (c.textContent ?? '').trim())}</dd></div>)}
        </dl>
      )}
      {grupos.map((c, k) => <Grupo key={k} e={c} nivel={nivel + 1} />)}
    </details>
  )
}
function XmlCompleto({ doc }: { doc: Document }) {
  return (
    <section className="nfe-completo">
      <h2>Todas as informações do XML</h2>
      <p className="muted">Cada grupo e campo da NF-e como veio no arquivo, com o nome em português e a sigla do leiaute ao lado.</p>
      <Grupo e={doc.documentElement} nivel={0} />
    </section>
  )
}

/** Tela cheia com a DANFE e o botão de imprimir. */
export default function DanfeModal({ notaId, fechar, pagina }: { notaId: number; fechar: () => void; pagina?: boolean }) {
  const { data, error, loading, reload } = useApi<{ id: number; nota: Nota; completa: boolean; xml?: string | null; coluna_xml?: boolean }>(`dash/recebimento-nota?id=${notaId}`)
  const doc = useMemo(() => data?.xml ? abrirXml(data.xml) : null, [data?.xml])
  const nota: Nota | null = useMemo(() => { if (!data) return null; if (doc) { try { return notaDoXml(doc) as Nota } catch { return data.nota } } return data.nota }, [data, doc])
  const fecharRef = useRef(fechar); fecharRef.current = fechar
  useEffect(() => { if (pagina && nota) document.title = `NF ${nota.numero}${nota.serie ? `-${nota.serie}` : ''} · ${nota.emit.nome ?? ''}` }, [pagina, nota])
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') fecharRef.current() }
    if (!pagina) { window.addEventListener('keydown', esc); document.body.classList.add('danfe-aberta') }
    return () => { window.removeEventListener('keydown', esc); document.body.classList.remove('danfe-aberta', 'imprimindo-danfe', 'danfe-so') }
  }, [pagina])
  const imprimir = (tudo: boolean) => {
    document.body.classList.add('imprimindo-danfe'); document.body.classList.toggle('danfe-so', !tudo)
    const fim = () => { document.body.classList.remove('imprimindo-danfe', 'danfe-so'); window.removeEventListener('afterprint', fim) }
    window.addEventListener('afterprint', fim)
    window.print()
  }
  return createPortal(
    <div className={`danfe-modal${pagina ? ' danfe-pagina' : ''}`} role={pagina ? 'main' : 'dialog'} aria-modal={pagina ? undefined : true} aria-label={nota ? `Nota fiscal ${nota.numero}` : 'Nota fiscal'}>
      <div className="danfe-barra">
        <b>{nota ? `NF ${nota.numero}${nota.serie ? `-${nota.serie}` : ''} · ${nota.emit.nome ?? ''}` : 'Nota fiscal'}</b>
        <div>
          <button type="button" className="btn small" onClick={() => imprimir(false)} disabled={!nota}><Printer size={15} aria-hidden />Imprimir DANFE</button>
          {doc && <button type="button" className="btn secondary small" onClick={() => imprimir(true)}><Printer size={15} aria-hidden />Imprimir com todas as informações</button>}
          <button type="button" className="btn secondary small" onClick={fechar}><X size={15} aria-hidden />{pagina ? 'Fechar aba' : 'Fechar'}</button>
        </div>
      </div>
      {data && !doc && <div className="notice danfe-aviso">{data.coluna_xml === false
        ? 'Para mostrar todas as informações do XML, rode no Supabase o SQL 20261226000000_rec_nota_xml.sql e depois envie o XML desta nota de novo em “Incluir XML”. Por enquanto aparecem os campos principais.'
        : 'Esta nota foi importada antes de o sistema guardar o XML completo. Para ver todas as informações, use “Incluir XML” nesta conferência e envie o mesmo XML de novo. Por enquanto aparecem os campos principais.'}</div>}
      <div className="danfe-folha">
        {loading && !data ? <Loading /> : error ? <ErrorState message={error} onRetry={reload} /> : nota ? <><DanfeDoc nota={nota} />{doc && <XmlCompleto doc={doc} />}</> : null}
      </div>
    </div>,
    document.body,
  )
}

/** Página /nota-fiscal?id=N: a nota aberta numa aba própria do navegador. */
export function NotaFiscalPagina() {
  const id = Number(new URLSearchParams(window.location.search).get('id'))
  if (!Number.isSafeInteger(id) || id <= 0) return <main className="danfe-pagina-erro"><ErrorState message="Nota não informada." /></main>
  return <DanfeModal notaId={id} pagina fechar={() => { window.close(); if (!window.closed) window.location.href = '/recebimento' }} />
}
