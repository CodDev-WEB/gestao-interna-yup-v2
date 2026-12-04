// Prateleiras da loja (mapa 3D): leitura das prateleiras de uma gôndola com os produtos, saldo na prateleira e no
// depósito; resumo por gôndola; entradas e saídas no período; e as ações (gerar prateleiras, ligar produto, repor,
// contar, retirar, renomear). As tabelas vêm da migração 20261205000000_mapa_prateleiras.sql.

import { SupabaseError, type Supabase } from './supabase/client'
import { DashError } from './dash'

const FALTA = 'As prateleiras ainda não foram instaladas no banco (migração 20261205000000_mapa_prateleiras.sql). Elas são criadas no próximo deploy, depois que o secret SUPABASE_DB_URL do GitHub for corrigido.'
const instalado = <T>(p: Promise<T>) => p.catch(e => { if (e instanceof SupabaseError && /map_|PGRST20[25]|42P01|42883/.test(e.message)) throw new DashError(FALTA); throw e })
const n = (v: unknown) => (v === null || v === undefined || v === '' ? 0 : Number(v))
const ids = (l: number[]) => [...new Set(l.filter(x => Number.isSafeInteger(x)))]

type Prat = { id: number; codigo: string; gondola: string; letra: string; lado: string; nivel: number | null; tipo: string; nome: string | null; ativo: boolean }
type PP = { prateleira_id: number; idmercadoriavariacao: number; principal: boolean; ordem: number; capacidade: number | null; saldo: number; atualizado_em: string }

/** Saldo do ERP (local 1), descrição e soma de todas as prateleiras, por produto. */
async function produtosInfo(db: Supabase, itens: number[]) {
  const info = new Map<number, { descricao: string | null; erp: number; prateleiras: number; custo: number }>()
  for (let i = 0; i < itens.length; i += 300) {
    const b = itens.slice(i, i + 300).join(',')
    const [ds, pp] = await Promise.all([
      db.selectAll<{ idmercadoriavariacao: number; descricao: string | null; estoque_atual: number | null; custo_unitario: number | null }>('vw_produto_desempenho', `idmercadoriavariacao=in.(${b})&select=idmercadoriavariacao,descricao,estoque_atual,custo_unitario&order=idmercadoriavariacao.asc`),
      db.selectAll<{ idmercadoriavariacao: number; saldo: number }>('map_produto_prateleira', `idmercadoriavariacao=in.(${b})&select=idmercadoriavariacao,saldo,prateleira_id&order=idmercadoriavariacao.asc,prateleira_id.asc`),
    ])
    for (const d of ds) info.set(Number(d.idmercadoriavariacao), { descricao: d.descricao, erp: n(d.estoque_atual), prateleiras: 0, custo: n(d.custo_unitario) })
    for (const p of pp) { const x = info.get(Number(p.idmercadoriavariacao)) ?? { descricao: null, erp: 0, prateleiras: 0, custo: 0 }; x.prateleiras += n(p.saldo); info.set(Number(p.idmercadoriavariacao), x) }
  }
  return info
}

export async function prateleirasGondola(db: Supabase, gondola: string) {
  const prats = await instalado(db.select<Prat>('map_prateleira', `gondola=eq.${encodeURIComponent(gondola)}&select=*&order=lado.asc,nivel.asc.nullslast,codigo.asc`))
  const pp = prats.length ? await db.selectAll<PP>('map_produto_prateleira', `prateleira_id=in.(${prats.map(p => p.id).join(',')})&select=*&order=prateleira_id.asc,ordem.asc`) : []
  const info = await produtosInfo(db, ids(pp.map(x => Number(x.idmercadoriavariacao))))
  return {
    gondola,
    prateleiras: prats.map(p => ({ ...p, produtos: pp.filter(x => x.prateleira_id === p.id).map(x => { const i = info.get(Number(x.idmercadoriavariacao)); return {
      idmercadoriavariacao: Number(x.idmercadoriavariacao), descricao: i?.descricao ?? null, principal: x.principal, ordem: x.ordem, capacidade: x.capacidade === null ? null : n(x.capacidade),
      saldo: n(x.saldo), deposito: i ? Math.round((i.erp - i.prateleiras) * 1000) / 1000 : null, estoque_erp: i?.erp ?? null, atualizado_em: x.atualizado_em } }) })),
  }
}

/**
 * Relatório de um móvel do mapa (para conferência e auditoria por amostra): cada produto de cada prateleira ativa,
 * com o saldo na prateleira, o depósito (estoque do ERP menos todas as prateleiras) e o estoque do ERP.
 * Móvel de letra (gôndola ou parede: H) junta os módulos H1, H2…; móvel de posição única (Q3) é a própria posição.
 */
export async function prateleirasMovel(db: Supabase, codigo: string) {
  const filtro = /^[A-Z]$/.test(codigo) ? `letra=eq.${codigo}&gondola=match.${encodeURIComponent(`^${codigo}[0-9]+$`)}` : `gondola=eq.${codigo}`
  const prats = await instalado(db.selectAll<Prat>('map_prateleira', `${filtro}&ativo=is.true&select=*&order=gondola.asc,lado.asc,nivel.asc.nullslast,codigo.asc`))
  const pp = prats.length ? await db.selectAll<PP>('map_produto_prateleira', `prateleira_id=in.(${prats.map(p => p.id).join(',')})&select=*&order=prateleira_id.asc,ordem.asc`) : []
  const itens = ids(pp.map(x => Number(x.idmercadoriavariacao)))
  const info = await produtosInfo(db, itens)
  const pDe = new Map(prats.map(p => [p.id, p]))
  const linhas = pp.map(x => {
    const p = pDe.get(x.prateleira_id)!, i = info.get(Number(x.idmercadoriavariacao))
    return { prateleira_id: p.id, prateleira: p.codigo, modulo: p.gondola, lado: p.lado, nivel: p.nivel, tipo: p.tipo, idmercadoriavariacao: Number(x.idmercadoriavariacao), descricao: i?.descricao ?? null,
      principal: x.principal, saldo: n(x.saldo), capacidade: x.capacidade === null ? null : n(x.capacidade),
      deposito: i ? Math.round((i.erp - i.prateleiras) * 1000) / 1000 : null, estoque_erp: i?.erp ?? null, custo: i?.custo ?? 0, atualizado_em: x.atualizado_em }
  })
  const soma = (f: (l: typeof linhas[number]) => number) => Math.round(linhas.reduce((a, l) => a + f(l), 0) * 1000) / 1000
  return {
    codigo, prateleiras: prats.length, modulos: [...new Set(prats.map(p => p.gondola))].sort((a, b) => a.length - b.length || a.localeCompare(b)),
    linhas,
    total: { produtos: itens.length, posicoes: linhas.length, unidades: soma(l => l.saldo), valor: soma(l => l.saldo * l.custo), zerados: linhas.filter(l => l.saldo <= 0).length, sem_produto: prats.filter(p => !pp.some(x => x.prateleira_id === p.id)).length },
  }
}

/** Por gôndola: prateleiras, produtos, unidades e valor na prateleira, produtos zerados e abaixo da metade da capacidade. */
export async function prateleirasResumo(db: Supabase) {
  const [prats, pp] = await Promise.all([
    instalado(db.selectAll<Prat>('map_prateleira', 'ativo=is.true&select=id,codigo,gondola,letra&order=id.asc')),
    instalado(db.selectAll<PP>('map_produto_prateleira', 'select=prateleira_id,idmercadoriavariacao,saldo,capacidade&order=prateleira_id.asc,idmercadoriavariacao.asc')),
  ])
  const custo = new Map<number, number>()
  const itens = ids(pp.map(x => Number(x.idmercadoriavariacao)))
  for (let i = 0; i < itens.length; i += 300) for (const d of await db.selectAll<{ idmercadoriavariacao: number; custo_unitario: number | null }>('vw_produto_desempenho', `idmercadoriavariacao=in.(${itens.slice(i, i + 300).join(',')})&select=idmercadoriavariacao,custo_unitario&order=idmercadoriavariacao.asc`)) custo.set(Number(d.idmercadoriavariacao), n(d.custo_unitario))
  const gDe = new Map(prats.map(p => [p.id, p.gondola]))
  const g = new Map<string, { gondola: string; prateleiras: number; produtos: number; unidades: number; valor: number; zerados: number; baixos: number }>()
  for (const p of prats) { const x = g.get(p.gondola) ?? { gondola: p.gondola, prateleiras: 0, produtos: 0, unidades: 0, valor: 0, zerados: 0, baixos: 0 }; x.prateleiras++; g.set(p.gondola, x) }
  for (const r of pp) {
    const x = g.get(gDe.get(r.prateleira_id) ?? ''); if (!x) continue
    x.produtos++; x.unidades += n(r.saldo); x.valor += Math.round(n(r.saldo) * (custo.get(Number(r.idmercadoriavariacao)) ?? 0) * 100)
    if (n(r.saldo) <= 0) x.zerados++; else if (r.capacidade && n(r.saldo) < n(r.capacidade) / 2) x.baixos++
  }
  return { gondolas: [...g.values()].map(x => ({ ...x, valor: x.valor / 100 })), total_prateleiras: prats.length }
}

/** Entradas e saídas das prateleiras num período: o que saiu (venda), o que foi reposto, contado e retirado. */
export async function prateleirasMovimento(db: Supabase, de: string, ate: string, gondola: string | null) {
  const ini = new Date(`${de}T03:00:00Z`).toISOString(), fim = new Date(new Date(`${ate}T03:00:00Z`).getTime() + 86400_000).toISOString()
  const prats = await instalado(db.selectAll<Prat>('map_prateleira', `select=id,codigo,gondola,letra,nome,lado,nivel${gondola ? `&gondola=eq.${encodeURIComponent(gondola)}` : ''}&order=id.asc`))
  const pDe = new Map(prats.map(p => [p.id, p]))
  const movs = prats.length ? await db.selectAll<{ datahora: string; tipo: string; prateleira_id: number | null; idmercadoriavariacao: number; qtd: number; quem: string | null }>('map_movimento',
    `datahora=gte.${encodeURIComponent(ini)}&datahora=lt.${encodeURIComponent(fim)}${gondola ? `&prateleira_id=in.(${prats.map(p => p.id).join(',')})` : ''}&select=datahora,tipo,prateleira_id,idmercadoriavariacao,qtd,quem&order=datahora.asc,id.asc`) : []
  const linhas = new Map<string, { prateleira_id: number | null; idmercadoriavariacao: number; vendido: number; sem_saldo: number; reposto: number; retirado: number; ajuste_contagem: number; reposicoes: number; ultima_reposicao: string | null; quem: Set<string> }>()
  for (const m of movs) {
    const k = `${m.prateleira_id}|${m.idmercadoriavariacao}`
    const x = linhas.get(k) ?? { prateleira_id: m.prateleira_id, idmercadoriavariacao: Number(m.idmercadoriavariacao), vendido: 0, sem_saldo: 0, reposto: 0, retirado: 0, ajuste_contagem: 0, reposicoes: 0, ultima_reposicao: null, quem: new Set<string>() }
    const q = n(m.qtd)
    if (m.tipo === 'venda') x.vendido -= q; else if (m.tipo === 'venda_sem_saldo') x.sem_saldo -= q
    else if (m.tipo === 'reposicao') { x.reposto += q; x.reposicoes++; x.ultima_reposicao = m.datahora; if (m.quem) x.quem.add(m.quem) }
    else if (m.tipo === 'retirada') x.retirado -= q; else if (m.tipo === 'contagem') x.ajuste_contagem += q
    linhas.set(k, x)
  }
  const info = await produtosInfo(db, ids([...linhas.values()].map(x => x.idmercadoriavariacao)))
  const saldos = new Map<string, number>()
  if (linhas.size) for (const r of await db.selectAll<PP>('map_produto_prateleira', `idmercadoriavariacao=in.(${ids([...linhas.values()].map(x => x.idmercadoriavariacao)).join(',')})&select=prateleira_id,idmercadoriavariacao,saldo&order=prateleira_id.asc`)) saldos.set(`${r.prateleira_id}|${r.idmercadoriavariacao}`, n(r.saldo))
  const out = [...linhas.entries()].map(([k, x]) => { const p = x.prateleira_id ? pDe.get(x.prateleira_id) : undefined; const i = info.get(x.idmercadoriavariacao); return {
    prateleira: p?.codigo ?? null, nome_prateleira: p?.nome ?? null, gondola: p?.gondola ?? null, idmercadoriavariacao: x.idmercadoriavariacao, descricao: i?.descricao ?? null,
    vendido: x.vendido, vendido_sem_saldo: x.sem_saldo, reposto: x.reposto, reposicoes: x.reposicoes, ultima_reposicao: x.ultima_reposicao, retirado: x.retirado, ajuste_contagem: x.ajuste_contagem,
    saldo_prateleira: saldos.get(k) ?? 0, deposito: i ? Math.round((i.erp - i.prateleiras) * 1000) / 1000 : null, quem: [...x.quem].join(', ') } })
    .sort((a, b) => (b.vendido + b.vendido_sem_saldo) - (a.vendido + a.vendido_sem_saldo))
  const dia = new Map<string, { dia: string; vendido: number; reposto: number }>()
  for (const m of movs) { const d = new Date(new Date(m.datahora).getTime() - 3 * 3600_000).toISOString().slice(0, 10); const x = dia.get(d) ?? { dia: d, vendido: 0, reposto: 0 }; if (m.tipo.startsWith('venda')) x.vendido -= n(m.qtd); else if (m.tipo === 'reposicao') x.reposto += n(m.qtd); dia.set(d, x) }
  const soma = (f: (l: typeof out[number]) => number) => Math.round(out.reduce((a, l) => a + f(l), 0) * 1000) / 1000
  return { de, ate, gondola, linhas: out, por_dia: [...dia.values()].sort((a, b) => a.dia.localeCompare(b.dia)),
    total: { vendido: soma(l => l.vendido), vendido_sem_saldo: soma(l => l.vendido_sem_saldo), reposto: soma(l => l.reposto), retirado: soma(l => l.retirado), ajuste_contagem: soma(l => l.ajuste_contagem), produtos: new Set(out.map(l => l.idmercadoriavariacao)).size } }
}

// ---------- Ações ----------
const LADOS = ['frente', 'costas', 'topo', 'lateral_esq', 'lateral_dir', 'unico'], TIPOS = ['nivel', 'gancheira', 'unico']
const COD = /^[A-Z][0-9]{1,2}(-[A-Z0-9]{1,4})?$/

export async function acaoPrateleira(db: Supabase, acao: string, b: Record<string, unknown>, quem: string) {
  switch (acao) {
    case 'gerar': {
      const l = Array.isArray(b.prateleiras) ? b.prateleiras as Record<string, unknown>[] : []
      if (!l.length || l.length > 3000) throw new DashError('Lista de prateleiras inválida.')
      const rows = l.map(p => {
        const codigo = String(p.codigo ?? ''), gondola = String(p.gondola ?? ''), letra = String(p.letra ?? ''), lado = String(p.lado ?? ''), tipo = String(p.tipo ?? 'nivel')
        const nivel = p.nivel === null || p.nivel === undefined ? null : Number(p.nivel)
        if (!COD.test(codigo) || !/^[A-Z][0-9]{1,2}$/.test(gondola) || !/^[A-Z]$/.test(letra) || !LADOS.includes(lado) || !TIPOS.includes(tipo) || (nivel !== null && !(nivel >= 1 && nivel <= 5))) throw new DashError(`Prateleira inválida: ${codigo}`)
        return { codigo, gondola, letra, lado, nivel, tipo }
      })
      // Só cria as que faltam: nome dado depois e prateleira desativada não voltam ao padrão.
      const existentes = new Set((await instalado(db.selectAll<{ codigo: string }>('map_prateleira', 'select=codigo&order=codigo.asc'))).map(x => x.codigo))
      const novas = rows.filter(r => !existentes.has(r.codigo))
      if (novas.length) await db.insertMinimal('map_prateleira', novas)
      return { ok: true, criadas: novas.length, ja_existiam: rows.length - novas.length }
    }
    case 'produto': {
      const prat = Number(b.prateleira_id), item = Number(b.idmercadoriavariacao)
      if (!Number.isSafeInteger(prat) || !Number.isSafeInteger(item)) throw new DashError('Informe a prateleira e o produto.')
      if (b.remover) { await instalado(db.deleteWhere('map_produto_prateleira', `prateleira_id=eq.${prat}&idmercadoriavariacao=eq.${item}`)); return { ok: true } }
      const cap = b.capacidade === null || b.capacidade === undefined || b.capacidade === '' ? null : Number(b.capacidade)
      if (cap !== null && !(cap >= 0 && cap < 1e6)) throw new DashError('Capacidade inválida.')
      if (b.principal) await instalado(db.patch('map_produto_prateleira', `idmercadoriavariacao=eq.${item}&principal=is.true&prateleira_id=neq.${prat}`, { principal: false }))
      const ja = await instalado(db.select<PP>('map_produto_prateleira', `idmercadoriavariacao=eq.${item}&select=prateleira_id,principal`))
      const principal = b.principal === undefined ? !ja.some(x => x.principal && x.prateleira_id !== prat) : !!b.principal
      const row: Record<string, unknown> = { prateleira_id: prat, idmercadoriavariacao: item, principal, ordem: Number(b.ordem ?? (principal ? 1 : 100)) || 100 }
      if (b.capacidade !== undefined) row.capacidade = cap
      await instalado(db.upsert('map_produto_prateleira', [row], 'prateleira_id,idmercadoriavariacao'))
      return { ok: true, principal }
    }
    case 'mover': {
      const tipo = String(b.tipo ?? ''), qtd = Number(b.qtd)
      if (!['reposicao', 'contagem', 'retirada'].includes(tipo)) throw new DashError('Movimento inválido.')
      if (!Number.isFinite(qtd) || qtd < 0 || qtd > 100000) throw new DashError('Quantidade inválida.')
      try { return await instalado(db.rpc('map_mover', { p: { prateleira_id: Number(b.prateleira_id), idmercadoriavariacao: Number(b.idmercadoriavariacao), tipo, qtd, quem, observacao: String(b.observacao ?? '').slice(0, 300) } })) }
      catch (e) { if (e instanceof SupabaseError && /não está nesta prateleira|inválid/.test(e.message)) throw new DashError(e.message.replace(/^Supabase \d+: /, '')); throw e }
    }
    case 'renomear': {
      const id = Number(b.id)
      if (!Number.isSafeInteger(id)) throw new DashError('Prateleira inválida.')
      const mud: Record<string, unknown> = {}
      if (b.nome !== undefined) mud.nome = String(b.nome ?? '').trim().slice(0, 80) || null
      if (b.ativo !== undefined) mud.ativo = !!b.ativo
      // Frente e costas têm 4 níveis tanto na prateleira comum quanto na gancheira (pendurar): o tipo é da posição.
      if (b.tipo !== undefined) { if (!['nivel', 'gancheira'].includes(String(b.tipo))) throw new DashError('Tipo inválido.'); mud.tipo = String(b.tipo) }
      if (!Object.keys(mud).length) throw new DashError('Nada para alterar.')
      await instalado(db.patch('map_prateleira', `id=eq.${id}`, mud))
      return { ok: true }
    }
    default: throw new DashError('Ação desconhecida.')
  }
}
