// Controle de saída por nota de entrada (Fornecedores → Controle por nota).
// Para notas acompanhadas à parte (parcerias, giro de capital, aumento de crédito com o fornecedor):
//  - Entrada: o que veio na nota (quantidade e custo unitário já com desconto).
//  - Saída: vendas da loja (empresa 1) desde a data da entrada, em ordem (PEPS): cada venda abate a nota mais antiga
//    do mesmo produto que ainda tem saldo. O estoque que já existia antes da nota não entra na conta.
//  - Custo total = saída × custo da nota; venda total = valor líquido das vendas abatidas; lucro = venda − custo.
//  - Parcelas (quando a nota tem): vendas acumuladas comparadas com o que vence, e previsão no ritmo atual.
// As notas ficam na tabela controle_nota (uma linha por nota, com itens e parcelas em JSON).

import { SupabaseError, type Supabase } from './supabase/client'
import { DashError } from './dash'

type ItemNota = { id: number | null; codigo_fornecedor?: string; descricao: string; ean?: string; qtd: number; custo: number }
export type Nota = {
  chave: string; titulo: string; fornecedor: string; destinatario?: string; numero?: string; entrada: string
  valor_nota?: number; observacao?: string; parcelas?: { vencimento: string; valor: number }[]; itens: ItemNota[]
}

// As notas ficam na tabela controle_nota do Supabase (privada), não no código: o repositório é público.
async function lerNotas(db: Supabase): Promise<Nota[]> {
  try {
    const rows = await db.select<{ chave: string; dados: Omit<Nota, 'chave'> }>('controle_nota', 'select=chave,dados&order=entrada.desc')
    return rows.map(r => ({ ...r.dados, chave: r.chave }))
  } catch (e) {
    if (e instanceof SupabaseError && /PGRST205|42P01|Could not find|does not exist/.test(e.message)) throw new DashError('O controle por nota ainda não foi instalado no banco: falta criar a tabela controle_nota (migração 20261211000000_controle_nota.sql).')
    throw e
  }
}

const r2 = (v: number) => Math.round(v * 100) / 100
const dias = (a: string, b: string) => Math.round((new Date(`${b}T12:00:00Z`).getTime() - new Date(`${a}T12:00:00Z`).getTime()) / 86400_000)
const soma = (d: string, n: number) => new Date(new Date(`${d}T12:00:00Z`).getTime() + n * 86400_000).toISOString().slice(0, 10)

function listaNotas(NOTAS: Nota[]) {
  return NOTAS.map(n => ({ chave: n.chave, titulo: n.titulo, fornecedor: n.fornecedor, numero: n.numero ?? null, entrada: n.entrada, itens: n.itens.length }))
}

export async function controleNota(db: Supabase, chave: string, hoje: string) {
  const NOTAS = await lerNotas(db)
  if (!NOTAS.length) throw new DashError('Nenhuma nota cadastrada no controle ainda.')
  const nota = NOTAS.find(n => n.chave === chave) ?? NOTAS[0]
  const ids = [...new Set(nota.itens.map(i => i.id).filter((x): x is number => x !== null))]
  // Todas as notas cadastradas com esses produtos entram no PEPS (uma venda abate a nota mais antiga primeiro).
  const entradas = NOTAS.flatMap(n => n.itens.filter(i => i.id !== null && ids.includes(i.id)).map(i => ({ nota: n.chave, data: n.entrada, id: i.id as number, qtd: i.qtd, saida: 0, venda: 0, ultima: null as string | null })))
    .sort((a, b) => a.data.localeCompare(b.data))
  const desde = entradas.reduce((m, e) => (e.data < m ? e.data : m), nota.entrada)
  const [vendas, precos, produtos] = ids.length ? await Promise.all([
    db.selectAll<{ data: string; idmercadoriavariacao: number; qtd: number; valtotalliquido: number }>('vw_venda_item', `idempresa=eq.1&idmercadoriavariacao=in.(${ids.join(',')})&data=gte.${desde}&data=lte.${hoje}&select=data,idmercadoriavariacao,qtd,valtotalliquido&order=data.asc,iddocumento.asc,idsequencia.asc`),
    db.selectAll<{ _idmercadoriavariacao: number; valpreco: number | null; flaginativo: string | null }>('erp_mercadoria_tabela_preco', `_idempresa=eq.1&_idmercadoriavariacao=in.(${ids.join(',')})&sync_deleted_at=is.null&select=_idmercadoriavariacao,_idtabela,valpreco,flaginativo&order=_idtabela.asc`),
    db.selectAll<{ idmercadoriavariacao: number; descricao: string | null; estoque_atual: number | null }>('vw_produto_lista', `idmercadoriavariacao=in.(${ids.join(',')})&select=idmercadoriavariacao,descricao,estoque_atual`),
  ]) : [[], [], []]

  // PEPS: cada venda (positiva) vai para a entrada mais antiga do produto, já feita até a data da venda, com saldo.
  for (const v of vendas) {
    let q = Number(v.qtd); if (!(q > 0)) continue
    const unit = Number(v.valtotalliquido) / q
    for (const e of entradas) {
      if (q <= 0) break
      if (e.id !== Number(v.idmercadoriavariacao) || e.data > v.data || e.saida >= e.qtd) continue
      const t = Math.min(q, e.qtd - e.saida)
      e.saida += t; e.venda += t * unit; e.ultima = v.data; q -= t
    }
  }
  const preco = new Map<number, number>()
  for (const p of precos) if (!preco.has(Number(p._idmercadoriavariacao)) && p.flaginativo !== 'T' && Number(p.valpreco) > 0) preco.set(Number(p._idmercadoriavariacao), Number(p.valpreco))
  const prod = new Map(produtos.map(p => [Number(p.idmercadoriavariacao), p]))
  const decorridos = Math.max(1, dias(nota.entrada, hoje) + 1)

  const itens = nota.itens.map(i => {
    const e = i.id === null ? null : entradas.find(x => x.nota === nota.chave && x.id === i.id) ?? null
    const saida = e?.saida ?? 0, venda = r2(e?.venda ?? 0), custoSaida = r2(saida * i.custo), saldo = i.qtd - saida
    const vd = saida / decorridos
    return {
      id: i.id, codigo_fornecedor: i.codigo_fornecedor ?? null, descricao: i.descricao, descricao_sistema: i.id ? prod.get(i.id)?.descricao ?? null : null, ean: i.ean ?? null,
      cadastrado: i.id !== null, entrada: i.qtd, saida, saldo, custo: i.custo, custo_entrada: r2(i.qtd * i.custo), custo_saida: custoSaida,
      preco_medio: saida ? r2(venda / saida) : null, preco_tabela: i.id ? preco.get(i.id) ?? null : null,
      venda, lucro: r2(venda - custoSaida), margem: venda ? r2((venda - custoSaida) * 100 / venda) : null,
      giro_pct: r2(saida * 100 / i.qtd), venda_dia: Math.round(vd * 1000) / 1000, acaba_em_dias: saldo > 0 && vd > 0 ? Math.ceil(saldo / vd) : null,
      ultima_venda: e?.ultima ?? null, estoque_loja: i.id ? Number(prod.get(i.id)?.estoque_atual ?? 0) : null,
      recomprar: saida, recomprar_valor: custoSaida,
    }
  })

  const t = (f: (x: typeof itens[number]) => number) => r2(itens.reduce((a, x) => a + f(x), 0))
  const custoEntrada = t(x => x.custo_entrada), custoSaida = t(x => x.custo_saida), venda = t(x => x.venda)
  const vendaDia = venda / decorridos
  let acum = 0
  const parcelas = (nota.parcelas ?? []).map((p, k) => {
    acum = r2(acum + p.valor)
    const coberta = venda >= acum
    return { n: k + 1, vencimento: p.vencimento, valor: p.valor, acumulado: acum, coberta, falta: coberta ? 0 : r2(acum - venda),
      previsao: coberta ? null : vendaDia > 0 ? soma(hoje, Math.ceil((acum - venda) / vendaDia)) : null }
  })
  return {
    nota: { chave: nota.chave, titulo: nota.titulo, fornecedor: nota.fornecedor, destinatario: nota.destinatario ?? null, numero: nota.numero ?? null, entrada: nota.entrada, valor_nota: nota.valor_nota ?? custoEntrada, observacao: nota.observacao ?? null },
    hoje, dias: decorridos, notas: listaNotas(NOTAS), itens, parcelas,
    total: {
      entrada: t(x => x.entrada), saida: t(x => x.saida), saldo: t(x => x.saldo), custo_entrada: custoEntrada, custo_saida: custoSaida,
      custo_saldo: r2(custoEntrada - custoSaida), venda, lucro: r2(venda - custoSaida), margem: venda ? r2((venda - custoSaida) * 100 / venda) : null,
      giro_pct: custoEntrada ? r2(custoSaida * 100 / custoEntrada) : 0, venda_dia: r2(vendaDia), recomprar_valor: custoSaida,
      sem_cadastro: itens.filter(x => !x.cadastrado).length,
    },
  }
}
