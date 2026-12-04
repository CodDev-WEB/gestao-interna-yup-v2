// Gôndolas montáveis do mapa da loja: lista das gôndolas salvas e as ações de montar (criar, mudar a montagem,
// mover, girar) e desmontar. A troca de prateleiras de estoque é feita no banco (map_gondola_acao), numa transação.
// Tabelas e funções da migração 20261207000000_mapa_gondolas.sql.

import { SupabaseError, type Supabase } from './supabase/client'
import { DashError } from './dash'

const FALTA = 'As gôndolas montáveis ainda não foram instaladas no banco (migração 20261207000000_mapa_gondolas.sql). Elas são criadas no próximo deploy.'
const instalado = <T>(p: Promise<T>) => p.catch(e => { if (e instanceof SupabaseError && /map_gondola|PGRST20[25]|42P01|42883/.test(e.message)) throw new DashError(FALTA); throw e })

// Letras dos móveis fixos do desenho da loja (paredes, pallets, balcões): não viram gôndola montável.
const RESERVADAS = new Set(['A', 'B', 'C', 'D', 'F', 'G', 'I', 'J', 'L', 'M', 'O', 'Q', 'R'])
const LADO = new Set(['prateleiras', 'ganchos', 'misto'])
const COR = new Set(['azul', 'amarelo'])

export type GondolaRow = { letra: string; nome: string | null; x: number; z: number; rotacao: number; config: Record<string, unknown>; ativa: boolean; atualizado_em: string; atualizado_por: string | null }

export async function gondolasLista(db: Supabase) {
  const rows = await instalado(db.selectAll<GondolaRow>('map_gondola', 'select=letra,nome,x,z,rotacao,config,ativa,atualizado_em,atualizado_por&order=letra.asc'))
  return { gondolas: rows.map(r => ({ ...r, x: Number(r.x), z: Number(r.z), rotacao: Number(r.rotacao) })) }
}

const num = (v: unknown, min: number, max: number, nome: string) => {
  const x = Number(v)
  if (!Number.isFinite(x) || x < min || x > max) throw new DashError(`${nome} inválido.`)
  return Math.round(x * 1000) / 1000
}
const texto = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, max)

/** Confere e normaliza a montagem que veio da tela (medidas em mm). */
export function validarConfig(c: unknown) {
  if (!c || typeof c !== 'object') throw new DashError('Montagem inválida.')
  const o = c as Record<string, unknown>
  if (!Array.isArray(o.modulos) || o.modulos.length < 1 || o.modulos.length > 12) throw new DashError('A gôndola precisa ter de 1 a 12 módulos.')
  const modulos = o.modulos.map((m, i) => {
    const a = String((m as Record<string, unknown>)?.a ?? ''), b = String((m as Record<string, unknown>)?.b ?? '')
    if (!LADO.has(a) || !LADO.has(b)) throw new DashError(`Módulo ${i + 1}: escolha prateleiras, ganchos ou misto nos dois lados.`)
    return { a, b }
  })
  const altura = num(o.altura, 800, 2500, 'Altura da cabeceira')
  const alturaTampo = num(o.alturaTampo, 600, altura - 100, 'Altura do tampo')
  return {
    comprimento: num(o.comprimento, 1000, 15000, 'Comprimento'), altura, alturaTampo,
    profundidade: num(o.profundidade, 400, 1500, 'Largura'), prateleiras: Math.round(num(o.prateleiras, 1, 4, 'Número de prateleiras')),
    pontaInicio: !!o.pontaInicio, pontaFim: !!o.pontaFim,
    categoriaA: texto(o.categoriaA, 20), corA: COR.has(String(o.corA)) ? String(o.corA) : 'azul',
    categoriaB: texto(o.categoriaB, 20), corB: COR.has(String(o.corB)) ? String(o.corB) : 'amarelo',
    modulos,
  }
}

export async function acaoGondola(db: Supabase, acao: string, b: Record<string, unknown>, quem: string) {
  if (acao !== 'montar' && acao !== 'desmontar') throw new DashError('Ação desconhecida.')
  const letra = String(b.letra ?? '').toUpperCase()
  if (!/^[A-Z]$/.test(letra)) throw new DashError('Escolha uma letra de A a Z para a gôndola.')
  if (RESERVADAS.has(letra)) throw new DashError(`A letra ${letra} é de um móvel fixo da loja (parede, pallet ou balcão). Escolha outra.`)
  const p = {
    acao, letra, quem, nome: texto(b.nome, 80),
    x: num(b.x, -60, 60, 'Posição'), z: num(b.z, -60, 60, 'Posição'), rotacao: ((num(b.rotacao, -3600, 3600, 'Direção') % 360) + 360) % 360,
    config: validarConfig(b.config),
  }
  try { return await instalado(db.rpc('map_gondola_acao', { p })) }
  catch (e) { if (e instanceof SupabaseError && /inválid|precisa ter/.test(e.message)) throw new DashError(e.message.replace(/^Supabase \d+: /, '')); throw e }
}
