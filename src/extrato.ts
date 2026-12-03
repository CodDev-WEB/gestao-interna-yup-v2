// Extrato do cliente (ficha do cliente → Extrato): cada compra do período com itens, quem atendeu e como foi paga.
// Itens e valores vêm do espelho (vw_venda_item, os mesmos números do resto do sistema). A forma de pagamento e as
// parcelas a prazo vêm direto do ERP, só leitura (documento_pagamento, documento_parcela e as baixas), porque não são
// copiadas para o espelho e a baixa muda todo dia. Também traz as compras a prazo ainda em aberto de outras datas.

import type { ErpClient } from './erp/client'
import { assertReadOnly } from './sync/sql'
import { EMPRESA_YUP } from './sync/datasets'
import type { Supabase } from './supabase/client'
import { FORMA_PRAZO } from './prazo'

const ISO = /^\d{4}-\d{2}-\d{2}$/
/** Máximo de linhas lidas do ERP (100 por pedido; o ERP aceita 20 pedidos por minuto). */
const MAX_LINHAS_ERP = 1500

export class ExtratoErro extends Error {}

const c = (v: unknown) => Math.round(Number(v ?? 0) * 100)
const r = (centavos: number) => centavos / 100
const dia = (v: unknown) => v ? String(v).slice(0, 10) : null
const hojeBelem = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Belem' }).format(new Date())
const maisUmDia = (d: string) => new Date(Date.parse(d + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10)

type LinhaErp = {
  iddocumento: number; datahora: string; numero: number | null; seqpag: number; idpagamento: number; forma: string | null; valor: number
  idparcela: number | null; valparcela: number | null; dtvencimento: string | null; status_parcela: string | null; valpago: number | null; dtpagamento: string | null
}
type Prazo = { valor: number; pago: number; aberto: number; vencido: number; vencimento: string | null; parcelas: number; situacao: 'paga' | 'em_aberto' | 'vencida' | 'parcial'; pago_em: string | null }

export async function extratoCliente(erp: ErpClient, db: Supabase, q: URLSearchParams) {
  const id = q.get('id')
  if (!id || !/^\d{1,12}$/.test(id)) throw new ExtratoErro('Informe o cliente.')
  const hoje = hojeBelem()
  const de = ISO.test(q.get('de') ?? '') ? q.get('de')! : hoje.slice(0, 8) + '01'
  const ate = ISO.test(q.get('ate') ?? '') ? q.get('ate')! : hoje
  if (de > ate) throw new ExtratoErro('A data inicial é depois da final.')
  if (Date.parse(ate) - Date.parse(de) > 366 * 86400000) throw new ExtratoErro('Escolha um período de até 1 ano.')

  const [pessoa] = await db.select<{ _idpessoa: number; nome: string | null; sobrenome: string | null }>('erp_pessoa', `_idpessoa=eq.${id}&select=_idpessoa,nome,sobrenome`)
  const itensDb = await db.selectAll<{ iddocumento: number; datahora: string; data: string; descricao: string | null; qtd: number; valtotalbruto: number; valdesconto: number; valtotalliquido: number; idpessoafuncionario: number | null; idmercadoriavariacao: number | null }>(
    'vw_venda_item', `idcliente=eq.${id}&data=gte.${de}&data=lte.${ate}&select=iddocumento,datahora,data,descricao,qtd,valtotalbruto,valdesconto,valtotalliquido,idpessoafuncionario,idmercadoriavariacao&order=iddocumento,idsequencia`)

  // Pagamentos do período e compras a prazo ainda em aberto (qualquer data).
  const sql = `SELECT d._iddocumento AS iddocumento, d.datahora, d.numero, p._idsequencia AS seqpag, p.idpagamento, p.descricao AS forma, p.valor,
      pa._idparcela AS idparcela, pa.valparcela, pa.dtvencimento, pa.status AS status_parcela,
      (SELECT sum(pp.valpagamento) FROM documento_parcela_pagamento pp WHERE pp._iddocumento = pa._iddocumento AND pp._idsequencia = pa._idsequencia AND pp._idparcela = pa._idparcela AND pp.status = 'E') AS valpago,
      (SELECT max(pp.dtpagamento) FROM documento_parcela_pagamento pp WHERE pp._iddocumento = pa._iddocumento AND pp._idsequencia = pa._idsequencia AND pp._idparcela = pa._idparcela AND pp.status = 'E') AS dtpagamento
    FROM documento d
    JOIN documento_pagamento p ON p._iddocumento = d._iddocumento
    LEFT JOIN documento_parcela pa ON pa._iddocumento = p._iddocumento AND pa._idsequencia = p._idsequencia AND p.idpagamento = ${FORMA_PRAZO}
    WHERE d.idempresa = ${EMPRESA_YUP} AND d.status = 'E' AND d.tipomovimento = 'S' AND d.idpessoa = ${Number(id)}
      AND ((d.datahora >= '${de}' AND d.datahora < '${maisUmDia(ate)}') OR (p.idpagamento = ${FORMA_PRAZO} AND pa.status = 'P'))
    ORDER BY d._iddocumento, p._idsequencia, pa._idparcela`
  assertReadOnly(sql)
  const linhas: LinhaErp[] = []
  let formasCompletas = true
  for (let off = 0; ; off += erp.pageSize) {
    if (off >= MAX_LINHAS_ERP) { formasCompletas = false; break }
    const { rows } = await erp.page(sql, off)
    linhas.push(...(rows as LinhaErp[]))
    if (rows.length < erp.pageSize) break
  }

  const porDoc = new Map<number, LinhaErp[]>()
  for (const l of linhas) { const k = Number(l.iddocumento); porDoc.set(k, [...(porDoc.get(k) ?? []), l]) }

  const prazoDe = (ls: LinhaErp[]): Prazo | null => {
    const pz = ls.filter(l => Number(l.idpagamento) === FORMA_PRAZO)
    if (!pz.length) return null
    const seqs = new Map<number, number>(); for (const l of pz) seqs.set(Number(l.seqpag), c(l.valor))
    const valor = [...seqs.values()].reduce((a, b) => a + b, 0)
    let pago = 0, aberto = 0, vencido = 0, venc: string | null = null, pagoEm: string | null = null, n = 0
    for (const l of pz) {
      if (l.idparcela === null) continue
      n++
      const val = c(l.valparcela), ab = l.status_parcela === 'P' ? Math.max(0, val - Math.min(val, c(l.valpago))) : 0
      const v = dia(l.dtvencimento)
      aberto += ab; pago += val - ab
      if (ab && v && v < hoje) vencido += ab
      if (ab && v && (!venc || v < venc)) venc = v
      const pg = dia(l.dtpagamento); if (pg && (!pagoEm || pg > pagoEm)) pagoEm = pg
    }
    if (!n) pago = valor
    return { valor: r(valor), pago: r(pago), aberto: r(aberto), vencido: r(vencido), vencimento: venc, parcelas: n, pago_em: pagoEm,
      situacao: aberto === 0 ? 'paga' : vencido > 0 ? 'vencida' : pago > 0 ? 'parcial' : 'em_aberto' }
  }
  const pagamentosDe = (ls: LinhaErp[]) => {
    const m = new Map<string, number>()
    const vistos = new Set<number>()
    for (const l of ls) { if (vistos.has(Number(l.seqpag))) continue; vistos.add(Number(l.seqpag)); const f = (l.forma ?? `Forma ${l.idpagamento}`).trim(); m.set(f, (m.get(f) ?? 0) + c(l.valor)) }
    // Troco sai do dinheiro recebido: "DINHEIRO 50 + Troco -12,30" vira "DINHEIRO 37,70".
    const troco = [...m.keys()].find(f => /^troco$/i.test(f)), dinheiro = [...m.keys()].find(f => /dinheiro/i.test(f))
    if (troco && dinheiro) { m.set(dinheiro, m.get(dinheiro)! + m.get(troco)!); m.delete(troco) }
    return [...m].filter(([, v]) => v !== 0).map(([forma, v]) => ({ forma, valor: r(v) }))
  }

  // Nomes de quem atendeu.
  const vendIds = [...new Set(itensDb.map(i => i.idpessoafuncionario).filter((v): v is number => !!v))]
  const nomes = new Map<number, string>()
  if (vendIds.length) for (const p of await db.select<{ _idpessoa: number; nome: string | null; sobrenome: string | null }>('erp_pessoa', `_idpessoa=in.(${vendIds.join(',')})&select=_idpessoa,nome,sobrenome`))
    nomes.set(Number(p._idpessoa), [p.nome, p.sobrenome].filter(Boolean).join(' ').trim())

  // Compras do período: uma por documento do espelho.
  const docs = new Map<number, typeof itensDb>()
  for (const i of itensDb) { const k = Number(i.iddocumento); docs.set(k, [...(docs.get(k) ?? []), i]) }
  const compras = [...docs].map(([iddoc, its]) => {
    const ls = porDoc.get(iddoc) ?? []
    const vend = [...new Set(its.map(i => i.idpessoafuncionario).filter((v): v is number => !!v))]
    return {
      iddocumento: iddoc, numero: ls[0]?.numero === undefined || ls[0]?.numero === null ? null : Number(ls[0].numero), datahora: its[0].datahora, data: its[0].data,
      bruto: r(its.reduce((a, i) => a + c(i.valtotalbruto), 0)), desconto: r(its.reduce((a, i) => a + c(i.valdesconto), 0)), liquido: r(its.reduce((a, i) => a + c(i.valtotalliquido), 0)),
      vendedor: vend.map(v => nomes.get(v) ?? `Pessoa ${v}`).join(', ') || null,
      itens: its.map(i => ({ id: i.idmercadoriavariacao, descricao: i.descricao ?? '', qtd: Number(i.qtd), valor: Number(i.valtotalliquido) })),
      pagamentos: ls.length ? pagamentosDe(ls) : [], prazo: ls.length ? prazoDe(ls) : null,
    }
  }).sort((a, b) => b.datahora.localeCompare(a.datahora))

  // Compras a prazo em aberto de fora do período (o saldo devedor de hoje soma as duas).
  const noPeriodo = new Set(compras.map(x => x.iddocumento))
  const abertasFora = [...porDoc].filter(([k]) => !noPeriodo.has(k)).map(([k, ls]) => ({ iddocumento: k, numero: ls[0].numero === null ? null : Number(ls[0].numero), data: dia(ls[0].datahora), prazo: prazoDe(ls)! }))
    .filter(x => x.prazo && x.prazo.aberto > 0).sort((a, b) => String(b.data).localeCompare(String(a.data)))

  const formas = new Map<string, { compras: number; valor: number }>()
  for (const x of compras) for (const p of x.pagamentos) { const f = formas.get(p.forma) ?? { compras: 0, valor: 0 }; f.compras++; f.valor += c(p.valor); formas.set(p.forma, f) }
  const comPrazo = compras.filter(x => x.prazo)
  const soma = <T,>(xs: T[], f: (x: T) => number) => r(xs.reduce((a, x) => a + c(f(x)), 0))

  return {
    cliente: { id: Number(id), nome: pessoa ? [pessoa.nome, pessoa.sobrenome].filter(Boolean).join(' ').trim() : `Cliente ${id}` },
    de, ate, hoje, formas_completas: formasCompletas,
    resumo: {
      compras: compras.length, itens: itensDb.length, bruto: soma(compras, x => x.bruto), desconto: soma(compras, x => x.desconto), liquido: soma(compras, x => x.liquido),
      compras_prazo: comPrazo.length, a_prazo: soma(comPrazo, x => x.prazo!.valor), pago_prazo: soma(comPrazo, x => x.prazo!.pago), aberto_prazo: soma(comPrazo, x => x.prazo!.aberto),
      aberto_fora: soma(abertasFora, x => x.prazo.aberto),
      saldo_devedor: r(comPrazo.reduce((a, x) => a + c(x.prazo!.aberto), 0) + abertasFora.reduce((a, x) => a + c(x.prazo.aberto), 0)),
      vencido: r(comPrazo.reduce((a, x) => a + c(x.prazo!.vencido), 0) + abertasFora.reduce((a, x) => a + c(x.prazo.vencido), 0)),
    },
    formas: [...formas].map(([forma, f]) => ({ forma, compras: f.compras, valor: r(f.valor) })).sort((a, b) => b.valor - a.valor),
    compras,
    abertas_fora: abertasFora,
  }
}
