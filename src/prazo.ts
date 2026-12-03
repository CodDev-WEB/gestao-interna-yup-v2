// Compras a prazo da equipe: vendas em que o cliente é alguém da equipe e a forma de pagamento é "VENDA A PRAZO"
// (forma 4 no ERP). Lido direto do ERP, só leitura, porque a baixa das parcelas muda todo dia e as tabelas de
// pagamento não são copiadas para o espelho: documento_pagamento (quanto foi a prazo), documento_parcela
// (vencimento e situação: P = em aberto, B = baixada) e documento_parcela_pagamento (quando e quanto foi pago).
// Nomes, itens e quem atendeu vêm do espelho no Supabase. Valores somados em centavos inteiros.

import type { ErpClient } from './erp/client'
import { assertReadOnly } from './sync/sql'
import { EMPRESA_YUP } from './sync/datasets'
import type { Supabase } from './supabase/client'

export const FORMA_PRAZO = 4
const ISO = /^\d{4}-\d{2}-\d{2}$/

export class PrazoErro extends Error {}

const c = (v: unknown) => Math.round(Number(v ?? 0) * 100)
const r = (centavos: number) => centavos / 100
const dia = (v: unknown) => v ? String(v).slice(0, 10) : null
const hojeBelem = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Belem' }).format(new Date())
const maisUmDia = (d: string) => new Date(Date.parse(d + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10)

type LinhaErp = {
  iddocumento: number; datahora: string; numero: number | null; modelo: string; idpessoa: number; seqpag: number; valor_prazo: number
  idparcela: number | null; valparcela: number | null; dtvencimento: string | null; status_parcela: string | null; valpago: number | null; dtpagamento: string | null
}

export type Parcela = { parcela: number; valor: number; vencimento: string | null; situacao: 'paga' | 'em_aberto' | 'vencida'; pago: number; pago_em: string | null; aberto: number }
export type Compra = {
  iddocumento: number; numero: number | null; data: string; id: number; nome: string; cadastro_cliente: number | null; valor_prazo: number; pago: number; aberto: number; vencido: number
  situacao: 'paga' | 'em_aberto' | 'vencida' | 'parcial'; proximo_vencimento: string | null; no_periodo: boolean
  vendido_por: string | null; itens: { descricao: string; qtd: number; valor: number }[]; parcelas: Parcela[]
}

/** Quem tem compra a prazo no período ou parcela em aberto (só os códigos, para ligar à equipe pelo nome). */
async function clientesPrazo(erp: ErpClient, de: string, ate: string): Promise<number[]> {
  const sql = `SELECT DISTINCT d.idpessoa FROM documento d
    JOIN documento_pagamento p ON p._iddocumento = d._iddocumento AND p.idpagamento = ${FORMA_PRAZO}
    LEFT JOIN documento_parcela pa ON pa._iddocumento = p._iddocumento AND pa._idsequencia = p._idsequencia
    WHERE d.idempresa = ${EMPRESA_YUP} AND d.status = 'E' AND d.tipomovimento = 'S'
      AND ((d.datahora >= '${de}' AND d.datahora < '${maisUmDia(ate)}') OR pa.status = 'P')
    ORDER BY d.idpessoa`
  assertReadOnly(sql)
  const out: number[] = []
  for (let off = 0; off < 3000; off += erp.pageSize) {
    const { rows } = await erp.page(sql, off)
    out.push(...rows.map(x => Number((x as { idpessoa: number }).idpessoa)).filter(n => n > 0))
    if (rows.length < erp.pageSize) break
  }
  return out
}

/** Nome sem acento, em maiúsculas, em palavras (sem "DE", "DA", "DOS"...). */
const palavras = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').split(/\s+/).filter(w => w && !/^(DE|DA|DO|DAS|DOS|E)$/.test(w))

/** Todas as linhas (uma por parcela) das compras a prazo da equipe: as do período e as que ainda estão em aberto. */
async function lerErp(erp: ErpClient, pessoas: number[], de: string, ate: string): Promise<LinhaErp[]> {
  const sql = `SELECT d._iddocumento AS iddocumento, d.datahora, d.numero, d.modelo, d.idpessoa, p._idsequencia AS seqpag, p.valor AS valor_prazo,
      pa._idparcela AS idparcela, pa.valparcela, pa.dtvencimento, pa.status AS status_parcela,
      (SELECT sum(pp.valpagamento) FROM documento_parcela_pagamento pp WHERE pp._iddocumento = pa._iddocumento AND pp._idsequencia = pa._idsequencia AND pp._idparcela = pa._idparcela AND pp.status = 'E') AS valpago,
      (SELECT max(pp.dtpagamento) FROM documento_parcela_pagamento pp WHERE pp._iddocumento = pa._iddocumento AND pp._idsequencia = pa._idsequencia AND pp._idparcela = pa._idparcela AND pp.status = 'E') AS dtpagamento
    FROM documento d
    JOIN documento_pagamento p ON p._iddocumento = d._iddocumento AND p.idpagamento = ${FORMA_PRAZO}
    LEFT JOIN documento_parcela pa ON pa._iddocumento = p._iddocumento AND pa._idsequencia = p._idsequencia
    WHERE d.idempresa = ${EMPRESA_YUP} AND d.status = 'E' AND d.tipomovimento = 'S' AND d.idpessoa IN (${pessoas.join(',')})
      AND ((d.datahora >= '${de}' AND d.datahora < '${maisUmDia(ate)}') OR pa.status = 'P')
    ORDER BY d._iddocumento, p._idsequencia, pa._idparcela`
  assertReadOnly(sql)
  const out: LinhaErp[] = []
  for (let off = 0; off < 20000; off += erp.pageSize) {
    const { rows } = await erp.page(sql, off)
    out.push(...(rows as LinhaErp[]))
    if (rows.length < erp.pageSize) break
  }
  return out
}

export async function comprasPrazo(erp: ErpClient, db: Supabase, q: URLSearchParams) {
  const hoje = hojeBelem()
  const de = ISO.test(q.get('de') ?? '') ? q.get('de')! : hoje.slice(0, 8) + '01'
  const ate = ISO.test(q.get('ate') ?? '') ? q.get('ate')! : hoje
  if (de > ate) throw new PrazoErro('A data inicial é depois da final.')

  // Equipe: funcionários ativos da Yup, vendedores cadastrados (mesmo inativos, podem ter saldo) e quem vendeu nos
  // últimos 12 meses. O cadastro do ERP tem centenas de "funcionários" antigos inativos sem tipo: esses ficam de fora.
  const umAno = new Date(Date.parse(hoje + 'T12:00:00Z') - 365 * 86400000).toISOString().slice(0, 10)
  const [func, vend] = await Promise.all([
    db.select<{ _idpessoa: number; flaginativo: string | null; tipo: string | null }>('erp_pessoa_funcionario', `_idempresa=eq.${EMPRESA_YUP}&select=_idpessoa,flaginativo,tipo`),
    db.rpc<{ vendedoras: { id: number }[] }>('vendedoras_painel', { p_de: umAno, p_ate: hoje, p_empresa: null }).catch(() => ({ vendedoras: [] })),
  ])
  const ativo = new Map<number, boolean>()
  for (const f of func) if (f.flaginativo !== 'T' || f.tipo === 'V') ativo.set(Number(f._idpessoa), f.flaginativo !== 'T' || ativo.get(Number(f._idpessoa)) === true)
  for (const v of vend.vendedoras ?? []) if (v.id && !ativo.has(v.id)) ativo.set(v.id, !func.some(f => Number(f._idpessoa) === v.id && f.flaginativo === 'T'))
  const pessoas = [...ativo.keys()].filter(n => Number.isInteger(n) && n > 0)
  if (!pessoas.length) throw new PrazoErro('Não encontrei a equipe no cadastro de funcionários.')

  // A vendedora pode comprar com um cadastro de cliente separado do de funcionária (ex.: "ANDRIA PANTOJA" funcionária
  // e "ANDRIA MARIA DE SOUSA PANTOJA" cliente). Liga pelo primeiro e último nome, só entre quem compra a prazo.
  const nomesEquipe = await db.select<{ _idpessoa: number; nome: string | null; sobrenome: string | null }>('erp_pessoa', `_idpessoa=in.(${pessoas.join(',')})&select=_idpessoa,nome,sobrenome`)
  const chaveEquipe = new Map<string, number[]>()
  for (const p of nomesEquipe) {
    const w = palavras([p.nome, p.sobrenome].filter(Boolean).join(' '))
    if (w.length < 2) continue
    const k = `${w[0]}|${w[w.length - 1]}`
    chaveEquipe.set(k, [...(chaveEquipe.get(k) ?? []), Number(p._idpessoa)])
  }
  const candidatos = (await clientesPrazo(erp, de, ate)).filter(n => !ativo.has(n))
  const dono = new Map<number, number>() // cadastro de cliente → pessoa da equipe
  for (let i = 0; i < candidatos.length; i += 150) {
    const bloco = candidatos.slice(i, i + 150)
    for (const p of await db.select<{ _idpessoa: number; nome: string | null; sobrenome: string | null }>('erp_pessoa', `_idpessoa=in.(${bloco.join(',')})&select=_idpessoa,nome,sobrenome`)) {
      const w = palavras([p.nome, p.sobrenome].filter(Boolean).join(' '))
      if (w.length < 2) continue
      const quem = chaveEquipe.get(`${w[0]}|${w[w.length - 1]}`)
      if (quem?.length === 1) dono.set(Number(p._idpessoa), quem[0])
    }
  }
  const linhas = await lerErp(erp, [...pessoas, ...dono.keys()], de, ate)
  const pessoaDe = (idpessoa: unknown) => dono.get(Number(idpessoa)) ?? Number(idpessoa)

  // Agrupa por documento (uma compra pode ter mais de uma parcela).
  const porDoc = new Map<number, LinhaErp[]>()
  for (const l of linhas) { const k = Number(l.iddocumento); porDoc.set(k, [...(porDoc.get(k) ?? []), l]) }
  const ids = [...porDoc.keys()]

  // Nomes e itens (espelho), em blocos para não estourar a URL.
  const nomes = new Map<number, string>()
  const ps = await db.select<{ _idpessoa: number; nome: string | null; sobrenome: string | null }>('erp_pessoa', `_idpessoa=in.(${pessoas.join(',')})&select=_idpessoa,nome,sobrenome`)
  for (const p of ps) nomes.set(Number(p._idpessoa), [p.nome, p.sobrenome].filter(Boolean).join(' ').trim() || `Pessoa ${p._idpessoa}`)
  const itens = new Map<number, { descricao: string; qtd: number; valor: number; vend: number | null }[]>()
  for (let i = 0; i < ids.length; i += 150) {
    const bloco = ids.slice(i, i + 150)
    const its = await db.select<{ _iddocumento: number; descricao: string | null; qtd: number; valtotalliquido: number; idpessoafuncionario: number | null }>('erp_documento_mercadoria', `_iddocumento=in.(${bloco.join(',')})&select=_iddocumento,descricao,qtd,valtotalliquido,idpessoafuncionario&order=_iddocumento,_idsequencia`)
    for (const it of its) { const k = Number(it._iddocumento); itens.set(k, [...(itens.get(k) ?? []), { descricao: it.descricao ?? '', qtd: Number(it.qtd), valor: Number(it.valtotalliquido), vend: it.idpessoafuncionario }]) }
  }
  const vendedorasDosItens = [...new Set([...itens.values()].flat().map(i => i.vend).filter((v): v is number => !!v && !nomes.has(v)))]
  if (vendedorasDosItens.length) for (const p of await db.select<{ _idpessoa: number; nome: string | null; sobrenome: string | null }>('erp_pessoa', `_idpessoa=in.(${vendedorasDosItens.join(',')})&select=_idpessoa,nome,sobrenome`)) nomes.set(Number(p._idpessoa), [p.nome, p.sobrenome].filter(Boolean).join(' ').trim())

  const compras: Compra[] = []
  for (const [iddoc, ls] of porDoc) {
    const l0 = ls[0]
    const data = dia(l0.datahora)!
    // valor_prazo se repete em cada parcela da mesma forma de pagamento: soma uma vez por sequência.
    const seqs = new Map<number, number>()
    for (const l of ls) seqs.set(Number(l.seqpag), c(l.valor_prazo))
    const valor = [...seqs.values()].reduce((a, b) => a + b, 0)
    const parcelas: Parcela[] = ls.filter(l => l.idparcela !== null).map((l, i) => {
      const val = c(l.valparcela), pago = Math.min(val, c(l.valpago))
      const aberto = l.status_parcela === 'P' ? Math.max(0, val - pago) : 0
      const venc = dia(l.dtvencimento)
      const situacao = aberto === 0 ? 'paga' : venc && venc < hoje ? 'vencida' : 'em_aberto'
      // Parcela baixada sem registro de pagamento (baixa na hora, ex.: cartão): conta como paga no vencimento.
      const pagoFinal = aberto === 0 ? val : pago
      return { parcela: Number(l.idparcela ?? i + 1), valor: r(val), vencimento: venc, situacao, pago: r(pagoFinal), pago_em: aberto === 0 ? dia(l.dtpagamento) ?? (l.status_parcela === 'B' ? venc : null) : dia(l.dtpagamento), aberto: r(aberto) }
    })
    const aberto = parcelas.reduce((a, p) => a + c(p.aberto), 0)
    const vencido = parcelas.filter(p => p.situacao === 'vencida').reduce((a, p) => a + c(p.aberto), 0)
    const pago = parcelas.length ? parcelas.reduce((a, p) => a + c(p.pago), 0) : 0
    const its = itens.get(iddoc) ?? []
    const vendIds = [...new Set(its.map(i => i.vend).filter((v): v is number => !!v))]
    compras.push({
      iddocumento: iddoc, numero: l0.numero === null ? null : Number(l0.numero), data, id: pessoaDe(l0.idpessoa), nome: nomes.get(pessoaDe(l0.idpessoa)) ?? `Pessoa ${l0.idpessoa}`,
      cadastro_cliente: dono.has(Number(l0.idpessoa)) ? Number(l0.idpessoa) : null,
      valor_prazo: r(valor), pago: r(pago), aberto: r(aberto), vencido: r(vencido),
      situacao: aberto === 0 ? 'paga' : vencido > 0 ? 'vencida' : pago > 0 ? 'parcial' : 'em_aberto',
      proximo_vencimento: parcelas.filter(p => p.aberto > 0).map(p => p.vencimento).filter(Boolean).sort()[0] ?? null,
      no_periodo: data >= de && data <= ate,
      vendido_por: vendIds.map(v => nomes.get(v) ?? `Pessoa ${v}`).join(', ') || null,
      itens: its.map(i => ({ descricao: i.descricao, qtd: i.qtd, valor: i.valor })),
      parcelas,
    })
  }
  compras.sort((a, b) => b.data.localeCompare(a.data) || b.iddocumento - a.iddocumento)

  // Por pessoa: compras do período e o saldo devedor de hoje (inclui compras de outras datas ainda em aberto).
  type Acc = { id: number; nome: string; ativo: boolean; cadastros: number[]; compras: number; valor: number; pago_periodo: number; aberto_periodo: number; aberto_total: number; vencido: number; proximo_vencimento: string | null; ultima_compra: string | null; antigas_em_aberto: number }
  const acc = new Map<number, Acc>()
  for (const x of compras) {
    const a = acc.get(x.id) ?? { id: x.id, nome: x.nome, ativo: ativo.get(x.id) ?? true, cadastros: [], compras: 0, valor: 0, pago_periodo: 0, aberto_periodo: 0, aberto_total: 0, vencido: 0, proximo_vencimento: null, ultima_compra: null, antigas_em_aberto: 0 }
    if (x.cadastro_cliente && !a.cadastros.includes(x.cadastro_cliente)) a.cadastros.push(x.cadastro_cliente)
    if (x.no_periodo) { a.compras++; a.valor += c(x.valor_prazo); a.pago_periodo += c(x.pago); a.aberto_periodo += c(x.aberto); if (!a.ultima_compra || x.data > a.ultima_compra) a.ultima_compra = x.data }
    else if (x.aberto > 0) a.antigas_em_aberto += c(x.aberto)
    a.aberto_total += c(x.aberto); a.vencido += c(x.vencido)
    if (x.proximo_vencimento && (!a.proximo_vencimento || x.proximo_vencimento < a.proximo_vencimento)) a.proximo_vencimento = x.proximo_vencimento
    acc.set(x.id, a)
  }
  const pessoasOut = [...acc.values()].map(a => ({ ...a, valor: r(a.valor), pago_periodo: r(a.pago_periodo), aberto_periodo: r(a.aberto_periodo), aberto_total: r(a.aberto_total), vencido: r(a.vencido), antigas_em_aberto: r(a.antigas_em_aberto) }))
    .sort((a, b) => b.aberto_total - a.aberto_total || b.valor - a.valor)

  // Vencimentos em aberto agrupados por data (o que entra em cada desconto/acerto).
  const venc = new Map<string, { vencimento: string; parcelas: number; valor: number; pessoas: Set<number> }>()
  for (const x of compras) for (const p of x.parcelas) if (p.aberto > 0 && p.vencimento) {
    const v = venc.get(p.vencimento) ?? { vencimento: p.vencimento, parcelas: 0, valor: 0, pessoas: new Set<number>() }
    v.parcelas++; v.valor += c(p.aberto); v.pessoas.add(x.id); venc.set(p.vencimento, v)
  }

  const doPeriodo = compras.filter(x => x.no_periodo)
  return {
    de, ate, hoje, forma: 'VENDA A PRAZO',
    resumo: {
      compras: doPeriodo.length, pessoas: new Set(doPeriodo.map(x => x.id)).size,
      valor: r(doPeriodo.reduce((a, x) => a + c(x.valor_prazo), 0)), pago: r(doPeriodo.reduce((a, x) => a + c(x.pago), 0)),
      aberto_periodo: r(doPeriodo.reduce((a, x) => a + c(x.aberto), 0)),
      aberto_total: r(compras.reduce((a, x) => a + c(x.aberto), 0)), vencido: r(compras.reduce((a, x) => a + c(x.vencido), 0)),
      antigas_em_aberto: r(compras.filter(x => !x.no_periodo).reduce((a, x) => a + c(x.aberto), 0)),
    },
    pessoas: pessoasOut,
    vencimentos: [...venc.values()].map(v => ({ vencimento: v.vencimento, parcelas: v.parcelas, valor: r(v.valor), pessoas: v.pessoas.size })).sort((a, b) => a.vencimento.localeCompare(b.vencimento)),
    compras,
  }
}
