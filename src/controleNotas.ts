// Controle de saída por nota de entrada (Fornecedores → Controle por nota).
// Para notas acompanhadas à parte (parcerias, giro de capital, aumento de crédito com o fornecedor):
//  - Entrada: o que veio na nota (quantidade e custo unitário já com desconto).
//  - Saída: vendas da loja (empresa 1) desde a data da entrada, em ordem (PEPS): cada venda abate a nota mais antiga
//    do mesmo produto que ainda tem saldo. O estoque que já existia antes da nota não entra na conta.
//  - Custo total = saída × custo da nota; venda total = valor líquido das vendas abatidas; lucro = venda − custo.
//  - Tempo de prateleira: média dos dias entre a entrada da nota e cada venda que a abateu. Idade do saldo: dias desde a entrada.
//  - Giro = saída ÷ estoque médio da nota ((entrada + saldo) ÷ 2); giro anual = giro × 365 ÷ dias desde a entrada.
//  - Dura: (saldo de notas mais antigas do produto + saldo desta) ÷ ritmo do produto. Ritmo = média desde a entrada com
//    peso que cresce até 30 dias, completada pela média dos últimos 90 dias. Pedir até = fim previsto − prazo de entrega (PRAZO_PEDIDO).
//  - Parcelas (quando a nota tem): vendas acumuladas comparadas com o que vence, e previsão no ritmo atual.
// As notas ficam na tabela controle_nota (uma linha por nota, com itens e parcelas em JSON), agrupadas por empresa
// (a parceira que acompanha a nota). São cadastradas e editadas pela própria tela.

import { SupabaseError, type Supabase } from './supabase/client'
import { DashError } from './dash'

type ItemNota = { id: number | null; codigo_fornecedor?: string; descricao: string; ean?: string; qtd: number; custo: number }
export type Nota = {
  chave: string; empresa: string; titulo: string; fornecedor: string; destinatario?: string; numero?: string; entrada: string
  valor_nota?: number; observacao?: string; parcelas?: { vencimento: string; valor: number }[]; itens: ItemNota[]
}

// As notas ficam na tabela controle_nota do Supabase (privada), não no código: o repositório é público.
async function lerNotas(db: Supabase): Promise<Nota[]> {
  try {
    const rows = await db.select<{ chave: string; dados: Omit<Nota, 'chave'> }>('controle_nota', 'select=chave,dados&order=entrada.desc')
    // Notas antigas sem empresa: a empresa é a 1ª parte do título ("Empresa · Fornecedor" → Empresa).
    return rows.map(r => ({ ...r.dados, chave: r.chave, empresa: (r.dados.empresa || r.dados.titulo?.split(' · ')[0] || 'Sem empresa').trim() }))
  } catch (e) {
    if (e instanceof SupabaseError && /PGRST205|42P01|Could not find|does not exist/.test(e.message)) throw new DashError('O controle por nota ainda não foi instalado no banco: falta criar a tabela controle_nota (migração 20261211000000_controle_nota.sql).')
    throw e
  }
}

/** Dias entre fazer o pedido e a mercadoria chegar (para o "pedir até"). */
const PRAZO_PEDIDO = 7
const r2 = (v: number) => Math.round(v * 100) / 100
const dias = (a: string, b: string) => Math.round((new Date(`${b}T12:00:00Z`).getTime() - new Date(`${a}T12:00:00Z`).getTime()) / 86400_000)
const soma = (d: string, n: number) => new Date(new Date(`${d}T12:00:00Z`).getTime() + n * 86400_000).toISOString().slice(0, 10)

function listaNotas(NOTAS: Nota[]) {
  return NOTAS.map(n => ({ chave: n.chave, empresa: n.empresa, titulo: n.titulo, fornecedor: n.fornecedor, numero: n.numero ?? null, entrada: n.entrada, itens: n.itens.length }))
}

export async function controleNota(db: Supabase, chave: string, hoje: string) {
  const NOTAS = await lerNotas(db)
  const nota = NOTAS.find(n => n.chave === chave)
  if (!nota) throw new DashError('Nota não encontrada no controle.')
  return calcular(db, NOTAS, nota, hoje)
}

async function calcular(db: Supabase, NOTAS: Nota[], nota: Nota, hoje: string) {
  const ids = [...new Set(nota.itens.map(i => i.id).filter((x): x is number => x !== null))]
  // Todas as notas cadastradas com esses produtos entram no PEPS (uma venda abate a nota mais antiga primeiro).
  const entradas = NOTAS.flatMap(n => n.itens.filter(i => i.id !== null && ids.includes(i.id)).map(i => ({ nota: n.chave, data: n.entrada, id: i.id as number, qtd: i.qtd, saida: 0, venda: 0, somaDias: 0, ultima: null as string | null, baixa: 0 })))
    .sort((a, b) => a.data.localeCompare(b.data))
  // Vendas desde a nota mais antiga do produto, ou dos últimos 90 dias se for antes (ritmo para prever a duração).
  const ini90 = soma(hoje, -89)
  const desde = entradas.reduce((m, e) => (e.data < m ? e.data : m), nota.entrada < ini90 ? nota.entrada : ini90)
  type Entrada = typeof entradas[number]
  const [vendas, precos, produtos, historico] = ids.length ? await Promise.all([
    db.selectAll<{ data: string; idmercadoriavariacao: number; iddocumento: number; qtd: number; valtotalliquido: number }>('vw_venda_item', `idempresa=eq.1&idmercadoriavariacao=in.(${ids.join(',')})&data=gte.${desde}&data=lte.${hoje}&select=data,idmercadoriavariacao,iddocumento,qtd,valtotalliquido&order=data.asc,iddocumento.asc,idsequencia.asc`),
    db.selectAll<{ _idmercadoriavariacao: number; valpreco: number | null; flaginativo: string | null }>('erp_mercadoria_tabela_preco', `_idempresa=eq.1&_idmercadoriavariacao=in.(${ids.join(',')})&sync_deleted_at=is.null&select=_idmercadoriavariacao,_idtabela,valpreco,flaginativo&order=_idtabela.asc`),
    db.selectAll<{ idmercadoriavariacao: number; descricao: string | null; estoque_atual: number | null }>('vw_produto_lista', `idmercadoriavariacao=in.(${ids.join(',')})&select=idmercadoriavariacao,descricao,estoque_atual`),
    db.selectAll<{ _idhistorico: number; _iddocumento: number; idmercadoriavariacao: number; datahora: string; qtdsaldoatual: number; qtdnovosaldo: number }>('erp_mercadoria_estoque_historico', `idmercadoriavariacao=in.(${ids.join(',')})&_idlocalestoque=eq.1&sync_deleted_at=is.null&datahora=gte.${desde}T03:00:00Z&select=_idhistorico,_iddocumento,idmercadoriavariacao,datahora,qtdsaldoatual,qtdnovosaldo&order=_idhistorico.asc`),
  ]) : [[], [], [], []]
  const prod = new Map(produtos.map(p => [Number(p.idmercadoriavariacao), p]))

  const v90 = new Map<number, number>(), vDesde = new Map<number, number>(), ultimaProd = new Map<number, string>()
  for (const v of vendas) {
    const idv = Number(v.idmercadoriavariacao), qv = Number(v.qtd)
    if (v.data >= ini90) v90.set(idv, (v90.get(idv) ?? 0) + qv)
    if (v.data >= nota.entrada) vDesde.set(idv, (vDesde.get(idv) ?? 0) + qv)
    if (qv > 0) ultimaProd.set(idv, v.data)
  }
  // PEPS pelo histórico de estoque do ERP, na ordem em que as movimentações aconteceram:
  // - o estoque que a loja já tinha e toda entrada que não é nota do controle viram lotes "fora do controle";
  // - a nota entra na fila quando foi lançada no ERP (a entrada do fornecedor perto da data da nota); nota lançada em
  //   partes recebe as entradas seguintes do mesmo fornecedor; nota ainda não lançada entra na data dela, por fora do ERP;
  // - venda sai do lote mais antigo; ajuste ou perda (saída que não é venda) tira primeiro do estoque fora do controle;
  // - depois de cada movimentação a fila é conferida com o saldo do ERP (sobra vira lote fora do controle; falta é baixa).
  type Lote = { nota: string; data: string; id: number; qtd: number; saida: number }
  type Pos = { e: Entrada | null; data: string; chegou: number; usado: number; pend: number; pessoa: number | null; ate: string; foraErp: boolean }
  const diaDe = (iso: string) => new Date(Date.parse(iso) - 3 * 3_600_000).toISOString().slice(0, 10)
  const docs = new Map<number, { tipo: string | null; pessoa: number | null }>()
  const docIds = [...new Set(historico.filter(x => Number(x.qtdnovosaldo) > Number(x.qtdsaldoatual)).map(x => Number(x._iddocumento)))]
  for (let k = 0; k < docIds.length; k += 150) {
    const ds = await db.select<{ _iddocumento: number; tipomovimento: string | null; idpessoa: number | null }>('erp_documento', `_iddocumento=in.(${docIds.slice(k, k + 150).join(',')})&select=_iddocumento,tipomovimento,idpessoa`)
    for (const d of ds) docs.set(Number(d._iddocumento), { tipo: d.tipomovimento, pessoa: Number(d.idpessoa) > 0 ? Number(d.idpessoa) : null })
  }
  const lotes: Lote[] = []
  for (const id of ids) {
    const minhas = entradas.filter(e => e.id === id)
    const hist = historico.filter(x => Number(x.idmercadoriavariacao) === id)
    const vendaDoc = new Map<number, { qtd: number; valor: number }>()
    for (const v of vendas) if (Number(v.idmercadoriavariacao) === id && Number(v.qtd) > 0) { const a = vendaDoc.get(Number(v.iddocumento)) ?? { qtd: 0, valor: 0 }; a.qtd += Number(v.qtd); a.valor += Number(v.valtotalliquido); vendaDoc.set(Number(v.iddocumento), a) }
    const delta = (x: typeof hist[number]) => Number(x.qtdnovosaldo) - Number(x.qtdsaldoatual)
    // Cada nota com a entrada do ERP que é ela: entrada de fornecedor de 5 dias antes a 10 dias depois, quantidade mais parecida.
    const casada = new Map<number, Entrada>(), usados = new Set<number>()
    for (const e of minhas) {
      const c = hist.filter(x => delta(x) > 0 && !usados.has(Number(x._idhistorico)) && !vendaDoc.has(Number(x._iddocumento)) && docs.get(Number(x._iddocumento))?.tipo === 'E'
        && Number(docs.get(Number(x._iddocumento))?.pessoa ?? 0) > 0 && diaDe(x.datahora) >= soma(e.data, -5) && diaDe(x.datahora) <= soma(e.data, 10))
        .sort((a, b) => Number(delta(a) !== e.qtd) - Number(delta(b) !== e.qtd) || Math.abs(delta(a) - e.qtd) - Math.abs(delta(b) - e.qtd) || Math.abs(dias(e.data, diaDe(a.datahora))) - Math.abs(dias(e.data, diaDe(b.datahora))))[0]
      if (c) { usados.add(Number(c._idhistorico)); casada.set(Number(c._idhistorico), e) }
    }
    const naoLancadas = minhas.filter(e => ![...casada.values()].includes(e))
    const fila: Pos[] = []
    const fora = (q: number, data: string) => { if (q > 0) fila.push({ e: null, data, chegou: q, usado: 0, pend: 0, pessoa: null, ate: data, foraErp: false }) }
    const consumir = (q: number, venda: { unit: number; data: string } | null) => {
      // Venda: do mais antigo; ajuste/perda: primeiro o estoque fora do controle. Nota não lançada só quando o ERP fica sem saldo.
      const ordem = venda ? [...fila.filter(p => !p.foraErp), ...fila.filter(p => p.foraErp)] : [...fila.filter(p => !p.e), ...fila.filter(p => p.e && !p.foraErp)]
      for (const p of ordem) {
        if (q <= 0) break
        const t = Math.min(q, p.chegou - p.usado)
        if (t <= 0) continue
        p.usado += t; q -= t
        if (p.e && venda) { p.e.saida += t; p.e.venda += t * venda.unit; p.e.somaDias += t * dias(p.e.data, venda.data); p.e.ultima = venda.data }
        else if (p.e) p.e.baixa += t
      }
    }
    fora(hist.length ? Number(hist[0].qtdsaldoatual) : Number(prod.get(id)?.estoque_atual ?? 0), desde)
    // Documento que tira e devolve o mesmo tanto (venda editada ou cancelada, lançamento desfeito) não move nada.
    const netDoc = new Map<number, number>()
    for (const x of hist) netDoc.set(Number(x._iddocumento), (netDoc.get(Number(x._iddocumento)) ?? 0) + delta(x))
    let ni = 0, ignorado = 0
    const entraNaoLancadas = (ate: string | null) => { for (; ni < naoLancadas.length && (ate === null || naoLancadas[ni].data <= ate); ni++) fila.push({ e: naoLancadas[ni], data: naoLancadas[ni].data, chegou: naoLancadas[ni].qtd, usado: 0, pend: 0, pessoa: null, ate: '', foraErp: true }) }
    for (const x of hist) {
      const d = diaDe(x.datahora), dq = delta(x), doc = Number(x._iddocumento)
      entraNaoLancadas(d)
      if (netDoc.get(doc) === 0) { ignorado += dq; continue }
      if (dq < 0) { const v = vendaDoc.get(doc); consumir(-dq, v ? { unit: v.valor / v.qtd, data: d } : null) }
      else if (dq > 0) {
        const e = casada.get(Number(x._idhistorico)), pessoa = docs.get(doc)?.pessoa ?? null
        if (e) { fila.push({ e, data: e.data, chegou: Math.min(dq, e.qtd), usado: 0, pend: Math.max(0, e.qtd - dq), pessoa, ate: soma(d, 45), foraErp: false }); fora(dq - e.qtd, d) }
        else {
          let r = dq
          for (const p of fila) if (r > 0 && p.pend > 0 && pessoa !== null && p.pessoa === pessoa && d <= p.ate) { const t = Math.min(r, p.pend); p.pend -= t; p.chegou += t; r -= t }
          fora(r, d)
        }
      }
      const dif = Number(x.qtdnovosaldo) - ignorado - fila.filter(p => !p.foraErp).reduce((a, p) => a + p.chegou - p.usado, 0)
      if (dif > 0) fora(dif, d); else if (dif < 0) consumir(-dif, null)
    }
    entraNaoLancadas(null)
    lotes.push(...fila.map(p => p.e ? { nota: p.e.nota, data: p.e.data, id, qtd: p.e.qtd, saida: p.e.saida + p.e.baixa } : { nota: '', data: p.data, id, qtd: p.chegou, saida: p.usado }))
  }
  const preco = new Map<number, number>()
  for (const p of precos) if (!preco.has(Number(p._idmercadoriavariacao)) && p.flaginativo !== 'T' && Number(p.valpreco) > 0) preco.set(Number(p._idmercadoriavariacao), Number(p.valpreco))
  const decorridos = Math.max(1, dias(nota.entrada, hoje) + 1)

  const itens = nota.itens.map(i => {
    const e = i.id === null ? null : entradas.find(x => x.nota === nota.chave && x.id === i.id) ?? null
    const saida = e?.saida ?? 0, baixa = e?.baixa ?? 0, venda = r2(e?.venda ?? 0), custoSaida = r2(saida * i.custo), saldo = i.qtd - saida - baixa
    const vd = saida / decorridos
    // Ritmo do produto (todas as vendas, não só as que abateram esta nota): 90 dias para prever; desde a entrada para comparar.
    const vd90 = i.id ? Math.max(0, v90.get(i.id) ?? 0) / 90 : 0, vdDesde = i.id ? Math.max(0, vDesde.get(i.id) ?? 0) / decorridos : 0
    // Poucos dias desde a entrada dizem pouco: o peso da média desde a entrada cresce até 30 dias; antes disso pesa a de 90 dias.
    const peso = Math.min(decorridos, 30) / 30, ritmo = peso * vdDesde + (1 - peso) * vd90
    // Notas mais antigas do mesmo produto saem antes: o saldo delas entra na frente desta.
    const naFrente = i.id ? lotes.filter(x => x.id === i.id && x.nota !== nota.chave && (x.nota ? x.data <= nota.entrada : x.data < nota.entrada)).reduce((a, x) => a + (x.qtd - x.saida), 0) : 0
    const dura = saldo > 0 && ritmo > 0 ? Math.ceil((naFrente + saldo) / ritmo) : null
    const estMedio = (i.qtd + saldo) / 2, giro = estMedio > 0 ? saida / estMedio : 0
    const semVenda = i.id ? (ultimaProd.has(i.id) ? dias(ultimaProd.get(i.id)!, hoje) : null) : null
    const situacao = saldo <= 0 ? 'vendido' : ritmo <= 0 ? 'sem_venda' : (dura ?? 0) <= 30 ? 'rapido' : (dura ?? 0) <= 90 ? 'normal' : (dura ?? 0) <= 180 ? 'lento' : 'encalhado'
    return {
      id: i.id, codigo_fornecedor: i.codigo_fornecedor ?? null, descricao: i.descricao, descricao_sistema: i.id ? prod.get(i.id)?.descricao ?? null : null, ean: i.ean ?? null,
      cadastrado: i.id !== null, entrada: i.qtd, saida, baixa, saldo, custo: i.custo, custo_entrada: r2(i.qtd * i.custo), custo_saida: custoSaida,
      preco_medio: saida ? r2(venda / saida) : null, preco_tabela: i.id ? preco.get(i.id) ?? null : null,
      venda, lucro: r2(venda - custoSaida), margem: venda ? r2((venda - custoSaida) * 100 / venda) : null,
      giro_pct: r2(saida * 100 / i.qtd), venda_dia: Math.round(vd * 1000) / 1000, acaba_em_dias: saldo > 0 && vd > 0 ? Math.ceil(saldo / vd) : null,
      ultima_venda: e?.ultima ?? null, estoque_loja: i.id ? Number(prod.get(i.id)?.estoque_atual ?? 0) : null,
      recomprar: saida, recomprar_valor: custoSaida,
      prateleira_dias: e && e.saida > 0 ? Math.round(e.somaDias / e.saida) : null, idade_saldo_dias: saldo > 0 ? decorridos - 1 : null,
      giro: r2(giro), giro_anual: r2(giro * 365 / decorridos), gira_a_cada_dias: giro > 0 ? Math.round(decorridos / giro) : null,
      venda_dia_90: Math.round(vd90 * 1000) / 1000, venda_dia_desde: Math.round(vdDesde * 1000) / 1000, ritmo_dia: Math.round(ritmo * 1000) / 1000,
      saldo_outras_notas: naFrente, dura_dias: dura, acaba_em: dura !== null ? soma(hoje, dura) : null,
      pedir_ate: dura !== null ? soma(hoje, Math.max(0, dura - PRAZO_PEDIDO)) : null, nota_dura_dias: ritmo > 0 ? Math.round(i.qtd / ritmo) : null,
      dias_sem_venda: semVenda, situacao,
    }
  })

  const t = (f: (x: typeof itens[number]) => number) => r2(itens.reduce((a, x) => a + f(x), 0))
  const custoEntrada = t(x => x.custo_entrada), custoSaida = t(x => x.custo_saida), venda = t(x => x.venda)
  const vendaDia = venda / decorridos
  // Tempo de prateleira médio (ponderado pelas unidades vendidas) e quanto o saldo da nota dura no ritmo de cada produto.
  const vendidos = itens.filter(x => x.prateleira_dias !== null)
  const pesoV = vendidos.reduce((a, x) => a + x.saida, 0)
  const custoSaldoDia = itens.reduce((a, x) => a + (x.saldo > 0 ? x.ritmo_dia * x.custo : 0), 0)
  const custoSaldo = r2(custoEntrada - custoSaida)
  const estMedioCusto = (custoEntrada + custoSaldo) / 2, giroNota = estMedioCusto > 0 ? custoSaida / estMedioCusto : 0
  const duraNota = custoSaldo > 0 && custoSaldoDia > 0 ? Math.ceil(custoSaldo / custoSaldoDia) : null
  const sit: Record<string, number> = {}
  for (const x of itens) if (x.cadastrado) sit[x.situacao] = (sit[x.situacao] ?? 0) + 1
  let acum = 0
  const parcelas = (nota.parcelas ?? []).map((p, k) => {
    acum = r2(acum + p.valor)
    const coberta = venda >= acum
    return { n: k + 1, vencimento: p.vencimento, valor: p.valor, acumulado: acum, coberta, falta: coberta ? 0 : r2(acum - venda),
      previsao: coberta ? null : vendaDia > 0 ? soma(hoje, Math.ceil((acum - venda) / vendaDia)) : null }
  })
  return {
    nota: { chave: nota.chave, empresa: nota.empresa, titulo: nota.titulo, fornecedor: nota.fornecedor, destinatario: nota.destinatario ?? null, numero: nota.numero ?? null, entrada: nota.entrada, valor_nota: nota.valor_nota ?? custoEntrada, observacao: nota.observacao ?? null },
    hoje, dias: decorridos, notas: listaNotas(NOTAS), itens, parcelas,
    total: {
      entrada: t(x => x.entrada), saida: t(x => x.saida), saldo: t(x => x.saldo), custo_entrada: custoEntrada, custo_saida: custoSaida,
      custo_saldo: custoSaldo, venda, lucro: r2(venda - custoSaida), margem: venda ? r2((venda - custoSaida) * 100 / venda) : null,
      giro_pct: custoEntrada ? r2(custoSaida * 100 / custoEntrada) : 0, venda_dia: r2(vendaDia), recomprar_valor: custoSaida,
      sem_cadastro: itens.filter(x => !x.cadastrado).length,
      prateleira_dias: pesoV ? Math.round(vendidos.reduce((a, x) => a + (x.prateleira_dias ?? 0) * x.saida, 0) / pesoV) : null,
      giro: r2(giroNota), giro_anual: r2(giroNota * 365 / decorridos), gira_a_cada_dias: giroNota > 0 ? Math.round(decorridos / giroNota) : null,
      dura_dias: duraNota, acaba_em: duraNota !== null ? soma(hoje, duraNota) : null, situacoes: sit, prazo_pedido: PRAZO_PEDIDO,
    },
  }
}

/** Empresas do controle e, da empresa escolhida, a lista das notas de entrada com o resumo de cada uma. */
export async function controleEmpresa(db: Supabase, empresa: string, hoje: string) {
  const NOTAS = await lerNotas(db)
  const cont = new Map<string, number>()
  for (const n of NOTAS) cont.set(n.empresa, (cont.get(n.empresa) ?? 0) + 1)
  const empresas = [...cont.entries()].map(([nome, notas]) => ({ nome, notas })).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))
  // Sem empresa escolhida: a da nota mais recente (NOTAS vem por entrada, da mais nova para a mais antiga).
  const escolhida = empresas.find(e => e.nome.toLowerCase() === empresa.trim().toLowerCase())?.nome ?? NOTAS[0]?.empresa ?? null
  const dela = NOTAS.filter(n => n.empresa === escolhida)
  const notas = await Promise.all(dela.map(async n => {
    const c = await calcular(db, NOTAS, n, hoje)
    const prox = c.parcelas.find(p => !p.coberta) ?? null
    return {
      chave: n.chave, numero: n.numero ?? null, fornecedor: n.fornecedor, titulo: n.titulo, entrada: n.entrada, valor_nota: c.nota.valor_nota, itens: n.itens.length, dias: c.dias,
      entrada_un: c.total.entrada, saida_un: c.total.saida, giro_pct: c.total.giro_pct, venda: c.total.venda, lucro: c.total.lucro, margem: c.total.margem,
      custo_saldo: c.total.custo_saldo, dura_dias: c.total.dura_dias, acaba_em: c.total.acaba_em, prateleira_dias: c.total.prateleira_dias,
      parcelas: c.parcelas.length, parcelas_cobertas: c.parcelas.filter(p => p.coberta).length, proxima_parcela: prox,
    }
  }))
  notas.sort((a, b) => b.entrada.localeCompare(a.entrada))
  return { empresas, empresa: escolhida, notas }
}

/** Nota como foi cadastrada (para editar na tela). */
export async function lerNota(db: Supabase, chave: string) {
  const n = (await lerNotas(db)).find(x => x.chave === chave)
  if (!n) throw new DashError('Nota não encontrada no controle.')
  return n
}

const ISO = /^\d{4}-\d{2}-\d{2}$/
const texto = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const numero = (v: unknown) => { const x = typeof v === 'number' ? v : Number(String(v ?? '').replace(/\./g, '').replace(',', '.')); return Number.isFinite(x) ? x : NaN }

/** Cria ou altera uma nota do controle (cadastro pela tela). */
export async function salvarNota(db: Supabase, b: Record<string, unknown>, quem: string | null) {
  const empresa = texto(b.empresa, 60), fornecedor = texto(b.fornecedor, 120), num = texto(b.numero, 60), entrada = String(b.entrada ?? '')
  if (empresa.length < 2) throw new DashError('Informe a empresa.')
  if (fornecedor.length < 2) throw new DashError('Informe o fornecedor da nota.')
  if (!ISO.test(entrada)) throw new DashError('Data de entrada inválida.')
  const itensIn = Array.isArray(b.itens) ? b.itens as Record<string, unknown>[] : []
  if (!itensIn.length || itensIn.length > 300) throw new DashError('A nota precisa ter de 1 a 300 produtos.')
  const itens: ItemNota[] = itensIn.map((i, k) => {
    const id = i.id === null || i.id === undefined || i.id === '' ? null : Number(i.id)
    if (id !== null && !(Number.isSafeInteger(id) && id > 0)) throw new DashError(`Produto ${k + 1}: código inválido.`)
    const qtd = numero(i.qtd), custo = numero(i.custo), descricao = texto(i.descricao, 120)
    if (!descricao) throw new DashError(`Produto ${k + 1}: falta a descrição.`)
    if (!(qtd > 0)) throw new DashError(`${descricao}: quantidade inválida.`)
    if (!(custo >= 0)) throw new DashError(`${descricao}: custo inválido.`)
    const it: ItemNota = { id, descricao, qtd: Math.round(qtd * 1000) / 1000, custo: Math.round(custo * 10000) / 10000 }
    const cf = texto(i.codigo_fornecedor, 30), ean = texto(i.ean, 20)
    if (cf) it.codigo_fornecedor = cf
    if (ean) it.ean = ean
    return it
  })
  const parcelasIn = Array.isArray(b.parcelas) ? b.parcelas as Record<string, unknown>[] : []
  if (parcelasIn.length > 60) throw new DashError('No máximo 60 parcelas.')
  const parcelas = parcelasIn.map((p, k) => {
    const venc = String(p.vencimento ?? ''), valor = numero(p.valor)
    if (!ISO.test(venc)) throw new DashError(`Parcela ${k + 1}: vencimento inválido.`)
    if (!(valor > 0)) throw new DashError(`Parcela ${k + 1}: valor inválido.`)
    return { vencimento: venc, valor: r2(valor) }
  }).sort((a, c) => a.vencimento.localeCompare(c.vencimento))
  const total = r2(itens.reduce((a, i) => a + i.qtd * i.custo, 0))
  const valorNota = b.valor_nota === null || b.valor_nota === undefined || b.valor_nota === '' ? total : r2(numero(b.valor_nota))
  if (!(valorNota >= 0)) throw new DashError('Valor da nota inválido.')
  const destinatario = texto(b.destinatario, 120), observacao = texto(b.observacao, 400)
  const dados: Omit<Nota, 'chave'> & { cadastrado_por?: string } = {
    empresa, titulo: `${empresa} · ${fornecedor.split(/\s+/).slice(0, 2).join(' ')}`, fornecedor, entrada, valor_nota: valorNota, itens,
    ...(num ? { numero: num } : {}), ...(destinatario ? { destinatario } : {}), ...(observacao ? { observacao } : {}), ...(parcelas.length ? { parcelas } : {}),
    ...(quem ? { cadastrado_por: quem } : {}),
  }
  const existente = texto(b.chave, 120)
  const slug = (x: string) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)
  const chave = existente || [slug(empresa), slug(fornecedor.split(/\s+/)[0] ?? ''), slug(num) || entrada, Date.now().toString(36).slice(-4)].filter(Boolean).join('-')
  if (existente) {
    const r = await db.update('controle_nota', `chave=eq.${encodeURIComponent(existente)}`, { entrada, dados, alterado_em: new Date().toISOString() })
    if (!r.length) throw new DashError('Nota não encontrada para alterar.')
  } else await db.insert('controle_nota', { chave, entrada, dados })
  return { ok: true, chave, empresa }
}

export async function excluirNota(db: Supabase, chave: string) {
  const c = texto(chave, 120)
  if (!c) throw new DashError('Nota inválida.')
  await db.deleteWhere('controle_nota', `chave=eq.${encodeURIComponent(c)}`)
  return { ok: true }
}
