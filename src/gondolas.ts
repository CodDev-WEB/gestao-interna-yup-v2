// Móveis montáveis do mapa da loja (gôndolas, paredes, pallets, balcões e checkouts): lista dos móveis salvos e as
// ações de montar (criar, mudar a montagem, mover, girar) e desmontar. A troca das prateleiras de estoque é feita no
// banco (map_movel_acao), numa transação. Tabelas e funções da migração 20261207000000_mapa_gondolas.sql.

import { SupabaseError, type Supabase } from './supabase/client'
import { DashError } from './dash'

const FALTA = 'A montagem da loja ainda não foi instalada no banco (migração 20261207000000_mapa_gondolas.sql). Ela é criada no próximo deploy, depois que o secret SUPABASE_DB_URL do GitHub for corrigido.'
const instalado = <T>(p: Promise<T>) => p.catch(e => { if (e instanceof SupabaseError && /map_movel|PGRST20[25]|42P01|42883/.test(e.message)) throw new DashError(FALTA); throw e })

export const TIPOS_MOVEL = ['gondola', 'parede', 'pallet', 'balcao', 'checkout'] as const
const COM_MODULOS = new Set(['gondola', 'parede'])
const LADO = new Set(['prateleiras', 'ganchos', 'misto'])
const COR = new Set(['azul', 'amarelo'])

export type MovelRow = { codigo: string; tipo: string; nome: string | null; x: number; z: number; rotacao: number; config: Record<string, unknown>; ativa: boolean; atualizado_em: string; atualizado_por: string | null }

export async function moveisLista(db: Supabase) {
  const rows = await instalado(db.selectAll<MovelRow>('map_movel', 'select=codigo,tipo,nome,x,z,rotacao,config,ativa,atualizado_em,atualizado_por&order=codigo.asc'))
  return { moveis: rows.map(r => ({ ...r, x: Number(r.x), z: Number(r.z), rotacao: Number(r.rotacao) })) }
}

const num = (v: unknown, min: number, max: number, nome: string) => {
  const x = Number(v)
  if (!Number.isFinite(x) || x < min || x > max) throw new DashError(`${nome} inválido.`)
  return Math.round(x * 1000) / 1000
}
const texto = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, max)

/** Confere e normaliza a montagem que veio da tela (medidas em mm). */
export function validarConfig(tipo: string, c: unknown) {
  if (!c || typeof c !== 'object') throw new DashError('Montagem inválida.')
  const o = c as Record<string, unknown>
  const altura = num(o.altura, 300, 3000, 'Altura')
  const base = { comprimento: num(o.comprimento, 300, 15000, 'Comprimento'), profundidade: num(o.profundidade, 200, 3000, 'Largura'), altura }
  if (!COM_MODULOS.has(tipo)) return base
  if (!Array.isArray(o.modulos) || o.modulos.length < 1 || o.modulos.length > 12) throw new DashError('A gôndola precisa ter de 1 a 12 módulos.')
  const modulos = o.modulos.map((m, i) => {
    const a = String((m as Record<string, unknown>)?.a ?? ''), b = String((m as Record<string, unknown>)?.b ?? a)
    if (!LADO.has(a) || !LADO.has(b)) throw new DashError(`Módulo ${i + 1}: escolha prateleiras, ganchos ou misto.`)
    return { a, b }
  })
  return {
    ...base, alturaTampo: num(o.alturaTampo ?? altura - 270, 300, altura, 'Altura do tampo'),
    prateleiras: Math.round(num(o.prateleiras, 1, 4, 'Número de prateleiras')),
    pontaInicio: tipo === 'gondola' && !!o.pontaInicio, pontaFim: tipo === 'gondola' && !!o.pontaFim, inverter: !!o.inverter,
    categoriaA: texto(o.categoriaA, 20), corA: COR.has(String(o.corA)) ? String(o.corA) : 'azul',
    categoriaB: texto(o.categoriaB, 20), corB: COR.has(String(o.corB)) ? String(o.corB) : 'amarelo',
    modulos,
  }
}

export async function acaoMovel(db: Supabase, acao: string, b: Record<string, unknown>, quem: string) {
  if (acao !== 'montar' && acao !== 'desmontar') throw new DashError('Ação desconhecida.')
  const tipo = String(b.tipo ?? 'gondola')
  if (!(TIPOS_MOVEL as readonly string[]).includes(tipo)) throw new DashError('Tipo de móvel inválido.')
  const codigo = String(b.codigo ?? '').toUpperCase()
  if (COM_MODULOS.has(tipo) ? !/^[A-Z]$/.test(codigo) : !/^[A-Z][0-9]{1,2}$/.test(codigo))
    throw new DashError(COM_MODULOS.has(tipo) ? 'Gôndola e parede usam uma letra de A a Z.' : 'Pallet, balcão e checkout usam letra e número, como Q3.')
  const p = {
    acao, codigo, tipo, quem, nome: texto(b.nome, 80),
    x: num(b.x, -60, 60, 'Posição'), z: num(b.z, -60, 60, 'Posição'), rotacao: ((num(b.rotacao, -3600, 3600, 'Direção') % 360) + 360) % 360,
    config: validarConfig(tipo, b.config),
  }
  try { return await instalado(db.rpc('map_movel_acao', { p })) }
  catch (e) { if (e instanceof SupabaseError && /inválid|precisa ter|em uso/.test(e.message)) throw new DashError(e.message.replace(/^Supabase \d+: /, '')); throw e }
}
