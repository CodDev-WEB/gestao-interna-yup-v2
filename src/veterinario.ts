// Portal do veterinário (/vet): a clínica do grupo consulta o que a loja tem em estoque e emite a receita só com
// produtos disponíveis. Acesso próprio, separado do login do sistema: cada veterinário entra com o código e o PIN
// que o administrador gera em Vendas → Portal do veterinário. O token assinado só serve para as rotas /api/vet/*.
// As receitas ficam salvas: o veterinário reimprime e a loja localiza pelo código no balcão.

import { SupabaseError, type Supabase } from './supabase/client'
import type { Env } from './types'

export class VetErro extends Error { constructor(msg: string, public status = 400) { super(msg) } }
const FALTA = 'O Portal do veterinário ainda não foi instalado no banco (migração 20261223000000_portal_vet.sql).'
const FALTA_MODO = 'O modo de acesso (com receita / só estoque) ainda não foi instalado no banco (migração 20261225000000_vet_modo.sql).'
const FALTA_TUTOR = 'O cadastro de tutores do portal ainda não foi instalado no banco (migração 20261224000000_vet_tutor.sql).'
const inst = <T>(p: Promise<T>) => p.catch(e => {
  if (e instanceof SupabaseError && /modo/.test(e.message)) throw new VetErro(FALTA_MODO, 503)
  if (e instanceof SupabaseError && /vet_tutor|vet_paciente|vet_consentimento|tutor_id|paciente_id|tutor_email/.test(e.message)) throw new VetErro(FALTA_TUTOR, 503)
  if (e instanceof SupabaseError && /vet_|PGRST20[25]|42P01/.test(e.message)) throw new VetErro(FALTA, 503)
  throw e
})

const enc = new TextEncoder()
const b64url = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b instanceof Uint8Array ? b : new Uint8Array(b)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const deB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
const iguais = (a: string, b: string) => { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0 }
const espera = (ms: number) => new Promise(r => setTimeout(r, ms))

async function chave(env: Env) {
  const base = await crypto.subtle.digest('SHA-256', enc.encode(`yup-vet-v1|${env.SUPABASE_SERVICE_ROLE_KEY ?? ''}`))
  return crypto.subtle.importKey('raw', base, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}
type Sessao = { m: number; sv: number; exp: number }

// PIN guardado também cifrado (AES-GCM, chave derivada do segredo do servidor) para a loja poder consultá-lo no painel.
async function chavePin(env: Env) {
  const base = await crypto.subtle.digest('SHA-256', enc.encode(`yup-vet-pin-v1|${env.SUPABASE_SERVICE_ROLE_KEY ?? ''}`))
  return crypto.subtle.importKey('raw', base, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}
async function cifrarPin(env: Env, pin: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  return `${b64url(iv)}.${b64url(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await chavePin(env), enc.encode(pin)))}`
}
async function decifrarPin(env: Env, s: string) {
  const [iv, ct] = s.split('.')
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: deB64url(iv) }, await chavePin(env), deB64url(ct)))
}
const FALTA_FICHA = 'A ficha do medicamento ainda não foi instalada no banco (migração 20261228000000_vet_ficha.sql).'
export const ESPECIES_FICHA = ['Cão', 'Gato', 'Ave', 'Roedor', 'Réptil', 'Peixe', 'Equino', 'Bovino', 'Outro']
type Ficha = { idmercadoriavariacao: number; indicacoes: string | null; especies: string[] | null; dose: string | null; avisos: string | null; atualizado_em?: string; atualizado_por?: string | null }
const semFicha = (e: unknown) => e instanceof SupabaseError && /vet_ficha|42P01|PGRST20[25]/.test(e.message)
const fichaPublica = (f: Ficha | undefined) => f ? { indicacoes: f.indicacoes, especies: f.especies ?? [], dose: f.dose, avisos: f.avisos } : null
async function fichasDe(db: Supabase, ids: number[]) {
  const m = new Map<number, Ficha>()
  if (!ids.length) return m
  try { for (const f of await db.select<Ficha>('vet_ficha', `idmercadoriavariacao=in.(${ids.join(',')})&select=*`)) m.set(Number(f.idmercadoriavariacao), f) }
  catch (e) { if (!semFicha(e)) throw e }
  return m
}
/** Produtos cuja ficha indica a espécie (null quando a tabela ainda não existe). */
async function idsDaEspecie(db: Supabase, especie: string) {
  try { return (await db.selectAll<{ idmercadoriavariacao: number }>('vet_ficha', `especies=cs.${encodeURIComponent(`{"${especie}"}`)}&select=idmercadoriavariacao&order=idmercadoriavariacao.asc`)).map(r => Number(r.idmercadoriavariacao)) }
  catch (e) { if (semFicha(e)) return null; throw e }
}
const FALTA_PIN = 'Para guardar o PIN e poder vê-lo depois, rode no Supabase a migração 20261227000000_vet_pin_cifrado.sql.'
const semColunaPin = (e: unknown) => e instanceof SupabaseError && /pin_cifrado/.test(e.message)
async function assinar(env: Env, s: Sessao) {
  const corpo = b64url(enc.encode(JSON.stringify(s)))
  return `${corpo}.${b64url(await crypto.subtle.sign('HMAC', await chave(env), enc.encode(corpo)))}`
}
async function lerToken(env: Env, token: string | null): Promise<Sessao> {
  const [corpo, ass] = (token ?? '').split('.')
  if (!corpo || !ass) throw new VetErro('Entre com o seu código e PIN.', 401)
  const ok = await crypto.subtle.verify('HMAC', await chave(env), deB64url(ass), enc.encode(corpo)).catch(() => false)
  if (!ok) throw new VetErro('Acesso inválido. Entre de novo.', 401)
  const s = JSON.parse(new TextDecoder().decode(deB64url(corpo))) as Sessao
  if (!s.exp || s.exp < Date.now() / 1000) throw new VetErro('Acesso expirado. Entre de novo.', 401)
  return s
}
async function hashPin(pin: string, salt: string) {
  const k = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits'])
  return b64url(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: deB64url(salt), iterations: 100_000 }, k, 256))
}
const aleatorio = (n: number, alfabeto: string) => { const r = crypto.getRandomValues(new Uint8Array(n)); return [...r].map(x => alfabeto[x % alfabeto.length]).join('') }
const SEM_AMBIGUOS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const novoPin = () => { const r = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000; return String(r).padStart(6, '0') }

const VALIDADE = 30 * 86400
const MAX_TENTATIVAS = 5, BLOQUEIO_MIN = 15
const txt = (v: unknown, n = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n)
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0 }

// ---------- Configuração e produtos ----------
export type VetConfig = {
  setores: string[]; mostrar_preco: boolean; mostrar_qtd: boolean; limite_ultimas: number; validade_dias: number
  clinica_nome: string | null; clinica_endereco: string | null; clinica_telefone: string | null
  loja_nome: string | null; loja_endereco: string | null; loja_telefone: string | null; atualizado_em?: string; atualizado_por?: string | null
}
async function config(db: Supabase): Promise<VetConfig> {
  const [c] = await inst(db.select<VetConfig>('vet_config', 'id=eq.1&select=*'))
  if (!c) throw new VetErro(FALTA, 503)
  return { ...c, setores: c.setores ?? [], limite_ultimas: num(c.limite_ultimas), validade_dias: num(c.validade_dias) || 30 }
}
const publica = (c: VetConfig) => ({
  setores: c.setores, mostrar_preco: c.mostrar_preco, mostrar_qtd: c.mostrar_qtd, validade_dias: c.validade_dias,
  clinica_nome: c.clinica_nome, clinica_endereco: c.clinica_endereco, clinica_telefone: c.clinica_telefone,
  loja_nome: c.loja_nome, loja_endereco: c.loja_endereco, loja_telefone: c.loja_telefone,
})
const lista = (vs: string[]) => `(${vs.map(v => `"${v.replace(/"/g, '')}"`).map(encodeURIComponent).join(',')})`

export type Disponibilidade = 'disponivel' | 'ultimas' | 'falta'
export const disponibilidadeDe = (estoque: number, limite: number): Disponibilidade => estoque <= 0 ? 'falta' : estoque <= limite ? 'ultimas' : 'disponivel'

type Prod = { idmercadoriavariacao: number; descricao: string | null; codigobarras: string | null; idgrupo: number | null; grupo: string | null; setor_comercial: string | null; estoque_atual: number | null; qtd_90d: number | null }
const COLS = 'idmercadoriavariacao,descricao,codigobarras,idgrupo,grupo,setor_comercial,estoque_atual,qtd_90d'

async function precoDe(db: Supabase, ids: number[]) {
  const m = new Map<number, number>()
  for (let i = 0; i < ids.length; i += 200) {
    const bloco = ids.slice(i, i + 200)
    for (const r of await db.selectAll<{ _idmercadoriavariacao: number; valpreco: number | null; flaginativo: string | null }>('erp_mercadoria_tabela_preco', `_idempresa=eq.1&_idmercadoriavariacao=in.(${bloco.join(',')})&sync_deleted_at=is.null&select=_idmercadoriavariacao,_idtabela,valpreco,flaginativo&order=_idtabela.asc`))
      if (!m.has(Number(r._idmercadoriavariacao)) && r.flaginativo !== 'T' && Number(r.valpreco) > 0) m.set(Number(r._idmercadoriavariacao), Number(r.valpreco))
  }
  return m
}
async function controladosDe(db: Supabase, ids: number[]) {
  const m = new Map<number, string>()
  if (!ids.length) return m
  for (const r of await inst(db.select<{ idmercadoriavariacao: number; tipo: string }>('vet_controlado', `idmercadoriavariacao=in.(${ids.join(',')})&select=idmercadoriavariacao,tipo`))) m.set(Number(r.idmercadoriavariacao), r.tipo)
  return m
}
/** Produto como o veterinário vê: sem custo, com disponibilidade; quantidade e preço só se a configuração permitir. */
async function paraVet(db: Supabase, c: VetConfig, rows: Prod[]) {
  const ids = rows.map(r => Number(r.idmercadoriavariacao))
  const [precos, ctrl, fichas] = await Promise.all([c.mostrar_preco ? precoDe(db, ids) : Promise.resolve(new Map<number, number>()), controladosDe(db, ids), fichasDe(db, ids)])
  return rows.map(r => {
    const id = Number(r.idmercadoriavariacao), est = num(r.estoque_atual)
    return {
      idmercadoriavariacao: id, descricao: r.descricao ?? '', codigobarras: r.codigobarras, grupo: r.grupo, setor: r.setor_comercial,
      disponibilidade: disponibilidadeDe(est, c.limite_ultimas), estoque: c.mostrar_qtd ? Math.max(0, est) : null,
      preco: c.mostrar_preco ? precos.get(id) ?? null : null, controlado: ctrl.get(id) ?? null, ficha: fichaPublica(fichas.get(id)),
    }
  })
}
function filtroBusca(q: string) {
  const s = q.normalize('NFC').replace(/[^\p{L}\p{N} .,/-]/gu, '').trim().slice(0, 60)
  if (!s) return ''
  if (/^\d{6,14}$/.test(s)) return `&codigobarras=eq.${s}`
  const palavras = s.split(/\s+/).map(w => w.replace(/[(),.]/g, '')).filter(Boolean).slice(0, 6)
  return palavras.length ? `&and=(${palavras.map(w => `descricao.ilike.${encodeURIComponent(`*${w}*`)}`).join(',')})` : ''
}

// ---------- Médico ----------
type Medico = { modo?: string; id: number; nome: string; crmv: string; uf: string; telefone: string | null; codigo: string; ativo: boolean; sessao_v: number; tentativas: number; bloqueado_ate: string | null; ultimo_acesso: string | null; pin_hash?: string; pin_salt?: string; pin_cifrado?: string | null }
const MED_COLS = 'id,nome,crmv,uf,telefone,codigo,ativo,sessao_v,tentativas,bloqueado_ate,ultimo_acesso'

async function entrar(env: Env, db: Supabase, b: Record<string, unknown>) {
  const codigo = txt(b.codigo, 20).toUpperCase().replace(/\s/g, ''), pin = txt(b.pin, 12)
  if (!codigo || !/^\d{6}$/.test(pin)) { await espera(700); throw new VetErro('Código ou PIN incorreto.', 403) }
  const [m] = await inst(db.select<Medico>('vet_medico', `codigo=eq.${encodeURIComponent(codigo)}&select=${MED_COLS},pin_hash,pin_salt`))
  if (!m || !m.ativo) { await espera(700); throw new VetErro('Código ou PIN incorreto.', 403) }
  if (m.bloqueado_ate && new Date(m.bloqueado_ate).getTime() > Date.now()) {
    const min = Math.ceil((new Date(m.bloqueado_ate).getTime() - Date.now()) / 60_000)
    throw new VetErro(`Acesso bloqueado por tentativas erradas. Tente de novo em ${min} min ou peça um novo PIN à loja.`, 429)
  }
  if (!iguais(await hashPin(pin, m.pin_salt!), m.pin_hash!)) {
    const t = num(m.tentativas) + 1
    await db.patch('vet_medico', `id=eq.${m.id}`, t >= MAX_TENTATIVAS ? { tentativas: 0, bloqueado_ate: new Date(Date.now() + BLOQUEIO_MIN * 60_000).toISOString() } : { tentativas: t })
    await db.insertMinimal('vet_evento', { medico_id: m.id, tipo: 'falha' }).catch(() => undefined)
    await espera(700)
    throw new VetErro(t >= MAX_TENTATIVAS ? `PIN incorreto. Acesso bloqueado por ${BLOQUEIO_MIN} min.` : 'Código ou PIN incorreto.', 403)
  }
  await db.patch('vet_medico', `id=eq.${m.id}`, { tentativas: 0, bloqueado_ate: null, ultimo_acesso: new Date().toISOString() })
  await db.insertMinimal('vet_evento', { medico_id: m.id, tipo: 'login' }).catch(() => undefined)
  return { ok: true, token: await assinar(env, { m: m.id, sv: m.sessao_v, exp: Math.floor(Date.now() / 1000) + VALIDADE }) }
}
async function medicoDaSessao(env: Env, db: Supabase, token: string | null) {
  const s = await lerToken(env, token)
  const [m] = await inst(db.select<Medico>('vet_medico', `id=eq.${Number(s.m)}&select=*`))
  if (!m || !m.ativo || Number(m.sessao_v) !== Number(s.sv)) throw new VetErro('Acesso encerrado pela loja. Entre de novo com o seu código e PIN.', 401)
  return m
}
const modoDe = (m: Medico) => (m.modo === 'estoque' ? 'estoque' : 'receita')
const medicoPublico = (m: Medico) => ({ id: m.id, nome: m.nome, crmv: m.crmv, uf: m.uf, codigo: m.codigo, modo: modoDe(m) })

// ---------- Receita ----------
type Indicacao = { dose: string; unidade: string; via: string; intervalo: string; duracao: string; complemento: string }
type ItemReceita = { idmercadoriavariacao: number; descricao: string; qtd: number; posologia: string; indicacao: Indicacao | null; dias: number | null; preco: number | null; controlado: string | null; disponibilidade: Disponibilidade }
export type Receita = {
  id: number; codigo: string; medico_id: number; tutor_nome: string; tutor_telefone: string | null; paciente_nome: string; especie: string | null; raca: string | null
  idade: string | null; peso: string | null; observacao: string | null; itens: ItemReceita[]; status: string; criado_em: string
  separada_em: string | null; separada_por: string | null; retirada_em: string | null; retirada_por: string | null
  cancelada_em: string | null; cancelada_por: string | null; motivo_cancelamento: string | null; impressoes: number
}
const ESPECIES = ['Cão', 'Gato', 'Ave', 'Roedor', 'Réptil', 'Peixe', 'Outro']

// ---------- Tutor e pacientes ----------
const emailDe = (v: unknown) => {
  const e = txt(v, 120).toLowerCase()
  if (!e) return null
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new VetErro('E-mail do tutor inválido.')
  return e
}
const chaveNome = (n: string) => n.trim().replace(/\s+/g, ' ').toLowerCase()
type Tutor = { id: number; nome: string; telefone: string; email: string | null; aceita_ofertas: boolean; consentimento_em: string | null; consentimento_origem: string | null; consentimento_por: string | null; observacao: string | null; criado_em: string; atualizado_em: string; ultima_receita_em: string | null }
type Paciente = { id: number; tutor_id: number; nome: string; chave: string; especie: string | null; raca: string | null; idade: string | null; peso: string | null }

async function mudarConsentimento(db: Supabase, t: { id: number; aceita_ofertas: boolean } | null, tutorId: number, aceita: boolean, origem: string, por: string | null) {
  if (t && t.aceita_ofertas === aceita) return {}
  const agora = new Date().toISOString()
  await inst(db.insertMinimal('vet_consentimento', { tutor_id: tutorId, aceita, origem, por, em: agora }))
  return { aceita_ofertas: aceita, consentimento_em: agora, consentimento_origem: origem, consentimento_por: por }
}

/** Cria ou atualiza o tutor (pelo telefone) e o paciente (pelo nome, dentro do tutor). */
async function registrarTutor(db: Supabase, t: { nome: string; telefone: string; email: string | null; aceita: boolean; origem: string; por: string }, p: { nome: string; especie: string | null; raca: string | null; idade: string | null; peso: string | null }) {
  const agora = new Date().toISOString()
  let [tutor] = await inst(db.select<Tutor>('vet_tutor', `telefone=eq.${t.telefone}&select=*`))
  if (tutor) {
    const cons = await mudarConsentimento(db, tutor, tutor.id, t.aceita, t.origem, t.por)
    await inst(db.patch('vet_tutor', `id=eq.${tutor.id}`, { nome: t.nome, ...(t.email ? { email: t.email } : {}), atualizado_em: agora, ultima_receita_em: agora, ...cons }))
  } else {
    try { [tutor] = await inst(db.insert<Tutor>('vet_tutor', { nome: t.nome, telefone: t.telefone, email: t.email, ultima_receita_em: agora })) }
    catch (e) { if (!(e instanceof SupabaseError && /23505|duplicate/.test(e.message))) throw e; [tutor] = await inst(db.select<Tutor>('vet_tutor', `telefone=eq.${t.telefone}&select=*`)) }
    const cons = await mudarConsentimento(db, { id: tutor.id, aceita_ofertas: false }, tutor.id, t.aceita, t.origem, t.por)
    if (Object.keys(cons).length) await inst(db.patch('vet_tutor', `id=eq.${tutor.id}`, cons))
  }
  const chave = chaveNome(p.nome)
  const [pac] = await inst(db.select<Paciente>('vet_paciente', `tutor_id=eq.${tutor.id}&chave=eq.${encodeURIComponent(chave)}&select=*`))
  const dados = Object.fromEntries(Object.entries({ especie: p.especie, raca: p.raca, idade: p.idade, peso: p.peso }).filter(([, v]) => v))
  if (pac) { await inst(db.patch('vet_paciente', `id=eq.${pac.id}`, { nome: p.nome, ...dados, atualizado_em: agora })); return { tutor_id: tutor.id, paciente_id: pac.id } }
  try {
    const [novo] = await inst(db.insert<Paciente>('vet_paciente', { tutor_id: tutor.id, nome: p.nome, chave, ...dados }))
    return { tutor_id: tutor.id, paciente_id: novo.id }
  } catch (e) {
    if (!(e instanceof SupabaseError && /23505|duplicate/.test(e.message))) throw e
    const [x] = await inst(db.select<Paciente>('vet_paciente', `tutor_id=eq.${tutor.id}&chave=eq.${encodeURIComponent(chave)}&select=id`))
    return { tutor_id: tutor.id, paciente_id: x.id }
  }
}

/** Campos da indicação de uso (guardados para relatórios e lembrete de fim de tratamento); a frase vai em posologia. */
function indicacaoDe(v: unknown): Indicacao | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>, c = (k: string, n: number) => txt(o[k], n)
  const ind = { dose: c('dose', 8), unidade: c('unidade', 20), via: c('via', 20), intervalo: c('intervalo', 12), duracao: c('duracao', 12), complemento: c('complemento', 200) }
  return ind.dose || ind.intervalo ? ind : null
}

async function emitir(db: Supabase, c: VetConfig, m: Medico, b: Record<string, unknown>) {
  const tutor = txt(b.tutor_nome, 120), paciente = txt(b.paciente_nome, 80)
  if (!tutor) throw new VetErro('Informe o nome do tutor.')
  if (!paciente) throw new VetErro('Informe o nome do paciente.')
  let tel = String(b.tutor_telefone ?? '').replace(/\D/g, '')
  if (tel.length >= 12 && tel.startsWith('55')) tel = tel.slice(2)
  if (!tel) throw new VetErro('Informe o telefone (WhatsApp) do tutor: é por ele que a loja identifica o cliente.')
  if (!/^[1-9]\d9?\d{8}$/.test(tel)) throw new VetErro('Telefone do tutor inválido: digite o DDD e o número.')
  const email = emailDe(b.tutor_email)
  const especie = txt(b.especie, 20) || null
  if (especie && !ESPECIES.includes(especie)) throw new VetErro('Espécie inválida.')
  const brutos = Array.isArray(b.itens) ? b.itens as Record<string, unknown>[] : []
  if (!brutos.length) throw new VetErro('Adicione ao menos um produto à receita.')
  if (brutos.length > 30) throw new VetErro('A receita aceita até 30 produtos.')
  const pedidos = brutos.map(i => ({ id: Number(i.idmercadoriavariacao), qtd: Number(i.qtd), posologia: txt(i.posologia, 500), indicacao: indicacaoDe(i.indicacao) }))
  for (const p of pedidos) {
    if (!Number.isSafeInteger(p.id) || p.id <= 0) throw new VetErro('Produto inválido na receita.')
    if (!(Number.isInteger(p.qtd) && p.qtd >= 1 && p.qtd <= 999)) throw new VetErro('Quantidade inválida: use um número inteiro de 1 a 999.')
    if (!p.posologia) throw new VetErro('Informe a indicação de uso de cada produto (ex.: 1 comprimido a cada 8 horas, durante 8 dias).')
  }
  const ids = [...new Set(pedidos.map(p => p.id))]
  if (ids.length !== pedidos.length) throw new VetErro('O mesmo produto está duas vezes na receita: junte as quantidades em uma linha só.')
  const prods = new Map((await db.select<Prod>('vw_produto_lista', `idmercadoriavariacao=in.(${ids.join(',')})&select=${COLS}`)).map(p => [Number(p.idmercadoriavariacao), p]))
  const vistos = new Map((await paraVet(db, c, [...prods.values()])).map(p => [p.idmercadoriavariacao, p]))
  const itens: ItemReceita[] = []
  for (const p of pedidos) {
    const pr = prods.get(p.id), v = vistos.get(p.id)
    if (!pr || !v || !c.setores.includes(pr.setor_comercial ?? '')) throw new VetErro('Um dos produtos não está no catálogo do portal. Atualize a busca.')
    const est = num(pr.estoque_atual)
    if (est <= 0) throw new VetErro(`${pr.descricao} acabou de ficar em falta. Troque por uma alternativa.`)
    if (p.qtd > est) throw new VetErro(`${pr.descricao}: a loja tem só ${est} un. agora. Reduza a quantidade ou escolha uma alternativa.`)
    itens.push({ idmercadoriavariacao: p.id, descricao: pr.descricao ?? '', qtd: p.qtd, posologia: p.posologia, indicacao: p.indicacao, dias: p.indicacao && /^\d+$/.test(p.indicacao.duracao) ? Number(p.indicacao.duracao) : null, preco: v.preco, controlado: v.controlado, disponibilidade: v.disponibilidade })
  }
  const pet = { especie, raca: txt(b.raca, 60) || null, idade: txt(b.idade, 30) || null, peso: txt(b.peso, 20) || null }
  const { tutor_id, paciente_id } = await registrarTutor(db, { nome: tutor, telefone: tel, email, aceita: b.aceita_ofertas === true, origem: 'clinica', por: `Dr(a). ${m.nome}` }, { nome: paciente, ...pet })
  const linha = {
    medico_id: m.id, tutor_nome: tutor, tutor_telefone: tel, tutor_email: email, tutor_id, paciente_id, paciente_nome: paciente, ...pet,
    observacao: txt(b.observacao, 1500) || null, itens,
  }
  for (let t = 0; t < 5; t++) {
    const codigo = `R-${aleatorio(6, SEM_AMBIGUOS)}`
    try {
      const [r] = await inst(db.insert<Receita>('vet_receita', { ...linha, codigo }))
      await db.insertMinimal('vet_evento', { medico_id: m.id, tipo: 'receita', descricao: codigo }).catch(() => undefined)
      return { ok: true, codigo: r.codigo, receita: r }
    } catch (e) { if (!(e instanceof SupabaseError && /23505|duplicate/.test(e.message))) throw e }
  }
  throw new VetErro('Não foi possível gerar o código da receita. Tente de novo.', 503)
}

const codigoReceita = (v: unknown) => { const s = txt(v, 12).toUpperCase().replace(/\s/g, ''); const c = s.startsWith('R-') ? s : `R-${s}`; return /^R-[A-Z0-9]{6}$/.test(c) ? c : null }

export async function rotaVet(env: Env, db: Supabase, metodo: string, rota: string, url: URL, b: Record<string, unknown>, token: string | null) {
  if (metodo === 'POST' && rota === 'entrar') return entrar(env, db, b)
  const m = await medicoDaSessao(env, db, token)
  const c = await config(db)
  if (metodo === 'GET' && rota === 'eu') return { medico: medicoPublico(m), config: publica(c) }
  // Acesso "apenas visualização de estoque": só o catálogo e as alternativas.
  if (modoDe(m) === 'estoque' && !['catalogo', 'alternativas'].includes(rota)) throw new VetErro('Este acesso é apenas de visualização de estoque.', 403)

  if (metodo === 'GET' && rota === 'catalogo') {
    if (!c.setores.length) return { rows: [], total: 0 }
    const q = url.searchParams
    const setor = q.get('setor') && c.setores.includes(q.get('setor')!) ? [q.get('setor')!] : c.setores
    const so = q.get('so') === 'disponivel' ? '&estoque_atual=gt.0' : '&or=(estoque_atual.gt.0,qtd_90d.gt.0)'
    const limit = Math.min(60, Math.max(1, Number(q.get('limit')) || 40)), offset = Math.max(0, Number(q.get('offset')) || 0)
    // Filtro "pode ser usado em": só os produtos cuja ficha indica a espécie.
    let porEspecie = ''
    const especie = q.get('especie')
    if (especie && ESPECIES_FICHA.includes(especie)) {
      const ids = await idsDaEspecie(db, especie)
      if (ids && !ids.length) return { rows: [], total: 0 }
      if (ids) porEspecie = `&idmercadoriavariacao=in.(${ids.slice(0, 2000).join(',')})`
    }
    const page = await db.selectPage<Prod>('vw_produto_lista', `select=${COLS}&setor_comercial=in.${lista(setor)}${so}${porEspecie}${filtroBusca(q.get('busca') ?? '')}&order=qtd_90d.desc.nullslast,descricao.asc`, limit, offset)
    return { rows: await paraVet(db, c, page.rows), total: page.total }
  }
  if (metodo === 'GET' && rota === 'alternativas') {
    const id = Number(url.searchParams.get('id'))
    if (!Number.isSafeInteger(id)) throw new VetErro('Produto inválido.')
    const [p] = await db.select<Prod>('vw_produto_lista', `idmercadoriavariacao=eq.${id}&select=${COLS}`)
    if (!p || !c.setores.includes(p.setor_comercial ?? '')) throw new VetErro('Produto fora do catálogo do portal.', 404)
    await db.insertMinimal('vet_evento', { medico_id: m.id, tipo: 'falta', idmercadoriavariacao: id, descricao: p.descricao }).catch(() => undefined)
    if (p.idgrupo === null) return { produto: (await paraVet(db, c, [p]))[0], grupo: null, rows: [] }
    const alt = await db.select<Prod>('vw_produto_lista', `select=${COLS}&idgrupo=eq.${p.idgrupo}&idmercadoriavariacao=neq.${id}&setor_comercial=in.${lista(c.setores)}&estoque_atual=gt.0&order=qtd_90d.desc.nullslast,descricao.asc&limit=8`)
    return { produto: (await paraVet(db, c, [p]))[0], grupo: p.grupo, rows: await paraVet(db, c, alt) }
  }
  if (metodo === 'POST' && rota === 'receita') return emitir(db, c, m, b)
  if (metodo === 'GET' && rota === 'painel') {
    // Início do portal: números do veterinário e as últimas receitas.
    const hoje = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10)
    const iniHoje = new Date(`${hoje}T03:00:00Z`).toISOString(), iniMes = new Date(`${hoje.slice(0, 8)}01T03:00:00Z`).toISOString()
    const [mes, abertas, ultimas] = await Promise.all([
      inst(db.selectAll<{ status: string; criado_em: string }>('vet_receita', `medico_id=eq.${m.id}&criado_em=gte.${encodeURIComponent(iniMes)}&select=status,criado_em&order=id.asc`)),
      inst(db.selectAll<{ id: number }>('vet_receita', `medico_id=eq.${m.id}&status=in.(emitida,separada)&select=id&order=id.asc`)),
      inst(db.select<Receita>('vet_receita', `medico_id=eq.${m.id}&select=*&order=criado_em.desc&limit=8`)),
    ])
    const validas = mes.filter(r => r.status !== 'cancelada')
    return {
      hoje: validas.filter(r => r.criado_em >= iniHoje).length, mes: validas.length, aguardando: abertas.length,
      retiradas_mes: validas.filter(r => r.status === 'retirada').length, ultimas,
    }
  }
  if (metodo === 'GET' && rota === 'pacientes') {
    // Pacientes da clínica (cadastrados pelas receitas), com o tutor e o histórico resumido.
    const busca = txt(url.searchParams.get('busca'), 60).replace(/[^\p{L}\p{N} -]/gu, '')
    const dig = busca.replace(/\D/g, '')
    let tutores: Tutor[]
    if (dig.length >= 4 && dig.length === busca.replace(/[\s-]/g, '').length) tutores = await inst(db.select<Tutor>('vet_tutor', `telefone=like.*${dig}*&select=id,nome,telefone&limit=200`))
    else if (busca) tutores = await inst(db.select<Tutor>('vet_tutor', `nome=ilike.${encodeURIComponent(`*${busca}*`)}&select=id,nome,telefone&limit=200`))
    else tutores = []
    const porNome = busca && !dig ? await inst(db.select<Paciente>('vet_paciente', `nome=ilike.${encodeURIComponent(`*${busca}*`)}&select=*&limit=200`)) : []
    const ids = [...new Set([...tutores.map(t => Number(t.id)), ...porNome.map(p => Number(p.tutor_id))])]
    const pacientes = busca
      ? (ids.length ? await inst(db.select<Paciente>('vet_paciente', `tutor_id=in.(${ids.join(',')})&select=*&order=atualizado_em.desc&limit=300`)) : [])
          .filter(p => !porNome.length || porNome.some(x => x.id === p.id) || tutores.some(t => Number(t.id) === Number(p.tutor_id)))
      : await inst(db.select<Paciente>('vet_paciente', 'select=*&order=atualizado_em.desc&limit=100'))
    const tids = [...new Set(pacientes.map(p => Number(p.tutor_id)))]
    const tmap = new Map((tids.length ? await inst(db.select<Tutor>('vet_tutor', `id=in.(${tids.join(',')})&select=id,nome,telefone`)) : []).map(t => [Number(t.id), t]))
    const pids = pacientes.map(p => p.id)
    const recs = pids.length ? await inst(db.selectAll<{ paciente_id: number; criado_em: string; status: string }>('vet_receita', `paciente_id=in.(${pids.join(',')})&select=paciente_id,criado_em,status&order=id.asc`)) : []
    const hist = new Map<number, { n: number; ultima: string | null }>()
    for (const r of recs) { if (r.status === 'cancelada') continue; const h = hist.get(Number(r.paciente_id)) ?? { n: 0, ultima: null }; h.n++; if (!h.ultima || r.criado_em > h.ultima) h.ultima = r.criado_em; hist.set(Number(r.paciente_id), h) }
    return {
      rows: pacientes.map(p => {
        const t = tmap.get(Number(p.tutor_id))
        return { id: p.id, nome: p.nome, especie: p.especie, raca: p.raca, idade: p.idade, peso: p.peso, tutor_nome: t?.nome ?? '', tutor_telefone: t?.telefone ?? '', receitas: hist.get(p.id)?.n ?? 0, ultima_receita: hist.get(p.id)?.ultima ?? null }
      }).sort((a, b) => (b.ultima_receita ?? '').localeCompare(a.ultima_receita ?? '')),
    }
  }
  if (metodo === 'GET' && rota === 'paciente') {
    const id = Number(url.searchParams.get('id'))
    if (!Number.isSafeInteger(id)) throw new VetErro('Paciente inválido.')
    const [p] = await inst(db.select<Paciente>('vet_paciente', `id=eq.${id}&select=*`))
    if (!p) throw new VetErro('Paciente não encontrado.', 404)
    const [[t], receitas] = await Promise.all([
      inst(db.select<Tutor>('vet_tutor', `id=eq.${p.tutor_id}&select=id,nome,telefone,email,aceita_ofertas`)),
      inst(db.selectAll<Receita>('vet_receita', `paciente_id=eq.${id}&select=*&order=criado_em.desc`)),
    ])
    const mids = [...new Set(receitas.map(r => Number(r.medico_id)))]
    const nomes = new Map((mids.length ? await db.select<Medico>('vet_medico', `id=in.(${mids.join(',')})&select=id,nome`) : []).map(x => [Number(x.id), x.nome]))
    const outros = await inst(db.select<Paciente>('vet_paciente', `tutor_id=eq.${p.tutor_id}&id=neq.${id}&select=id,nome,especie`))
    return {
      paciente: { id: p.id, nome: p.nome, especie: p.especie, raca: p.raca, idade: p.idade, peso: p.peso },
      tutor: t ? { nome: t.nome, telefone: t.telefone, email: t.email, aceita_ofertas: t.aceita_ofertas } : null,
      outros_pets: outros, receitas: receitas.map(r => ({ ...r, medico_nome: nomes.get(Number(r.medico_id)) ?? '—' })),
    }
  }
  if (metodo === 'GET' && rota === 'tutor') {
    // Preenche a receita quando o tutor já é cliente: nome, e-mail, autorização de ofertas e os pets.
    let tel = String(url.searchParams.get('telefone') ?? '').replace(/\D/g, '')
    if (tel.length >= 12 && tel.startsWith('55')) tel = tel.slice(2)
    if (!/^[1-9]\d9?\d{8}$/.test(tel)) return { tutor: null, pacientes: [] }
    const [t] = await inst(db.select<Tutor>('vet_tutor', `telefone=eq.${tel}&select=id,nome,email,aceita_ofertas`))
    if (!t) return { tutor: null, pacientes: [] }
    const ps = await inst(db.select<Paciente>('vet_paciente', `tutor_id=eq.${t.id}&select=nome,especie,raca,idade,peso&order=atualizado_em.desc`))
    return { tutor: { nome: t.nome, email: t.email, aceita_ofertas: t.aceita_ofertas }, pacientes: ps }
  }
  if (metodo === 'GET' && rota === 'receitas') {
    const busca = txt(url.searchParams.get('busca'), 60).replace(/[^\p{L}\p{N} -]/gu, '')
    const cod = codigoReceita(busca)
    const filtro = !busca ? '' : cod ? `&codigo=eq.${cod}` : `&or=(tutor_nome.ilike.${encodeURIComponent(`*${busca}*`)},paciente_nome.ilike.${encodeURIComponent(`*${busca}*`)})`
    const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0)
    const page = await inst(db.selectPage<Receita>('vet_receita', `medico_id=eq.${m.id}${filtro}&select=*&order=criado_em.desc`, 30, offset))
    return page
  }
  if (metodo === 'GET' && rota === 'receita') {
    const cod = codigoReceita(url.searchParams.get('codigo'))
    if (!cod) throw new VetErro('Código de receita inválido.')
    const [r] = await inst(db.select<Receita>('vet_receita', `codigo=eq.${cod}&medico_id=eq.${m.id}&select=*`))
    if (!r) throw new VetErro('Receita não encontrada.', 404)
    return { receita: r, medico: medicoPublico(m), config: publica(c) }
  }
  if (metodo === 'POST' && rota === 'impressao') return registrarImpressao(db, b.codigo, m.id)
  if (metodo === 'POST' && rota === 'cancelar') {
    const cod = codigoReceita(b.codigo)
    if (!cod) throw new VetErro('Código de receita inválido.')
    const motivo = txt(b.motivo, 300)
    if (!motivo) throw new VetErro('Informe o motivo do cancelamento.')
    const r = await inst(db.update<Receita>('vet_receita', `codigo=eq.${cod}&medico_id=eq.${m.id}&status=eq.emitida`, { status: 'cancelada', cancelada_em: new Date().toISOString(), cancelada_por: `Dr(a). ${m.nome}`, motivo_cancelamento: motivo }))
    if (!r.length) throw new VetErro('Só dá para cancelar receita que a loja ainda não separou.')
    return { ok: true }
  }
  throw new VetErro('Rota desconhecida.', 404)
}

async function registrarImpressao(db: Supabase, codigo: unknown, medicoId: number | null) {
  const cod = codigoReceita(codigo)
  if (!cod) throw new VetErro('Código de receita inválido.')
  const [r] = await inst(db.select<{ id: number; impressoes: number }>('vet_receita', `codigo=eq.${cod}${medicoId ? `&medico_id=eq.${medicoId}` : ''}&select=id,impressoes`))
  if (!r) throw new VetErro('Receita não encontrada.', 404)
  await db.patch('vet_receita', `id=eq.${r.id}`, { impressoes: num(r.impressoes) + 1 })
  return { ok: true }
}

// ---------- Sistema (admin) ----------
const iso = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null)
const inicioDia = (d: string) => new Date(`${d}T03:00:00Z`).toISOString()
const fimDia = (d: string) => new Date(new Date(`${d}T03:00:00Z`).getTime() + 86400_000).toISOString()

export async function vetReceitas(db: Supabase, q: URLSearchParams) {
  const de = iso(q.get('de')), ate = iso(q.get('ate'))
  const status = ['emitida', 'separada', 'retirada', 'cancelada'].includes(q.get('status') ?? '') ? q.get('status')! : null
  const medico = Number(q.get('medico')) || null
  const busca = txt(q.get('busca'), 60).replace(/[^\p{L}\p{N} -]/gu, ''), cod = codigoReceita(busca)
  const periodo = (de ? `&criado_em=gte.${encodeURIComponent(inicioDia(de))}` : '') + (ate ? `&criado_em=lt.${encodeURIComponent(fimDia(ate))}` : '')
  const filtro = periodo + (medico ? `&medico_id=eq.${medico}` : '')
    + (!busca ? '' : cod ? `&codigo=eq.${cod}` : `&or=(tutor_nome.ilike.${encodeURIComponent(`*${busca}*`)},paciente_nome.ilike.${encodeURIComponent(`*${busca}*`)})`)
  const [todas, medicos, eventos] = await Promise.all([
    inst(db.selectAll<Receita>('vet_receita', `select=*${filtro}&order=criado_em.desc,id.desc`)),
    inst(db.select<Medico>('vet_medico', `select=${MED_COLS}&order=nome.asc`)),
    inst(db.selectAll<{ medico_id: number | null; idmercadoriavariacao: number | null; descricao: string | null; em: string }>('vet_evento', `tipo=eq.falta${periodo.replace(/criado_em/g, 'em')}${medico ? `&medico_id=eq.${medico}` : ''}&select=medico_id,idmercadoriavariacao,descricao,em&order=em.desc`)),
  ])
  const nomeMed = new Map(medicos.map(x => [Number(x.id), x.nome]))
  const porStatus = { emitida: 0, separada: 0, retirada: 0, cancelada: 0 } as Record<string, number>
  for (const r of todas) porStatus[r.status] = (porStatus[r.status] ?? 0) + 1
  const validas = todas.filter(r => r.status !== 'cancelada')
  const centavos = (v: number) => Math.round(v * 100)
  const valorC = (r: Receita) => r.itens.reduce((s, i) => s + (i.preco === null ? 0 : centavos(Number(i.preco) * Number(i.qtd))), 0)
  const itens = new Map<number, { idmercadoriavariacao: number; descricao: string; receitas: number; unidades: number; valor: number }>()
  for (const r of validas) for (const i of r.itens) {
    const a = itens.get(i.idmercadoriavariacao) ?? { idmercadoriavariacao: i.idmercadoriavariacao, descricao: i.descricao, receitas: 0, unidades: 0, valor: 0 }
    a.receitas++; a.unidades += Number(i.qtd); a.valor += i.preco === null ? 0 : centavos(Number(i.preco) * Number(i.qtd)); itens.set(i.idmercadoriavariacao, a)
  }
  const faltas = new Map<string, { idmercadoriavariacao: number | null; descricao: string; vezes: number; ultima: string; medicos: Set<string> }>()
  for (const e of eventos) {
    const k = String(e.idmercadoriavariacao ?? e.descricao)
    const a = faltas.get(k) ?? { idmercadoriavariacao: e.idmercadoriavariacao, descricao: e.descricao ?? '', vezes: 0, ultima: e.em, medicos: new Set<string>() }
    a.vezes++; if (e.medico_id) a.medicos.add(nomeMed.get(Number(e.medico_id)) ?? '—'); faltas.set(k, a)
  }
  const ids = [...faltas.values()].map(f => f.idmercadoriavariacao).filter((x): x is number => !!x)
  const est = new Map<number, number>()
  for (let i = 0; i < ids.length; i += 200) for (const p of await db.select<Prod>('vw_produto_lista', `idmercadoriavariacao=in.(${ids.slice(i, i + 200).join(',')})&select=idmercadoriavariacao,estoque_atual`)) est.set(Number(p.idmercadoriavariacao), num(p.estoque_atual))
  const porMedico = new Map<number, { medico_id: number; nome: string; receitas: number; retiradas: number; valor: number }>()
  for (const r of validas) {
    const a = porMedico.get(Number(r.medico_id)) ?? { medico_id: Number(r.medico_id), nome: nomeMed.get(Number(r.medico_id)) ?? '—', receitas: 0, retiradas: 0, valor: 0 }
    a.receitas++; if (r.status === 'retirada') a.retiradas++; a.valor += valorC(r); porMedico.set(Number(r.medico_id), a)
  }
  return {
    total: todas.length, por_status: porStatus,
    valor_receitado: validas.reduce((s, r) => s + valorC(r), 0) / 100,
    valor_retirado: validas.filter(r => r.status === 'retirada').reduce((s, r) => s + valorC(r), 0) / 100,
    rows: todas.slice(0, 300).map(r => ({ ...r, medico_nome: nomeMed.get(Number(r.medico_id)) ?? '—', valor: valorC(r) / 100 })),
    top_itens: [...itens.values()].map(i => ({ ...i, valor: i.valor / 100 })).sort((a, b) => b.receitas - a.receitas || b.unidades - a.unidades).slice(0, 30),
    faltas: [...faltas.values()].map(f => ({ ...f, medicos: [...f.medicos], estoque_atual: f.idmercadoriavariacao ? est.get(f.idmercadoriavariacao) ?? null : null })).sort((a, b) => b.vezes - a.vezes).slice(0, 30),
    por_medico: [...porMedico.values()].map(x => ({ ...x, valor: x.valor / 100 })).sort((a, b) => b.receitas - a.receitas),
    medicos: medicos.map(x => ({ id: x.id, nome: x.nome })),
  }
}

export async function vetReceita(db: Supabase, q: URLSearchParams) {
  const cod = codigoReceita(q.get('codigo'))
  if (!cod) throw new VetErro('Código de receita inválido. Ex.: R-7K3M9P')
  const [r] = await inst(db.select<Receita>('vet_receita', `codigo=eq.${cod}&select=*`))
  if (!r) throw new VetErro(`Receita ${cod} não encontrada.`, 404)
  const [[m], c] = await Promise.all([db.select<Medico>('vet_medico', `id=eq.${r.medico_id}&select=${MED_COLS}`), config(db)])
  // Estoque de agora para a separação no balcão.
  const ids = r.itens.map(i => i.idmercadoriavariacao)
  const est = new Map((await db.select<Prod>('vw_produto_lista', `idmercadoriavariacao=in.(${ids.join(',')})&select=idmercadoriavariacao,estoque_atual`)).map(p => [Number(p.idmercadoriavariacao), num(p.estoque_atual)]))
  return { receita: { ...r, itens: r.itens.map(i => ({ ...i, estoque_agora: est.get(i.idmercadoriavariacao) ?? null })) }, medico: m ? medicoPublico(m) : null, config: publica(c) }
}

export async function vetMedicos(db: Supabase) {
  const [ms, rs] = await Promise.all([
    inst(db.select<Medico>('vet_medico', 'select=*&order=nome.asc')).then(r => r.map(({ pin_hash: _h, pin_salt: _s, pin_cifrado: c, ...x }) => ({ ...x, modo: modoDe(x), pin_guardado: !!c }))),
    inst(db.selectAll<{ medico_id: number; status: string; criado_em: string }>('vet_receita', 'select=medico_id,status,criado_em&order=id.asc')),
  ])
  const cont = new Map<number, { receitas: number; ultima: string | null }>()
  for (const r of rs) { const a = cont.get(Number(r.medico_id)) ?? { receitas: 0, ultima: null }; if (r.status !== 'cancelada') a.receitas++; if (!a.ultima || r.criado_em > a.ultima) a.ultima = r.criado_em; cont.set(Number(r.medico_id), a) }
  const agora = Date.now()
  return { rows: ms.map(m => ({ ...m, bloqueado: !!m.bloqueado_ate && new Date(m.bloqueado_ate).getTime() > agora, receitas: cont.get(Number(m.id))?.receitas ?? 0, ultima_receita: cont.get(Number(m.id))?.ultima ?? null })) }
}

export async function vetTutores(db: Supabase, q: URLSearchParams) {
  const busca = txt(q.get('busca'), 60).replace(/[^\p{L}\p{N} @.-]/gu, '')
  const digitos = busca.replace(/\D/g, '')
  const filtro = (q.get('ofertas') === '1' ? '&aceita_ofertas=is.true' : '')
    + (!busca ? '' : digitos.length >= 4 && digitos.length === busca.replace(/[\s().-]/g, '').length ? `&telefone=like.*${digitos}*` : `&or=(nome.ilike.${encodeURIComponent(`*${busca}*`)},email.ilike.${encodeURIComponent(`*${busca}*`)})`)
  const [tutores, pacientes, receitas, total, aceitam] = await Promise.all([
    inst(db.selectAll<Tutor>('vet_tutor', `select=*${filtro}&order=ultima_receita_em.desc.nullslast,id.desc`)),
    inst(db.selectAll<Paciente>('vet_paciente', 'select=id,tutor_id,nome,especie,raca,idade,peso&order=id.asc')),
    inst(db.selectAll<{ tutor_id: number | null; status: string; itens: { descricao: string; qtd: number; preco: number | null }[]; criado_em: string }>('vet_receita', 'tutor_id=not.is.null&select=tutor_id,status,itens,criado_em&order=id.asc')),
    inst(db.selectAll<{ id: number; aceita_ofertas: boolean }>('vet_tutor', 'select=id,aceita_ofertas&order=id.asc')),
  ]).then(([t, p, r, todos]) => [t, p, r, todos.length, todos.filter(x => x.aceita_ofertas).length] as const)
  const especie = q.get('especie')
  const pets = new Map<number, Paciente[]>()
  for (const p of pacientes) { const l = pets.get(Number(p.tutor_id)) ?? []; l.push(p); pets.set(Number(p.tutor_id), l) }
  const hist = new Map<number, { receitas: number; retiradas: number; valor: number; produtos: Map<string, number> }>()
  for (const r of receitas) {
    if (r.status === 'cancelada') continue
    const h = hist.get(Number(r.tutor_id)) ?? { receitas: 0, retiradas: 0, valor: 0, produtos: new Map<string, number>() }
    h.receitas++; if (r.status === 'retirada') h.retiradas++
    for (const i of r.itens ?? []) { h.valor += i.preco === null ? 0 : Math.round(Number(i.preco) * Number(i.qtd) * 100); h.produtos.set(i.descricao, (h.produtos.get(i.descricao) ?? 0) + Number(i.qtd)) }
    hist.set(Number(r.tutor_id), h)
  }
  const rows = tutores
    .filter(t => !especie || (pets.get(Number(t.id)) ?? []).some(p => p.especie === especie))
    .map(t => {
      const h = hist.get(Number(t.id))
      return {
        ...t, pacientes: (pets.get(Number(t.id)) ?? []).map(p => ({ nome: p.nome, especie: p.especie, raca: p.raca, idade: p.idade, peso: p.peso })),
        receitas: h?.receitas ?? 0, retiradas: h?.retiradas ?? 0, valor: (h?.valor ?? 0) / 100,
        produtos: h ? [...h.produtos].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([descricao, unidades]) => ({ descricao, unidades })) : [],
      }
    })
  return { total, aceitam, com_email: tutores.filter(t => t.email).length, rows }
}

/** Painel: produtos do portal com a ficha do medicamento (busca, setor, com/sem ficha). */
export async function vetFichas(db: Supabase, q: URLSearchParams) {
  const c = await config(db)
  if (!c.setores.length) return { rows: [], total: 0, com_ficha: 0, setores: [], especies: ESPECIES_FICHA }
  const setor = q.get('setor') && c.setores.includes(q.get('setor')!) ? [q.get('setor')!] : c.setores
  let todas: Ficha[]
  try { todas = await db.selectAll<Ficha>('vet_ficha', 'select=*&order=idmercadoriavariacao.asc') }
  catch (e) { if (semFicha(e)) throw new VetErro(FALTA_FICHA, 503); throw e }
  const mapa = new Map(todas.map(f => [Number(f.idmercadoriavariacao), f]))
  const situ = q.get('situacao')
  let filtroIds = ''
  if (situ === 'com') { if (!todas.length) return { rows: [], total: 0, com_ficha: 0, setores: c.setores, especies: ESPECIES_FICHA }; filtroIds = `&idmercadoriavariacao=in.(${todas.map(f => f.idmercadoriavariacao).join(',')})` }
  if (situ === 'sem' && todas.length) filtroIds = `&idmercadoriavariacao=not.in.(${todas.map(f => f.idmercadoriavariacao).join(',')})`
  const offset = Math.max(0, Number(q.get('offset')) || 0)
  const page = await db.selectPage<Prod>('vw_produto_lista', `select=${COLS}&setor_comercial=in.${lista(setor)}&or=(estoque_atual.gt.0,qtd_90d.gt.0)${filtroIds}${filtroBusca(q.get('busca') ?? '')}&order=qtd_90d.desc.nullslast,descricao.asc`, 50, offset)
  return {
    total: page.total, com_ficha: todas.length, setores: c.setores, especies: ESPECIES_FICHA,
    rows: page.rows.map(r => { const f = mapa.get(Number(r.idmercadoriavariacao)); return { idmercadoriavariacao: Number(r.idmercadoriavariacao), descricao: r.descricao ?? '', grupo: r.grupo, setor: r.setor_comercial, codigobarras: r.codigobarras, estoque: num(r.estoque_atual), ficha: f ? { ...fichaPublica(f)!, atualizado_em: f.atualizado_em ?? null, atualizado_por: f.atualizado_por ?? null } : null } }),
  }
}

export async function vetConfigAdmin(db: Supabase) {
  const c = await config(db)
  const ctrl = await inst(db.select<{ idmercadoriavariacao: number; tipo: string; definido_por: string | null; definido_em: string }>('vet_controlado', 'select=*&order=definido_em.desc'))
  const nomes = new Map<number, string>()
  if (ctrl.length) for (const p of await db.select<Prod>('vw_produto_lista', `idmercadoriavariacao=in.(${ctrl.map(x => x.idmercadoriavariacao).join(',')})&select=idmercadoriavariacao,descricao`)) nomes.set(Number(p.idmercadoriavariacao), p.descricao ?? '')
  const setores = await db.rpc<{ setor: string }[]>('rec_markup_praticado', {}).then(r => r.map(x => x.setor)).catch(() => [] as string[])
  const todos = [...new Set([...setores.filter(s => s && s !== 'Sem setor'), ...c.setores])].sort((a, b) => a.localeCompare(b, 'pt-BR'))
  return { config: c, setores_disponiveis: todos, controlados: ctrl.map(x => ({ ...x, descricao: nomes.get(Number(x.idmercadoriavariacao)) ?? `Produto ${x.idmercadoriavariacao}` })) }
}

async function codigoMedico(db: Supabase) {
  for (let t = 0; t < 10; t++) {
    const c = `VET${aleatorio(4, '23456789')}`
    if (!(await db.select('vet_medico', `codigo=eq.${c}&select=id`)).length) return c
  }
  throw new VetErro('Não foi possível gerar o código. Tente de novo.', 503)
}

export async function acaoVetAdmin(db: Supabase, acao: string, b: Record<string, unknown>, quem: string | null, env?: Env) {
  if (acao === 'medico') {
    const nome = txt(b.nome, 120), crmv = txt(b.crmv, 20).replace(/[^\dA-Za-z-]/g, ''), uf = txt(b.uf, 2).toUpperCase() || 'PA'
    const modo = b.modo === 'estoque' ? 'estoque' : 'receita'
    if (!nome) throw new VetErro('Informe o nome.')
    if (!crmv && modo === 'receita') throw new VetErro('Informe o CRMV: o sistema com receita imprime o CRMV na receita.')
    if (!/^[A-Z]{2}$/.test(uf)) throw new VetErro('UF inválida.')
    let tel = String(b.telefone ?? '').replace(/\D/g, ''); if (tel.length >= 12 && tel.startsWith('55')) tel = tel.slice(2)
    if (tel && !/^[1-9]\d9?\d{8}$/.test(tel)) throw new VetErro('Telefone inválido: digite o DDD e o número.')
    const id = Number(b.id) || null
    if (id) { await inst(db.patch('vet_medico', `id=eq.${id}`, { nome, crmv, uf, telefone: tel || null, modo })); return { ok: true } }
    const pin = novoPin(), salt = b64url(crypto.getRandomValues(new Uint8Array(16))), codigo = await codigoMedico(db)
    const linha = { nome, crmv, uf, telefone: tel || null, modo, codigo, pin_hash: await hashPin(pin, salt), pin_salt: salt, criado_por: quem }
    try { await inst(db.insertMinimal('vet_medico', { ...linha, ...(env ? { pin_cifrado: await cifrarPin(env, pin) } : {}) })) }
    catch (e) { if (!semColunaPin(e)) throw e; await inst(db.insertMinimal('vet_medico', linha)) }
    return { ok: true, codigo, pin }
  }
  if (acao === 'medico-pin') {
    const id = Number(b.id); if (!Number.isSafeInteger(id)) throw new VetErro('Veterinário inválido.')
    const [m] = await inst(db.select<Medico>('vet_medico', `id=eq.${id}&select=${MED_COLS}`))
    if (!m) throw new VetErro('Veterinário não encontrado.', 404)
    const escolhido = String(b.pin ?? '').trim()
    if (escolhido) {
      if (!/^\d{6}$/.test(escolhido)) throw new VetErro('O PIN precisa ter exatamente 6 números.')
      const seq = '0123456789012345', inv = '9876543210987654'
      if (/^(\d)\1{5}$/.test(escolhido) || seq.includes(escolhido) || inv.includes(escolhido)) throw new VetErro('PIN fácil demais (números repetidos ou em sequência). Escolha outro.')
    }
    const pin = escolhido || novoPin(), salt = b64url(crypto.getRandomValues(new Uint8Array(16)))
    // Novo PIN encerra os acessos abertos (sessao_v) e desbloqueia.
    const novo = { pin_hash: await hashPin(pin, salt), pin_salt: salt, sessao_v: num(m.sessao_v) + 1, tentativas: 0, bloqueado_ate: null }
    try { await db.patch('vet_medico', `id=eq.${id}`, { ...novo, ...(env ? { pin_cifrado: await cifrarPin(env, pin) } : {}) }) }
    catch (e) { if (!semColunaPin(e)) throw e; await db.patch('vet_medico', `id=eq.${id}`, novo) }
    return { ok: true, codigo: m.codigo, pin }
  }
  if (acao === 'medico-ver-pin') {
    const id = Number(b.id); if (!Number.isSafeInteger(id) || !env) throw new VetErro('Veterinário inválido.')
    let m: { codigo: string; pin_cifrado: string | null } | undefined
    try { [m] = await db.select<{ codigo: string; pin_cifrado: string | null }>('vet_medico', `id=eq.${id}&select=codigo,pin_cifrado`) }
    catch (e) { if (semColunaPin(e)) throw new VetErro(FALTA_PIN, 503); throw e }
    if (!m) throw new VetErro('Veterinário não encontrado.', 404)
    if (!m.pin_cifrado) throw new VetErro('Este PIN foi criado antes de o sistema guardar PINs e não tem como ser recuperado. Gere um novo PIN uma vez: daí em diante ele fica visível aqui.', 404)
    try { return { ok: true, codigo: m.codigo, pin: await decifrarPin(env, m.pin_cifrado) } }
    catch { throw new VetErro('Não foi possível ler este PIN. Gere um novo PIN.', 500) }
  }
  if (acao === 'ficha') {
    const id = Number(b.id); if (!Number.isSafeInteger(id) || id <= 0) throw new VetErro('Produto inválido.')
    const longo = (k: string, n: number) => String(b[k] ?? '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, n) || null
    const especies = Array.isArray(b.especies) ? [...new Set((b.especies as unknown[]).map(String).filter(e => ESPECIES_FICHA.includes(e)))] : []
    const f = { indicacoes: longo('indicacoes', 1500), dose: longo('dose', 1500), avisos: longo('avisos', 1500) }
    try {
      if (!f.indicacoes && !f.dose && !f.avisos && !especies.length) { await db.deleteWhere('vet_ficha', `idmercadoriavariacao=eq.${id}`); return { ok: true, removida: true } }
      await db.upsert('vet_ficha', [{ idmercadoriavariacao: id, ...f, especies, atualizado_em: new Date().toISOString(), atualizado_por: quem }], 'idmercadoriavariacao')
    } catch (e) { if (semFicha(e)) throw new VetErro(FALTA_FICHA, 503); throw e }
    return { ok: true }
  }
  if (acao === 'medico-modo') {
    const id = Number(b.id); if (!Number.isSafeInteger(id)) throw new VetErro('Veterinário inválido.')
    const modo = b.modo === 'estoque' ? 'estoque' : 'receita'
    const [m] = await inst(db.select<Medico>('vet_medico', `id=eq.${id}&select=${MED_COLS}`))
    if (!m) throw new VetErro('Veterinário não encontrado.', 404)
    if (modo === 'receita' && !m.crmv) throw new VetErro('Para liberar o sistema com receita, informe antes o CRMV em Editar: ele sai impresso na receita.')
    await inst(db.patch('vet_medico', `id=eq.${id}`, { modo }))
    return { ok: true }
  }
  if (acao === 'medico-ativo') {
    const id = Number(b.id); if (!Number.isSafeInteger(id)) throw new VetErro('Veterinário inválido.')
    const [m] = await inst(db.select<Medico>('vet_medico', `id=eq.${id}&select=${MED_COLS}`))
    if (!m) throw new VetErro('Veterinário não encontrado.', 404)
    await db.patch('vet_medico', `id=eq.${id}`, { ativo: !!b.ativo, sessao_v: num(m.sessao_v) + 1 })
    return { ok: true }
  }
  if (acao === 'config') {
    const setores = Array.isArray(b.setores) ? [...new Set((b.setores as unknown[]).map(s => txt(s, 80)).filter(Boolean))].slice(0, 40) : null
    const lim = Number(b.limite_ultimas), val = Number(b.validade_dias)
    if (!setores) throw new VetErro('Escolha os setores que o veterinário vê.')
    if (!(Number.isInteger(lim) && lim >= 0 && lim <= 100)) throw new VetErro('"Últimas unidades" deve ser um número de 0 a 100.')
    if (!(Number.isInteger(val) && val >= 1 && val <= 365)) throw new VetErro('A validade da receita deve ser de 1 a 365 dias.')
    const t = (k: string) => txt(b[k], 200) || null
    await inst(db.upsert('vet_config', [{
      id: 1, setores, mostrar_preco: !!b.mostrar_preco, mostrar_qtd: !!b.mostrar_qtd, limite_ultimas: lim, validade_dias: val,
      clinica_nome: t('clinica_nome'), clinica_endereco: t('clinica_endereco'), clinica_telefone: t('clinica_telefone'),
      loja_nome: t('loja_nome'), loja_endereco: t('loja_endereco'), loja_telefone: t('loja_telefone'),
      atualizado_em: new Date().toISOString(), atualizado_por: quem,
    }], 'id'))
    return { ok: true }
  }
  if (acao === 'controlado') {
    const id = Number(b.idmercadoriavariacao); if (!Number.isSafeInteger(id)) throw new VetErro('Produto inválido.')
    const tipo = b.tipo === null || b.tipo === '' ? null : String(b.tipo)
    if (tipo === null) { await inst(db.deleteWhere('vet_controlado', `idmercadoriavariacao=eq.${id}`)); return { ok: true } }
    if (!['controlado', 'antimicrobiano'].includes(tipo)) throw new VetErro('Tipo inválido.')
    await inst(db.upsert('vet_controlado', [{ idmercadoriavariacao: id, tipo, definido_por: quem, definido_em: new Date().toISOString() }], 'idmercadoriavariacao'))
    return { ok: true }
  }
  if (acao === 'receita-status') {
    const cod = codigoReceita(b.codigo); if (!cod) throw new VetErro('Código de receita inválido.')
    const st = String(b.status), agora = new Date().toISOString()
    const [r] = await inst(db.select<Receita>('vet_receita', `codigo=eq.${cod}&select=id,status`))
    if (!r) throw new VetErro('Receita não encontrada.', 404)
    if (r.status === 'cancelada') throw new VetErro('Receita cancelada: não muda mais de situação.')
    const mudar: Record<string, unknown> =
      st === 'separada' ? { status: 'separada', separada_em: agora, separada_por: quem }
        : st === 'retirada' ? { status: 'retirada', retirada_em: agora, retirada_por: quem, ...(r.status === 'emitida' ? { separada_em: agora, separada_por: quem } : {}) }
          : st === 'emitida' ? { status: 'emitida', separada_em: null, separada_por: null, retirada_em: null, retirada_por: null }
            : st === 'cancelada' ? { status: 'cancelada', cancelada_em: agora, cancelada_por: quem, motivo_cancelamento: txt(b.motivo, 300) || null }
              : (() => { throw new VetErro('Situação inválida.') })()
    if (st === 'cancelada' && !mudar.motivo_cancelamento) throw new VetErro('Informe o motivo do cancelamento.')
    await db.patch('vet_receita', `id=eq.${r.id}`, mudar)
    return { ok: true }
  }
  if (acao === 'impressao') return registrarImpressao(db, b.codigo, null)
  if (acao === 'tutor') {
    const id = Number(b.id); if (!Number.isSafeInteger(id)) throw new VetErro('Tutor inválido.')
    const [t] = await inst(db.select<Tutor>('vet_tutor', `id=eq.${id}&select=*`))
    if (!t) throw new VetErro('Tutor não encontrado.', 404)
    const nome = txt(b.nome, 120); if (!nome) throw new VetErro('Informe o nome do tutor.')
    const cons = typeof b.aceita_ofertas === 'boolean' ? await mudarConsentimento(db, t, t.id, b.aceita_ofertas, 'loja', quem) : {}
    await inst(db.patch('vet_tutor', `id=eq.${id}`, { nome, email: emailDe(b.email), observacao: txt(b.observacao, 500) || null, atualizado_em: new Date().toISOString(), ...cons }))
    return { ok: true }
  }
  throw new VetErro('Ação desconhecida.')
}
