// Conferência de recebimento (Estoque → Conferência de recebimento).
// A nota inteira é auditada no ato do recebimento, a partir do XML da NF-e (a faturada e a de bonificação):
//  1. Nota: chave, autorização, destinatário (CNPJ da loja), soma dos itens × total, natureza (bonificação).
//  2. Custo correto (diluição): mesmo produto faturado e bonificado → valor pago ÷ (qtd faturada + qtd bonificada);
//     produto que veio só na bonificação → custo zero; novo custo médio = (estoque × custo médio + valor pago) ÷ (estoque + qtd).
//  3. Preço: custo da nota (custo de reposição) × as 3 últimas compras normais; pago a mais = (custo − menor) × qtd.
//     Markup padrão (×1,59) sobre o custo de reposição: preço de referência; deixa de ganhar = (ref − preço) × estoque.
//     Margem real sobre o custo correto.
//  4. Contagem: recebido (o que chegou na caixa), avariado (volta ao fornecedor) e físico (o que há na loja, sem as avariadas),
//     contra a nota e contra o sistema. Ajuste no ERP = loja (físico + recebido − avariado se a nota não entrou) − sistema com a nota integral.
//  5. Lançamento no ERP (quando já houver): natureza de bonificação, conta a pagar, situação, quantidade, fator de
//     embalagem, custo lançado × correto, lote e validade × XML, linhas sem produto, atraso.
// O ERP é só leitura: os ajustes são feitos no ERP pela equipe; aqui o sistema aponta o que fazer e confere depois.
import type { Supabase } from './supabase/client'
import { DashError } from './dash'

type Num = number | string | null
const n = (v: Num | undefined) => (v === null || v === undefined || v === '' ? 0 : Number(v))
const r2 = (v: number) => Math.round(v * 100) / 100
const r4 = (v: number) => Math.round(v * 10000) / 10000
const DIA = 86_400_000
const blocos = <T>(ids: T[], t = 150) => { const out: T[][] = []; for (let i = 0; i < ids.length; i += t) out.push(ids.slice(i, i + t)); return out }
const fmt = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const q = (v: number) => v.toLocaleString('pt-BR', { maximumFractionDigits: 3 })
const br = (iso: string | null) => iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '—'
const diaDe = (iso: string) => new Date(Date.parse(iso) - 3 * 3_600_000).toISOString().slice(0, 10)
const NATUREZA_BONIF = new Set([10005, 10006])
const CFOP_BONIF = new Set(['5910', '6910', '1910', '2910'])
const UNIDADE = /^(UN|UND|UNID|UNIDADE|PC|PCT|PÇ|PECA|PEÇA)$/i
const ehBO = (s: string | null) => /\bB\.?\s?O\.?\s*$/i.test(String(s ?? '').trim())
const VALIDADE_CURTA = 120

// ---------------------------------------------------------------------------------------------------------------
// Leitura do XML (NF-e 4.00). Sem DOMParser no Worker: expressões sobre o texto, que segue o leiaute fixo da SEFAZ.

export type Lote = { lote: string; qtd: number | null; validade: string | null; fabricacao?: string | null }
export type ItemXml = {
  n: number; cprod: string; ean: string | null; descricao: string; ncm: string | null; cest: string | null; cfop: string; unidade: string
  qtd: number; vunit: number; vprod: number; vdesc: number; vfrete: number; vseg: number; voutro: number; vipi: number; vst: number; vicms: number
  bonificacao: boolean; lotes: Lote[]; info: string | null
  /** Campos fiscais do item para a DANFE (notas importadas antes desta versão não têm). */
  fiscal?: { orig: string | null; cst: string | null; vbc: number; picms: number; pipi: number }
}
export type Endereco = { lgr: string | null; nro: string | null; cpl: string | null; bairro: string | null; mun: string | null; uf: string | null; cep: string | null; fone: string | null }
/** Dados da NF-e que só a representação impressa (DANFE) usa. */
export type Danfe = {
  tpnf: string | null
  emit: { fantasia: string | null; ie: string | null; iest: string | null; crt: string | null; end: Endereco }
  dest: { ie: string | null; email: string | null; end: Endereco }
  transp: { modfrete: string | null; nome: string | null; doc: string | null; ie: string | null; end: string | null; mun: string | null; uf: string | null; placa: string | null; placa_uf: string | null
    vols: { qtd: number | null; esp: string | null; marca: string | null; nvol: string | null; pesol: number | null; pesob: number | null }[] }
  fatura: { nfat: string | null; vorig: number; vdesc: number; vliq: number } | null
  dups: { n: string | null; venc: string | null; valor: number }[]
  pag: { forma: string | null; valor: number }[]
  totais: { vbc: number; vbcst: number; vii: number; vpis: number; vcofins: number; vtottrib: number; vicmsdeson: number; vfcp: number; vfcpst: number }
  infcpl: string | null; infadfisco: string | null; protocolo_em: string | null
}
export type NotaXml = {
  chave: string; numero: string; serie: string | null; modelo: string | null; emissao: string | null; saida: string | null; natureza: string
  emit: { cnpj: string | null; nome: string | null; uf: string | null }; dest: { cnpj: string | null; nome: string | null }
  pedido: string | null; autorizada: boolean; cstat: string | null; protocolo: string | null; bonificacao: boolean
  total: { vprod: number; vdesc: number; vfrete: number; vseg: number; voutro: number; vst: number; vipi: number; vnf: number; vicms: number }
  itens: ItemXml[]
  danfe?: Danfe
}

const ent = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d))).replace(/&amp;/g, '&')
const bloco = (s: string | null, t: string) => { if (!s) return null; const m = s.match(new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)</${t}>`)); return m ? m[1] : null }
const blocosDe = (s: string, t: string) => [...s.matchAll(new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)</${t}>`, 'g'))].map(m => m[1])
const txt = (s: string | null, t: string) => { const b = bloco(s, t); return b === null ? null : ent(b).trim() }
const num = (s: string | null, t: string) => { const v = txt(s, t); const x = v === null ? 0 : Number(v); return Number.isFinite(x) ? x : 0 }
const dataBr = (d: string, m: string, a: string) => { const iso = `${a}-${m}-${d}`; return Number.isNaN(Date.parse(iso)) ? null : iso }
const numBr = (s: string) => Number(s.replace(/\./g, '').replace(',', '.'))

/** Lotes do item: grupo <rastro> (NF-e 4.00) ou o texto "LOTE QTD DD/MM/AAAA" das informações adicionais do item. */
function lotesDe(det: string, info: string | null): Lote[] {
  const rastro = blocosDe(det, 'rastro').map(r => ({ lote: txt(r, 'nLote') ?? '', qtd: num(r, 'qLote') || null, validade: txt(r, 'dVal'), fabricacao: txt(r, 'dFab') })).filter(l => l.lote)
  if (rastro.length) return rastro
  if (!info) return []
  const out: Lote[] = []
  for (const m of info.matchAll(/(?:LOTE[:\s]*)?([A-Z0-9][\w/.-]*)\s+(\d{1,3}(?:\.\d{3})*,\d+)\s+(\d{2})\/(\d{2})\/(\d{4})/gi)) out.push({ lote: m[1], qtd: numBr(m[2]), validade: dataBr(m[3], m[4], m[5]) })
  if (out.length) return out
  // "LOTE: X VAL: DD/MM/AAAA" e variações.
  for (const m of info.matchAll(/LOTE[:\s]+([\w/.-]+)[\s\S]{0,40}?(?:VAL(?:IDADE)?|VENC(?:IMENTO)?)[:.\s]+(\d{2})\/(\d{2})\/(\d{4})/gi)) out.push({ lote: m[1], qtd: null, validade: dataBr(m[2], m[3], m[4]) })
  return out
}

export function lerXml(xml: string): NotaXml {
  if (typeof xml !== 'string' || !/<infNFe[\s>]/.test(xml)) throw new DashError('O arquivo não é o XML de uma NF-e (falta o grupo infNFe).')
  const inf = bloco(xml, 'infNFe')!
  const id = xml.match(/<infNFe[^>]*\sId="NFe(\d{44})"/)?.[1] ?? txt(xml, 'chNFe')
  if (!id || !/^\d{44}$/.test(id)) throw new DashError('Não achei a chave de acesso (44 dígitos) no XML.')
  const ide = bloco(inf, 'ide'), emit = bloco(inf, 'emit'), dest = bloco(inf, 'dest'), tot = bloco(bloco(inf, 'total'), 'ICMSTot')
  const prot = bloco(xml, 'infProt')
  const natureza = txt(ide, 'natOp') ?? ''
  const itens: ItemXml[] = [...inf.matchAll(/<det\s+nItem="(\d+)"[^>]*>([\s\S]*?)<\/det>/g)].map(m => {
    const det = m[2], prod = bloco(det, 'prod') ?? '', imp = bloco(det, 'imposto') ?? ''
    const ean = txt(prod, 'cEAN'), info = txt(det, 'infAdProd'), cfop = txt(prod, 'CFOP') ?? ''
    const icms = bloco(imp, 'ICMS') ?? '', ipi = bloco(imp, 'IPI') ?? '', ipiTrib = bloco(ipi, 'IPITrib')
    return {
      n: Number(m[1]), cprod: txt(prod, 'cProd') ?? '', ean: ean && /^\d{8,14}$/.test(ean) ? ean : null, descricao: txt(prod, 'xProd') ?? '',
      ncm: txt(prod, 'NCM'), cest: txt(prod, 'CEST'), cfop, unidade: (txt(prod, 'uCom') ?? 'UN').toUpperCase(),
      qtd: num(prod, 'qCom'), vunit: num(prod, 'vUnCom'), vprod: num(prod, 'vProd'), vdesc: num(prod, 'vDesc'), vfrete: num(prod, 'vFrete'),
      vseg: num(prod, 'vSeg'), voutro: num(prod, 'vOutro'), vipi: num(ipi, 'vIPI'), vst: num(icms, 'vICMSST'), vicms: num(icms, 'vICMS'),
      bonificacao: CFOP_BONIF.has(cfop), lotes: lotesDe(det, info), info,
      fiscal: { orig: txt(icms, 'orig'), cst: txt(icms, 'CST') ?? txt(icms, 'CSOSN'), vbc: num(icms, 'vBC'), picms: num(icms, 'pICMS'), pipi: num(ipiTrib, 'pIPI') },
    }
  })
  if (!itens.length) throw new DashError(`A NF-e ${txt(ide, 'nNF') ?? id} não tem itens no XML.`)
  const bonifNota = /BONIFICA/i.test(natureza) || itens.every(i => i.bonificacao)
  if (bonifNota) for (const i of itens) i.bonificacao = true
  const cpl = txt(bloco(inf, 'infAdic'), 'infCpl') ?? ''
  return {
    chave: id, numero: String(Number(txt(ide, 'nNF') ?? id.slice(25, 34))), serie: txt(ide, 'serie'), modelo: txt(ide, 'mod'),
    emissao: txt(ide, 'dhEmi') ?? txt(ide, 'dEmi'), saida: txt(ide, 'dhSaiEnt'), natureza,
    emit: { cnpj: txt(emit, 'CNPJ') ?? txt(emit, 'CPF'), nome: txt(emit, 'xNome'), uf: txt(bloco(emit, 'enderEmit'), 'UF') },
    dest: { cnpj: txt(dest, 'CNPJ') ?? txt(dest, 'CPF'), nome: txt(dest, 'xNome') },
    pedido: cpl.match(/PEDIDO\s*[:nº.]*\s*(\d+)/i)?.[1] ?? txt(bloco(inf, 'compra'), 'xPed'),
    cstat: txt(prot, 'cStat'), protocolo: txt(prot, 'nProt'), autorizada: ['100', '150'].includes(txt(prot, 'cStat') ?? ''), bonificacao: bonifNota,
    total: { vprod: num(tot, 'vProd'), vdesc: num(tot, 'vDesc'), vfrete: num(tot, 'vFrete'), vseg: num(tot, 'vSeg'), voutro: num(tot, 'vOutro'), vst: num(tot, 'vST'), vipi: num(tot, 'vIPI'), vnf: num(tot, 'vNF'), vicms: num(tot, 'vICMS') },
    itens,
    danfe: danfeDe(xml, inf, ide, emit, dest, tot),
  }
}

const enderecoDe = (e: string | null): Endereco => ({ lgr: txt(e, 'xLgr'), nro: txt(e, 'nro'), cpl: txt(e, 'xCpl'), bairro: txt(e, 'xBairro'), mun: txt(e, 'xMun'), uf: txt(e, 'UF'), cep: txt(e, 'CEP'), fone: txt(e, 'fone') })
function danfeDe(xml: string, inf: string, ide: string | null, emit: string | null, dest: string | null, tot: string | null): Danfe {
  const transp = bloco(inf, 'transp'), ta = bloco(transp, 'transporta'), vei = bloco(transp, 'veicTransp'), cobr = bloco(inf, 'cobr'), fat = bloco(cobr, 'fat'), adic = bloco(inf, 'infAdic')
  const opt = (b: string | null, t: string) => { const v = txt(b, t); return v === null ? null : Number(v) }
  return {
    tpnf: txt(ide, 'tpNF'),
    emit: { fantasia: txt(emit, 'xFant'), ie: txt(emit, 'IE'), iest: txt(emit, 'IEST'), crt: txt(emit, 'CRT'), end: enderecoDe(bloco(emit, 'enderEmit')) },
    dest: { ie: txt(dest, 'IE'), email: txt(dest, 'email'), end: enderecoDe(bloco(dest, 'enderDest')) },
    transp: {
      modfrete: txt(transp, 'modFrete'), nome: txt(ta, 'xNome'), doc: txt(ta, 'CNPJ') ?? txt(ta, 'CPF'), ie: txt(ta, 'IE'), end: txt(ta, 'xEnder'), mun: txt(ta, 'xMun'), uf: txt(ta, 'UF'),
      placa: txt(vei, 'placa'), placa_uf: txt(vei, 'UF'),
      vols: transp ? blocosDe(transp, 'vol').map(v => ({ qtd: opt(v, 'qVol'), esp: txt(v, 'esp'), marca: txt(v, 'marca'), nvol: txt(v, 'nVol'), pesol: opt(v, 'pesoL'), pesob: opt(v, 'pesoB') })) : [],
    },
    fatura: fat ? { nfat: txt(fat, 'nFat'), vorig: num(fat, 'vOrig'), vdesc: num(fat, 'vDesc'), vliq: num(fat, 'vLiq') } : null,
    dups: cobr ? blocosDe(cobr, 'dup').map(d => ({ n: txt(d, 'nDup'), venc: txt(d, 'dVenc'), valor: num(d, 'vDup') })) : [],
    pag: blocosDe(bloco(inf, 'pag') ?? '', 'detPag').map(d => ({ forma: txt(d, 'tPag'), valor: num(d, 'vPag') })),
    totais: { vbc: num(tot, 'vBC'), vbcst: num(tot, 'vBCST'), vii: num(tot, 'vII'), vpis: num(tot, 'vPIS'), vcofins: num(tot, 'vCOFINS'), vtottrib: num(tot, 'vTotTrib'), vicmsdeson: num(tot, 'vICMSDeson'), vfcp: num(tot, 'vFCP'), vfcpst: num(tot, 'vFCPST') },
    infcpl: txt(adic, 'infCpl'), infadfisco: txt(adic, 'infAdFisco'), protocolo_em: txt(bloco(xml, 'infProt'), 'dhRecbto'),
  }
}

/** Valor que a loja paga pelo item (produto − desconto + frete, seguro, outras despesas, IPI e ST). */
export const valorPago = (i: ItemXml) => i.vprod - i.vdesc + i.vfrete + i.vseg + i.voutro + i.vipi + i.vst

// ---------------------------------------------------------------------------------------------------------------
// Banco

type Auditoria = { id: number; titulo: string; status: 'aberta' | 'fechada'; observacao: string; criado_por: string | null; criado_em: string; atualizado_em: string; fechado_por: string | null; fechado_em: string | null }
type NotaRow = { id: number; auditoria_id: number; chave: string; numero: string | null; emit_cnpj: string | null; emit_nome: string | null; dest_cnpj: string | null; valor_total: Num; bonificacao: boolean; dados: NotaXml; enviado_por: string | null; enviado_em: string }
type Contagem = { chave_item: string; idmercadoriavariacao: number | null; recebido: Num; avariado: Num; fisico: Num; sistema_no_momento: Num; observacao: string; contado_por: string | null; contado_em: string }
type Vinculo = { emit_cnpj: string; cprod: string; idmercadoriavariacao: number | null; fator: Num }
type Config = { cnpj_loja: string[]; markup_padrao: Num }
type Doc = { _iddocumento: number; datahora: string; numero: string | null; serie: string | null; modelo: string | null; status: string | null; idnaturezaoperacao: number | null; idpessoa: number | null; tipomovimentofinanceiro: string | null; idusuario: number | null }
type LinErp = { _iddocumento: number; _idsequencia: number; idmercadoriavariacao: number | null; descricao: string | null; qtd: Num; qtdfator: Num; qtdestoque: Num; valtotalliquido: Num; flagbonificacao: string | null; lote: string | null; dtvalidade: string | null }

export type Achado = { nivel: 'erro' | 'atencao' | 'info'; codigo: string; texto: string; item?: string; impacto?: number; acao?: string }

const faltaTabela = (e: unknown) => {
  const m = e instanceof Error ? e.message : String(e)
  return /rec_(auditoria|nota|contagem|vinculo|config|markup_setor)|rec_ultimas_compras|rec_markup_praticado|does not exist|schema cache/.test(m)
    ? new DashError('As tabelas da conferência de recebimento ainda não existem. Rode no Supabase o SQL 20261221000000_recebimento.sql.') : e
}
const limpaCnpj = (s: unknown) => String(s ?? '').replace(/\D/g, '')

export type SetorMarkup = { setor: string; itens: number; praticado: number | null; p25: number | null; p75: number | null; alvo: number | null; usado: number; origem: 'definido' | 'praticado' | 'padrao' }
type Cfg = { cnpj_loja: string[]; markup: number; setores: SetorMarkup[]; markupDe: (setor: string | null) => SetorMarkup }

/** Markup alvo por setor: o definido pela loja; sem ele, o praticado hoje no setor (mediana); sem dados, o padrão geral. */
async function config(db: Supabase): Promise<Cfg> {
  const [[c], defs, prat] = await Promise.all([
    db.select<Config>('rec_config', 'select=cnpj_loja,markup_padrao&limit=1').catch(e => { throw faltaTabela(e) }),
    db.select<{ setor: string; markup: Num }>('rec_markup_setor', 'select=setor,markup').catch(e => { throw faltaTabela(e) }),
    db.rpc<{ setor: string; itens: Num; mediano: Num; p25: Num; p75: Num }[]>('rec_markup_praticado', {}).catch(e => { throw faltaTabela(e) }),
  ])
  const padrao = n(c?.markup_padrao) > 1 ? n(c!.markup_padrao) : 1.59
  const def = new Map(defs.map(d => [d.setor, n(d.markup)]))
  const nomes = [...new Set([...prat.map(p => p.setor), ...defs.map(d => d.setor)])].sort((a, b) => a.localeCompare(b, 'pt-BR'))
  const setores: SetorMarkup[] = nomes.map(setor => {
    const p = prat.find(x => x.setor === setor), alvo = def.get(setor) ?? null
    const praticado = p && n(p.mediano) > 1 ? r2(n(p.mediano)) : null
    return { setor, itens: p ? n(p.itens) : 0, praticado, p25: p ? n(p.p25) : null, p75: p ? n(p.p75) : null, alvo, usado: alvo ?? praticado ?? padrao, origem: alvo ? 'definido' : praticado ? 'praticado' : 'padrao' }
  })
  const porSetor = new Map(setores.map(x => [x.setor, x]))
  const markupDe = (setor: string | null) => porSetor.get(setor ?? 'Sem setor') ?? { setor: setor ?? 'Sem setor', itens: 0, praticado: null, p25: null, p75: null, alvo: null, usado: padrao, origem: 'padrao' as const }
  return { cnpj_loja: (c?.cnpj_loja ?? []).map(limpaCnpj).filter(Boolean), markup: padrao, setores, markupDe }
}

export async function listarRecebimentos(db: Supabase) {
  const [auds, cfg] = await Promise.all([
    db.select<Auditoria>('rec_auditoria', 'select=*&order=criado_em.desc&limit=200').catch(e => { throw faltaTabela(e) }),
    config(db),
  ])
  const ids = auds.map(a => a.id)
  const notas = ids.length ? await db.select<Omit<NotaRow, 'dados'>>('rec_nota', `auditoria_id=in.(${ids.join(',')})&select=id,auditoria_id,chave,numero,emit_cnpj,emit_nome,dest_cnpj,valor_total,bonificacao,enviado_em&order=id.asc`) : []
  const conts = ids.length ? await db.select<{ auditoria_id: number; chave_item: string }>('rec_contagem', `auditoria_id=in.(${ids.join(',')})&select=auditoria_id,chave_item`) : []
  return {
    config: { cnpj_loja: cfg.cnpj_loja, markup_padrao: cfg.markup, setores: cfg.setores },
    auditorias: auds.map(a => {
      const ns = notas.filter(x => x.auditoria_id === a.id)
      return { ...a, titulo: tituloDe(a.titulo, ns), notas: ns.map(x => ({ id: x.id, numero: x.numero, emit_nome: x.emit_nome, valor_total: n(x.valor_total), bonificacao: x.bonificacao })), valor_total: r2(ns.reduce((s, x) => s + n(x.valor_total), 0)), contados: conts.filter(c => c.auditoria_id === a.id).length }
    }),
  }
}

/** Título automático ("NF x + y · fornecedor") acompanha as notas incluídas depois; título digitado fica como está. */
const AUTO = /^NF [\d +]+ · /
function tituloDe(titulo: string, notas: { numero: string | null; emit_nome: string | null; bonificacao: boolean }[]) {
  if (!AUTO.test(titulo) || !notas.length) return titulo
  const ord = [...notas].sort((a, b) => Number(a.bonificacao) - Number(b.bonificacao) || String(a.numero).localeCompare(String(b.numero)))
  return `NF ${ord.map(x => x.numero).join(' + ')} · ${ord[0].emit_nome ?? ''}`.slice(0, 200)
}

// ---------------------------------------------------------------------------------------------------------------
// Ações

// O XML original fica guardado (coluna xml, SQL 20261226000000_rec_nota_xml.sql) para a nota ser vista com todas as
// informações. Sem a coluna, grava como antes e a visualização usa os campos já lidos.
const semColunaXml = (e: unknown) => /\bxml\b/.test(e instanceof Error ? e.message : String(e))
async function comXml(gravar: (r: Record<string, unknown>) => Promise<unknown>, r: Record<string, unknown>, xml: string) {
  try { await gravar({ ...r, xml }) } catch (e) { if (!semColunaXml(e)) throw e; await gravar(r) }
}
async function comXmlLote(gravar: (r: Record<string, unknown>[]) => Promise<unknown>, rows: Record<string, unknown>[]) {
  try { await gravar(rows) } catch (e) { if (!semColunaXml(e)) throw e; await gravar(rows.map(({ xml: _x, ...r }) => r)) }
}

export async function novoRecebimento(db: Supabase, b: Record<string, unknown>, quem: string | null) {
  const xmls = b.xmls
  if (!Array.isArray(xmls) || !xmls.length || xmls.length > 10 || !xmls.every(x => typeof x === 'string' && x.length < 3_000_000)) throw new DashError('Envie de 1 a 10 arquivos XML de NF-e.')
  const notas = (xmls as string[]).map(lerXml)
  const chaves = [...new Set(notas.map(x => x.chave))]
  const ja = await db.select<{ chave: string; numero: string | null; auditoria_id: number }>('rec_nota', `chave=in.(${chaves.join(',')})&select=chave,numero,auditoria_id`).catch(e => { throw faltaTabela(e) })
  let audId = b.auditoria_id === undefined || b.auditoria_id === null ? null : Number(b.auditoria_id)
  if (audId !== null && !(Number.isSafeInteger(audId) && audId > 0)) throw new DashError('"auditoria_id" inválido.')
  const outra = ja.find(x => x.auditoria_id !== audId)
  if (outra) throw new DashError(`A NF ${outra.numero ?? outra.chave} já está na conferência nº ${outra.auditoria_id}.`)
  const novas = notas.filter((x, i) => notas.findIndex(y => y.chave === x.chave) === i && !ja.some(j => j.chave === x.chave))
  // A mesma nota enviada de novo na mesma conferência: atualiza os dados lidos do XML (traz os campos da DANFE).
  const repetidas = notas.filter(x => ja.some(j => j.chave === x.chave))
  const xmlDe = new Map(notas.map((x, i) => [x.chave, (xmls as string[])[i]]))
  for (const x of repetidas) await comXml(r => db.update('rec_nota', `chave=eq.${x.chave}&auditoria_id=eq.${audId}`, r), { dados: x }, xmlDe.get(x.chave)!)
  if (!novas.length) return { ok: true, id: audId, adicionadas: 0, atualizadas: repetidas.length }
  if (audId === null) {
    const fat = novas.filter(x => !x.bonificacao), base = fat.length ? fat : novas
    const titulo = `NF ${novas.map(x => x.numero).join(' + ')} · ${base[0].emit.nome ?? ''}`.slice(0, 200)
    const [a] = await db.insert<Auditoria>('rec_auditoria', { titulo, criado_por: quem?.slice(0, 120) ?? null })
    audId = a.id
  } else {
    const [a] = await db.select<Auditoria>('rec_auditoria', `id=eq.${audId}&select=id,status`)
    if (!a) throw new DashError('Conferência não encontrada.')
    if (a.status === 'fechada') throw new DashError('Esta conferência está fechada. Reabra para incluir notas.')
  }
  await comXmlLote(rows => db.insert('rec_nota', rows), novas.map(x => ({
    auditoria_id: audId, chave: x.chave, numero: x.numero, serie: x.serie, emissao: x.emissao, natureza: x.natureza.slice(0, 200),
    emit_cnpj: x.emit.cnpj, emit_nome: x.emit.nome, dest_cnpj: x.dest.cnpj, dest_nome: x.dest.nome, valor_total: x.total.vnf,
    bonificacao: x.bonificacao, dados: x, enviado_por: quem?.slice(0, 120) ?? null, xml: xmlDe.get(x.chave)!,
  })))
  await db.update('rec_auditoria', `id=eq.${audId}`, { atualizado_em: new Date().toISOString() })
  return { ok: true, id: audId, adicionadas: novas.length }
}

const qtdOuNull = (v: unknown, nome: string) => {
  if (v === undefined || v === null || v === '') return null
  const x = typeof v === 'number' ? v : Number(String(v).replace(',', '.'))
  if (!Number.isFinite(x) || x < 0 || x > 1_000_000) throw new DashError(`"${nome}" precisa ser um número de 0 a 1.000.000.`)
  return x
}

export async function salvarContagemRecebimento(db: Supabase, b: Record<string, unknown>, quem: string | null, detPronto?: Awaited<ReturnType<typeof detalheRecebimento>>) {
  const id = Number(b.auditoria_id)
  if (!Number.isSafeInteger(id) || id <= 0) throw new DashError('"auditoria_id" inválido.')
  if (!Array.isArray(b.itens) || !b.itens.length || b.itens.length > 500) throw new DashError('"itens" precisa ser uma lista de 1 a 500 contagens.')
  const [a] = await db.select<Auditoria>('rec_auditoria', `id=eq.${id}&select=id,status`).catch(e => { throw faltaTabela(e) })
  if (!a) throw new DashError('Conferência não encontrada.')
  if (a.status === 'fechada') throw new DashError('Esta conferência está fechada. Reabra para mudar a contagem.')
  const det = detPronto ?? await detalheRecebimento(db, new URLSearchParams({ id: String(id), leve: '1' }))
  const porChave = new Map(det.itens.map(i => [i.chave, i]))
  const antes = new Map(det.itens.map(i => [i.chave, i.contagem]))
  const linhas = (b.itens as Record<string, unknown>[]).map(x => {
    const chave = String(x?.chave_item ?? '')
    const it = porChave.get(chave)
    if (!it) throw new DashError(`Item "${chave.slice(0, 60)}" não é desta conferência.`)
    return {
      auditoria_id: id, chave_item: chave, idmercadoriavariacao: it.idmercadoriavariacao,
      recebido: qtdOuNull(x.recebido, 'recebido'), avariado: qtdOuNull(x.avariado, 'avariado'), fisico: qtdOuNull(x.fisico, 'fisico'),
      sistema_no_momento: it.idmercadoriavariacao ? it.estoque_sistema : null,
      observacao: typeof x.observacao === 'string' ? x.observacao.trim().slice(0, 500) : '',
      contado_por: quem?.slice(0, 120) ?? null, contado_em: new Date().toISOString(),
    }
  })
  await db.upsert('rec_contagem', linhas, 'auditoria_id,chave_item')
  // Físico informado (ou mudado) entra também na contagem de estoque do sistema (Prevenção de perdas).
  const novasCnt = linhas.filter(l => l.fisico !== null && l.idmercadoriavariacao && (antes.get(l.chave_item)?.fisico ?? null) !== l.fisico)
  if (novasCnt.length) {
    const ids = [...new Set(novasCnt.map(l => l.idmercadoriavariacao!))]
    const abc = await db.select<{ idmercadoriavariacao: number; classe: string }>('mv_produto_abc', `idmercadoriavariacao=in.(${ids.join(',')})&select=idmercadoriavariacao,classe`).catch(() => [])
    const classe = new Map(abc.map(x => [Number(x.idmercadoriavariacao), x.classe]))
    await db.insert('cnt_contagem', novasCnt.map(l => {
      const it = porChave.get(l.chave_item)!
      return {
        idmercadoriavariacao: l.idmercadoriavariacao, qtd_contada: l.fisico, qtd_sistema: it.estoque_sistema, custo_unitario: it.custo_medio,
        classe: classe.get(l.idmercadoriavariacao!) ?? 'C', motivo: null, observacao: `Conferência de recebimento nº ${id}${it.lancado ? ' (com a mercadoria nova, nota já lançada)' : ' (sem a mercadoria nova, nota não lançada)'}`, contado_por: (quem ?? '').slice(0, 120),
      }
    })).catch(() => undefined)
  }
  await db.update('rec_auditoria', `id=eq.${id}`, { atualizado_em: new Date().toISOString() })
  return { ok: true, salvos: linhas.length }
}

export async function vincularItem(db: Supabase, b: Record<string, unknown>, quem: string | null) {
  const cnpj = limpaCnpj(b.emit_cnpj), cprod = String(b.cprod ?? '').trim()
  if (!cnpj || !cprod || cprod.length > 60) throw new DashError('Informe o fornecedor (CNPJ) e o código do produto na nota.')
  const idv = b.idmercadoriavariacao === null || b.idmercadoriavariacao === undefined || b.idmercadoriavariacao === '' ? null : Number(b.idmercadoriavariacao)
  if (idv !== null && !(Number.isSafeInteger(idv) && idv > 0)) throw new DashError('"idmercadoriavariacao" inválido.')
  const fator = b.fator === undefined || b.fator === null || b.fator === '' ? 1 : Number(String(b.fator).replace(',', '.'))
  if (!Number.isFinite(fator) || fator <= 0 || fator > 10_000) throw new DashError('"fator" precisa ser maior que zero (ex.: 12 para um display com 12 unidades).')
  if (idv !== null) {
    const [v] = await db.select<{ _idmercadoriavariacao: number }>('erp_mercadoria_variacao', `_idmercadoriavariacao=eq.${idv}&select=_idmercadoriavariacao`)
    if (!v) throw new DashError('Produto não encontrado no cadastro.')
  }
  await db.upsert('rec_vinculo', [{ emit_cnpj: cnpj, cprod, idmercadoriavariacao: idv, fator, definido_por: quem?.slice(0, 120) ?? null, definido_em: new Date().toISOString() }], 'emit_cnpj,cprod').catch(e => { throw faltaTabela(e) })
  return { ok: true }
}

export async function salvarConfigRecebimento(db: Supabase, b: Record<string, unknown>, quem: string | null) {
  const atual = await config(db)
  const cnpjs = b.cnpj_loja === undefined ? atual.cnpj_loja : Array.isArray(b.cnpj_loja) ? [...new Set(b.cnpj_loja.map(limpaCnpj).filter(x => x.length === 14 || x.length === 11))] : null
  if (!cnpjs || cnpjs.length > 10) throw new DashError('"cnpj_loja" precisa ser uma lista de CNPJs (14 dígitos).')
  const markup = b.markup_padrao === undefined ? atual.markup : Number(String(b.markup_padrao).replace(',', '.'))
  if (!Number.isFinite(markup) || markup <= 1 || markup > 10) throw new DashError('"markup_padrao" precisa ser um fator maior que 1 (ex.: 1,59).')
  // markups: [{ setor, markup }] — markup vazio/nulo volta a usar o praticado no setor.
  const lista = b.markups === undefined ? [] : Array.isArray(b.markups) ? b.markups as Record<string, unknown>[] : null
  if (!lista || lista.length > 100) throw new DashError('"markups" precisa ser uma lista de { setor, markup }.')
  const gravar: Record<string, unknown>[] = [], apagar: string[] = []
  for (const x of lista) {
    const setor = String(x?.setor ?? '').trim()
    if (!setor || setor.length > 120) throw new DashError('Setor inválido na lista de markups.')
    if (x.markup === null || x.markup === undefined || x.markup === '') { apagar.push(setor); continue }
    const m = Number(String(x.markup).replace(',', '.'))
    if (!Number.isFinite(m) || m <= 1 || m > 10) throw new DashError(`Markup de "${setor}" precisa ser um fator maior que 1 (ex.: 1,40 para 40% sobre o custo).`)
    gravar.push({ setor, markup: m, atualizado_por: quem?.slice(0, 120) ?? null, atualizado_em: new Date().toISOString() })
  }
  await db.upsert('rec_config', [{ id: true, cnpj_loja: cnpjs, markup_padrao: markup, atualizado_por: quem?.slice(0, 120) ?? null, atualizado_em: new Date().toISOString() }], 'id')
  if (gravar.length) await db.upsert('rec_markup_setor', gravar, 'setor').catch(e => { throw faltaTabela(e) })
  for (const setor of apagar) await db.deleteWhere('rec_markup_setor', `setor=eq.${encodeURIComponent(setor)}`)
  return { ok: true, cnpj_loja: cnpjs, markup_padrao: markup }
}

export async function statusRecebimento(db: Supabase, b: Record<string, unknown>, quem: string | null) {
  const id = Number(b.id)
  if (!Number.isSafeInteger(id) || id <= 0) throw new DashError('"id" inválido.')
  const campos: Record<string, unknown> = { atualizado_em: new Date().toISOString() }
  if (b.status !== undefined) {
    if (b.status !== 'aberta' && b.status !== 'fechada') throw new DashError('"status" precisa ser "aberta" ou "fechada".')
    campos.status = b.status
    campos.fechado_por = b.status === 'fechada' ? quem?.slice(0, 120) ?? null : null
    campos.fechado_em = b.status === 'fechada' ? new Date().toISOString() : null
  }
  if (typeof b.observacao === 'string') campos.observacao = b.observacao.trim().slice(0, 2000)
  if (typeof b.titulo === 'string' && b.titulo.trim()) campos.titulo = b.titulo.trim().slice(0, 200)
  const r = await db.update('rec_auditoria', `id=eq.${id}`, campos).catch(e => { throw faltaTabela(e) })
  if (!r.length) throw new DashError('Conferência não encontrada.')
  return { ok: true }
}

export async function excluirRecebimento(db: Supabase, b: Record<string, unknown>) {
  const id = Number(b.id), nota = b.nota_id === undefined ? null : Number(b.nota_id)
  if (!Number.isSafeInteger(id) || id <= 0) throw new DashError('"id" inválido.')
  if (nota !== null) {
    if (!Number.isSafeInteger(nota) || nota <= 0) throw new DashError('"nota_id" inválido.')
    await db.deleteWhere('rec_nota', `id=eq.${nota}&auditoria_id=eq.${id}`)
  } else await db.deleteWhere('rec_auditoria', `id=eq.${id}`)
  return { ok: true }
}

// ---------------------------------------------------------------------------------------------------------------
// Análise

type Linha = { nota: NotaXml; nid: number; it: ItemXml }
export type ItemRec = ReturnType<typeof montarItem>

function montarItem(chave: string, ls: Linha[]) {
  const it0 = ls[0].it
  return {
    chave, cprod: it0.cprod, ean: it0.ean, emit_cnpj: limpaCnpj(ls[0].nota.emit.cnpj), descricao_nota: it0.descricao, unidade: it0.unidade, ncm: it0.ncm,
    notas: [...new Set(ls.map(l => l.nota.numero))],
    idmercadoriavariacao: null as number | null, produto: null as string | null, vinculo: null as 'ean' | 'manual' | 'erp' | null, candidatos: 0,
    fator: 1, fator_origem: 'nota' as 'nota' | 'manual' | 'erp',
    qtd_faturada_nota: ls.filter(l => !l.it.bonificacao).reduce((s, l) => s + l.it.qtd, 0),
    qtd_bonificada_nota: ls.filter(l => l.it.bonificacao).reduce((s, l) => s + l.it.qtd, 0),
    qtd_faturada: 0, qtd_bonificada: 0, qtd_total: 0,
    valor_faturado: r2(ls.filter(l => !l.it.bonificacao).reduce((s, l) => s + valorPago(l.it), 0)),
    valor_bonificado: r2(ls.filter(l => l.it.bonificacao).reduce((s, l) => s + valorPago(l.it), 0)),
    impostos: r2(ls.reduce((s, l) => s + l.it.vst + l.it.vipi, 0)),
    custo_nota: null as number | null, custo_correto: 0, desconto_bonif_pct: null as number | null, so_bonificado: false, mesmo_produto: false,
    lotes: ls.flatMap(l => l.it.lotes.map(x => ({ ...x, nota: l.nota.numero, bonificacao: l.it.bonificacao }))),
    // Sistema e ERP
    estoque_sistema: null as number | null, custo_medio: null as number | null, custo_medio_antes: null as number | null, estoque_antes: null as number | null, novo_custo_medio: null as number | null, venda_dia: 0, classe: null as string | null,
    lancado: false, qtd_lancada: 0, custo_lancado: null as number | null, lotes_lancados: [] as string[], validades_lancadas: [] as string[],
    sistema_sem_nota: null as number | null,
    // Preço
    preco_historico: [] as { data: string; de: number; para: number; usuario: string | null }[], preco_desde: null as string | null, preco_motivo: null as string | null,
    preco_dif_ref: null as number | null, preco_dif_ref_pct: null as number | null,
    // Auditoria do reajuste: preço vigente quando a nota foi lançada × preço de agora, contra a referência.
    reajuste: null as null | {
      lancado_em: string | null; antes: number | null; depois: number | null; alterado_em: string | null; alterado_por: string | null; alteracoes: number
      dias_apos_lancamento: number | null; antes_ref_pct: number | null; depois_ref_pct: number | null
      situacao: 'aguardando_lancamento' | 'ok_sem_reajuste' | 'nao_reajustado' | 'reajustado_ok' | 'reajustado_abaixo' | 'reajustado_acima' | 'baixou_preco' | 'sem_preco' | 'sem_referencia'
    },
    setor: null as string | null, markup_alvo: null as number | null, markup_origem: null as string | null,
    preco_venda: null as number | null, preco_ref: null as number | null, markup_atual: null as number | null, margem_real_pct: null as number | null,
    deixa_de_ganhar: 0, ultimas_compras: [] as { data: string; numero: string | null; custo: number; qtd: number }[], menor_custo: null as number | null, pago_a_mais: 0,
    // Contagem
    contagem: null as null | { recebido: number | null; avariado: number | null; fisico: number | null; observacao: string; contado_por: string | null; contado_em: string },
    dif_fornecedor: null as number | null, dif_estoque: null as number | null, valor_dif_estoque: null as number | null, ajuste: null as number | null, ajuste_avaria: null as number | null, ajuste_fisico: null as number | null,
    esperado_depois: null as number | null, sistema_depois: null as number | null, sistema_contagem: null as number | null, contagem_apos_lancamento: false,
    sistema_gravado: null as number | null, sistema_conferido_hist: false, vendas_antes_contagem: null as number | null, vendas_depois_contagem: null as number | null,
    nivel: 'ok' as 'erro' | 'atencao' | 'ok',
  }
}

export async function detalheRecebimento(db: Supabase, qs: URLSearchParams) {
  const id = Number(qs.get('id'))
  if (!Number.isSafeInteger(id) || id <= 0) throw new DashError('Informe a conferência (id).')
  const [aud] = await db.select<Auditoria>('rec_auditoria', `id=eq.${id}&select=*`).catch(e => { throw faltaTabela(e) })
  if (!aud) throw new DashError('Conferência não encontrada.')
  const [notasRow, conts, cfg] = await Promise.all([
    db.select<NotaRow>('rec_nota', `auditoria_id=eq.${id}&select=id,auditoria_id,chave,numero,emit_cnpj,emit_nome,dest_cnpj,valor_total,bonificacao,dados,enviado_por,enviado_em&order=id.asc`),
    db.select<Contagem>('rec_contagem', `auditoria_id=eq.${id}&select=*`),
    config(db),
  ])
  const notas = notasRow.map(x => x.dados)
  const achados: Achado[] = []
  const cnpjs = [...new Set(notas.map(x => limpaCnpj(x.emit.cnpj)).filter(Boolean))]
  const cprods = [...new Set(notas.flatMap(x => x.itens.map(i => i.cprod)))]
  const vinculos = cnpjs.length && cprods.length ? await db.select<Vinculo>('rec_vinculo', `emit_cnpj=in.(${cnpjs.join(',')})&cprod=in.(${cprods.map(c => `"${c.replace(/"/g, '')}"`).join(',')})&select=*`) : []
  const vinc = new Map(vinculos.map(v => [`${v.emit_cnpj}|${v.cprod}`, v]))

  // Produtos agrupados pelo código do fornecedor (a faturada e a bonificação do mesmo item ficam juntas).
  const grupos = new Map<string, Linha[]>()
  notasRow.forEach((row, k) => notas[k].itens.forEach(it => {
    const c = `${limpaCnpj(notas[k].emit.cnpj)}|${it.cprod}`
    grupos.set(c, [...(grupos.get(c) ?? []), { nota: notas[k], nid: row.id, it }])
  }))
  const itens = [...grupos.entries()].map(([c, ls]) => ({ item: montarItem(c, ls), ls }))

  // 1) Vínculo pelo código de barras (ou pelo vínculo salvo).
  const eans = [...new Set(itens.map(x => x.item.ean).filter(Boolean) as string[])]
  const porEan = eans.length ? (await Promise.all(blocos(eans, 100).map(b => db.select<{ _idmercadoriavariacao: number; codigobarras: string }>('erp_mercadoria_variacao', `codigobarras=in.(${b.join(',')})&sync_deleted_at=is.null&select=_idmercadoriavariacao,codigobarras`)))).flat() : []
  const idsEan = [...new Set(porEan.map(x => Number(x._idmercadoriavariacao)))]
  const nomesEan = idsEan.length ? (await Promise.all(blocos(idsEan).map(b => db.select<{ idmercadoriavariacao: number; descricao: string | null; estoque_atual: Num }>('vw_produto_lista', `idmercadoriavariacao=in.(${b.join(',')})&select=idmercadoriavariacao,descricao,estoque_atual`)))).flat() : []
  const nomeEan = new Map(nomesEan.map(x => [Number(x.idmercadoriavariacao), x]))
  for (const { item } of itens) {
    const v = vinc.get(item.chave)
    if (v) { item.fator = n(v.fator) || 1; item.fator_origem = 'manual'; if (v.idmercadoriavariacao) { item.idmercadoriavariacao = Number(v.idmercadoriavariacao); item.vinculo = 'manual' } }
    if (item.idmercadoriavariacao || !item.ean) continue
    const cands = porEan.filter(x => x.codigobarras === item.ean).map(x => Number(x._idmercadoriavariacao))
    item.candidatos = cands.length
    // Vários cadastros com o mesmo código: fica o que não é "B.O" (avaria) e tem estoque; depois o mais novo.
    const best = cands.sort((a, b) => (Number(ehBO(nomeEan.get(a)?.descricao ?? null)) - Number(ehBO(nomeEan.get(b)?.descricao ?? null))) || (n(nomeEan.get(b)?.estoque_atual) - n(nomeEan.get(a)?.estoque_atual)) || b - a)[0]
    if (best) { item.idmercadoriavariacao = best; item.vinculo = 'ean' }
  }

  // 2) Lançamento no ERP: mesma numeração, entrada da loja, de 5 dias antes da emissão a 120 dias depois.
  const docsPorNota = new Map<string, Doc | null>()
  const linsPorDoc = new Map<number, LinErp[]>()
  const custoLin = new Map<string, number>(), medioLin = new Map<string, number>(), dataDoc = new Map<number, string>()
  const numeros = [...new Set(notas.map(x => x.numero))]
  if (numeros.length) {
    const docs = await db.select<Doc>('erp_documento', `idempresa=eq.1&tipomovimento=eq.E&numero=in.(${numeros.map(x => `"${x}"`).join(',')})&sync_deleted_at=is.null&select=_iddocumento,datahora,numero,serie,modelo,status,idnaturezaoperacao,idpessoa,tipomovimentofinanceiro,idusuario&order=datahora.desc`)
    const ids = docs.map(d => d._iddocumento)
    const lins = ids.length ? await db.selectAll<LinErp>('erp_documento_mercadoria', `_iddocumento=in.(${ids.join(',')})&sync_deleted_at=is.null&select=_iddocumento,_idsequencia,idmercadoriavariacao,descricao,qtd,qtdfator,qtdestoque,valtotalliquido,flagbonificacao,lote,dtvalidade&order=_idsequencia.asc`) : []
    const custos = ids.length ? await db.selectAll<{ _iddocumento: number; _idsequencia: number; valcusto: Num; valcustomedio: Num }>('erp_documento_mercadoria_custo', `_iddocumento=in.(${ids.join(',')})&select=_iddocumento,_idsequencia,valcusto,valcustomedio`) : []
    for (const c of custos) { custoLin.set(`${c._iddocumento}|${c._idsequencia}`, n(c.valcusto)); if (c.valcustomedio !== null) medioLin.set(`${c._iddocumento}|${c._idsequencia}`, n(c.valcustomedio)) }
    for (const d of docs) dataDoc.set(Number(d._iddocumento), d.datahora)
    for (const l of lins) linsPorDoc.set(Number(l._iddocumento), [...(linsPorDoc.get(Number(l._iddocumento)) ?? []), l])
    for (const nt of notas) {
      const em = nt.emissao ? Date.parse(nt.emissao) : Date.now()
      const cands = docs.filter(d => d.numero === nt.numero && d.status !== 'C' && d.status !== 'X' && Date.parse(d.datahora) >= em - 5 * DIA && Date.parse(d.datahora) <= em + 120 * DIA)
      // Mais de uma nota com o mesmo número (fornecedores diferentes): fica a de itens e total mais parecidos.
      const nota = (d: Doc) => { const ls = linsPorDoc.get(d._iddocumento) ?? []; const tot = ls.reduce((s, l) => s + n(l.valtotalliquido), 0); return Math.abs(ls.length - nt.itens.length) * 1000 + Math.abs(tot - nt.total.vnf) }
      docsPorNota.set(nt.chave, cands.sort((a, b) => nota(a) - nota(b))[0] ?? null)
    }
  }
  // Linhas do ERP de cada nota: pela ordem do item (mesma sequência) e, se não bater, pelo produto.
  const erpDe = new Map<string, LinErp[]>() // chave do item → linhas no ERP
  for (const { item, ls } of itens) {
    for (const l of ls) {
      const d = docsPorNota.get(l.nota.chave); if (!d) continue
      const lin = linsPorDoc.get(d._iddocumento) ?? []
      const porSeq = lin.length === l.nota.itens.length ? lin.find(x => Number(x._idsequencia) === l.it.n) : undefined
      const achado = porSeq ?? (item.idmercadoriavariacao ? lin.find(x => Number(x.idmercadoriavariacao) === item.idmercadoriavariacao && !(erpDe.get(item.chave) ?? []).includes(x)) : undefined)
      if (achado) {
        erpDe.set(item.chave, [...(erpDe.get(item.chave) ?? []), achado])
        if (!item.idmercadoriavariacao && Number(achado.idmercadoriavariacao) > 0) { item.idmercadoriavariacao = Number(achado.idmercadoriavariacao); item.vinculo = 'erp' }
        if (item.fator_origem !== 'manual' && n(achado.qtdfator) > 1) { item.fator = n(achado.qtdfator); item.fator_origem = 'erp' }
      }
    }
  }

  // 3) Dados do produto: estoque, custo médio, preço, ritmo, curva e últimas compras.
  const prodIds = [...new Set(itens.map(x => x.item.idmercadoriavariacao).filter(Boolean) as number[])]
  const docIds = [...new Set([...docsPorNota.values()].filter(Boolean).map(d => d!._iddocumento))]
  const maisVelha = notas.reduce((m, x) => (x.emissao && x.emissao < m ? x.emissao : m), new Date().toISOString())
  const [prods, custos, precos, abc, ultimas] = prodIds.length ? await Promise.all([
    Promise.all(blocos(prodIds).map(b => db.select<{ idmercadoriavariacao: number; descricao: string | null; estoque_atual: Num; venda_media_diaria: Num; setor: string | null; setor_comercial: string | null }>('vw_produto_lista', `idmercadoriavariacao=in.(${b.join(',')})&select=idmercadoriavariacao,descricao,estoque_atual,venda_media_diaria,setor,setor_comercial`))).then(x => x.flat()),
    Promise.all(blocos(prodIds).map(b => db.select<{ _idmercadoriavariacao: number; valcusto: Num; valcustomedio: Num }>('erp_mercadoria_custo', `_idempresa=eq.1&_idmercadoriavariacao=in.(${b.join(',')})&select=_idmercadoriavariacao,valcusto,valcustomedio`))).then(x => x.flat()),
    Promise.all(blocos(prodIds).map(b => db.select<{ _idmercadoriavariacao: number; _idtabela: number; valpreco: Num; flaginativo: string | null }>('erp_mercadoria_tabela_preco', `_idempresa=eq.1&_idmercadoriavariacao=in.(${b.join(',')})&sync_deleted_at=is.null&select=_idmercadoriavariacao,_idtabela,valpreco,flaginativo&order=_idtabela.asc`))).then(x => x.flat()).catch(() => []),
    Promise.all(blocos(prodIds).map(b => db.select<{ idmercadoriavariacao: number; classe: string }>('mv_produto_abc', `idmercadoriavariacao=in.(${b.join(',')})&select=idmercadoriavariacao,classe`))).then(x => x.flat()).catch(() => []),
    db.rpc<{ idmercadoriavariacao: number; iddocumento: number; datahora: string; numero: string | null; qtd: Num; valor: Num; custo: Num }[]>('rec_ultimas_compras', { p_ids: prodIds, p_excluir: docIds, p_ate: new Date(Date.parse(maisVelha) + DIA).toISOString() }).catch(e => { throw faltaTabela(e) }),
  ]) : [[], [], [], [], []]
  // Saldo do item no momento exato em que cada nota entrou no ERP (antes da entrada).
  const docsNota = [...new Set([...erpDe.values()].flat().map(l => Number(l._iddocumento)))]
  const saldoHist = docsNota.length && prodIds.length ? await db.selectAll<{ _iddocumento: number; _idlocalestoque: number; idmercadoriavariacao: number; datahora: string; qtdsaldoatual: Num; qtdnovosaldo: Num }>('erp_mercadoria_estoque_historico', `_iddocumento=in.(${docsNota.join(',')})&idmercadoriavariacao=in.(${prodIds.join(',')})&sync_deleted_at=is.null&select=_iddocumento,_idlocalestoque,idmercadoriavariacao,datahora,qtdsaldoatual,qtdnovosaldo&order=datahora.asc`).catch(() => []) : []
  // Histórico do preço de venda (quem mudou, quando, de quanto para quanto): explica o preço atual.
  const hist = prodIds.length ? (await Promise.all(blocos(prodIds).map(b => db.selectAll<{ _idmercadoriavariacao: number; _idtabela: number; datahora: string; valprecotual: Num; valpreconovo: Num; nomeusuarioalteracao: string | null }>('erp_mercadoria_tabela_preco_historico', `_idempresa=eq.1&_idmercadoriavariacao=in.(${b.join(',')})&sync_deleted_at=is.null&select=_idmercadoriavariacao,_idtabela,datahora,valprecotual,valpreconovo,nomeusuarioalteracao&order=datahora.desc`))).catch(() => [])).flat() : []
  const prod = new Map(prods.map(p => [Number(p.idmercadoriavariacao), p]))
  const custo = new Map(custos.map(c => [Number(c._idmercadoriavariacao), c]))
  const preco = new Map<number, number>(), tabelaDe = new Map<number, number>()
  for (const p of precos) if (p.flaginativo !== 'T' && n(p.valpreco) > 0 && !preco.has(Number(p._idmercadoriavariacao))) { preco.set(Number(p._idmercadoriavariacao), n(p.valpreco)); tabelaDe.set(Number(p._idmercadoriavariacao), Number(p._idtabela)) }
  const dataNota = diaDe(maisVelha)
  const classe = new Map(abc.map(a => [Number(a.idmercadoriavariacao), a.classe]))
  const cont = new Map(conts.map(c => [c.chave_item, c]))
  // O espelho do ERP não é em tempo real: o saldo gravado ao salvar pode não ter as vendas/compras dos últimos minutos.
  // Quando o histórico de estoque já alcançou a hora da contagem, usa o saldo do ERP exatamente naquele instante:
  // o saldo antes do 1º movimento depois da contagem ou, sem movimento depois, o saldo atual. Poucas consultas (limite do Worker).
  const leve = qs.get('leve') === '1'
  const contFis = leve ? [] : conts.filter(c => c.idmercadoriavariacao && c.fisico !== null)
  const [syncHist, syncVendas] = leve ? [[], []] : await Promise.all([
    db.select<{ last_synced_at: string | null }>('sync_state', 'select=last_synced_at&dataset=eq.mercadoria_estoque_historico').catch(() => []),
    db.select<{ datahora: string }>('vw_venda_item', 'select=datahora&order=datahora.desc&limit=1').catch(() => []),
  ])
  const histAte = syncHist[0]?.last_synced_at ?? null, vendasAte = syncVendas[0]?.datahora ?? null
  const idsV = [...new Set(contFis.map(c => Number(c.idmercadoriavariacao)))]
  const minCont = contFis.length ? new Date(Math.min(...contFis.map(c => Date.parse(c.contado_em)))).toISOString() : null
  type Mv = { idmercadoriavariacao: number; datahora: string; qtdsaldoatual: Num }
  type Vd = { idmercadoriavariacao: number; datahora: string; qtd: Num }
  const desdeV = minCont ? new Date(Date.parse(minCont) - 2 * 3600_000).toISOString() : null
  const [movsDepois, vendasPerto] = idsV.length && minCont && desdeV ? await Promise.all([
    db.selectAll<Mv>('erp_mercadoria_estoque_historico', `idmercadoriavariacao=in.(${idsV.join(',')})&_idlocalestoque=eq.1&datahora=gt.${encodeURIComponent(minCont)}&sync_deleted_at=is.null&select=idmercadoriavariacao,datahora,qtdsaldoatual&order=datahora.asc,_idhistorico.asc`).catch(() => [] as Mv[]),
    Promise.all([
      db.selectAll<Vd>('vw_venda_item', `idmercadoriavariacao=in.(${idsV.join(',')})&datahora=gte.${encodeURIComponent(desdeV)}&select=idmercadoriavariacao,datahora,qtd`).catch(() => [] as Vd[]),
      db.selectAll<Vd>('vw_devolucao_item', `idmercadoriavariacao=in.(${idsV.join(',')})&datahora=gte.${encodeURIComponent(desdeV)}&select=idmercadoriavariacao,datahora,qtd`).then(x => x.map(d => ({ ...d, qtd: -n(d.qtd) }))).catch(() => [] as Vd[]),
    ]).then(([v, d]) => [...v, ...d]),
  ]) : [[] as Mv[], [] as Vd[]]
  const saldoNaHora = new Map<string, number>()
  for (const c of contFis) {
    if (!histAte || histAte < c.contado_em) continue
    const prox = movsDepois.find(m => Number(m.idmercadoriavariacao) === Number(c.idmercadoriavariacao) && m.datahora > c.contado_em && m.qtdsaldoatual !== null)
    const atual = prod.get(Number(c.idmercadoriavariacao))?.estoque_atual
    const v = prox ? n(prox.qtdsaldoatual) : atual === null || atual === undefined ? null : n(atual)
    if (v !== null) saldoNaHora.set(c.chave_item, v)
  }

  // ----- Achados da nota (cabeçalho)
  const lojaCnpjs = cfg.cnpj_loja
  for (const [k, nt] of notas.entries()) {
    const nfx = `NF ${nt.numero}`
    if (!nt.autorizada) achados.push({ nivel: nt.cstat ? 'erro' : 'atencao', codigo: 'nao_autorizada', texto: nt.cstat ? `${nfx}: o XML traz a situação ${nt.cstat} na SEFAZ (autorizada é 100).` : `${nfx}: o XML não tem o protocolo de autorização da SEFAZ (é o XML da nota antes de ser autorizada ou um arquivo incompleto).`, acao: 'Peça ao fornecedor o XML autorizado (com protocolo) e consulte a chave no portal da NF-e antes de dar entrada.' })
    if (lojaCnpjs.length && nt.dest.cnpj && !lojaCnpjs.includes(limpaCnpj(nt.dest.cnpj)))
      achados.push({ nivel: 'erro', codigo: 'destinatario_errado', texto: `${nfx} foi emitida para ${nt.dest.nome ?? 'outro destinatário'} (CNPJ ${nt.dest.cnpj}), que não é o CNPJ da loja.`, impacto: nt.total.vnf, acao: 'Não dê entrada nesta nota na loja. Devolva ao fornecedor para refaturar no CNPJ certo (ou recusa/manifestação de desconhecimento na SEFAZ).' })
    const somaItens = r2(nt.itens.reduce((s, i) => s + i.vprod, 0))
    const calc = r2(nt.total.vprod - nt.total.vdesc + nt.total.vst + nt.total.vfrete + nt.total.vseg + nt.total.voutro + nt.total.vipi)
    if (Math.abs(somaItens - nt.total.vprod) > 0.05) achados.push({ nivel: 'erro', codigo: 'total_nao_fecha', texto: `${nfx}: a soma dos itens dá ${fmt(somaItens)}, mas o total de produtos da nota é ${fmt(nt.total.vprod)} (diferença de ${fmt(Math.abs(somaItens - nt.total.vprod))}).`, impacto: Math.abs(somaItens - nt.total.vprod), acao: 'Confira o boleto/duplicata pelo valor dos itens e peça carta de correção ou nota complementar ao fornecedor.' })
    else if (Math.abs(calc - nt.total.vnf) > 0.05) achados.push({ nivel: 'atencao', codigo: 'total_nao_fecha', texto: `${nfx}: produtos − desconto + ST + frete + seguro + outras + IPI = ${fmt(calc)}, e o total da nota é ${fmt(nt.total.vnf)}.`, impacto: Math.abs(calc - nt.total.vnf), acao: 'Confira com o fornecedor de onde vem a diferença antes de pagar.' })
    if (nt.bonificacao && !nt.itens.every(i => CFOP_BONIF.has(i.cfop))) achados.push({ nivel: 'atencao', codigo: 'cfop_bonificacao', texto: `${nfx} é de bonificação (${nt.natureza}), mas tem itens com CFOP ${[...new Set(nt.itens.filter(i => !CFOP_BONIF.has(i.cfop)).map(i => i.cfop))].join(', ')} (bonificação é 5910/6910).`, acao: 'Confira com o fornecedor se esses itens foram cobrados.' })
    const d = docsPorNota.get(nt.chave)
    if (!d) { achados.push({ nivel: 'info', codigo: 'nota_nao_lancada', texto: `${nfx} (${fmt(nt.total.vnf)}) ainda não foi lançada no ERP.`, acao: nt.bonificacao ? 'Ao lançar, use a natureza BONIFICAÇÃO (CFOP de entrada 1910/2910): sem conta a pagar e com custo zero.' : 'Faça a contagem antes de lançar; lance com os lotes e validades do XML.' }); continue }
    const nat = n(d.idnaturezaoperacao)
    if (nt.bonificacao && !NATUREZA_BONIF.has(nat)) achados.push({
      nivel: 'erro', codigo: 'bonificacao_natureza', texto: `${nfx} é de bonificação (${fmt(nt.total.vnf)}), mas foi lançada no ERP com a natureza ${nat === 4 ? 'COMPRA DENTRO DO ESTADO' : nat === 5 ? 'COMPRA FORA DO ESTADO' : `nº ${nat}`}${d.tipomovimentofinanceiro === 'P' ? ', que gera conta a pagar' : ''}.`,
      impacto: nt.total.vnf, acao: `No ERP, troque a natureza da ${nfx} para BONIFICAÇÃO (${nt.emit.uf && nt.emit.uf !== 'PA' ? '10006, fora do estado' : '10005, dentro do estado'}), confira que não ficou conta a pagar e que o custo dos itens ficou zero.` })
    else if (nt.bonificacao && d.tipomovimentofinanceiro === 'P') achados.push({ nivel: 'erro', codigo: 'bonificacao_financeiro', texto: `${nfx} é de bonificação, mas o lançamento gerou conta a pagar.`, impacto: nt.total.vnf, acao: 'Exclua a conta a pagar da nota de bonificação no financeiro do ERP.' })
    if (!nt.bonificacao && NATUREZA_BONIF.has(nat)) achados.push({ nivel: 'erro', codigo: 'compra_como_bonificacao', texto: `${nfx} é de venda (${nt.natureza}), mas foi lançada como bonificação: não gerou conta a pagar e o custo ficou zero.`, impacto: nt.total.vnf, acao: 'Troque a natureza para COMPRA no ERP.' })
    if (d.status === 'R') achados.push({ nivel: 'atencao', codigo: 'status_r', texto: `${nfx} está no ERP com situação R (rascunho/pendente) desde ${br(diaDe(d.datahora))}.`, acao: 'Finalize o lançamento no ERP depois de conferir: enquanto pendente, o estoque e o custo podem não bater.' })
    const ref = nt.saida ?? nt.emissao
    if (ref) { const atraso = Math.floor((Date.parse(d.datahora) - Date.parse(ref)) / DIA); if (atraso > 3) achados.push({ nivel: 'atencao', codigo: 'atraso', texto: `${nfx} saiu do fornecedor em ${br(diaDe(ref))} e foi lançada em ${br(diaDe(d.datahora))} (${atraso} dias depois).`, acao: 'Enquanto a nota não é lançada a mercadoria é vendida sem estoque no sistema (saldo negativo, custo errado). Lance no dia em que chegar.' }) }
    const lin = linsPorDoc.get(d._iddocumento) ?? []
    const sem = lin.filter(l => !(Number(l.idmercadoriavariacao) > 0))
    if (sem.length) achados.push({ nivel: 'erro', codigo: 'linha_sem_produto', texto: `${nfx}: ${sem.length} linha(s) lançadas sem produto vinculado no ERP (${sem.map(l => l.descricao ?? '?').join(', ')}). Essas unidades não entram no estoque.`, impacto: sem.reduce((s, l) => s + n(l.valtotalliquido), 0), acao: 'No ERP, vincule cada linha ao cadastro do produto.' })
    const totErp = lin.reduce((s, l) => s + n(l.valtotalliquido), 0)
    if (!nt.bonificacao && Math.abs(totErp - (nt.total.vprod - nt.total.vdesc)) > 1 && Math.abs(totErp - nt.total.vnf) > 1) achados.push({ nivel: 'atencao', codigo: 'total_lancado', texto: `${nfx}: no ERP os itens somam ${fmt(totErp)}; no XML, ${fmt(nt.total.vprod - nt.total.vdesc)} em produtos (${fmt(nt.total.vnf)} com impostos).`, impacto: Math.abs(totErp - nt.total.vnf), acao: 'Confira se algum item foi lançado com valor ou quantidade diferente.' })
    void k
  }
  if (!lojaCnpjs.length && notas.length) achados.push({ nivel: 'info', codigo: 'cnpj_loja', texto: `O CNPJ da loja ainda não foi informado. As notas desta conferência são para ${[...new Set(notas.map(x => `${x.dest.nome ?? '?'} (${x.dest.cnpj ?? '?'})`))].join(', ')}.`, acao: 'Confirme o CNPJ da loja em "Configurar" para o sistema avisar quando chegar nota de outro destinatário.' })

  // ----- Itens
  const saida: ItemRec[] = []
  for (const { item, ls } of itens) {
    const id = item.idmercadoriavariacao
    const nome = `${id ? prod.get(id)?.descricao ?? item.descricao_nota : item.descricao_nota}`
    item.produto = id ? prod.get(id)?.descricao ?? null : null
    const add = (a: Omit<Achado, 'item'>) => achados.push({ ...a, item: item.chave })
    if (!UNIDADE.test(item.unidade) && item.fator_origem === 'nota') add({ nivel: 'atencao', codigo: 'fator_embalagem', texto: `${nome}: vem em "${item.unidade}" (${q(item.qtd_faturada_nota + item.qtd_bonificada_nota)} ${item.unidade}). Sem o fator de embalagem o sistema conta 1 ${item.unidade} como 1 unidade.`, acao: `Informe quantas unidades vêm em cada ${item.unidade} (botão "Vincular" do item). Ao lançar no ERP, use o mesmo fator.` })
    item.qtd_faturada = r4(item.qtd_faturada_nota * item.fator)
    item.qtd_bonificada = r4(item.qtd_bonificada_nota * item.fator)
    item.qtd_total = r4(item.qtd_faturada + item.qtd_bonificada)
    item.so_bonificado = item.qtd_faturada === 0 && item.qtd_bonificada > 0
    item.mesmo_produto = item.qtd_faturada > 0 && item.qtd_bonificada > 0
    item.custo_nota = item.qtd_faturada > 0 ? item.valor_faturado / item.qtd_faturada : null
    item.custo_correto = item.qtd_faturada > 0 ? item.valor_faturado / item.qtd_total : 0
    item.desconto_bonif_pct = item.mesmo_produto ? r2(item.qtd_bonificada * 100 / item.qtd_total) : item.so_bonificado ? 100 : null

    if (!id) add({ nivel: 'erro', codigo: 'sem_cadastro', texto: `${item.descricao_nota} (código ${item.cprod}${item.ean ? `, barras ${item.ean}` : ', sem código de barras'}): não achei o produto no cadastro da loja.`, impacto: item.valor_faturado, acao: 'Vincule ao produto certo (botão "Vincular"). Se o produto é novo, cadastre no ERP com o código de barras da nota antes de dar entrada.' })
    else if (item.candidatos > 1) add({ nivel: 'atencao', codigo: 'ean_duplicado', texto: `${nome}: o código de barras ${item.ean} está em ${item.candidatos} cadastros. Usei o ${id} (${prod.get(id)?.descricao ?? ''}).`, acao: 'Confira se é o cadastro certo; os outros devem ficar sem esse código ou ser inativados para não dividir o estoque.' })

    // Sistema
    const p = id ? prod.get(id) : undefined
    item.estoque_sistema = p ? n(p.estoque_atual) : null
    item.custo_medio = id && custo.has(id) ? r4(n(custo.get(id)!.valcustomedio) || n(custo.get(id)!.valcusto)) : null
    item.venda_dia = p ? n(p.venda_media_diaria) : 0
    item.classe = id ? classe.get(id) ?? null : null
    const lin = erpDe.get(item.chave) ?? []
    item.lancado = lin.length > 0
    item.qtd_lancada = r4(lin.reduce((s, l) => s + n(l.qtdestoque), 0))
    const valorCustoLanc = lin.reduce((s, l) => s + (custoLin.get(`${l._iddocumento}|${l._idsequencia}`) ?? 0) * n(l.qtdestoque), 0)
    item.custo_lancado = item.qtd_lancada > 0 ? valorCustoLanc / item.qtd_lancada : null
    item.lotes_lancados = [...new Set(lin.map(l => String(l.lote ?? '').trim()).filter(Boolean))]
    item.validades_lancadas = [...new Set(lin.map(l => l.dtvalidade).filter(Boolean) as string[])].sort()
    item.sistema_sem_nota = item.estoque_sistema === null ? null : r4(item.estoque_sistema - item.qtd_lancada)
    // Estoque e custo médio de ANTES da nota, exatos:
    //  - nota lançada: saldo antes da 1ª entrada desta nota (histórico de estoque do ERP, no instante do lançamento) e o
    //    custo médio que o ERP gravou na linha: médio depois = (saldo × médio antes + qtd × custo da linha) ÷ (saldo + qtd)
    //    → médio antes = (médio depois × (saldo + qtd) − qtd × custo da linha) ÷ saldo;
    //  - nota não lançada: o estoque e o custo médio de agora.
    let base: number | null = null, cmAntes: number | null = null
    if (item.lancado && id) {
      const ordem = [...lin].sort((a, b) => (dataDoc.get(Number(a._iddocumento)) ?? '').localeCompare(dataDoc.get(Number(b._iddocumento)) ?? '') || Number(a._idsequencia) - Number(b._idsequencia))
      const doc1 = Number(ordem[0]._iddocumento), l1 = ordem.filter(l => Number(l._iddocumento) === doc1)
      const h = saldoHist.filter(x => Number(x._iddocumento) === doc1 && Number(x.idmercadoriavariacao) === id)
      if (h.length) {
        base = n(h[0].qtdsaldoatual)
        const q1 = l1.reduce((s, l) => s + n(l.qtdestoque), 0), v1 = l1.reduce((s, l) => s + (custoLin.get(`${l._iddocumento}|${l._idsequencia}`) ?? 0) * n(l.qtdestoque), 0)
        const m1 = medioLin.get(`${l1[l1.length - 1]._iddocumento}|${l1[l1.length - 1]._idsequencia}`)
        if (m1 !== undefined && base > 0) cmAntes = (m1 * (base + q1) - v1) / base
      }
    } else if (!item.lancado) { base = item.estoque_sistema; cmAntes = item.custo_medio }
    item.estoque_antes = base
    item.custo_medio_antes = cmAntes
    if (base !== null) {
      const b0 = Math.max(0, base)
      item.novo_custo_medio = b0 + item.qtd_total > 0 ? (b0 > 0 && cmAntes !== null ? (b0 * cmAntes + item.valor_faturado) / (b0 + item.qtd_total) : item.valor_faturado / item.qtd_total) : null
    }

    // Lançamento no ERP × nota
    if (item.lancado) {
      if (Math.abs(item.qtd_lancada - item.qtd_total) > 0.001) {
        const d = item.qtd_lancada - item.qtd_total
        add({ nivel: 'erro', codigo: 'qtd_lancada', texto: `${nome}: a nota tem ${q(item.qtd_total)} un.${item.fator !== 1 ? ` (${q(item.qtd_faturada_nota + item.qtd_bonificada_nota)} ${item.unidade} × ${q(item.fator)})` : ''}, mas entraram ${q(item.qtd_lancada)} no ERP (${d > 0 ? 'sobra' : 'falta'} de ${q(Math.abs(d))}).`, impacto: Math.abs(d) * item.custo_correto, acao: 'Corrija a quantidade (ou o fator de embalagem) na nota de entrada do ERP.' })
      }
      if (item.custo_lancado !== null && Math.abs(item.custo_lancado - item.custo_correto) >= 0.02 && item.qtd_total > 0) {
        const dif = item.custo_lancado - item.custo_correto
        add({
          nivel: Math.abs(dif) * item.qtd_total >= 1 ? 'erro' : 'atencao', codigo: 'custo_lancado',
          texto: item.so_bonificado ? `${nome}: veio só na bonificação (custo zero), mas entrou no ERP com custo de ${fmt(item.custo_lancado)} por unidade (${fmt(item.custo_lancado * item.qtd_total)} no total). O custo médio sobe sem a loja ter pago.`
            : `${nome}: custo correto ${fmt(item.custo_correto)} (${fmt(item.valor_faturado)} ÷ ${q(item.qtd_total)} un.${item.mesmo_produto ? `, ${q(item.qtd_faturada)} faturada(s) + ${q(item.qtd_bonificada)} bonificada(s)` : ''}); no ERP entrou ${fmt(item.custo_lancado)} (${dif > 0 ? '+' : '−'}${fmt(Math.abs(dif))} por unidade).`,
          impacto: Math.abs(dif) * item.qtd_total,
          acao: item.so_bonificado ? 'Lance a bonificação com natureza BONIFICAÇÃO (custo zero) ou ajuste o custo médio.' : `Ajuste o custo do item no ERP para ${fmt(item.custo_correto)}${item.novo_custo_medio !== null ? ` (custo médio esperado depois da entrada: ${fmt(item.novo_custo_medio)})` : ''}.` })
      }
      const lotesXml = [...new Set(item.lotes.map(l => l.lote))]
      const lotesErp = item.lotes_lancados.filter(l => !/^0*1?$/.test(l))
      if (lotesXml.length && !lotesErp.length) add({ nivel: 'atencao', codigo: 'lote_generico', texto: `${nome}: o XML traz o(s) lote(s) ${lotesXml.join(', ')}, mas no ERP entrou o lote genérico "${item.lotes_lancados[0] ?? '1'}".`, acao: 'Lance o lote e a validade de cada unidade como estão no XML (e na embalagem). Sem isso o controle de validade e o recall não funcionam.' })
      else if (lotesXml.length && lotesErp.some(l => !lotesXml.includes(l))) add({ nivel: 'atencao', codigo: 'lote_diferente', texto: `${nome}: lote(s) no XML ${lotesXml.join(', ')}; no ERP ${lotesErp.join(', ')}.`, acao: 'Confira o lote na embalagem e corrija no ERP.' })
      const valXml = [...new Set(item.lotes.map(l => l.validade).filter(Boolean) as string[])].sort()
      if (valXml.length && item.validades_lancadas.length && item.validades_lancadas.some(v => !valXml.includes(v))) add({ nivel: 'atencao', codigo: 'validade_diferente', texto: `${nome}: validade no XML ${valXml.map(br).join(', ')}; no ERP ${item.validades_lancadas.map(br).join(', ')}.`, acao: 'Confira a validade na embalagem e corrija a nota de entrada no ERP (o relatório de validades usa a do ERP).' })
    }

    // Validade curta
    const hoje = diaDe(new Date().toISOString())
    for (const l of item.lotes) if (l.validade) {
      const dv = Math.round((Date.parse(`${l.validade}T12:00:00Z`) - Date.parse(`${hoje}T12:00:00Z`)) / DIA)
      const vender = item.venda_dia > 0 ? Math.ceil(item.qtd_total / item.venda_dia) : null
      if (dv < 0) add({ nivel: 'erro', codigo: 'validade_curta', texto: `${nome}: lote ${l.lote} chegou vencido (${br(l.validade)}).`, impacto: (l.qtd ?? 0) * item.fator * item.custo_correto, acao: 'Recuse ou devolva ao fornecedor.' })
      else if (dv < VALIDADE_CURTA || (vender !== null && vender > dv)) add({ nivel: 'atencao', codigo: 'validade_curta', texto: `${nome}: lote ${l.lote} vence em ${br(l.validade)} (${dv} dias)${vender !== null ? `; no ritmo de ${q(item.venda_dia)}/dia a loja leva ${vender} dias para vender ${q(item.qtd_total)}` : ''}.`, acao: 'Negocie a troca do lote ou programe a venda primeiro (frente da prateleira, promoção).' })
    }

    // Preço: últimas compras e markup
    if (id) {
      item.ultimas_compras = ultimas.filter(u => Number(u.idmercadoriavariacao) === id).sort((a, b) => b.datahora.localeCompare(a.datahora))
        .map(u => ({ data: diaDe(u.datahora), numero: u.numero, custo: r4(n(u.qtd) > 0 ? n(u.valor) / n(u.qtd) : 0), qtd: n(u.qtd) }))
      if (item.ultimas_compras.length) item.menor_custo = Math.min(...item.ultimas_compras.map(u => u.custo))
      if (item.custo_nota !== null && item.menor_custo !== null && item.custo_nota - item.menor_custo >= 0.01) {
        item.pago_a_mais = r2((item.custo_nota - item.menor_custo) * item.qtd_faturada)
        const pct = (item.custo_nota / item.menor_custo - 1) * 100
        add({ nivel: pct >= 5 ? 'atencao' : 'info', codigo: 'preco_acima', texto: `${nome}: pago ${fmt(item.custo_nota)} por unidade; nas últimas compras o menor foi ${fmt(item.menor_custo)} (${item.ultimas_compras.map(u => `${br(u.data)}: ${fmt(u.custo)}`).join(' · ')}). ${pct.toFixed(1).replace('.', ',')}% acima, ${fmt(item.pago_a_mais)} a mais nesta nota.`, impacto: item.pago_a_mais, acao: 'Cobre do fornecedor o preço anterior (desconto na próxima nota) ou confira se houve reajuste de tabela.' })
      }
      const pv = preco.get(id) ?? null
      item.preco_venda = pv
      const rep = item.custo_nota ?? item.ultimas_compras[0]?.custo ?? item.custo_medio
      const sm = cfg.markupDe(p?.setor_comercial ?? p?.setor ?? null)
      const markup = sm.usado
      item.setor = sm.setor; item.markup_alvo = markup; item.markup_origem = sm.origem
      const regra = sm.origem === 'definido' ? `o markup do setor ${sm.setor} (${q(markup)}×)` : sm.origem === 'praticado' ? `o markup praticado em ${sm.setor} (${q(markup)}×, mediana do setor)` : `o markup padrão (${q(markup)}×)`
      item.preco_historico = hist.filter(h => Number(h._idmercadoriavariacao) === id && Number(h._idtabela) === (tabelaDe.get(id) ?? 1) && Math.abs(n(h.valpreconovo) - n(h.valprecotual)) >= 0.005)
        .slice(0, 5).map(h => ({ data: h.datahora, de: n(h.valprecotual), para: n(h.valpreconovo), usuario: h.nomeusuarioalteracao }))
      const ult = item.preco_historico[0]
      item.preco_desde = ult?.data ?? null
      {
        // Marco: o lançamento desta mercadoria no ERP (o último, se entrou em mais de um documento).
        const datas = (erpDe.get(item.chave) ?? []).map(l => dataDoc.get(Number(l._iddocumento)) ?? '').filter(Boolean).sort()
        const marco = datas.length ? datas[datas.length - 1] : null
        const todas = hist.filter(h => Number(h._idmercadoriavariacao) === id && Number(h._idtabela) === (tabelaDe.get(id) ?? 1) && Math.abs(n(h.valpreconovo) - n(h.valprecotual)) >= 0.005)
          .sort((a, b) => a.datahora.localeCompare(b.datahora))
        // Alterações feitas a partir do dia da chegada da nota (o reajuste costuma vir junto com o lançamento ou logo depois).
        const desde = marco ? (dataNota < marco.slice(0, 10) ? dataNota : marco.slice(0, 10)) : null
        const depoisDe = desde ? todas.filter(h => h.datahora.slice(0, 10) >= desde) : []
        const refPct = (v: number | null) => v !== null && rep && rep > 0 ? r2((v / (rep * markup) - 1) * 100) : null
        const antes = depoisDe.length ? n(depoisDe[0].valprecotual) : pv
        const ultAlt = depoisDe[depoisDe.length - 1]
        const ref = rep && rep > 0 ? rep * markup : null
        let situacao: NonNullable<typeof item.reajuste>['situacao']
        if (!marco) situacao = 'aguardando_lancamento'
        else if (!pv) situacao = 'sem_preco'
        else if (!ref) situacao = 'sem_referencia'
        else if (!depoisDe.length) situacao = antes !== null && antes >= ref * 0.99 ? 'ok_sem_reajuste' : 'nao_reajustado'
        else if (antes !== null && pv < antes - 0.005) situacao = 'baixou_preco'
        else if (pv < ref * 0.99) situacao = 'reajustado_abaixo'
        else if (pv > ref * 1.15) situacao = 'reajustado_acima'
        else situacao = 'reajustado_ok'
        item.reajuste = {
          lancado_em: marco, antes, depois: pv, alterado_em: ultAlt?.datahora ?? null, alterado_por: ultAlt?.nomeusuarioalteracao ?? null, alteracoes: depoisDe.length,
          dias_apos_lancamento: ultAlt && marco ? Math.max(0, Math.round((Date.parse(diaDe(ultAlt.datahora)) - Date.parse(diaDe(marco))) / DIA)) : null,
          antes_ref_pct: refPct(antes), depois_ref_pct: refPct(pv), situacao,
        }
        const r = item.reajuste
        const quem = r.alterado_por ? ` por ${r.alterado_por}` : ''
        if (situacao === 'nao_reajustado' && ref && pv) add({ nivel: 'erro', codigo: 'preco_nao_reajustado', texto: `${nome}: nota lançada em ${br(diaDe(marco!))} e o preço continua ${fmt(pv)}, ${Math.abs(r.depois_ref_pct ?? 0).toFixed(1).replace('.', ',')}% abaixo da referência de ${fmt(ref)} (custo ${fmt(rep!)} × ${q(markup)}).`, acao: `Quem lançou a compra deve atualizar o preço de venda para ${fmt(ref)} junto com o lançamento.` })
        else if (situacao === 'reajustado_abaixo' && ref && pv) add({ nivel: 'atencao', codigo: 'reajuste_abaixo', texto: `${nome}: preço alterado de ${fmt(antes ?? 0)} para ${fmt(pv)} em ${br(diaDe(r.alterado_em!))}${quem}, mas ficou ${Math.abs(r.depois_ref_pct ?? 0).toFixed(1).replace('.', ',')}% abaixo da referência de ${fmt(ref)}.`, acao: `Complete o reajuste para ${fmt(ref)} ou registre o motivo (preço de concorrência, promoção).` })
        else if (situacao === 'baixou_preco' && ref && pv) add({ nivel: pv < ref * 0.99 ? 'erro' : 'atencao', codigo: 'preco_baixado', texto: `${nome}: depois da chegada desta nota o preço foi baixado de ${fmt(antes ?? 0)} para ${fmt(pv)} em ${br(diaDe(r.alterado_em!))}${quem}; referência ${fmt(ref)}.`, acao: 'Confirme com o responsável o motivo da redução (o custo desta compra não justifica baixar).' })
        else if (situacao === 'reajustado_acima' && ref && pv) add({ nivel: 'info', codigo: 'reajuste_acima', texto: `${nome}: preço alterado para ${fmt(pv)} em ${br(diaDe(r.alterado_em!))}${quem}, ${r.depois_ref_pct!.toFixed(1).replace('.', ',')}% acima da referência de ${fmt(ref)}.`, acao: 'Confira se o preço continua competitivo.' })
        if (r.dias_apos_lancamento !== null && r.dias_apos_lancamento > 2 && situacao !== 'aguardando_lancamento') add({ nivel: 'info', codigo: 'reajuste_atrasado', texto: `${nome}: o preço foi alterado ${r.dias_apos_lancamento} dias depois do lançamento da nota${quem}; nesse intervalo vendeu a ${fmt(antes ?? 0)}.`, acao: 'Atualize o preço no mesmo momento em que lança a compra.' })
      }
      if (pv) {
        // Por que o preço é este: a última alteração, o custo naquela época e o custo de agora.
        const partes: string[] = []
        if (ult) {
          const dia = diaDe(ult.data), v = (ult.para / ult.de - 1) * 100
          partes.push(`Preço atual ${fmt(pv)} desde ${br(dia)}: ${v < 0 ? 'baixado' : 'aumentado'} de ${fmt(ult.de)} para ${fmt(ult.para)} (${v > 0 ? '+' : '−'}${Math.abs(v).toFixed(1).replace('.', ',')}%)${ult.usuario ? ` por ${ult.usuario}` : ''}${dia >= dataNota ? ', depois da chegada desta nota' : ''}.`)
          const antes = item.ultimas_compras.find(u => u.data <= dia)
          const c0 = dia >= dataNota ? rep : antes?.custo ?? null
          if (c0 && c0 > 0) {
            partes.push(`Naquele dia o custo de reposição era ${fmt(c0)} (markup ${q(r2(ult.para / c0))}×).`)
            if (rep && Math.abs(rep / c0 - 1) >= 0.01) partes.push(`Hoje o custo é ${fmt(rep)} (${rep > c0 ? '+' : '−'}${Math.abs((rep / c0 - 1) * 100).toFixed(1).replace('.', ',')}%) e o preço ${rep > c0 ? 'não acompanhou a alta' : 'não foi revisto'}.`)
          }
        } else partes.push(`Preço atual ${fmt(pv)}, sem alteração registrada no histórico de preços${item.ultimas_compras.length ? ` (última compra antes desta: ${fmt(item.ultimas_compras[0].custo)} em ${br(item.ultimas_compras[0].data)})` : ''}.`)
        item.preco_motivo = partes.join(' ')
      }
      if (rep && rep > 0) {
        item.preco_ref = r2(rep * markup)
        if (pv) {
          item.preco_dif_ref = r2(pv - item.preco_ref)
          item.preco_dif_ref_pct = r2((pv / item.preco_ref - 1) * 100)
          item.markup_atual = r4(pv / rep)
          item.margem_real_pct = r2((pv - (item.novo_custo_medio ?? item.custo_correto)) * 100 / pv)
          const estoqueDepois = Math.max(0, item.estoque_sistema ?? 0) + (item.lancado ? 0 : item.qtd_total)
          // Tolerância de 1% (preço arredondado para ,99 fica um pouco abaixo da conta exata).
          if (pv < item.preco_ref * 0.99) {
            item.deixa_de_ganhar = r2((item.preco_ref - pv) * estoqueDepois)
            add({ nivel: pv <= rep ? 'erro' : 'atencao', codigo: 'markup_abaixo', texto: pv <= rep ? `${nome}: vendido a ${fmt(pv)}, abaixo do custo de reposição de ${fmt(rep)}. Cada venda dá prejuízo. ${item.preco_motivo ?? ''}`.trim() : `${nome}: preço ${fmt(pv)} dá markup de ${q(r2(pv / rep))}× sobre o custo de reposição ${fmt(rep)}; ${regra} pede ${fmt(item.preco_ref)}. Margem real sobre o custo correto: ${item.margem_real_pct?.toFixed(1).replace('.', ',')}%. ${item.preco_motivo ?? ''}`.trim(), impacto: item.deixa_de_ganhar, acao: `Reajuste o preço de venda para ${fmt(item.preco_ref)} (ou o preço mínimo que a loja aceitar). Com ${q(estoqueDepois)} un. no estoque, a loja deixa de ganhar ${fmt(item.deixa_de_ganhar)}.` })
          }
        } else add({ nivel: 'atencao', codigo: 'sem_preco', texto: `${nome}: sem preço de venda cadastrado.`, acao: `Cadastre o preço (referência com ${regra}: ${fmt(item.preco_ref)}).` })
      }
    }

    // Contagem
    const c = cont.get(item.chave)
    if (c) {
      item.contagem = { recebido: c.recebido === null ? null : n(c.recebido), avariado: c.avariado === null ? null : n(c.avariado), fisico: c.fisico === null ? null : n(c.fisico), observacao: c.observacao, contado_por: c.contado_por, contado_em: c.contado_em }
      const rec = item.contagem.recebido, ava = item.contagem.avariado ?? 0, fis = item.contagem.fisico
      if (rec !== null) {
        item.dif_fornecedor = r4(rec - item.qtd_total)
        if (Math.abs(item.dif_fornecedor) > 0.001) add({ nivel: 'erro', codigo: item.dif_fornecedor < 0 ? 'falta_fornecedor' : 'sobra_fornecedor', texto: item.dif_fornecedor < 0 ? `${nome}: a nota cobra/manda ${q(item.qtd_total)} un., mas chegaram ${q(rec)} (faltam ${q(-item.dif_fornecedor)}).` : `${nome}: chegaram ${q(rec)} un., ${q(item.dif_fornecedor)} a mais que a nota (${q(item.qtd_total)}).`, impacto: Math.abs(item.dif_fornecedor) * (item.custo_correto || item.custo_nota || 0), acao: item.dif_fornecedor < 0 ? 'Registre a falta no canhoto/conhecimento e peça ao fornecedor o reenvio ou nota de devolução/abatimento. Não lance no ERP unidades que não chegaram.' : 'Avise o fornecedor: a sobra não está na nota (deve vir nota complementar ou a mercadoria volta).' })
      }
      if (ava > 0) add({ nivel: 'erro', codigo: 'avaria_recebimento', texto: `${nome}: ${q(ava)} un. chegou(aram) avariada(s)/vencida(s).`, impacto: ava * (item.custo_correto || item.custo_nota || 0), acao: 'Separe as unidades, fotografe e faça a devolução ou o pedido de troca ao fornecedor.' })
      // Sistema no instante da contagem (gravado ao salvar). Contagem depois do lançamento da nota inclui a mercadoria nova.
      const gravado = c.sistema_no_momento === null ? null : n(c.sistema_no_momento)
      const naHora = saldoNaHora.get(item.chave)
      const sisM = naHora ?? gravado
      item.sistema_gravado = gravado
      item.sistema_conferido_hist = !!histAte && histAte >= c.contado_em
      const tC = Date.parse(c.contado_em), doItem = vendasPerto.filter(v => Number(v.idmercadoriavariacao) === item.idmercadoriavariacao)
      item.vendas_antes_contagem = r4(doItem.filter(v => { const t = Date.parse(v.datahora); return t >= tC - 2 * 3600_000 && t <= tC }).reduce((a, v) => a + n(v.qtd), 0))
      item.vendas_depois_contagem = r4(doItem.filter(v => Date.parse(v.datahora) > tC).reduce((a, v) => a + n(v.qtd), 0))
      const datasLanc = (erpDe.get(item.chave) ?? []).map(l => dataDoc.get(Number(l._iddocumento)) ?? '').filter(Boolean).sort()
      const depoisDoLanc = datasLanc.length > 0 && c.contado_em >= datasLanc[datasLanc.length - 1]
      item.contagem_apos_lancamento = depoisDoLanc
      item.sistema_contagem = sisM
      // O que entra na loja é recebido − avariado (as avariadas voltam ao fornecedor e não são contadas no físico).
      // Diferença da loja antes desta mercadoria: contagem depois do lançamento tira o que entrou na loja (recebido − avariado) e o que entrou no sistema.
      if (fis !== null && sisM !== null) {
        const chegou = (rec ?? item.qtd_total) - ava
        item.dif_estoque = r4(depoisDoLanc ? (fis - chegou) - (sisM - item.qtd_lancada) : fis - sisM)
        // Conciliação: a nota entra integral no ERP. Loja = físico (mais recebido − avariado, se a nota ainda não entrou).
        // Ajuste no ERP = loja − sistema com a nota integral: retira a avaria (que volta ao fornecedor) junto com a diferença do físico.
        item.esperado_depois = r4(depoisDoLanc ? fis : fis + chegou)
        item.sistema_depois = r4(depoisDoLanc ? sisM : sisM + item.qtd_total)
        item.ajuste = r4(item.esperado_depois - item.sistema_depois)
        item.ajuste_avaria = ava ? -ava : 0
        item.ajuste_fisico = r4(item.ajuste + ava)
        item.valor_dif_estoque = r2(item.dif_estoque * (item.novo_custo_medio ?? item.custo_medio ?? item.custo_correto))
        if (Math.abs(item.dif_estoque) > 0.001) add({ nivel: 'erro', codigo: 'divergencia_estoque', texto: (depoisDoLanc ? `${nome}: na contagem de ${new Date(c.contado_em).toLocaleString('pt-BR', { timeZone: 'America/Belem' })} havia ${q(fis)} un. na loja (${q(chegou)} desta entrega + ${q(fis - chegou)} de antes) e o sistema tinha ${q(sisM)} (${q(item.qtd_lancada)} desta nota + ${q(sisM - item.qtd_lancada)} de antes).` : `${nome}: na contagem de ${new Date(c.contado_em).toLocaleString('pt-BR', { timeZone: 'America/Belem' })}, sem a mercadoria nova, havia ${q(fis)} un. na loja e o sistema tinha ${q(sisM)}.`) + ` ${item.dif_estoque < 0 ? 'Faltam' : 'Sobram'} ${q(Math.abs(item.dif_estoque))} un. (${fmt(Math.abs(item.valor_dif_estoque))}).`, impacto: Math.abs(item.valor_dif_estoque), acao: item.dif_estoque < 0 ? 'Procure em outros locais (depósito, vitrine, cadastro B.O). Não achando, faça o ajuste de saída no ERP com o motivo e veja no Log de movimentações quem lançou as últimas saídas.' : 'Procure venda lançada em outro cadastro ou entrada não lançada. Confirmado, faça o ajuste de entrada no ERP.' })
      }
    } else if (notasRow.length) add({ nivel: 'info', codigo: 'contagem_pendente', texto: `${nome}: falta a contagem (recebido e físico).`, acao: 'Conte o que chegou e o que havia na loja.' })

    const meus = achados.filter(a => a.item === item.chave)
    item.nivel = meus.some(a => a.nivel === 'erro') ? 'erro' : meus.some(a => a.nivel === 'atencao') ? 'atencao' : 'ok'
    saida.push(item)
  }

  // Entradas manuais (LA/LS) dos mesmos produtos perto do recebimento: a bonificação pode ter entrado "por fora".
  const bonIds = saida.filter(i => i.qtd_bonificada > 0 && i.idmercadoriavariacao).map(i => i.idmercadoriavariacao!)
  if (bonIds.length && notas.length) {
    const ini = new Date(Date.parse(maisVelha) - 10 * DIA).toISOString(), fim = new Date(Date.parse(maisVelha) + 30 * DIA).toISOString()
    const man = await db.select<Doc>('erp_documento', `idempresa=eq.1&tipomovimento=eq.E&modelo=in.(LA,LS)&datahora=gte.${ini}&datahora=lte.${fim}&sync_deleted_at=is.null&select=_iddocumento,datahora,numero,modelo,status,idnaturezaoperacao,idpessoa,tipomovimentofinanceiro,idusuario,serie&limit=1000`).catch(() => [])
    const lm = man.length ? (await Promise.all(blocos(man.map(d => d._iddocumento)).map(b => db.select<LinErp>('erp_documento_mercadoria', `_iddocumento=in.(${b.join(',')})&idmercadoriavariacao=in.(${bonIds.join(',')})&select=_iddocumento,_idsequencia,idmercadoriavariacao,descricao,qtd,qtdfator,qtdestoque,valtotalliquido,flagbonificacao,lote,dtvalidade`)))).flat() : []
    for (const l of lm) {
      const it = saida.find(i => i.idmercadoriavariacao === Number(l.idmercadoriavariacao))!, d = man.find(x => x._iddocumento === Number(l._iddocumento))!
      const igual = Math.abs(n(l.qtdestoque) - it.qtd_bonificada) < 0.001
      achados.push({ nivel: igual ? 'erro' : 'atencao', item: it.chave, codigo: 'entrada_manual', texto: `${it.produto ?? it.descricao_nota}: entrada manual (${d.modelo}) de ${q(n(l.qtdestoque))} un. em ${br(diaDe(d.datahora))}${igual ? ', a mesma quantidade da bonificação' : ''}.`, impacto: n(l.qtdestoque) * it.custo_correto, acao: igual ? 'Se a bonificação já entrou por esta nota manual, ao lançar a nota de bonificação o estoque fica dobrado: exclua uma das duas entradas.' : 'Confira se essa entrada manual tem relação com este recebimento.' })
    }
  }

  // ----- Totais e etapas
  const erros = achados.filter(a => a.nivel === 'erro'), atencoes = achados.filter(a => a.nivel === 'atencao')
  const contados = saida.filter(i => i.contagem && i.contagem.recebido !== null && i.contagem.fisico !== null).length
  const lancadas = notas.filter(x => docsPorNota.get(x.chave)).length
  const errosErp = achados.filter(a => a.nivel === 'erro' && ['bonificacao_natureza', 'bonificacao_financeiro', 'compra_como_bonificacao', 'linha_sem_produto', 'qtd_lancada', 'custo_lancado'].includes(a.codigo)).length
  const soma = (f: (i: ItemRec) => number) => r2(saida.reduce((s, i) => s + f(i), 0))
  const valorFat = soma(i => i.valor_faturado), valorBon = soma(i => i.valor_bonificado)
  const etapas = [
    { id: 'xml', nome: 'XML importado', ok: notas.length > 0, detalhe: `${notas.length} nota(s), ${saida.length} produto(s)` },
    { id: 'contagem', nome: 'Contagem (recebido e físico)', ok: saida.length > 0 && contados === saida.length, detalhe: `${contados} de ${saida.length} produtos` },
    { id: 'erp', nome: 'Lançada no ERP', ok: notas.length > 0 && lancadas === notas.length, detalhe: `${lancadas} de ${notas.length} nota(s)` },
    { id: 'conferida', nome: 'Lançamento conferido', ok: lancadas === notas.length && notas.length > 0 && errosErp === 0, detalhe: lancadas ? (errosErp ? `${errosErp} erro(s) no lançamento` : 'sem erros no lançamento') : 'aguardando o lançamento' },
    { id: 'ajuste', nome: 'Estoque ajustado', ok: contados === saida.length && saida.length > 0 && saida.every(i => !i.ajuste || Math.abs(i.ajuste) < 0.001), detalhe: `${saida.filter(i => i.ajuste && Math.abs(i.ajuste) >= 0.001).length} produto(s) com ajuste pendente` },
    { id: 'fechada', nome: 'Conferência fechada', ok: aud.status === 'fechada', detalhe: aud.status === 'fechada' ? `por ${aud.fechado_por ?? '—'} em ${br(diaDe(aud.fechado_em!))}` : 'aberta' },
  ]
  // Avaria de cada produto no Controle de avaria (a mesma avaria: av_item.origem_ref = "<conferência>:<item>").
  const avarias = await db.select<{ origem_ref: string; devolucao_id: number; quantidade: number; motivo: string }>('av_item', `origem_ref=like.${aud.id}:*&select=origem_ref,devolucao_id,quantidade,motivo`).catch(() => [])
  const devsAv = avarias.length ? await db.select<{ id: number; status: string }>('av_devolucao', `id=in.(${[...new Set(avarias.map(x => Number(x.devolucao_id)))].join(',')})&select=id,status`).catch(() => []) : []
  const stAv = new Map(devsAv.map(d => [Number(d.id), d.status]))
  const avDe = new Map(avarias.map(x => [x.origem_ref.slice(String(aud.id).length + 1), { devolucao_id: Number(x.devolucao_id), status: stAv.get(Number(x.devolucao_id)) ?? null, quantidade: Number(x.quantidade), motivo: x.motivo }]))
  for (const it of saida) (it as typeof it & { avaria?: unknown }).avaria = avDe.get(it.chave) ?? null
  return {
    auditoria: { ...aud, titulo: tituloDe(aud.titulo, notasRow) },
    erp_lido: { historico_ate: histAte, vendas_ate: vendasAte },
    historico_contagem: leve ? [] : await db.select<{ id: number; chave_item: string; campo: string; de: string | null; para: string | null; por: string | null; em: string }>('rec_contagem_historico', `auditoria_id=eq.${id}&select=id,chave_item,campo,de,para,por,em&order=em.desc,id.desc&limit=1000`).catch(() => []),
    config: { cnpj_loja: cfg.cnpj_loja, markup_padrao: cfg.markup, setores: cfg.setores },
    notas: notasRow.map((row, k) => {
      const nt = notas[k], d = docsPorNota.get(nt.chave)
      return {
        id: row.id, chave: nt.chave, numero: nt.numero, serie: nt.serie, emissao: nt.emissao, saida: nt.saida, natureza: nt.natureza, bonificacao: nt.bonificacao,
        emit: nt.emit, dest: nt.dest, pedido: nt.pedido, autorizada: nt.autorizada, protocolo: nt.protocolo, total: nt.total, itens: nt.itens.length,
        unidades: r4(nt.itens.reduce((s, i) => s + i.qtd, 0)), enviado_por: row.enviado_por, enviado_em: row.enviado_em,
        erp: d ? { iddocumento: d._iddocumento, data: d.datahora, status: d.status, natureza: d.idnaturezaoperacao, financeiro: d.tipomovimentofinanceiro, itens: (linsPorDoc.get(d._iddocumento) ?? []).length, total: r2((linsPorDoc.get(d._iddocumento) ?? []).reduce((s, l) => s + n(l.valtotalliquido), 0)) } : null,
      }
    }),
    itens: saida,
    achados: achados.sort((a, b) => ({ erro: 0, atencao: 1, info: 2 }[a.nivel] - { erro: 0, atencao: 1, info: 2 }[b.nivel]) || (b.impacto ?? 0) - (a.impacto ?? 0)),
    etapas,
    total: {
      notas: notas.length, produtos: saida.length, unidades: soma(i => i.qtd_total), valor_notas: r2(notas.reduce((s, x) => s + x.total.vnf, 0)),
      valor_faturado: valorFat, valor_bonificado: valorBon, bonificacao_pct: valorFat > 0 ? r2(valorBon * 100 / valorFat) : null,
      erros: erros.length, atencoes: atencoes.length, impacto_erros: r2(erros.reduce((s, a) => s + (a.impacto ?? 0), 0)),
      pago_a_mais: soma(i => i.pago_a_mais), deixa_de_ganhar: soma(i => i.deixa_de_ganhar), custo_indevido: r2(achados.filter(a => a.codigo === 'custo_lancado').reduce((s, a) => s + (a.impacto ?? 0), 0)),
      contados, falta_fornecedor: soma(i => i.dif_fornecedor && i.dif_fornecedor < 0 ? -i.dif_fornecedor * (i.custo_correto || i.custo_nota || 0) : 0),
      dif_estoque_valor: soma(i => i.valor_dif_estoque ?? 0), dif_estoque_falta: soma(i => i.valor_dif_estoque && i.valor_dif_estoque < 0 ? -i.valor_dif_estoque : 0), dif_estoque_sobra: soma(i => i.valor_dif_estoque && i.valor_dif_estoque > 0 ? i.valor_dif_estoque : 0),
      precos: (() => { const c = (k: string[]) => saida.filter(i => i.reajuste && k.includes(i.reajuste.situacao)).length
        return { certos: c(['ok_sem_reajuste', 'reajustado_ok', 'reajustado_acima']), a_corrigir: c(['nao_reajustado', 'reajustado_abaixo', 'baixou_preco']), aguardando: c(['aguardando_lancamento']), avaliados: saida.filter(i => i.reajuste).length } })(),
    },
  }
}

/** Nota completa, lida do XML, para a visualização no formato da DANFE. */
export async function notaRecebimento(db: Supabase, qs: URLSearchParams) {
  const id = Number(qs.get('id'))
  if (!Number.isSafeInteger(id) || id <= 0) throw new DashError('"id" inválido.')
  const sel = (xml: boolean) => db.select<NotaRow & { xml?: string | null }>('rec_nota', `id=eq.${id}&select=id,auditoria_id,dados,enviado_por,enviado_em${xml ? ',xml' : ''}`)
  let coluna = true
  const [row] = await sel(true).catch(e => { if (!semColunaXml(e)) throw faltaTabela(e); coluna = false; return sel(false) })
  if (!row) throw new DashError('Nota não encontrada.')
  return { id: row.id, auditoria_id: row.auditoria_id, nota: row.dados, completa: !!row.dados.danfe, xml: row.xml ?? null, coluna_xml: coluna }
}
