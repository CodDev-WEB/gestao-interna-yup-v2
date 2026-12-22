// Simples Nacional: notas fiscais de saída emitidas por mês e por ano (NF-e 55 e NFC-e 65), receita bruta dos
// últimos 12 meses (RBT12) e a alíquota efetiva estimada do Anexo I (comércio, LC 123/2006 com a redação da LC 155/2016).

import { SupabaseError, type Supabase } from './supabase/client'

/** Anexo I (comércio): faixa, receita bruta em 12 meses até, alíquota nominal (%) e parcela a deduzir (R$). */
export const ANEXO_I = [
  { faixa: 1, ate: 180_000, aliquota: 4, deduzir: 0 },
  { faixa: 2, ate: 360_000, aliquota: 7.3, deduzir: 5_940 },
  { faixa: 3, ate: 720_000, aliquota: 9.5, deduzir: 13_860 },
  { faixa: 4, ate: 1_800_000, aliquota: 10.7, deduzir: 22_500 },
  { faixa: 5, ate: 3_600_000, aliquota: 14.3, deduzir: 87_300 },
  { faixa: 6, ate: 4_800_000, aliquota: 19, deduzir: 378_000 },
] as const
export const TETO = 4_800_000
export const SUBLIMITE = 3_600_000

const r2 = (n: number) => Math.round(n * 100) / 100

/** Faixa e alíquota efetiva do Anexo I para uma RBT12. Até R$ 180 mil a efetiva é a nominal (4%). */
export function aliquotaEfetiva(rbt12: number): { faixa: number | null; nominal: number | null; deduzir: number | null; efetiva: number | null } {
  if (!(rbt12 > 0)) return { faixa: 1, nominal: 4, deduzir: 0, efetiva: 4 }
  const f = ANEXO_I.find(x => rbt12 <= x.ate)
  if (!f) return { faixa: null, nominal: null, deduzir: null, efetiva: null } // acima do teto: fora do Simples
  const efetiva = f.faixa === 1 ? f.aliquota : (rbt12 * f.aliquota / 100 - f.deduzir) / rbt12 * 100
  return { faixa: f.faixa, nominal: f.aliquota, deduzir: f.deduzir, efetiva: Math.round(efetiva * 10000) / 10000 }
}

type Linha = { mes: string; modelo: string; classe: string; status: string; natureza: string; notas: number; valor: number | string }

const mesesEntre = (de: string, ate: string) => {
  const out: string[] = []; let [y, m] = de.split('-').map(Number); const [ya, ma] = ate.split('-').map(Number)
  while (y < ya || (y === ya && m <= ma)) { out.push(`${y}-${String(m).padStart(2, '0')}`); m++; if (m > 12) { m = 1; y++ } }
  return out
}
const menosMeses = (mes: string, n: number) => { let [y, m] = mes.split('-').map(Number); m -= n; while (m < 1) { m += 12; y-- } return `${y}-${String(m).padStart(2, '0')}` }

export class SimplesErro extends Error {}

/** Monta o painel do ano: cada mês com as notas emitidas, a RBT12 (12 meses anteriores) e a alíquota efetiva. */
export async function simplesNacional(db: Supabase, ano: number, hoje: string) {
  const anoAtual = Number(hoje.slice(0, 4))
  const de = `${ano - 1}-01-01`, ate = `${ano}-12-31`
  let linhas: Linha[]
  try {
    linhas = await db.rpc<Linha[]>('simples_notas', { p_de: de, p_ate: ate })
  } catch (e) {
    if (e instanceof SupabaseError && /simples_notas|PGRST202|function/i.test(e.message)) throw new SimplesErro('O cálculo do Simples ainda não foi instalado no banco. Rode no SQL Editor do Supabase o arquivo 20261229000000_simples_notas.sql.')
    throw e
  }
  const diarias = await db.selectAll<{ data: string; faturamento_liquido: number | string }>('vw_venda_diaria', `select=data,faturamento_liquido&data=gte.${de}&data=lte.${ate}&order=data.asc`).catch(() => [])
  const primeira = await db.select<{ datahora: string }>('erp_documento', 'select=datahora&tipomovimento=eq.S&modelo=in.(55,65)&sync_deleted_at=is.null&order=datahora.asc&limit=1').catch(() => [])
  const desde = primeira[0]?.datahora ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Belem' }).format(new Date(primeira[0].datahora)).slice(0, 7) : null

  const meses = mesesEntre(`${ano - 1}-01`, `${ano}-12`)
  const vazio = () => ({ nfce: 0, nfce_valor: 0, nfe: 0, nfe_valor: 0, canceladas: 0, canceladas_valor: 0, outras_situacoes: 0, outras_situacoes_valor: 0, nao_receita: 0, nao_receita_valor: 0, vendas_sistema: 0 })
  const por = new Map(meses.map(m => [m, vazio()]))
  const naoReceita = new Map<string, { natureza: string; notas: number; valor: number }>()
  for (const l of linhas) {
    const x = por.get(l.mes); if (!x) continue
    const v = Number(l.valor) || 0
    if (l.status === 'E' && l.classe === 'venda') {
      if (l.modelo === '65') { x.nfce += l.notas; x.nfce_valor += v } else { x.nfe += l.notas; x.nfe_valor += v }
    } else if (l.status === 'E') {
      x.nao_receita += l.notas; x.nao_receita_valor += v
      if (l.mes.startsWith(String(ano))) { const k = l.natureza || 'Sem natureza'; const n = naoReceita.get(k) ?? { natureza: k, notas: 0, valor: 0 }; n.notas += l.notas; n.valor += v; naoReceita.set(k, n) }
    } else if (l.status === 'C') { x.canceladas += l.notas; x.canceladas_valor += v } else { x.outras_situacoes += l.notas; x.outras_situacoes_valor += v }
  }
  for (const d of diarias) { const x = por.get(String(d.data).slice(0, 7)); if (x) x.vendas_sistema += Number(d.faturamento_liquido) || 0 }

  const total = (m: string) => { const x = por.get(m); return x ? x.nfce_valor + x.nfe_valor : 0 }
  const vendasMes = (m: string) => por.get(m)?.vendas_sistema ?? 0
  const mesHoje = hoje.slice(0, 7)
  const linhasAno = meses.filter(m => m.startsWith(String(ano))).map(m => {
    const x = por.get(m)!
    const janela = Array.from({ length: 12 }, (_, i) => menosMeses(m, i + 1))
    // A janela de 12 meses de 2 anos atrás não foi buscada: a RBT12 só usa o ano anterior e o atual, que estão no mapa.
    const rbt12 = r2(janela.reduce((s, j) => s + total(j), 0))
    const rbt12Vendas = r2(janela.reduce((s, j) => s + vendasMes(j), 0))
    const completa = !!desde && janela[11] >= desde
    const a = aliquotaEfetiva(rbt12)
    const notas = r2(x.nfce_valor + x.nfe_valor)
    return {
      mes: m, futuro: m > mesHoje, em_andamento: m === mesHoje,
      nfce: x.nfce, nfce_valor: r2(x.nfce_valor), nfe: x.nfe, nfe_valor: r2(x.nfe_valor),
      notas_qtd: x.nfce + x.nfe, notas_valor: notas,
      canceladas: x.canceladas, canceladas_valor: r2(x.canceladas_valor), outras_situacoes: x.outras_situacoes, outras_situacoes_valor: r2(x.outras_situacoes_valor),
      nao_receita: x.nao_receita, nao_receita_valor: r2(x.nao_receita_valor),
      vendas_sistema: r2(x.vendas_sistema), sem_nota: r2(x.vendas_sistema - notas), rbt12_vendas: rbt12Vendas, pct_com_nota: x.vendas_sistema > 0 ? Math.round(notas / x.vendas_sistema * 10000) / 100 : null,
      rbt12, rbt12_completa: completa, faixa: a.faixa, aliquota_efetiva: a.efetiva, das_estimado: a.efetiva === null ? null : r2(notas * a.efetiva / 100),
    }
  })
  const soma = (k: 'notas_valor' | 'nfce_valor' | 'nfe_valor' | 'vendas_sistema' | 'sem_nota' | 'canceladas_valor' | 'das_estimado') => r2(linhasAno.reduce((s, l) => s + (Number(l[k]) || 0), 0))
  const somaN = (k: 'notas_qtd' | 'nfce' | 'nfe' | 'canceladas') => linhasAno.reduce((s, l) => s + l[k], 0)
  const anoAnterior = r2(meses.filter(m => m.startsWith(String(ano - 1))).reduce((s, m) => s + total(m), 0))
  // Mês de referência: o mês atual no ano corrente, dezembro nos anos já fechados.
  const ref = ano === anoAtual ? linhasAno.find(l => l.mes === mesHoje) ?? linhasAno[linhasAno.length - 1] : linhasAno[linhasAno.length - 1]
  const anos: number[] = []
  for (let y = desde ? Number(desde.slice(0, 4)) : anoAtual; y <= anoAtual; y++) anos.push(y)
  return {
    ano, anos, hoje, dados_desde: desde,
    teto: TETO, sublimite: SUBLIMITE, anexo: ANEXO_I,
    resumo: {
      notas_valor: soma('notas_valor'), notas_qtd: somaN('notas_qtd'), nfce: somaN('nfce'), nfce_valor: soma('nfce_valor'), nfe: somaN('nfe'), nfe_valor: soma('nfe_valor'),
      canceladas: somaN('canceladas'), canceladas_valor: soma('canceladas_valor'), vendas_sistema: soma('vendas_sistema'), sem_nota: soma('sem_nota'), das_estimado: soma('das_estimado'),
      ano_anterior_notas: anoAnterior,
      referencia: ref ? { mes: ref.mes, rbt12: ref.rbt12, completa: ref.rbt12_completa, faixa: ref.faixa, aliquota_efetiva: ref.aliquota_efetiva } : null,
      // Se todas as vendas do sistema tivessem nota: RBT12, faixa e alíquota do mês de referência.
      referencia_vendas: ref ? (() => { const a = aliquotaEfetiva(ref.rbt12_vendas); return { rbt12: ref.rbt12_vendas, faixa: a.faixa, aliquota_efetiva: a.efetiva } })() : null,
    },
    meses: linhasAno,
    nao_receita: [...naoReceita.values()].map(n => ({ ...n, valor: r2(n.valor) })).sort((a, b) => b.valor - a.valor),
  }
}
