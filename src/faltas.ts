// Vendas perdidas (produto em falta), registradas pelas atendentes no app /faltas.
// Acesso próprio, separado do login do sistema: a atendente digita o código da loja (PIN, definido pelo admin no
// sistema) e escolhe o nome dela; o Worker devolve um token assinado que fica no aparelho (o app lembra o nome).
// O token só serve para estas rotas: buscar produto, registrar, ver e apagar os lançamentos do dia.

import { SupabaseError, type Supabase } from './supabase/client'
import type { Env } from './types'

export class FaltaErro extends Error { constructor(msg: string, public status = 400) { super(msg) } }
const FALTA_TABELA = 'O registro de vendas perdidas ainda não foi instalado no banco (migração 20261206000000_vendas_perdidas.sql).'
const inst = <T>(p: Promise<T>) => p.catch(e => { if (e instanceof SupabaseError && /falta_|cfg_faltas|PGRST20[25]|42P01/.test(e.message)) throw new FaltaErro(FALTA_TABELA, 503); throw e })
const enc = new TextEncoder()
const b64url = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b instanceof Uint8Array ? b : new Uint8Array(b)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const deB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))

async function chave(env: Env) {
  const base = await crypto.subtle.digest('SHA-256', enc.encode(`yup-faltas-v1|${env.SUPABASE_SERVICE_ROLE_KEY ?? ''}`))
  return crypto.subtle.importKey('raw', base, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}
export type Sessao = { v: number; n: string; d: string; exp: number }
async function assinar(env: Env, s: Sessao) {
  const corpo = b64url(enc.encode(JSON.stringify(s)))
  return `${corpo}.${b64url(await crypto.subtle.sign('HMAC', await chave(env), enc.encode(corpo)))}`
}
export async function sessaoDoToken(env: Env, token: string | null): Promise<Sessao> {
  const [corpo, ass] = (token ?? '').split('.')
  if (!corpo || !ass) throw new FaltaErro('Entre com o código da loja.', 401)
  const ok = await crypto.subtle.verify('HMAC', await chave(env), deB64url(ass), enc.encode(corpo)).catch(() => false)
  if (!ok) throw new FaltaErro('Acesso inválido. Entre de novo com o código da loja.', 401)
  const s = JSON.parse(new TextDecoder().decode(deB64url(corpo))) as Sessao
  if (!s.exp || s.exp < Date.now() / 1000) throw new FaltaErro('Acesso expirado. Entre de novo com o código da loja.', 401)
  return s
}
const hashPin = async (pin: string) => b64url(await crypto.subtle.digest('SHA-256', enc.encode(`yup-faltas-pin|${pin}`)))
const iguais = (a: string, b: string) => { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0 }

async function conferirPin(db: Supabase, pin: unknown) {
  const p = String(pin ?? '').trim()
  const [cfg] = await inst(db.select<{ pin_hash: string | null }>('cfg_faltas', 'id=eq.1&select=pin_hash'))
  if (!cfg?.pin_hash) throw new FaltaErro('O código da loja ainda não foi definido. Peça ao administrador (Vendas → Vendas perdidas).', 403)
  if (!/^\d{4,8}$/.test(p) || !iguais(await hashPin(p), cfg.pin_hash)) { await new Promise(r => setTimeout(r, 700)); throw new FaltaErro('Código da loja incorreto.', 403) }
}

// Cadastros que são logins do sistema, não atendentes (larissa, mauro, taylane e yanne, em minúsculas no ERP).
// A LARISSA LUCENA (vendedora) continua na lista.
const FORA_DA_LISTA = new Set([3744, 3745, 3746, 3747])

// Gerência: entrada fixa no topo da lista (não é um cadastro do ERP; código 0 nos registros).
const GERENCIA = { id: 0, nome: 'GERÊNCIA' }

/** Atendentes ativas (funcionários da loja no ERP), com a Gerência no topo. */
async function atendentes(db: Supabase) {
  const f = await db.selectAll<{ _idpessoa: number; flaginativo: string | null }>('erp_pessoa_funcionario', '_idempresa=eq.1&sync_deleted_at=is.null&select=_idpessoa,flaginativo&order=_idpessoa.asc')
  const ids = f.filter(x => x.flaginativo !== 'T' && !FORA_DA_LISTA.has(Number(x._idpessoa))).map(x => Number(x._idpessoa))
  if (!ids.length) return [GERENCIA]
  const p = await db.selectAll<{ _idpessoa: number; nome: string | null; sobrenome: string | null }>('erp_pessoa', `_idpessoa=in.(${ids.join(',')})&select=_idpessoa,nome,sobrenome&order=_idpessoa.asc`)
  const lista = p.map(x => ({ id: Number(x._idpessoa), nome: [x.nome, x.sobrenome].filter(Boolean).join(' ').trim().toLocaleUpperCase('pt-BR') })).filter(x => x.nome && !/GERENCIA|ADMIN|CAIXA/i.test(x.nome)).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))
  return [GERENCIA, ...lista]
}

const precoDe = async (db: Supabase, ids: number[]) => {
  const m = new Map<number, number>()
  if (!ids.length) return m
  for (const r of await db.selectAll<{ _idmercadoriavariacao: number; _idtabela: number; valpreco: number | null; flaginativo: string | null }>('erp_mercadoria_tabela_preco', `_idempresa=eq.1&_idmercadoriavariacao=in.(${ids.join(',')})&sync_deleted_at=is.null&select=_idmercadoriavariacao,_idtabela,valpreco,flaginativo&order=_idtabela.asc`))
    if (!m.has(Number(r._idmercadoriavariacao)) && r.flaginativo !== 'T' && Number(r.valpreco) > 0) m.set(Number(r._idmercadoriavariacao), Number(r.valpreco))
  return m
}
// Registro do aparelho: 5 anos, renovado sozinho a cada uso (a atendente só entra uma vez).
const VALIDADE = 5 * 365 * 86400
const hojeBelem = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10)
const txt = (v: unknown, n = 200) => String(v ?? '').trim().toLocaleUpperCase('pt-BR').slice(0, n)

export async function rotaFaltas(env: Env, db: Supabase, metodo: string, rota: string, url: URL, b: Record<string, unknown>, token: string | null) {
  if (metodo === 'POST' && rota === 'acesso') { await conferirPin(db, b.pin); return { ok: true, atendentes: await atendentes(db) } }
  if (metodo === 'POST' && rota === 'entrar') {
    await conferirPin(db, b.pin)
    const id = Number(b.vendedora_id), lista = await atendentes(db), a = lista.find(x => x.id === id)
    if (!a) throw new FaltaErro('Escolha o seu nome na lista.')
    const d = txt(b.dispositivo, 60) || crypto.randomUUID()
    return { ok: true, token: await assinar(env, { v: a.id, n: a.nome, d, exp: Math.floor(Date.now() / 1000) + VALIDADE }), nome: a.nome }
  }
  const s = await sessaoDoToken(env, token)
  if (metodo === 'GET' && rota === 'eu') return { nome: s.n, vendedora_id: s.v }
  if (metodo === 'GET' && rota === 'produtos') {
    const q = txt(url.searchParams.get('busca'), 60).normalize('NFC').replace(/[^\p{L}\p{N} .,/-]/gu, '').trim()
    if (q.length < 2) return { rows: [] }
    const filtro = /^\d{1,14}$/.test(q) ? `or=(idmercadoriavariacao.eq.${q.length <= 9 ? q : -1},codigobarras.eq.${q})`
      : `and=(${q.split(/\s+/).filter(Boolean).slice(0, 5).map(w => `descricao.ilike.${encodeURIComponent(`*${w.replace(/[(),.]/g, '')}*`)}`).join(',')})`
    const rows = await db.select<{ idmercadoriavariacao: number; descricao: string | null; codigobarras: string | null; estoque_atual: number | null }>('vw_produto_desempenho', `${filtro}&select=idmercadoriavariacao,descricao,codigobarras,estoque_atual&order=qtd_90d.desc.nullslast&limit=12`)
    const p = await precoDe(db, rows.map(r => Number(r.idmercadoriavariacao)))
    return { rows: rows.map(r => ({ ...r, preco: p.get(Number(r.idmercadoriavariacao)) ?? null })) }
  }
  if (metodo === 'POST' && rota === 'registrar') {
    const qtd = Number(b.qtd), id = b.idmercadoriavariacao === null || b.idmercadoriavariacao === undefined || b.idmercadoriavariacao === '' ? null : Number(b.idmercadoriavariacao)
    const descricao = txt(b.descricao, 160)
    if (!descricao) throw new FaltaErro('Escolha o produto ou escreva o nome dele.')
    if (!(qtd > 0 && qtd <= 10000)) throw new FaltaErro('Informe a quantidade que o cliente queria.')
    if (id !== null && !Number.isSafeInteger(id)) throw new FaltaErro('Produto inválido.')
    const conv = !!b.convertido, cid = conv && b.conv_idmercadoriavariacao ? Number(b.conv_idmercadoriavariacao) : null, cq = conv ? Number(b.conv_qtd || 1) : null
    if (conv && (!cid || !Number.isSafeInteger(cid))) throw new FaltaErro('Escolha o produto que o cliente levou no lugar.')
    if (conv && !(Number(cq) > 0 && Number(cq) <= 10000)) throw new FaltaErro('Informe a quantidade do produto que o cliente levou.')
    const clienteNome = txt(b.cliente_nome, 80) || null
    let zap = String(b.cliente_whatsapp ?? '').replace(/\D/g, '')
    if (zap.length >= 12 && zap.startsWith('55')) zap = zap.slice(2)
    if (zap && !/^[1-9]\d9?\d{8}$/.test(zap)) throw new FaltaErro('WhatsApp inválido: digite o DDD e o número (ex.: 91 98888-7777).')
    const p = await precoDe(db, [id, cid].filter((x): x is number => x !== null))
    const obs = txt(b.observacao, 300) || null
    const linha = {
      vendedora_id: s.v, vendedora_nome: s.n, idmercadoriavariacao: id, descricao, qtd, preco_unitario: id ? p.get(id) ?? null : null,
      convertido: conv, conv_idmercadoriavariacao: cid, conv_descricao: conv ? txt(b.conv_descricao, 160) || null : null, conv_qtd: cq, conv_preco_unitario: cid ? p.get(cid) ?? null : null,
      observacao: obs, dispositivo: s.d,
    }
    try { await db.insertMinimal('falta_registro', { ...linha, cliente_nome: clienteNome, cliente_whatsapp: zap || null }) }
    catch (e) {
      // Colunas do contato ainda não criadas no banco: guarda o contato na observação para não perder o registro.
      if (!(e instanceof SupabaseError && /cliente_(nome|whatsapp)|PGRST204/.test(e.message))) throw e
      const contato = [clienteNome, zap && `WHATSAPP ${zap}`].filter(Boolean).join(' · ')
      await inst(db.insertMinimal('falta_registro', { ...linha, observacao: [obs, contato && `CLIENTE: ${contato}`].filter(Boolean).join(' · ').slice(0, 400) || null }))
    }
    return { ok: true }
  }
  if (metodo === 'GET' && rota === 'hoje') {
    const ini = new Date(`${hojeBelem()}T03:00:00Z`).toISOString()
    const rows = await inst(db.select<Record<string, unknown>>('falta_registro', `criado_em=gte.${encodeURIComponent(ini)}&apagado_em=is.null&select=id,criado_em,vendedora_id,vendedora_nome,idmercadoriavariacao,descricao,qtd,convertido,conv_idmercadoriavariacao,conv_descricao,conv_qtd&order=criado_em.desc&limit=200`))
    // Renova o registro do aparelho quando já passou mais de 30 dias da última renovação.
    const renovado = s.exp - Date.now() / 1000 < VALIDADE - 30 * 86400 ? await assinar(env, { ...s, exp: Math.floor(Date.now() / 1000) + VALIDADE }) : null
    return { minhas: rows.filter(r => Number(r.vendedora_id) === s.v), total_loja: rows.length, token: renovado }
  }
  if (metodo === 'POST' && rota === 'apagar') {
    const id = Number(b.id); if (!Number.isSafeInteger(id)) throw new FaltaErro('Lançamento inválido.')
    const ini = new Date(`${hojeBelem()}T03:00:00Z`).toISOString()
    await inst(db.patch('falta_registro', `id=eq.${id}&vendedora_id=eq.${s.v}&criado_em=gte.${encodeURIComponent(ini)}`, { apagado_em: new Date().toISOString() }))
    return { ok: true }
  }
  throw new FaltaErro('Rota desconhecida.', 404)
}

// ---------- Sistema (admin) ----------
export async function definirPin(db: Supabase, pin: unknown, quem: string) {
  const p = String(pin ?? '').trim()
  if (!/^\d{4,8}$/.test(p)) throw new FaltaErro('O código da loja deve ter de 4 a 8 números.')
  await inst(db.upsert('cfg_faltas', [{ id: 1, pin_hash: await hashPin(p), atualizado_em: new Date().toISOString(), atualizado_por: quem }], 'id'))
  return { ok: true }
}

/** Contato do cliente: das colunas próprias ou, antes da migração, do trecho "CLIENTE: NOME · WHATSAPP 91988887777" da observação. */
function contatoDe(r: { observacao: string | null; cliente_nome?: string | null; cliente_whatsapp?: string | null }) {
  if (r.cliente_nome || r.cliente_whatsapp) return { cliente_nome: r.cliente_nome ?? null, cliente_whatsapp: r.cliente_whatsapp ?? null, observacao: r.observacao }
  const m = /(?:^| · )CLIENTE: (.*)$/.exec(r.observacao ?? '')
  if (!m) return { cliente_nome: null, cliente_whatsapp: null, observacao: r.observacao }
  const zap = /WHATSAPP (\d{10,11})/.exec(m[1])?.[1] ?? null
  const nome = m[1].split(' · ').filter(x => !x.startsWith('WHATSAPP ')).join(' ').trim() || null
  return { cliente_nome: nome, cliente_whatsapp: zap, observacao: (r.observacao ?? '').slice(0, m.index).trim() || null }
}

export async function relatorioFaltas(db: Supabase, de: string, ate: string) {
  const ini = new Date(`${de}T03:00:00Z`).toISOString(), fim = new Date(new Date(`${ate}T03:00:00Z`).getTime() + 86400_000).toISOString()
  const [rows, cfg] = await Promise.all([
    (async () => {
      type Linha = { id: number; criado_em: string; vendedora_nome: string; idmercadoriavariacao: number | null; descricao: string; qtd: number; preco_unitario: number | null; convertido: boolean; conv_idmercadoriavariacao: number | null; conv_descricao: string | null; conv_qtd: number | null; conv_preco_unitario: number | null; observacao: string | null; cliente_nome?: string | null; cliente_whatsapp?: string | null }
      const ler = (extra: string) => db.selectAll<Linha>('falta_registro', `criado_em=gte.${encodeURIComponent(ini)}&criado_em=lt.${encodeURIComponent(fim)}&apagado_em=is.null&select=id,criado_em,vendedora_nome,idmercadoriavariacao,descricao,qtd,preco_unitario,convertido,conv_idmercadoriavariacao,conv_descricao,conv_qtd,conv_preco_unitario,observacao${extra}&order=criado_em.desc,id.desc`)
      // Antes da migração do contato existir no banco, lê sem as colunas novas.
      return inst(ler(',cliente_nome,cliente_whatsapp').catch(e => { if (e instanceof SupabaseError && /cliente_(nome|whatsapp)|42703/.test(e.message)) return ler(''); throw e }))
    })(),
    inst(db.select<{ pin_hash: string | null; atualizado_em: string }>('cfg_faltas', 'id=eq.1&select=pin_hash,atualizado_em')),
  ])
  const c = (v: unknown) => Math.round(Number(v ?? 0) * 100)
  type R = typeof rows[number]
  // Uma regra só, igual em todas as visões (centavos):
  //   procurado         = quantidade × preço de venda do produto que o cliente pediu (só produtos cadastrados têm preço)
  //   saiu sem comprar  = procurado dos atendimentos sem conversão
  //   levou outro       = atendimentos com conversão: quanto procurava e quanto levou (vendido no lugar)
  //   deixou de faturar = procurado − vendido no lugar  (= saiu sem comprar + o que a conversão rendeu a menos)
  // Pedido de produto não cadastrado não tem preço: conta nos atendimentos (sem_preco), fora de sem compra/levou outro e dos valores.
  // Atendimentos = sem compra + levou outro + sem preço.
  const temPreco = (r: R) => r.preco_unitario !== null && Number(r.preco_unitario) > 0
  const procuradoC = (r: R) => temPreco(r) ? c(Number(r.qtd) * Number(r.preco_unitario)) : 0
  const vendidoC = (r: R) => r.convertido ? c(Number(r.conv_qtd ?? 0) * Number(r.conv_preco_unitario ?? 0)) : 0
  const deixouC = (r: R) => temPreco(r) ? procuradoC(r) - vendidoC(r) : 0
  type Acc = { atendimentos: number; unidades: number; procurado: number; sem_compra_n: number; sem_compra: number; levou_n: number; levou_procurado: number; levou_vendido: number; deixou: number; sem_preco_n: number; sem_preco_vendido: number; conv_n: number }
  const novo = (): Acc => ({ atendimentos: 0, unidades: 0, procurado: 0, sem_compra_n: 0, sem_compra: 0, levou_n: 0, levou_procurado: 0, levou_vendido: 0, deixou: 0, sem_preco_n: 0, sem_preco_vendido: 0, conv_n: 0 })
  const somar = (a: Acc, r: R) => {
    a.atendimentos++; a.unidades += Number(r.qtd); if (r.convertido) a.conv_n++
    if (!temPreco(r)) { a.sem_preco_n++; a.sem_preco_vendido += vendidoC(r); return }
    a.procurado += procuradoC(r); a.deixou += deixouC(r)
    if (r.convertido) { a.levou_n++; a.levou_procurado += procuradoC(r); a.levou_vendido += vendidoC(r) } else { a.sem_compra_n++; a.sem_compra += procuradoC(r) }
  }
  const pctDe = (v: number, t: number) => t ? Math.round(v * 1000 / t) / 10 : null
  const totalAcc = novo(); for (const r of rows) somar(totalAcc, r)
  const fechar = (a: Acc) => ({
    atendimentos: a.atendimentos, unidades: a.unidades, procurado: a.procurado / 100,
    sem_compra: { atendimentos: a.sem_compra_n, valor: a.sem_compra / 100 },
    levou_outro: { atendimentos: a.levou_n, procurado: a.levou_procurado / 100, vendido: a.levou_vendido / 100, diferenca: (a.levou_vendido - a.levou_procurado) / 100 },
    deixou_de_faturar: a.deixou / 100, pct_do_total: pctDe(a.deixou, totalAcc.deixou), pct_do_procurado: pctDe(a.deixou, a.procurado),
    conversao_pct: pctDe(a.conv_n, a.atendimentos), convertidos: a.conv_n, sem_preco: { atendimentos: a.sem_preco_n, vendido: a.sem_preco_vendido / 100 },
  })

  const ids = [...new Set(rows.map(r => r.idmercadoriavariacao).filter((x): x is number => !!x))]
  const est = new Map<number, number>(), setorDe = new Map<number, string>()
  for (let i = 0; i < ids.length; i += 300) {
    const bloco = ids.slice(i, i + 300).join(',')
    for (const e of await db.selectAll<{ idmercadoriavariacao: number; estoque_atual: number | null }>('vw_produto_desempenho', `idmercadoriavariacao=in.(${bloco})&select=idmercadoriavariacao,estoque_atual&order=idmercadoriavariacao.asc`)) est.set(Number(e.idmercadoriavariacao), Number(e.estoque_atual ?? 0))
    for (const x of await db.selectAll<{ idmercadoriavariacao: number; setor: string }>('cad_setor_comercial', `idmercadoriavariacao=in.(${bloco})&select=idmercadoriavariacao,setor&order=idmercadoriavariacao.asc`).catch(() => [])) setorDe.set(Number(x.idmercadoriavariacao), x.setor)
  }
  const catDe = (r: R) => !r.idmercadoriavariacao ? 'Produto não cadastrado' : setorDe.get(Number(r.idmercadoriavariacao)) ?? 'Sem setor'
  const chaveProd = (r: R) => r.idmercadoriavariacao ? `i${r.idmercadoriavariacao}` : `t${r.descricao.toUpperCase()}`

  const prod = new Map<string, { acc: Acc; id: number | null; descricao: string; preco_unitario: number | null; ultima: string; atendentes: Set<string>; observacoes: string[] }>()
  const vend = new Map<string, Acc>(), cat = new Map<string, { acc: Acc; produtos: Set<string> }>()
  for (const r of rows) {
    const k = chaveProd(r)
    const p = prod.get(k) ?? { acc: novo(), id: r.idmercadoriavariacao, descricao: r.descricao, preco_unitario: r.preco_unitario === null ? null : Number(r.preco_unitario), ultima: r.criado_em, atendentes: new Set<string>(), observacoes: [] }
    somar(p.acc, r); p.atendentes.add(r.vendedora_nome); if (r.observacao && p.observacoes.length < 5 && !p.observacoes.includes(r.observacao)) p.observacoes.push(r.observacao); prod.set(k, p)
    const v = vend.get(r.vendedora_nome) ?? novo(); somar(v, r); vend.set(r.vendedora_nome, v)
    const g = cat.get(catDe(r)) ?? { acc: novo(), produtos: new Set<string>() }; somar(g.acc, r); g.produtos.add(k); cat.set(catDe(r), g)
  }
  const prodOut = (p: typeof prod extends Map<string, infer V> ? V : never) => ({ id: p.id, descricao: p.descricao, preco_unitario: p.preco_unitario, setor: p.id ? setorDe.get(p.id) ?? 'Sem setor' : 'Produto não cadastrado',
    ultima: p.ultima, atendentes: [...p.atendentes], observacoes: p.observacoes, estoque_atual: p.id ? est.get(p.id) ?? null : null, ...fechar(p.acc) })
  const porValor = (a: { deixou_de_faturar: number; atendimentos: number }, b: { deixou_de_faturar: number; atendimentos: number }) => b.deixou_de_faturar - a.deixou_de_faturar || b.atendimentos - a.atendimentos
  return {
    de, ate, pin_definido: !!cfg[0]?.pin_hash, pin_atualizado_em: cfg[0]?.atualizado_em ?? null,
    total: fechar(totalAcc),
    categorias: [...cat].map(([nome, g]) => ({ categoria: nome, produtos: g.produtos.size, ...fechar(g.acc) })).sort(porValor),
    produtos: [...prod.values()].filter(p => p.id).map(prodOut).sort(porValor),
    // Sugestões de produtos novos: pedidos de produtos que a loja não tem cadastrados (nome, marca e detalhe digitados).
    sugestoes: [...prod.values()].filter(p => !p.id).map(prodOut).sort((a, b) => b.atendimentos - a.atendimentos),
    atendentes: [...vend].map(([nome, a]) => ({ nome, ...fechar(a) })).sort((a, b) => b.atendimentos - a.atendimentos),
    registros: rows.map(r => ({ ...r, ...contatoDe(r), categoria: catDe(r),
      valor_procurado: temPreco(r) ? procuradoC(r) / 100 : null, valor_vendido: r.convertido ? vendidoC(r) / 100 : null, deixou_de_faturar: temPreco(r) ? deixouC(r) / 100 : null,
      estoque_atual: r.idmercadoriavariacao ? est.get(Number(r.idmercadoriavariacao)) ?? null : null })),
  }
}
