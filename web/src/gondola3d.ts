// Gôndola montável da Yup em 3D, como nas fotos da loja: dupla face em MDF claro, painel central com trilhos pretos,
// cabeceiras mais altas que o tampo com placa de foto e faixas de categoria nas quinas, pontas com prateleiras retas.
// Cada módulo tem, em cada lado (A = frente, B = costas), prateleiras, ganchos ou misto (prateleiras embaixo,
// ganchos em cima). Medidas da montagem em milímetros; o 3D é em metros (y para cima).
import * as THREE from 'three'
import { BLOCOS, ESCALA, ILHAS } from './mapaLayout'
import { produtos } from './mobiliario'

export type LadoTipo = 'prateleiras' | 'ganchos' | 'misto'
export type CorFaixa = 'azul' | 'amarelo'
export type GondolaCfg = {
  comprimento: number; altura: number; alturaTampo: number; profundidade: number; prateleiras: number
  pontaInicio: boolean; pontaFim: boolean
  categoriaA: string; corA: CorFaixa; categoriaB: string; corB: CorFaixa
  modulos: { a: LadoTipo; b: LadoTipo }[]
}
export type Gondola = { letra: string; nome: string | null; x: number; z: number; rotacao: number; config: GondolaCfg; ativa: boolean; salva: boolean }

export const TIPOS: LadoTipo[] = ['prateleiras', 'ganchos', 'misto']
export const NOME_TIPO: Record<LadoTipo, string> = { prateleiras: 'Prateleiras', ganchos: 'Ganchos', misto: 'Misto' }
// Letras dos móveis fixos do desenho (paredes, pallets, balcões): não podem virar gôndola.
export const RESERVADAS = new Set(['A', 'B', 'C', 'D', 'F', 'G', 'I', 'J', 'L', 'M', 'O', 'Q', 'R'])

export function configPadrao(n = 5, comprimento = n * 1100): GondolaCfg {
  return {
    comprimento, altura: 1650, alturaTampo: 1380, profundidade: 880, prateleiras: 4,
    pontaInicio: true, pontaFim: true, categoriaA: '', corA: 'azul', categoriaB: '', corB: 'amarelo',
    modulos: Array.from({ length: n }, () => ({ a: 'prateleiras' as LadoTipo, b: 'prateleiras' as LadoTipo })),
  }
}

/** Gôndolas das ilhas do desenho da loja (P, N, K, H, E): uma por letra, com os blocos dela como módulos. */
export function gondolasPadrao(cx: (px: number) => number, cz: (py: number) => number): Gondola[] {
  const out: Gondola[] = []
  for (const letra of ILHAS) {
    const bs = BLOCOS.filter(b => b.letra === letra)
    if (!bs.length) continue
    const x0 = Math.min(...bs.map(b => b.x)), x1 = Math.max(...bs.map(b => b.x + b.w)), y0 = Math.min(...bs.map(b => b.y)), y1 = Math.max(...bs.map(b => b.y + b.h))
    const comp = Math.round((y1 - y0) * ESCALA * 20) / 20 * 1000
    out.push({ letra, nome: null, x: round2(cx((x0 + x1) / 2)), z: round2(cz((y0 + y1) / 2)), rotacao: 270, config: configPadrao(bs.length, comp), ativa: true, salva: false })
  }
  return out
}
const round2 = (v: number) => Math.round(v * 100) / 100

/** Junta as gôndolas salvas no banco com as padrão do desenho (as salvas valem; desmontadas ficam fora do 3D). */
export function juntarGondolas(salvas: Omit<Gondola, 'salva'>[], padrao: Gondola[]): Gondola[] {
  const por = new Map(padrao.map(g => [g.letra, g]))
  for (const s of salvas) por.set(s.letra, { ...s, config: { ...configPadrao(s.config?.modulos?.length || 5), ...s.config }, salva: true })
  return [...por.values()].sort((a, b) => a.letra.localeCompare(b.letra))
}

// ---------- 3D ----------
const MDF = new THREE.MeshStandardMaterial({ color: '#d9c7a6', roughness: 0.78 })
const MDF_ESC = new THREE.MeshStandardMaterial({ color: '#c9b593', roughness: 0.82 })
const ACO = new THREE.MeshStandardMaterial({ color: '#1d1d1f', roughness: 0.45, metalness: 0.5 })
const FOTO = new THREE.MeshStandardMaterial({ color: '#f2d86a', roughness: 0.35 })
const COR_FAIXA: Record<CorFaixa, string> = { azul: '#73c2db', amarelo: '#f7d438' }
const CORES_PROD = ['#f2c230', '#e85d75', '#4aa3df', '#7bc96f', '#f08a3c', '#9b6ad6', '#ffffff', '#2fbfb1', '#c0392b', '#f5d6e0']
const GEO = new THREE.BoxGeometry(1, 1, 1)

function caixa(g: THREE.Object3D, mat: THREE.Material, w: number, h: number, d: number, x: number, y: number, z: number) {
  const m = new THREE.Mesh(GEO, mat); m.scale.set(w, h, d); m.position.set(x, y, z); g.add(m); return m
}
function rng(seed: number) { let s = seed % 2147483647; if (s <= 0) s += 2147483646; return () => (s = (s * 16807) % 2147483647) / 2147483647 }

/** Faixa vertical de categoria com o nome escrito de baixo para cima (como as da loja). */
function faixa(texto: string, cor: CorFaixa, alt: number) {
  const cv = document.createElement('canvas'); cv.width = 128; cv.height = 680
  const ctx = cv.getContext('2d')!
  ctx.fillStyle = COR_FAIXA[cor]; ctx.fillRect(0, 0, cv.width, cv.height)
  ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.arc(64, 60, 44, 0, Math.PI * 2); ctx.fill()
  ctx.fillStyle = COR_FAIXA[cor]; ctx.font = 'bold 34px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('yup', 64, 62)
  if (texto) {
    ctx.save(); ctx.translate(64, 400); ctx.rotate(-Math.PI / 2); ctx.fillStyle = '#ffffff'
    let tam = 64; ctx.font = `bold ${tam}px Arial`
    while (ctx.measureText(texto).width > 520 && tam > 20) { tam -= 2; ctx.font = `bold ${tam}px Arial` }
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(texto.toUpperCase(), 0, 0); ctx.restore()
  }
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace
  const m = new THREE.Mesh(new THREE.PlaneGeometry(0.13, alt), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5, side: THREE.DoubleSide }))
  m.userData.proprio = true
  return m
}

/**
 * Monta a gôndola: um grupo posicionado e girado na loja, com um subgrupo por módulo (código letra + número).
 * Cada módulo traz em userData o código e o material "placa" (faixa no piso pintada pelo indicador do mapa).
 */
export function montarGondola(gd: Gondola, corPlaca: string) {
  const c = gd.config, mm = 0.001
  const L = c.comprimento * mm, H = c.altura * mm, P = c.profundidade * mm, HT = Math.min(c.alturaTampo, c.altura - 100) * mm
  const n = c.modulos.length, T = 0.025, HB = 0.1, PC = 0.03, MW = L / n, faceD = P / 2 - PC / 2 - 0.01
  const k = Math.max(1, Math.min(4, Math.round(c.prateleiras))), zIni = HB, zFim = HT - T
  const nivel = (i: number, tot: number) => zIni + (i + 1) * (zFim - zIni) / (tot + 1)
  const raiz = new THREE.Group(); raiz.position.set(gd.x, 0, gd.z); raiz.rotation.y = gd.rotacao * Math.PI / 180
  raiz.userData = { letra: gd.letra, raiz: true }
  const modulos: THREE.Group[] = []
  const r = rng(gd.letra.charCodeAt(0) * 7919 + n)

  for (let i = 0; i < n; i++) {
    const m = c.modulos[i], cxm = -L / 2 + i * MW + MW / 2
    const corpo = new THREE.Group()
    caixa(corpo, MDF_ESC, MW, HB, P, cxm, HB / 2, 0) // base (rodapé)
    caixa(corpo, MDF_ESC, MW, zFim - zIni, PC, cxm, (zIni + zFim) / 2, 0) // painel central
    caixa(corpo, MDF, MW, T, P, cxm, HT - T / 2, 0) // tampo
    for (const s of [-1, 1]) caixa(corpo, ACO, 0.025, zFim - zIni, 0.01, -L / 2 + i * MW + (i === 0 ? 0.015 : 0), (zIni + zFim) / 2, s * (PC / 2 + 0.005)) // trilho
    if (i === n - 1) for (const s of [-1, 1]) caixa(corpo, ACO, 0.025, zFim - zIni, 0.01, L / 2 - 0.015, (zIni + zFim) / 2, s * (PC / 2 + 0.005))
    const lugares: { x: number; y: number; z: number; w: number; d: number; hmax: number }[] = []
    const ganchos: { x: number; y: number; z: number }[] = []
    for (const [lado, s] of [['a', -1], ['b', 1]] as const) {
      const tipo = m[lado]
      let zs: number[] = [], zb: number[] = []
      if (tipo === 'prateleiras') zs = Array.from({ length: k }, (_, j) => nivel(j, k))
      else if (tipo === 'ganchos') zb = [0, 1, 2].map(j => zIni + 0.33 + j * (zFim - zIni - 0.5) / 2)
      else { const meio = zIni + (zFim - zIni) * 0.45; zs = [zIni + (meio - zIni) * 0.5, meio]; zb = [meio + (zFim - meio) * 0.38, meio + (zFim - meio) * 0.8] }
      const zc = s * (PC / 2 + faceD / 2)
      lugares.push({ x: cxm, y: HB, z: zc, w: MW - 0.08, d: faceD - 0.06, hmax: Math.min(0.3, (zs[0] ?? zFim) - HB - 0.04) }) // base
      zs.forEach((y, j) => {
        caixa(corpo, MDF, MW - 0.04, T, faceD, cxm, y, zc)
        const prox = zs[j + 1] ?? (zb[0] !== undefined ? zb[0] - 0.25 : zFim)
        lugares.push({ x: cxm, y: y + T / 2, z: zc, w: MW - 0.1, d: faceD - 0.08, hmax: Math.max(0.08, Math.min(0.3, prox - y - 0.06)) })
      })
      for (const y of zb) {
        caixa(corpo, ACO, MW - 0.06, 0.02, 0.02, cxm, y, s * (PC / 2 + 0.02))
        const nh = Math.max(2, Math.floor((MW - 0.12) / 0.14))
        for (let h = 0; h < nh; h++) ganchos.push({ x: cxm - (MW - 0.12) / 2 + (h + 0.5) * (MW - 0.12) / nh, y: y - 0.01, z: s })
      }
    }
    produtos(corpo, lugares, gd.letra.charCodeAt(0) * 131 + i * 17)
    if (ganchos.length) {
      const haste = new THREE.InstancedMesh(GEO, ACO, ganchos.length), pac = new THREE.InstancedMesh(GEO, new THREE.MeshStandardMaterial({ roughness: 0.6 }), ganchos.length)
      const mt = new THREE.Matrix4(), cor = new THREE.Color()
      ganchos.forEach((g, j) => {
        mt.makeScale(0.006, 0.006, 0.18); mt.setPosition(g.x, g.y, g.z * (PC / 2 + 0.03 + 0.09)); haste.setMatrixAt(j, mt)
        mt.makeScale(0.09, 0.15, 0.025); mt.setPosition(g.x, g.y - 0.09, g.z * (PC / 2 + 0.03 + 0.14)); pac.setMatrixAt(j, mt)
        pac.setColorAt(j, cor.set(CORES_PROD[Math.floor(r() * CORES_PROD.length)]))
      })
      corpo.add(haste, pac)
    }
    // Cabeceiras e pontas ficam no primeiro e no último módulo.
    for (const s of [-1, 1] as const) {
      if ((s < 0 && i !== 0) || (s > 0 && i !== n - 1)) continue
      const xf = s * (L / 2 + T)
      caixa(corpo, MDF, T, H, P, s * (L / 2 + T / 2), H / 2, 0) // cabeceira
      caixa(corpo, FOTO, 0.006, 0.29, 0.4, xf + s * 0.003, H - 0.19, 0) // placa com foto
      for (const [lado, zs] of [['A', -1], ['B', 1]] as const) {
        const txt = lado === 'A' ? c.categoriaA : c.categoriaB, cor = lado === 'A' ? c.corA : c.corB
        const f = faixa(txt, cor, 0.7); f.position.set(s * (L / 2 + T - 0.065 + 0.04), H + 0.06 - 0.35, zs * (P / 2 + 0.012))
        f.rotation.y = zs < 0 ? Math.PI : 0; corpo.add(f)
      }
      const ponta = s < 0 ? c.pontaInicio : c.pontaFim
      if (ponta) {
        const PD = 0.3, PW = P - 0.14, topo = H - 0.38
        caixa(corpo, MDF_ESC, PD + 0.02, HB, P - 0.1, xf + s * (PD + 0.02) / 2, HB / 2, 0)
        for (let j = 1; j <= 4; j++) caixa(corpo, MDF, PD, T, PW, xf + s * PD / 2, HB + j * (topo - HB) / 4 - T / 2, 0)
        for (const y of [-1, 1]) caixa(corpo, ACO, 0.01, topo - HB, 0.025, xf + s * 0.005, (HB + topo) / 2, y * (PW / 2 - 0.09))
        // Na ponta a prateleira é mais funda (em z) que larga (em x): duas fileiras de produtos por prateleira.
        produtos(corpo, [1, 2, 3, 4].flatMap(j => [-1, 1].map(q => ({ x: xf + s * PD / 2, y: HB + j * (topo - HB) / 4, z: q * PW / 4, w: PD - 0.06, d: 0.22, hmax: Math.min(0.25, (topo - HB) / 4 - 0.05) }))), gd.letra.charCodeAt(0) + s * 3)
      }
    }
    // Faixa no piso pintada pelo indicador do mapa.
    const placa = new THREE.MeshStandardMaterial({ color: corPlaca, roughness: 0.5 })
    const piso = new THREE.Mesh(new THREE.PlaneGeometry(MW, P + 0.5), placa); piso.rotation.x = -Math.PI / 2; piso.position.set(cxm, 0.006, 0); piso.userData.chao = true
    const mod = new THREE.Group(); mod.add(corpo, piso)
    mod.userData = { letra: gd.letra, gondola: `${gd.letra}${i + 1}`, placa, centro: new THREE.Vector3(cxm, H + 0.45, 0) }
    raiz.add(mod); modulos.push(mod)
  }
  return { raiz, modulos }
}

/** Libera geometrias e materiais próprios de uma gôndola (os compartilhados ficam). */
export function liberarGondola(raiz: THREE.Object3D) {
  raiz.traverse(o => {
    const m = o as THREE.Mesh
    if (m.geometry && m.geometry !== GEO && !(o as THREE.Sprite).isSprite) m.geometry.dispose() // sprites dividem a geometria
    const mats = (Array.isArray(m.material) ? m.material : m.material ? [m.material] : []) as THREE.MeshStandardMaterial[]
    for (const mt of mats) if (![MDF, MDF_ESC, ACO, FOTO].includes(mt)) { mt.map?.dispose(); mt.dispose() }
  })
}

/** Arquivo .glb da gôndola (para outros programas 3D), sem a faixa do piso. */
export async function glbDaGondola(gd: Gondola) {
  const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js')
  const { raiz } = montarGondola({ ...gd, x: 0, z: 0, rotacao: 0 }, '#ffffff')
  raiz.traverse(o => { if (o.userData.chao) o.visible = false })
  const cena = new THREE.Scene(); cena.add(raiz)
  const buf = await new GLTFExporter().parseAsync(cena, { binary: true, onlyVisible: true }) as ArrayBuffer
  liberarGondola(raiz)
  return new Blob([buf], { type: 'model/gltf-binary' })
}
