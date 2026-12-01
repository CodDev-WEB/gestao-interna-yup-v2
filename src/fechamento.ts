// Fechamento do mês no formato da planilha "DESEMPENHO DE VENDAS" (fechamento mensal da loja), calculado do ERP:
//  - Faturamento bruto = soma do bruto dos itens vendidos; líquido = líquido dos itens − devoluções do período.
//  - Quantidade de vendas = uma por venda e por vendedora (venda dividida entre duas conta duas vezes), como a planilha.
//  - Semanas: 1–7, 8–14, 15–21 e 22 até o fim do mês.
//  - Notas emitidas: NFC-e (modelo 65) das vendas; NF-e = todas as NF-e de saída do mês (vendas e devoluções a fornecedor).
//  - CMV custo efetivo = Σ quantidade vendida × último custo (custo de compra que o ERP grava em cada venda), sobre a
//    receita total (líquido dos itens, antes das devoluções). Lucro = receita total − CMV.
//  - Mesmo mês do ano anterior e meta do mês (gravada pela tela, em sync_runs 'meta_mensal').
// Só a loja (empresa 1). Valores ao centavo.

import type { Supabase } from './supabase/client'

const c = (v: unknown) => Math.round(Number(v ?? 0) * 100)
const r$ = (x: number) => x / 100
const ultimoDia = (mes: string) => { const [y, m] = mes.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) }
const mesAntes = (mes: string, anos: number) => `${Number(mes.slice(0, 4)) - anos}${mes.slice(4)}`

type Item = { iddocumento: number; idsequencia: number; data: string; idpessoafuncionario: number | null; qtd: number; valtotalbruto: number; valdesconto: number; valtotalliquido: number }

async function vendas(db: Supabase, de: string, ate: string) {
  const [itens, devol] = await Promise.all([
    db.selectAll<Item>('vw_venda_item', `idempresa=eq.1&data=gte.${de}&data=lte.${ate}&select=iddocumento,idsequencia,data,idpessoafuncionario,qtd,valtotalbruto,valdesconto,valtotalliquido&order=iddocumento.asc,idsequencia.asc`),
    db.selectAll<{ data: string; valtotalliquido: number }>('vw_devolucao_item', `idempresa=eq.1&data=gte.${de}&data=lte.${ate}&select=data,valtotalliquido,iddocumento,idsequencia&order=iddocumento.asc,idsequencia.asc`),
  ])
  return { itens, devol }
}

function resumo(itens: Item[], devol: { data: string; valtotalliquido: number }[], de: string, ate: string) {
  const it = itens.filter(i => i.data >= de && i.data <= ate), dv = devol.filter(d => d.data >= de && d.data <= ate)
  const bruto = it.reduce((a, i) => a + c(i.valtotalbruto), 0), receita = it.reduce((a, i) => a + c(i.valtotalliquido), 0)
  const devolucoes = dv.reduce((a, d) => a + c(d.valtotalliquido), 0), liquido = receita - devolucoes
  const qtd = new Set(it.map(i => `${i.iddocumento}|${i.idpessoafuncionario ?? 0}`)).size
  return { de, ate, bruto: r$(bruto), descontos: r$(it.reduce((a, i) => a + c(i.valdesconto), 0)), receita: r$(receita), devolucoes: r$(devolucoes), liquido: r$(liquido),
    vendas: qtd, documentos: new Set(it.map(i => i.iddocumento)).size, ticket: qtd ? Math.round(liquido / qtd) / 100 : null }
}

export async function fechamentoMes(db: Supabase, mes: string) {
  const de = `${mes}-01`, ate = ultimoDia(mes)
  const mesAno = mesAntes(mes, 1), deAno = `${mesAno}-01`, ateAno = ultimoDia(mesAno)
  const ini = new Date(`${de}T03:00:00Z`).toISOString(), fim = new Date(new Date(`${ate}T03:00:00Z`).getTime() + 86400_000).toISOString()
  const [atual, ano, nfe, metas] = await Promise.all([
    vendas(db, de, ate),
    vendas(db, deAno, ateAno),
    db.selectAll<{ _iddocumento: number; tipomovimentofinanceiro: string | null }>('erp_documento', `idempresa=eq.1&modelo=eq.55&tipomovimento=eq.S&status=eq.E&datahora=gte.${encodeURIComponent(ini)}&datahora=lt.${encodeURIComponent(fim)}&select=_iddocumento,tipomovimentofinanceiro&order=_iddocumento.asc`),
    db.select<{ details: { mes?: string; valor?: number } | null }>('sync_runs', `dataset=eq.meta_mensal&select=details,started_at&order=started_at.desc&limit=200`).catch(() => []),
  ])
  const { itens, devol } = atual
  const mesTot = resumo(itens, devol, de, ate)
  const semanas = [[1, 7], [8, 14], [15, 21], [22, 31]].map(([a, b], i) => {
    const d1 = `${mes}-${String(a).padStart(2, '0')}`, d2 = b === 31 ? ate : `${mes}-${String(b).padStart(2, '0')}`
    return { semana: i + 1, ...resumo(itens, devol, d1, d2) }
  })

  // Notas emitidas: NFC-e das vendas (líquido dos itens) e todas as NF-e de saída do mês.
  const modelo65 = new Set<number>()
  const docsVenda = [...new Set(itens.map(i => i.iddocumento))]
  for (let i = 0; i < docsVenda.length; i += 400) {
    for (const d of await db.selectAll<{ _iddocumento: number }>('erp_documento', `_iddocumento=in.(${docsVenda.slice(i, i + 400).join(',')})&modelo=eq.65&select=_iddocumento&order=_iddocumento.asc`)) modelo65.add(Number(d._iddocumento))
  }
  const nfce = itens.filter(i => modelo65.has(i.iddocumento)).reduce((a, i) => a + c(i.valtotalliquido), 0)
  const idsNfe = nfe.map(d => d._iddocumento)
  const nfeVal = idsNfe.length ? (await db.selectAll<{ valtotalliquido: number }>('erp_documento_mercadoria', `_iddocumento=in.(${idsNfe.join(',')})&sync_deleted_at=is.null&select=valtotalliquido,_iddocumento,_idsequencia&order=_iddocumento.asc,_idsequencia.asc`)).reduce((a, i) => a + c(i.valtotalliquido), 0) : 0

  // CMV custo efetivo: quantidade × último custo gravado no item da venda. Lê os custos pela faixa de documentos do mês.
  const chave = new Set(itens.map(i => `${i.iddocumento}|${i.idsequencia}`))
  const qtdDe = new Map(itens.map(i => [`${i.iddocumento}|${i.idsequencia}`, Number(i.qtd ?? 0)]))
  let cmvUltimo = 0, cmvMedio = 0, semCusto = 0
  if (docsVenda.length) {
    const min = Math.min(...docsVenda), max = Math.max(...docsVenda)
    const custos = await db.selectAll<{ _iddocumento: number; _idsequencia: number; valcusto: number | null; valcustomedio: number | null }>('erp_documento_mercadoria_custo', `_iddocumento=gte.${min}&_iddocumento=lte.${max}&sync_deleted_at=is.null&select=_iddocumento,_idsequencia,valcusto,valcustomedio&order=_iddocumento.asc,_idsequencia.asc`)
    const vistos = new Set<string>()
    for (const x of custos) {
      const k = `${x._iddocumento}|${x._idsequencia}`
      if (!chave.has(k)) continue
      vistos.add(k)
      const q = qtdDe.get(k) ?? 0
      cmvUltimo += Math.round(q * Number(x.valcusto ?? 0) * 100); cmvMedio += Math.round(q * Number(x.valcustomedio ?? 0) * 100)
      if (!(Number(x.valcusto) > 0)) semCusto++
    }
    semCusto += chave.size - vistos.size
  }
  const receita = c(mesTot.receita)
  const metaDe = (m: string) => { const x = metas.find(r => r.details?.mes === m); return x ? Number(x.details?.valor ?? 0) : null }
  const meta = metaDe(mes)
  return {
    mes, de, ate, meta, meta_atingida_pct: meta ? Math.round(c(mesTot.liquido) * 100 / meta) / 100 : null, deficit: meta !== null ? Math.max(0, meta - mesTot.liquido) : null,
    mes_total: mesTot, semanas,
    notas: { nfce: r$(nfce), nfe: r$(nfeVal), total: r$(nfce + nfeVal), nfe_documentos: idsNfe.length },
    cmv: { custo_efetivo: r$(cmvUltimo), custo_medio: r$(cmvMedio), receita: r$(receita), pct: receita ? Math.round(cmvUltimo * 10000 / receita) / 100 : null, lucro: r$(receita - cmvUltimo),
      lucro_sobre_liquido_pct: mesTot.liquido ? Math.round((receita - cmvUltimo) * 10000 / c(mesTot.liquido)) / 100 : null,
      lucro_sobre_bruto_pct: mesTot.bruto ? Math.round((receita - cmvUltimo) * 10000 / c(mesTot.bruto)) / 100 : null, itens_sem_custo: semCusto },
    ano_anterior: { mes: mesAno, ...resumo(ano.itens, ano.devol, deAno, ateAno) },
  }
}

export async function salvarMeta(db: Supabase, b: Record<string, unknown>, quem: string) {
  const mes = String(b.mes ?? ''), valor = Number(b.valor)
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) throw new Error('Mês inválido (AAAA-MM).')
  if (!Number.isFinite(valor) || valor < 0 || valor > 1e9) throw new Error('Meta inválida.')
  const agora = new Date().toISOString()
  await db.insertMinimal('sync_runs', { dataset: 'meta_mensal', mode: 'meta', status: 'ok', started_at: agora, finished_at: agora, rows_read: 0, rows_written: 1, erp_requests: 0, error: null, details: { mes, valor: Math.round(valor * 100) / 100, por: quem } })
  return { ok: true, mes, valor }
}
