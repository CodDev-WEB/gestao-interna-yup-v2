// Números de cada setor comercial para o mapa 3D da loja: venda, lucro e margem no período, estoque a custo,
// estoque parado (90+ dias sem venda), produtos em falta (vendem e estão sem estoque), quanto o estoque dura e
// validade (lotes vencidos ou vencendo em até 30 dias, a custo). Só a loja (empresa 1).

import type { Supabase } from './supabase/client'

const SEM = 'Sem categoria'
const c = (v: unknown) => Math.round(Number(v ?? 0) * 100)

export async function mapaLoja(db: Supabase, de: string, ate: string, diasPeriodo: number) {
  const [rel, setores, prods, lotes] = await Promise.all([
    db.rpc<{ linhas: { setor_comercial: string | null; liquido: number; lucro: number; custo: number; qtd: number }[] }>('relatorio', { p: { fonte: 'vendas', de, ate, grupos: ['setor_comercial'], metricas: ['liquido', 'lucro', 'custo', 'qtd'] } }),
    db.selectAll<{ idmercadoriavariacao: number; setor: string }>('cad_setor_comercial', 'select=idmercadoriavariacao,setor&order=idmercadoriavariacao.asc'),
    db.selectAll<{ idmercadoriavariacao: number; estoque_atual: number | null; valor_estoque: number | null; dias_sem_venda: number | null; venda_media_diaria: number | null }>('vw_produto_desempenho', 'select=idmercadoriavariacao,estoque_atual,valor_estoque,dias_sem_venda,venda_media_diaria&order=idmercadoriavariacao.asc'),
    db.selectAll<{ idmercadoriavariacao: number; valor_em_risco: number | null; dias_para_vencer: number }>('vw_lote_disponivel', 'faixa=neq.normal&dias_para_vencer=lte.30&select=idmercadoriavariacao,valor_em_risco,dias_para_vencer,idlocalestoque,lote,dtvalidade,dtentrada&order=idlocalestoque.asc,idmercadoriavariacao.asc,lote.asc,dtvalidade.asc,dtentrada.asc').catch(() => []),
  ])
  const sDe = new Map(setores.map(s => [Number(s.idmercadoriavariacao), s.setor]))
  type S = { receita: number; lucro: number; custo: number; qtd: number; estoque: number; itens_estoque: number; parado: number; itens_parados: number; em_falta: number; validade: number; vencido: number; lotes_validade: number }
  const por = new Map<string, S>()
  const de_ = (k: string) => { let s = por.get(k); if (!s) { s = { receita: 0, lucro: 0, custo: 0, qtd: 0, estoque: 0, itens_estoque: 0, parado: 0, itens_parados: 0, em_falta: 0, validade: 0, vencido: 0, lotes_validade: 0 }; por.set(k, s) } return s }
  for (const l of rel.linhas ?? []) { const s = de_(!l.setor_comercial || l.setor_comercial === 'Sem setor' ? SEM : l.setor_comercial); s.receita += c(l.liquido); s.lucro += c(l.lucro); s.custo += c(l.custo); s.qtd += Number(l.qtd ?? 0) }
  for (const p of prods) {
    const s = de_(sDe.get(Number(p.idmercadoriavariacao)) ?? SEM), est = Number(p.estoque_atual ?? 0), val = Math.max(0, c(p.valor_estoque))
    if (est > 0) { s.estoque += val; s.itens_estoque++; if ((p.dias_sem_venda ?? 0) >= 90) { s.parado += val; s.itens_parados++ } }
    else if (Number(p.venda_media_diaria ?? 0) > 0 && (p.dias_sem_venda ?? 999) <= 30) s.em_falta++
  }
  for (const l of lotes) { const s = de_(sDe.get(Number(l.idmercadoriavariacao)) ?? SEM); const v = c(l.valor_em_risco); s.lotes_validade++; if (l.dias_para_vencer < 0) s.vencido += v; else s.validade += v }
  const setoresOut = [...por.entries()].map(([setor, s]) => ({
    setor, receita: s.receita / 100, lucro: s.lucro / 100, margem_pct: s.receita ? Math.round(s.lucro * 10000 / s.receita) / 100 : null, unidades: s.qtd,
    estoque: s.estoque / 100, itens_estoque: s.itens_estoque, parado: s.parado / 100, itens_parados: s.itens_parados, parado_pct: s.estoque ? Math.round(s.parado * 10000 / s.estoque) / 100 : null,
    em_falta: s.em_falta, validade: s.validade / 100, vencido: s.vencido / 100, lotes_validade: s.lotes_validade,
    cobertura_dias: s.custo > 0 ? Math.round(s.estoque / (s.custo / diasPeriodo)) : null,
  })).sort((a, b) => b.receita - a.receita)
  return { de, ate, dias: diasPeriodo, setores: setoresOut }
}
