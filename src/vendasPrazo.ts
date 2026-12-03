// Vendas a prazo de todos os clientes (página "Vendas a prazo"): quem comprou a prazo no período, quanto por dia,
// e o saldo devedor de hoje de cada cliente (parcelas em aberto de qualquer data), para a cobrança.
// Lido direto do ERP, só leitura. Para caber no limite de 20 requisições por minuto, o ERP já devolve tudo agregado
// (cliente × dia, e cliente × saldo) e empacotado com string_agg em poucas linhas: são 2 requisições por consulta.
// Nomes vêm do espelho no Supabase. Valores somados em centavos inteiros.

import type { ErpClient } from './erp/client'
import { assertReadOnly } from './sync/sql'
import { EMPRESA_YUP } from './sync/datasets'
import type { Supabase } from './supabase/client'
import { FORMA_PRAZO } from './prazo'

const ISO = /^\d{4}-\d{2}-\d{2}$/
const BALDES = 40

export class VendasPrazoErro extends Error {}

const c = (v: unknown) => Math.round(Number(v || 0) * 100)
const r = (centavos: number) => centavos / 100
const hojeBelem = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Belem' }).format(new Date())
const maisUmDia = (d: string) => new Date(Date.parse(d + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10)
const dia = (v: string | undefined) => v ? v.slice(0, 10) : null

// Parcela em aberto: valor da parcela menos o que já foi pago dela (pagamento parcial), nunca negativo.
const ABERTO_PARCELA = `GREATEST(0, pa.valparcela - COALESCE((SELECT sum(pp.valpagamento) FROM documento_parcela_pagamento pp
  WHERE pp._iddocumento = pa._iddocumento AND pp._idsequencia = pa._idsequencia AND pp._idparcela = pa._idparcela AND pp.status = 'E'), 0))`
const VENDA_PRAZO = `FROM documento d JOIN documento_pagamento p ON p._iddocumento = d._iddocumento AND p.idpagamento = ${FORMA_PRAZO}`
const VENDA_OK = `d.idempresa = ${EMPRESA_YUP} AND d.status = 'E' AND d.tipomovimento = 'S'`

/** Consultas agregadas pelo ERP, cada linha de resultado com dezenas de registros "a|b|c" separados por "#". */
export function sqlPorDia(de: string, ate: string) {
  return `WITH base AS (
      SELECT d.idpessoa, CAST(d.datahora AS DATE) AS dia, d._iddocumento, p.valor,
        (SELECT COALESCE(sum(${ABERTO_PARCELA}), 0) FROM documento_parcela pa WHERE pa._iddocumento = p._iddocumento AND pa._idsequencia = p._idsequencia AND pa.status = 'P') AS aberto,
        (SELECT count(*) FROM documento_parcela pa WHERE pa._iddocumento = p._iddocumento AND pa._idsequencia = p._idsequencia) AS nparc
      ${VENDA_PRAZO}
      WHERE ${VENDA_OK} AND d.datahora >= '${de}' AND d.datahora < '${maisUmDia(ate)}'),
    g AS (SELECT idpessoa, dia, count(DISTINCT _iddocumento) AS compras, sum(valor) AS valor, sum(aberto) AS aberto,
        sum(CASE WHEN nparc = 0 THEN valor ELSE 0 END) AS sem_parcela FROM base GROUP BY idpessoa, dia)
    SELECT MOD(idpessoa, ${BALDES}) AS balde, string_agg(CONCAT(idpessoa, '|', dia, '|', compras, '|', valor, '|', aberto, '|', sem_parcela), '#' ORDER BY idpessoa, dia) AS s
    FROM g GROUP BY MOD(idpessoa, ${BALDES}) ORDER BY 1`
}
export function sqlSaldos(hoje: string) {
  return `WITH ab AS (
      SELECT d.idpessoa, CAST(pa.dtvencimento AS DATE) AS venc, CAST(d.datahora AS DATE) AS dia, ${ABERTO_PARCELA} AS aberto
      ${VENDA_PRAZO}
      JOIN documento_parcela pa ON pa._iddocumento = p._iddocumento AND pa._idsequencia = p._idsequencia
      WHERE ${VENDA_OK} AND pa.status = 'P'),
    g AS (SELECT idpessoa, count(*) AS parcelas, sum(aberto) AS aberto,
        sum(CASE WHEN venc < '${hoje}' THEN aberto ELSE 0 END) AS vencido,
        min(CASE WHEN venc < '${hoje}' THEN venc END) AS vencido_desde,
        min(CASE WHEN venc >= '${hoje}' THEN venc END) AS proximo,
        min(dia) AS primeira FROM ab WHERE aberto > 0 GROUP BY idpessoa)
    SELECT MOD(idpessoa, ${BALDES}) AS balde, string_agg(CONCAT(idpessoa, '|', parcelas, '|', aberto, '|', vencido, '|', vencido_desde, '|', proximo, '|', primeira), '#' ORDER BY idpessoa) AS s
    FROM g GROUP BY MOD(idpessoa, ${BALDES}) ORDER BY 1`
}

/** Desempacota "a|b|c#a|b|c" em listas de campos. */
export function desempacotar(rows: { s?: string | null }[]): string[][] {
  const out: string[][] = []
  for (const row of rows) for (const reg of String(row.s ?? '').split('#')) if (reg) out.push(reg.split('|'))
  return out
}

async function lerTudo(erp: ErpClient, sql: string) {
  assertReadOnly(sql)
  const rows: { s?: string | null }[] = []
  for (let off = 0; off < BALDES * 3; off += erp.pageSize) {
    const pg = await erp.page(sql, off)
    rows.push(...(pg.rows as { s?: string | null }[]))
    if (!pg.rows.length || rows.length >= BALDES) break
  }
  return desempacotar(rows)
}

export async function vendasPrazo(erp: ErpClient, db: Supabase, q: URLSearchParams) {
  const hoje = hojeBelem()
  const de = ISO.test(q.get('de') ?? '') ? q.get('de')! : hoje.slice(0, 8) + '01'
  const ate = ISO.test(q.get('ate') ?? '') ? q.get('ate')! : hoje
  if (de > ate) throw new VendasPrazoErro('A data inicial é depois da final.')
  if (Date.parse(ate) - Date.parse(de) > 366 * 86400000) throw new VendasPrazoErro('Escolha um período de até 1 ano.')

  const porDia = (await lerTudo(erp, sqlPorDia(de, ate))).map(([id, d, compras, valor, aberto, sem]) => ({
    id: Number(id), dia: d.slice(0, 10), compras: Number(compras), valor: c(valor), aberto: c(aberto), sem_parcela: c(sem),
  })).filter(x => x.id > 0)
  const saldos = new Map((await lerTudo(erp, sqlSaldos(hoje))).map(([id, parcelas, aberto, vencido, desde, prox, prim]) => [Number(id), {
    parcelas: Number(parcelas), aberto: c(aberto), vencido: c(vencido), vencido_desde: dia(desde), proximo: dia(prox), primeira: dia(prim),
  }]))

  type Acc = { id: number; compras: number; valor: number; aberto_periodo: number; sem_parcela: number; primeira_compra: string | null; ultima_compra: string | null }
  const acc = new Map<number, Acc>()
  for (const x of porDia) {
    const a = acc.get(x.id) ?? { id: x.id, compras: 0, valor: 0, aberto_periodo: 0, sem_parcela: 0, primeira_compra: null, ultima_compra: null }
    a.compras += x.compras; a.valor += x.valor; a.aberto_periodo += x.aberto; a.sem_parcela += x.sem_parcela
    if (!a.primeira_compra || x.dia < a.primeira_compra) a.primeira_compra = x.dia
    if (!a.ultima_compra || x.dia > a.ultima_compra) a.ultima_compra = x.dia
    acc.set(x.id, a)
  }
  const ids = [...new Set([...acc.keys(), ...saldos.keys()])]

  // Nomes (espelho) e quem é da equipe, em blocos para não estourar a URL.
  const nomes = new Map<number, string>()
  for (let i = 0; i < ids.length; i += 150) {
    const bloco = ids.slice(i, i + 150)
    for (const p of await db.select<{ _idpessoa: number; nome: string | null; sobrenome: string | null }>('erp_pessoa', `_idpessoa=in.(${bloco.join(',')})&select=_idpessoa,nome,sobrenome`))
      nomes.set(Number(p._idpessoa), [p.nome, p.sobrenome].filter(Boolean).join(' ').trim())
  }
  const equipe = new Set((await db.select<{ _idpessoa: number; flaginativo: string | null }>('erp_pessoa_funcionario', `_idempresa=eq.${EMPRESA_YUP}&flaginativo=neq.T&select=_idpessoa,flaginativo`).catch(() => [])).map(f => Number(f._idpessoa)))

  const clientes = ids.map(id => {
    const a = acc.get(id), s = saldos.get(id)
    return {
      id, nome: nomes.get(id) || `Cliente ${id}`, equipe: equipe.has(id),
      compras: a?.compras ?? 0, valor: r(a?.valor ?? 0), pago: r((a?.valor ?? 0) - (a?.aberto_periodo ?? 0) - (a?.sem_parcela ?? 0)), aberto_periodo: r(a?.aberto_periodo ?? 0),
      sem_parcela: r(a?.sem_parcela ?? 0), primeira_compra: a?.primeira_compra ?? null, ultima_compra: a?.ultima_compra ?? null,
      saldo: r(s?.aberto ?? 0), aberto_fora: r(Math.max(0, (s?.aberto ?? 0) - (a?.aberto_periodo ?? 0))), vencido: r(s?.vencido ?? 0), parcelas_abertas: s?.parcelas ?? 0,
      vencido_desde: s?.vencido_desde ?? null, proximo_vencimento: s?.proximo ?? null, compra_mais_antiga_aberta: s?.primeira ?? null,
    }
  }).sort((a, b) => b.saldo - a.saldo || b.valor - a.valor || a.nome.localeCompare(b.nome))

  const soma = (f: (x: typeof clientes[number]) => number) => r(clientes.reduce((t, x) => t + c(f(x)), 0))
  return {
    de, ate, hoje, forma: 'VENDA A PRAZO',
    resumo: {
      compras: porDia.reduce((t, x) => t + x.compras, 0), clientes_periodo: acc.size,
      valor: soma(x => x.valor), pago: soma(x => x.pago), aberto_periodo: soma(x => x.aberto_periodo), sem_parcela: soma(x => x.sem_parcela),
      saldo: soma(x => x.saldo), vencido: soma(x => x.vencido), clientes_devendo: clientes.filter(x => x.saldo > 0).length,
      clientes_vencidos: clientes.filter(x => x.vencido > 0).length,
    },
    clientes,
    dias: porDia.map(x => ({ id: x.id, dia: x.dia, compras: x.compras, valor: r(x.valor), aberto: r(x.aberto) })).sort((a, b) => b.dia.localeCompare(a.dia) || a.id - b.id),
  }
}
