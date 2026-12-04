// Móveis da loja em 3D, no estilo das fotos da Yup: gôndolas de madeira clara com prateleiras (ilhas com frente e
// costas, divisória no meio e placas nas pontas), paredes com nichos, pallets com sacarias e balcões. Cada móvel é um
// grupo com o código do módulo; o indicador do mapa pinta as placas e a faixa do topo (material "placa").
import * as THREE from 'three'
import { type Bloco, ESCALA } from './mapaLayout'

const MADEIRA = new THREE.MeshStandardMaterial({ color: '#d8c4a4', roughness: 0.8 })
const MADEIRA_ESC = new THREE.MeshStandardMaterial({ color: '#b9a383', roughness: 0.85 })
const RODAPE = new THREE.MeshStandardMaterial({ color: '#8f7d63', roughness: 0.9 })
const CORES_PROD = ['#f2c230', '#e85d75', '#4aa3df', '#7bc96f', '#f08a3c', '#9b6ad6', '#ffffff', '#2fbfb1', '#c0392b', '#f5d6e0', '#6c7a89', '#e8e04a']

// Pseudo-aleatório determinístico (o mesmo módulo sempre com os mesmos produtos).
function rng(seed: number) { let s = seed % 2147483647; if (s <= 0) s += 2147483646; return () => (s = (s * 16807) % 2147483647) / 2147483647 }

function caixa(g: THREE.Group, mat: THREE.Material, w: number, h: number, d: number, x: number, y: number, z: number) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(x, y, z); g.add(m); return m
}

/** Produtos nas prateleiras: caixinhas coloridas (uma InstancedMesh por móvel). */
export function produtos(g: THREE.Group, lugares: { x: number; y: number; z: number; w: number; d: number; hmax: number }[], seed: number) {
  const r = rng(seed), itens: { x: number; y: number; z: number; w: number; h: number; d: number; c: string }[] = []
  for (const l of lugares) {
    let x = l.x - l.w / 2 + 0.03
    while (x < l.x + l.w / 2 - 0.08) {
      const w = 0.08 + r() * 0.14, h = Math.min(l.hmax, 0.1 + r() * 0.22)
      if (r() > 0.12) itens.push({ x: x + w / 2, y: l.y + h / 2, z: l.z, w, h, d: l.d * (0.6 + r() * 0.3), c: CORES_PROD[Math.floor(r() * CORES_PROD.length)] })
      x += w + 0.02
    }
  }
  if (!itens.length) return
  const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ roughness: 0.6 }), itens.length)
  const m = new THREE.Matrix4(), c = new THREE.Color()
  itens.forEach((it, i) => { m.makeScale(it.w, it.h, it.d); m.setPosition(it.x, it.y, it.z); inst.setMatrixAt(i, m); inst.setColorAt(i, c.set(it.c)) })
  g.add(inst)
}

/** Ilha: frente e costas com 4 níveis + topo, divisória central, laterais com placa colorida (ponta de gôndola). */
function ilha(L: number, D: number, alt: number, placa: THREE.Material, seed: number) {
  const g = new THREE.Group(), niveis = [0.14, 0.48, 0.82, 1.16]
  caixa(g, RODAPE, L, 0.1, D, 0, 0.05, 0)
  caixa(g, MADEIRA_ESC, L, alt, 0.03, 0, alt / 2, 0)
  for (const y of niveis) for (const s of [-1, 1]) caixa(g, MADEIRA, L - 0.04, 0.025, D / 2 - 0.03, 0, y, s * (D / 4 + 0.01))
  caixa(g, MADEIRA, L + 0.04, 0.035, D + 0.04, 0, alt, 0) // tampo (nível 5)
  for (const s of [-1, 1]) {
    caixa(g, MADEIRA, 0.035, alt, D, s * L / 2, alt / 2, 0)
    caixa(g, placa, 0.04, 0.42, Math.min(D * 0.55, 0.35), s * (L / 2 + 0.03), alt + 0.12, 0) // placa da ponta
    caixa(g, placa, L * 0.98, 0.05, 0.012, 0, alt - 0.03, s * (D / 2 + 0.006)) // faixa do topo
  }
  const lug = niveis.flatMap(y => [-1, 1].map(s => ({ x: 0, y: y + 0.013, z: s * (D / 4 + 0.01), w: L - 0.1, d: D / 2 - 0.08, hmax: 0.3 })))
  lug.push({ x: 0, y: alt + 0.018, z: 0, w: L * 0.7, d: D * 0.7, hmax: 0.22 })
  produtos(g, lug, seed)
  return g
}

/** Gôndola de parede: costas encostadas, 4 níveis + topo, nichos (divisórias) a cada ~45 cm. Frente para +z. */
function paredeGondola(L: number, D: number, alt: number, placa: THREE.Material, seed: number) {
  const g = new THREE.Group(), niveis = [0.14, 0.52, 0.9, 1.28, 1.66].filter(y => y < alt - 0.1)
  caixa(g, RODAPE, L, 0.1, D, 0, 0.05, 0)
  caixa(g, MADEIRA_ESC, L, alt, 0.03, 0, alt / 2, -D / 2 + 0.015)
  for (const y of niveis) caixa(g, MADEIRA, L, 0.025, D - 0.03, 0, y, 0.015)
  caixa(g, MADEIRA, L, 0.035, D, 0, alt, 0)
  const nichos = Math.max(1, Math.round(L / 0.45))
  for (let i = 0; i <= nichos; i++) caixa(g, MADEIRA, 0.025, alt, D - 0.03, -L / 2 + i * L / nichos, alt / 2, 0.015)
  caixa(g, placa, L * 0.98, 0.07, 0.012, 0, alt - 0.04, D / 2 + 0.006)
  const lug: { x: number; y: number; z: number; w: number; d: number; hmax: number }[] = []
  for (let i = 0; i < nichos; i++) for (const y of niveis) lug.push({ x: -L / 2 + (i + 0.5) * L / nichos, y: y + 0.013, z: 0.03, w: L / nichos - 0.04, d: D - 0.12, hmax: 0.3 })
  produtos(g, lug, seed)
  return g
}

/** Pallets com sacarias. */
function pallet(L: number, D: number, placa: THREE.Material, seed: number) {
  const g = new THREE.Group(), r = rng(seed)
  caixa(g, RODAPE, L, 0.14, D, 0, 0.07, 0)
  const cols = Math.max(1, Math.round(L / 0.5)), lins = Math.max(1, Math.round(D / 0.4))
  for (let i = 0; i < cols; i++) for (let j = 0; j < lins; j++) {
    const altura = 0.2 + r() * 0.5, cor = CORES_PROD[Math.floor(r() * CORES_PROD.length)]
    caixa(g, new THREE.MeshStandardMaterial({ color: cor, roughness: 0.7 }), L / cols - 0.06, altura, D / lins - 0.06, -L / 2 + (i + 0.5) * L / cols, 0.14 + altura / 2, -D / 2 + (j + 0.5) * D / lins)
  }
  caixa(g, placa, 0.04, 0.5, 0.3, -L / 2 - 0.05, 0.9, 0)
  return g
}

/** Balcão (checkout, farmácia, cafeteria, itens de luxo). */
function balcao(L: number, D: number, alt: number, placa: THREE.Material, seed: number, comProdutos: boolean) {
  const g = new THREE.Group()
  caixa(g, MADEIRA_ESC, L, alt - 0.04, D, 0, (alt - 0.04) / 2, 0)
  caixa(g, MADEIRA, L + 0.04, 0.04, D + 0.04, 0, alt, 0)
  caixa(g, placa, L * 0.96, 0.12, 0.012, 0, alt - 0.15, D / 2 + 0.006)
  caixa(g, placa, L * 0.96, 0.12, 0.012, 0, alt - 0.15, -D / 2 - 0.006)
  if (comProdutos) produtos(g, [{ x: 0, y: alt + 0.02, z: 0, w: L * 0.8, d: D * 0.6, hmax: 0.2 }], seed)
  return g
}

const PAREDE_FUNDO = new Set(['M', 'L', 'G', 'F', 'C']), PAREDE_DIR = new Set(['A', 'B']), PAREDE_FRENTE = new Set(['J'])
const ILHAS = new Set(['P', 'N', 'K', 'H', 'E'])

/** Monta o móvel de um bloco do desenho, já posicionado na loja. */
export function montarMovel(b: Bloco, codigo: string, corPlaca: string, cx: (px: number) => number, cz: (py: number) => number, seed: number) {
  const placa = new THREE.MeshStandardMaterial({ color: corPlaca, roughness: 0.5 })
  const W = b.w * ESCALA, D = b.h * ESCALA
  let g: THREE.Group, giro = 0
  if (ILHAS.has(b.letra)) g = W >= D ? ilha(W, D, b.alt, placa, seed) : ((giro = Math.PI / 2), ilha(D, W, b.alt, placa, seed))
  else if (PAREDE_FUNDO.has(b.letra)) g = paredeGondola(W, D, b.alt, placa, seed)
  else if (PAREDE_DIR.has(b.letra)) { g = paredeGondola(D, W, b.alt, placa, seed); giro = -Math.PI / 2 }
  else if (PAREDE_FRENTE.has(b.letra)) { g = paredeGondola(W, D, b.alt, placa, seed); giro = Math.PI }
  else if (b.letra === 'D') g = pallet(W, D, placa, seed)
  else g = W >= D ? balcao(W, D, b.alt, placa, seed, b.letra !== 'R') : ((giro = Math.PI / 2), balcao(D, W, b.alt, placa, seed, b.letra !== 'R'))
  g.rotation.y = giro
  g.position.set(cx(b.x + b.w / 2), 0, cz(b.y + b.h / 2))
  // Faixa colorida no piso em volta do móvel (como os blocos do desenho da loja): mostra o indicador de longe.
  const piso = new THREE.Mesh(new THREE.PlaneGeometry(W + 0.5, D + 0.5), placa); piso.rotation.x = -Math.PI / 2
  piso.position.set(cx(b.x + b.w / 2), 0.006, cz(b.y + b.h / 2)); piso.userData.chao = true
  const tudo = new THREE.Group(); tudo.add(g, piso)
  tudo.userData = { letra: b.letra, gondola: codigo, placa }
  return tudo
}
