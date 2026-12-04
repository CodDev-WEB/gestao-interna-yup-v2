// Móveis montáveis da loja em 3D: gôndola dupla face, parede (uma face), pallet, balcão e checkout. Visual sóbrio:
// MDF claro, aço grafite e produtos em tons neutros, sem cor de indicador. Medidas da montagem em milímetros; o 3D é
// em metros (y para cima). Cada móvel tem o eixo x no comprimento e o z na largura; a frente (lado A) olha para -z
// na gôndola e para +z na parede.
import * as THREE from 'three'
import { BLOCOS, CODIGOS, ESCALA, ILHAS } from './mapaLayout'

export type TipoMovel = 'gondola' | 'parede' | 'pallet' | 'balcao' | 'checkout'
export type LadoTipo = 'prateleiras' | 'ganchos' | 'misto'
export type CorFaixa = 'azul' | 'amarelo'
export type MovelCfg = {
  comprimento: number; profundidade: number; altura: number
  alturaTampo?: number; prateleiras?: number; pontaInicio?: boolean; pontaFim?: boolean; inverter?: boolean
  categoriaA?: string; corA?: CorFaixa; categoriaB?: string; corB?: CorFaixa
  modulos?: { a: LadoTipo; b: LadoTipo }[]
}
export type Movel = { codigo: string; tipo: TipoMovel; nome: string | null; x: number; z: number; rotacao: number; config: MovelCfg; ativa: boolean; salva: boolean }

export const TIPOS_MOVEL: TipoMovel[] = ['gondola', 'parede', 'pallet', 'balcao', 'checkout']
export const NOME_MOVEL: Record<TipoMovel, string> = { gondola: 'Gôndola', parede: 'Parede', pallet: 'Pallet', balcao: 'Balcão', checkout: 'Checkout' }
export const TIPOS: LadoTipo[] = ['prateleiras', 'ganchos', 'misto']
export const NOME_TIPO: Record<LadoTipo, string> = { prateleiras: 'Prateleiras', ganchos: 'Ganchos', misto: 'Misto' }
export const temModulos = (t: TipoMovel) => t === 'gondola' || t === 'parede'
export const modulosDe = (m: Movel) => (temModulos(m.tipo) ? (m.config.modulos ?? []).map((_, i) => `${m.codigo}${i + 1}`) : [m.codigo])

export function configPadrao(tipo: TipoMovel, n = 5): MovelCfg {
  switch (tipo) {
    case 'gondola': return { comprimento: n * 1100, profundidade: 880, altura: 1650, alturaTampo: 1380, prateleiras: 4, pontaInicio: true, pontaFim: true, inverter: false, categoriaA: '', corA: 'azul', categoriaB: '', corB: 'amarelo', modulos: Array.from({ length: n }, () => ({ a: 'prateleiras', b: 'prateleiras' })) }
    case 'parede': return { comprimento: n * 1000, profundidade: 450, altura: 2000, alturaTampo: 2000, prateleiras: 4, inverter: false, categoriaA: '', corA: 'azul', modulos: Array.from({ length: n }, () => ({ a: 'prateleiras', b: 'prateleiras' })) }
    case 'pallet': return { comprimento: 1200, profundidade: 1000, altura: 800 }
    case 'balcao': return { comprimento: 2000, profundidade: 700, altura: 1000 }
    case 'checkout': return { comprimento: 1600, profundidade: 700, altura: 950 }
  }
}

// ---------- Loja padrão (desenho atual), usada até cada móvel ser salvo ----------
const PAREDE_ROT: Record<string, number> = { M: 0, L: 0, G: 0, F: 0, C: 0, A: 270, B: 270, J: 180 }
const UNICO_TIPO: Record<string, TipoMovel> = { D: 'pallet', Q: 'checkout', O: 'balcao', I: 'balcao', R: 'balcao' }
const r2 = (v: number) => Math.round(v * 100) / 100

export function lojaPadrao(cx: (px: number) => number, cz: (py: number) => number): Movel[] {
  const out: Movel[] = []
  const letras = [...new Set(BLOCOS.map(b => b.letra))]
  for (const l of letras) {
    const bs = BLOCOS.filter(b => b.letra === l)
    if (ILHAS.has(l) || PAREDE_ROT[l] !== undefined) {
      const x0 = Math.min(...bs.map(b => b.x)), x1 = Math.max(...bs.map(b => b.x + b.w)), y0 = Math.min(...bs.map(b => b.y)), y1 = Math.max(...bs.map(b => b.y + b.h))
      const ilha = ILHAS.has(l), rot = ilha ? 270 : PAREDE_ROT[l], aoLongoZ = rot === 90 || rot === 270
      const comp = Math.round(((aoLongoZ ? y1 - y0 : x1 - x0) * ESCALA) * 20) / 20 * 1000, prof = Math.round(((aoLongoZ ? x1 - x0 : y1 - y0) * ESCALA) * 100) / 100 * 1000
      const cfg = configPadrao(ilha ? 'gondola' : 'parede', bs.length)
      cfg.comprimento = comp; if (!ilha) { cfg.profundidade = prof; cfg.altura = Math.round(bs[0].alt * 1000); cfg.alturaTampo = cfg.altura; cfg.inverter = l === 'J' }
      out.push({ codigo: l, tipo: ilha ? 'gondola' : 'parede', nome: null, x: r2(cx((x0 + x1) / 2)), z: r2(cz((y0 + y1) / 2)), rotacao: rot, config: cfg, ativa: true, salva: false })
    } else {
      BLOCOS.forEach((b, bi) => {
        if (b.letra !== l) return
        const tipo = UNICO_TIPO[l] ?? 'balcao', deitado = b.w >= b.h
        out.push({ codigo: CODIGOS[bi], tipo, nome: null, x: r2(cx(b.x + b.w / 2)), z: r2(cz(b.y + b.h / 2)), rotacao: deitado ? 0 : 90,
          config: { comprimento: Math.round((deitado ? b.w : b.h) * ESCALA * 1000), profundidade: Math.round((deitado ? b.h : b.w) * ESCALA * 1000), altura: Math.round(b.alt * 1000) }, ativa: true, salva: false })
      })
    }
  }
  return out
}

/** Junta os móveis salvos no banco com os da loja padrão (os salvos valem; desmontados ficam fora do 3D). */
export function juntarMoveis(salvos: Omit<Movel, 'salva'>[], padrao: Movel[]): Movel[] {
  const por = new Map(padrao.map(g => [g.codigo, g]))
  for (const s of salvos) por.set(s.codigo, { ...s, config: { ...configPadrao(s.tipo, s.config?.modulos?.length || 5), ...s.config }, salva: true })
  return [...por.values()].sort((a, b) => a.codigo.localeCompare(b.codigo, 'pt-BR', { numeric: true }))
}

// ---------- Ocupação no piso e corredores ----------
/** Retângulo ocupado no piso (metros, alinhado aos eixos da loja), com as pontas da gôndola. */
export function pegada(m: Movel) {
  const c = m.config, pontas = m.tipo === 'gondola' ? ((c.pontaInicio ? 0.33 : 0.03) + (c.pontaFim ? 0.33 : 0.03)) : 0
  const pEsq = c.inverter ? c.pontaFim : c.pontaInicio, pDir = c.inverter ? c.pontaInicio : c.pontaFim
  const off = m.tipo === 'gondola' ? ((pDir ? 0.33 : 0.03) - (pEsq ? 0.33 : 0.03)) / 2 : 0
  const L = c.comprimento / 1000 + pontas, P = c.profundidade / 1000, a = m.rotacao * Math.PI / 180, co = Math.cos(a), si = Math.sin(a)
  const cxl = off, pts = [[-L / 2, -P / 2], [L / 2, -P / 2], [L / 2, P / 2], [-L / 2, P / 2]].map(([x, z]) => [m.x + (x + cxl) * co + z * si, m.z - (x + cxl) * si + z * co])
  return { x0: Math.min(...pts.map(p => p[0])), x1: Math.max(...pts.map(p => p[0])), z0: Math.min(...pts.map(p => p[1])), z1: Math.max(...pts.map(p => p[1])) }
}

/** Espaço livre até o vizinho mais próximo em cada direção da loja (metros; null se não há móvel naquela direção). */
export function corredores(m: Movel, outros: Movel[]) {
  const a = pegada(m), out: Record<'esquerda' | 'direita' | 'fundo' | 'frente', { d: number; codigo: string } | null> = { esquerda: null, direita: null, fundo: null, frente: null }
  const mais = (k: keyof typeof out, d: number, codigo: string) => { if (d >= -0.001 && (!out[k] || d < out[k]!.d)) out[k] = { d: Math.max(0, d), codigo } }
  for (const o of outros) {
    if (o.codigo === m.codigo) continue
    const b = pegada(o), cruzaZ = b.z0 < a.z1 && b.z1 > a.z0, cruzaX = b.x0 < a.x1 && b.x1 > a.x0
    if (cruzaZ) { mais('direita', b.x0 - a.x1, o.codigo); mais('esquerda', a.x0 - b.x1, o.codigo) }
    if (cruzaX) { mais('frente', b.z0 - a.z1, o.codigo); mais('fundo', a.z0 - b.z1, o.codigo) }
  }
  return out
}
export const sobrepoe = (m: Movel, outros: Movel[]) => outros.some(o => { if (o.codigo === m.codigo) return false; const a = pegada(m), b = pegada(o); return a.x0 < b.x1 - 0.01 && a.x1 > b.x0 + 0.01 && a.z0 < b.z1 - 0.01 && a.z1 > b.z0 + 0.01 })

// ---------- 3D ----------
const MDF = new THREE.MeshStandardMaterial({ color: '#e7e1d6', roughness: 0.8 })
const MDF_ESC = new THREE.MeshStandardMaterial({ color: '#cfc7b8', roughness: 0.85 })
const ACO = new THREE.MeshStandardMaterial({ color: '#3b3f44', roughness: 0.5, metalness: 0.4 })
const BALCAO = new THREE.MeshStandardMaterial({ color: '#d8d4cc', roughness: 0.7 })
const PALLET = new THREE.MeshStandardMaterial({ color: '#b8a888', roughness: 0.9 })
const NEUTROS = ['#d6d1c7', '#c9c3b8', '#bfc5ca', '#b3bac0', '#ddd8cf', '#a9b0b6', '#c7c0b3', '#e3dfd8']
const COR_FAIXA: Record<CorFaixa, string> = { azul: '#7fb3c8', amarelo: '#d9c25a' }
const GEO = new THREE.BoxGeometry(1, 1, 1)
const COMPARTILHADOS = [MDF, MDF_ESC, ACO, BALCAO, PALLET]

function caixa(g: THREE.Object3D, mat: THREE.Material, w: number, h: number, d: number, x: number, y: number, z: number) {
  const m = new THREE.Mesh(GEO, mat); m.scale.set(w, h, d); m.position.set(x, y, z); g.add(m); return m
}
function rng(seed: number) { let s = seed % 2147483647; if (s <= 0) s += 2147483646; return () => (s = (s * 16807) % 2147483647) / 2147483647 }
const semente = (s: string) => [...s].reduce((a, c) => a * 31 + c.charCodeAt(0), 7)

type Lugar = { x: number; y: number; z: number; w: number; d: number; hmax: number }
/** Produtos como volumes neutros (uma InstancedMesh por grupo). */
function produtos(g: THREE.Object3D, lugares: Lugar[], seed: number) {
  const r = rng(seed), it: number[][] = []
  for (const l of lugares) {
    let x = l.x - l.w / 2 + 0.02
    while (x < l.x + l.w / 2 - 0.07) {
      const w = 0.07 + r() * 0.12, h = Math.min(l.hmax, 0.08 + r() * 0.2)
      if (r() > 0.15) it.push([x + w / 2, l.y + h / 2, l.z, w, h, l.d * (0.6 + r() * 0.3), Math.floor(r() * NEUTROS.length)])
      x += w + 0.015
    }
  }
  if (!it.length) return
  const inst = new THREE.InstancedMesh(GEO, new THREE.MeshStandardMaterial({ roughness: 0.75 }), it.length)
  const mt = new THREE.Matrix4(), c = new THREE.Color()
  it.forEach((p, i) => { mt.makeScale(p[3], p[4], p[5]); mt.setPosition(p[0], p[1], p[2]); inst.setMatrixAt(i, mt); inst.setColorAt(i, c.set(NEUTROS[p[6]])) })
  g.add(inst)
}

function faixa(texto: string, cor: CorFaixa, alt: number) {
  const cv = document.createElement('canvas'); cv.width = 128; cv.height = 680
  const ctx = cv.getContext('2d')!
  ctx.fillStyle = COR_FAIXA[cor]; ctx.fillRect(0, 0, cv.width, cv.height)
  ctx.save(); ctx.translate(64, 340); ctx.rotate(-Math.PI / 2); ctx.fillStyle = '#ffffff'
  let tam = 60; ctx.font = `600 ${tam}px Arial`
  while (ctx.measureText(texto).width > 600 && tam > 20) { tam -= 2; ctx.font = `600 ${tam}px Arial` }
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(texto.toUpperCase(), 0, 0); ctx.restore()
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace
  return new THREE.Mesh(new THREE.PlaneGeometry(0.12, alt), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6, side: THREE.DoubleSide }))
}

/** Um lado de um módulo (prateleiras, ganchos ou misto) com produtos. s = -1 (frente da gôndola) ou +1. */
function lado(corpo: THREE.Group, tipo: LadoTipo, k: number, cxm: number, MW: number, zc: number, faceD: number, zIni: number, zFim: number, s: number, painelZ: number, seed: number) {
  const T = 0.022, lug: Lugar[] = [], ganchos: { x: number; y: number }[] = []
  const nivel = (i: number, tot: number) => zIni + (i + 1) * (zFim - zIni) / (tot + 1)
  let zs: number[] = [], zb: number[] = []
  if (tipo === 'prateleiras') zs = Array.from({ length: k }, (_, j) => nivel(j, k))
  else if (tipo === 'ganchos') zb = [0, 1, 2].map(j => zIni + 0.33 + j * (zFim - zIni - 0.5) / 2)
  else { const meio = zIni + (zFim - zIni) * 0.45; zs = [zIni + (meio - zIni) * 0.5, meio]; zb = [meio + (zFim - meio) * 0.38, meio + (zFim - meio) * 0.8] }
  lug.push({ x: cxm, y: zIni, z: zc, w: MW - 0.08, d: faceD - 0.06, hmax: Math.min(0.28, (zs[0] ?? zFim) - zIni - 0.04) })
  zs.forEach((y, j) => {
    caixa(corpo, MDF, MW - 0.03, T, faceD, cxm, y, zc)
    const prox = zs[j + 1] ?? (zb[0] !== undefined ? zb[0] - 0.25 : zFim)
    lug.push({ x: cxm, y: y + T / 2, z: zc, w: MW - 0.1, d: faceD - 0.08, hmax: Math.max(0.08, Math.min(0.28, prox - y - 0.06)) })
  })
  for (const y of zb) {
    caixa(corpo, ACO, MW - 0.06, 0.018, 0.018, cxm, y, painelZ + s * 0.015)
    const nh = Math.max(2, Math.floor((MW - 0.12) / 0.14))
    for (let h = 0; h < nh; h++) ganchos.push({ x: cxm - (MW - 0.12) / 2 + (h + 0.5) * (MW - 0.12) / nh, y: y - 0.01 })
  }
  produtos(corpo, lug, seed)
  if (ganchos.length) {
    const haste = new THREE.InstancedMesh(GEO, ACO, ganchos.length), pac = new THREE.InstancedMesh(GEO, new THREE.MeshStandardMaterial({ roughness: 0.75 }), ganchos.length)
    const mt = new THREE.Matrix4(), cor = new THREE.Color(), r = rng(seed + 5)
    ganchos.forEach((g, j) => {
      mt.makeScale(0.005, 0.005, 0.18); mt.setPosition(g.x, g.y, painelZ + s * 0.11); haste.setMatrixAt(j, mt)
      mt.makeScale(0.09, 0.15, 0.025); mt.setPosition(g.x, g.y - 0.09, painelZ + s * 0.16); pac.setMatrixAt(j, mt)
      pac.setColorAt(j, cor.set(NEUTROS[Math.floor(r() * NEUTROS.length)]))
    })
    corpo.add(haste, pac)
  }
}

/** Gôndola dupla face e parede (uma face): um subgrupo por módulo. */
function comModulos(m: Movel, raiz: THREE.Group, modulos: THREE.Group[]) {
  const c = m.config, mm = 0.001, parede = m.tipo === 'parede', mods = c.modulos ?? []
  const L = c.comprimento * mm, H = c.altura * mm, P = c.profundidade * mm, HT = Math.min(c.alturaTampo ?? c.altura, c.altura) * mm
  const n = Math.max(1, mods.length), HB = 0.1, PC = 0.025, MW = L / n, k = Math.max(1, Math.min(4, Math.round(c.prateleiras ?? 4)))
  const zIni = HB, zFim = (parede ? H : HT) - 0.03
  for (let i = 0; i < n; i++) {
    const md = mods[i] ?? { a: 'prateleiras', b: 'prateleiras' }, pos = c.inverter ? n - 1 - i : i, cxm = -L / 2 + pos * MW + MW / 2
    const corpo = new THREE.Group()
    caixa(corpo, MDF_ESC, MW, HB, P, cxm, HB / 2, 0)
    if (parede) {
      caixa(corpo, MDF_ESC, MW, H, PC, cxm, H / 2, -P / 2 + PC / 2) // fundo
      caixa(corpo, MDF, 0.02, H, P, cxm - MW / 2 + 0.01, H / 2, 0) // divisória
      if (pos === n - 1) caixa(corpo, MDF, 0.02, H, P, L / 2 - 0.01, H / 2, 0)
      caixa(corpo, MDF, MW, 0.03, P, cxm, H - 0.015, 0)
      lado(corpo, md.a, k, cxm, MW - 0.02, PC / 2, P - PC - 0.02, zIni, zFim - 0.05, 1, -P / 2 + PC, semente(m.codigo) + i * 17)
      if (pos === 0 && c.categoriaA) { const f = faixa(c.categoriaA, c.corA ?? 'azul', 0.6); f.position.set(-L / 2 + 0.08, H - 0.35, P / 2 + 0.005); corpo.add(f) }
    } else {
      const faceD = P / 2 - PC / 2 - 0.01
      caixa(corpo, MDF_ESC, MW, zFim - zIni, PC, cxm, (zIni + zFim) / 2, 0)
      caixa(corpo, MDF, MW, 0.025, P, cxm, HT - 0.0125, 0)
      caixa(corpo, ACO, 0.02, zFim - zIni, PC + 0.012, cxm - MW / 2 + 0.01, (zIni + zFim) / 2, 0)
      for (const [l, s] of [['a', -1], ['b', 1]] as const) lado(corpo, md[l], k, cxm, MW, s * (PC / 2 + faceD / 2), faceD, zIni, zFim, s, s * PC / 2, semente(m.codigo) + i * 17 + (s > 0 ? 3 : 0))
      // Cabeceiras e pontas nas extremidades
      for (const s of [-1, 1] as const) {
        if ((s < 0 && pos !== 0) || (s > 0 && pos !== n - 1)) continue
        const xf = s * (L / 2 + 0.0125)
        caixa(corpo, MDF, 0.025, H, P, xf, H / 2, 0)
        for (const [lad, zs] of [['A', -1], ['B', 1]] as const) {
          const txt = lad === 'A' ? c.categoriaA : c.categoriaB
          if (!txt) continue
          const f = faixa(txt, (lad === 'A' ? c.corA : c.corB) ?? 'azul', 0.6); f.position.set(s * (L / 2 + 0.0125 - 0.07), H - 0.32, zs * (P / 2 + 0.008)); f.rotation.y = zs < 0 ? Math.PI : 0; corpo.add(f)
        }
        const ehInicio = (s < 0) !== !!c.inverter
        if (ehInicio ? c.pontaInicio : c.pontaFim) {
          const PD = 0.3, PW = P - 0.14, topo = H - 0.35, x0 = xf + s * 0.0125
          caixa(corpo, MDF_ESC, PD, HB, P - 0.1, x0 + s * PD / 2, HB / 2, 0)
          for (let j = 1; j <= 4; j++) caixa(corpo, MDF, PD, 0.022, PW, x0 + s * PD / 2, HB + j * (topo - HB) / 4, 0)
          produtos(corpo, [1, 2, 3, 4].flatMap(j => [-1, 1].map(q => ({ x: x0 + s * PD / 2, y: HB + j * (topo - HB) / 4 + 0.011, z: q * PW / 4, w: PD - 0.06, d: 0.2, hmax: Math.min(0.22, (topo - HB) / 4 - 0.05) }))), semente(m.codigo) + s * 3)
        }
      }
    }
    const mod = new THREE.Group(); mod.add(corpo)
    mod.userData = { codigo: m.codigo, modulo: `${m.codigo}${i + 1}`, centro: new THREE.Vector3(cxm, H + 0.35, 0) }
    raiz.add(mod); modulos.push(mod)
  }
}

function unico(m: Movel, raiz: THREE.Group, modulos: THREE.Group[]) {
  const c = m.config, L = c.comprimento / 1000, P = c.profundidade / 1000, H = c.altura / 1000, corpo = new THREE.Group(), r = rng(semente(m.codigo))
  if (m.tipo === 'pallet') {
    caixa(corpo, PALLET, L, 0.14, P, 0, 0.07, 0)
    const cols = Math.max(1, Math.round(L / 0.5)), lins = Math.max(1, Math.round(P / 0.4))
    const mats = NEUTROS.map(cor => new THREE.MeshStandardMaterial({ color: cor, roughness: 0.85 }))
    for (let i = 0; i < cols; i++) for (let j = 0; j < lins; j++) { const h = Math.min(H - 0.14, 0.25 + r() * 0.45); caixa(corpo, mats[Math.floor(r() * mats.length)], L / cols - 0.05, h, P / lins - 0.05, -L / 2 + (i + 0.5) * L / cols, 0.14 + h / 2, -P / 2 + (j + 0.5) * P / lins) }
  } else {
    caixa(corpo, BALCAO, L, H - 0.04, P, 0, (H - 0.04) / 2, 0)
    caixa(corpo, MDF, L + 0.03, 0.04, P + 0.03, 0, H - 0.02, 0)
    if (m.tipo === 'checkout') { caixa(corpo, ACO, 0.35, 0.25, 0.3, L / 2 - 0.3, H + 0.125, 0); caixa(corpo, ACO, 0.3, 0.02, 0.25, -L / 4, H + 0.01, 0) }
    else produtos(corpo, [{ x: 0, y: H, z: 0, w: L * 0.8, d: P * 0.6, hmax: 0.18 }], semente(m.codigo))
  }
  const mod = new THREE.Group(); mod.add(corpo)
  mod.userData = { codigo: m.codigo, modulo: m.codigo, centro: new THREE.Vector3(0, H + 0.35, 0) }
  raiz.add(mod); modulos.push(mod)
}

/** Monta o móvel posicionado e girado na loja: um subgrupo por módulo (userData.modulo = código do módulo). */
export function montarMovel3d(m: Movel) {
  const raiz = new THREE.Group(); raiz.position.set(m.x, 0, m.z); raiz.rotation.y = m.rotacao * Math.PI / 180
  raiz.userData = { codigo: m.codigo, raiz: true }
  const modulos: THREE.Group[] = []
  if (temModulos(m.tipo)) comModulos(m, raiz, modulos); else unico(m, raiz, modulos)
  return { raiz, modulos }
}

/** Libera geometrias e materiais próprios (os compartilhados ficam). */
export function liberar(raiz: THREE.Object3D) {
  raiz.traverse(o => {
    const m = o as THREE.Mesh
    if (m.geometry && m.geometry !== GEO && !(o as THREE.Sprite).isSprite) m.geometry.dispose()
    const mats = (Array.isArray(m.material) ? m.material : m.material ? [m.material] : []) as THREE.MeshStandardMaterial[]
    for (const mt of mats) if (!COMPARTILHADOS.includes(mt)) { mt.map?.dispose(); mt.dispose() }
  })
}

/** Arquivo .glb do móvel (para outros programas 3D). */
export async function glbDoMovel(m: Movel) {
  const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js')
  const { raiz } = montarMovel3d({ ...m, x: 0, z: 0, rotacao: 0 })
  const cena = new THREE.Scene(); cena.add(raiz)
  const buf = await new GLTFExporter().parseAsync(cena, { binary: true }) as ArrayBuffer
  liberar(raiz)
  return new Blob([buf], { type: 'model/gltf-binary' })
}
