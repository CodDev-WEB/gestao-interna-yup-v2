// Planta da Yup Petstore (desenho da loja), em pixels do desenho: 1 px ≈ 2,5 cm. Cada gôndola tem a letra do mapa,
// os setores comerciais que vende e a altura (metros) usada no 3D.

export type Zona = { letra: string; nome: string; cor: string; setores: string[] }
export type Bloco = { letra: string; x: number; y: number; w: number; h: number; alt: number; poligono?: [number, number][] }

export const ESCALA = 0.025 // metros por pixel do desenho

export const ZONAS: Record<string, Zona> = {
  A: { letra: 'A', nome: 'Rações para cães (sacaria de 7,5 kg a 20 kg)', cor: '#3aa7e8', setores: ['Rações / Alimentação'] },
  B: { letra: 'B', nome: 'Rações para gatos (sacaria de 7,5 kg a 20 kg)', cor: '#1d5fd1', setores: ['Rações / Alimentação'] },
  C: { letra: 'C', nome: 'Areias diversas (pacote de 2 a 4 kg e sacaria de 10 a 20 kg)', cor: '#b8650f', setores: ['Areias / Banheiro para Gatos'] },
  D: { letra: 'D', nome: 'Rações para cães e gatos (pallets)', cor: '#f5c84c', setores: ['Rações / Alimentação'] },
  E: { letra: 'E', nome: 'Rações para cães, gatos e roedores; brinquedos de roedores', cor: '#4f9a1c', setores: ['Rações / Alimentação', 'Produtos para Roedores'] },
  F: { letra: 'F', nome: 'Produtos para jardinagem', cor: '#4f9a1c', setores: ['Jardinagem'] },
  G: { letra: 'G', nome: 'Caixas de areia, brinquedos e comedouros', cor: '#f59a1b', setores: ['Areias / Banheiro para Gatos', 'Brinquedos / Arranhadores', 'Comedouros / Bebedouros'] },
  H: { letra: 'H', nome: 'Rações para cães e gatos (pacotes de 0,4 a 3 kg e sachês)', cor: '#f59a1b', setores: ['Rações / Alimentação'] },
  I: { letra: 'I', nome: 'Farmácia: medicamentos diversos', cor: '#e2187a', setores: ['Farmácia / Medicamentos'] },
  J: { letra: 'J', nome: 'Produtos para transporte de pets e higiene', cor: '#f3c11c', setores: ['Transporte', 'Higiene / Beleza'] },
  K: { letra: 'K', nome: 'Pós-cirúrgicos, higiene, beleza, comedouros, focinheiras e coleiras', cor: '#9b59d6', setores: ['Higiene / Beleza', 'Comedouros / Bebedouros', 'Acessórios / Passeio'] },
  L: { letra: 'L', nome: 'Coleiras diversas, peitorais e itens de segurança', cor: '#6d22b0', setores: ['Acessórios / Passeio'] },
  M: { letra: 'M', nome: 'Camas', cor: '#17a5a5', setores: ['Camas / Conforto'] },
  N: { letra: 'N', nome: 'Guias, peitorais, petiscos, higiene, beleza e transporte', cor: '#1563d6', setores: ['Acessórios / Passeio', 'Petiscos', 'Higiene / Beleza', 'Transporte'] },
  O: { letra: 'O', nome: 'Itens de luxo', cor: '#f0501e', setores: [] },
  P: { letra: 'P', nome: 'Brinquedos, peitorais, roupas para pet e aquário', cor: '#26b9c9', setores: ['Brinquedos / Arranhadores', 'Vestuário', 'Aquarismo', 'Acessórios / Passeio'] },
  Q: { letra: 'Q', nome: 'Checkouts, petiscos, sachês, frios e congelados', cor: '#ef6fae', setores: ['Checkout', 'Petiscos'] },
  R: { letra: 'R', nome: 'Cafeteria', cor: '#3f8f22', setores: [] },
}

const ilhas = (letra: string, x: number, w: number, linhas: number[]): Bloco[] => linhas.map(y => ({ letra, x, y, w, h: 30, alt: 1.5 }))
const Y = [80, 130, 180, 231, 281]

export const BLOCOS: Bloco[] = [
  // Parede do fundo
  { letra: 'M', x: 400, y: 18, w: 140, h: 37, alt: 2 }, { letra: 'M', x: 553, y: 18, w: 147, h: 37, alt: 2 },
  { letra: 'L', x: 713, y: 18, w: 150, h: 37, alt: 2 }, { letra: 'G', x: 876, y: 18, w: 148, h: 37, alt: 2 },
  { letra: 'F', x: 1037, y: 18, w: 134, h: 37, alt: 2 }, { letra: 'C', x: 1184, y: 18, w: 132, h: 37, alt: 2 },
  // Parede da direita
  { letra: 'B', x: 1316, y: 20, w: 72, h: 117, alt: 2.2 }, { letra: 'A', x: 1316, y: 137, w: 72, h: 113, alt: 2.2 },
  // Ilhas
  ...ilhas('P', 425, 95, Y.slice(0, 4)), ...ilhas('N', 562, 115, Y), ...ilhas('K', 715, 135, Y), ...ilhas('H', 887, 125, Y), ...ilhas('E', 1047, 115, Y.slice(0, 4)),
  // Pallets
  { letra: 'D', x: 1215, y: 85, w: 75, h: 248, alt: 0.8, poligono: [[1215, 85], [1290, 85], [1290, 333], [1215, 302]] },
  // Checkouts
  { letra: 'Q', x: 340, y: 60, w: 28, h: 77, alt: 1 }, { letra: 'Q', x: 247, y: 118, w: 80, h: 30, alt: 1 }, { letra: 'Q', x: 305, y: 148, w: 28, h: 57, alt: 1 },
  { letra: 'Q', x: 305, y: 183, w: 100, h: 23, alt: 1 }, { letra: 'Q', x: 382, y: 100, w: 26, h: 105, alt: 1 },
  // Frente da loja
  { letra: 'R', x: 230, y: 328, w: 73, h: 80, alt: 1.1 },
  { letra: 'O', x: 330, y: 365, w: 110, h: 43, alt: 1.6 }, { letra: 'O', x: 438, y: 318, w: 30, h: 90, alt: 1.8 },
  ...[0, 1, 2, 3, 4, 5].map(i => ({ letra: 'J', x: 487 + i * 67, y: 368, w: 67, h: 40, alt: 1.8 })),
  { letra: 'I', x: 918, y: 328, w: 197, h: 80, alt: 1.3 },
]

// Contorno da loja (piso) e da ala dos fundos (banheiros, despensa, copa e Pet Park), em pixels do desenho.
export const PISO: [number, number][] = [[190, 15], [1390, 15], [1390, 410], [190, 410]]
export const ALA: [number, number][] = [[1115, 388], [1358, 388], [1352, 612], [1212, 800]]
export const AREAS_FIXAS: { nome: string; x: number; y: number; cor: string }[] = [
  { nome: 'Pet Park', x: 1280, y: 520, cor: '#9fd77a' }, { nome: 'WC', x: 1155, y: 420, cor: '#7cc0f0' }, { nome: 'Despensa', x: 1170, y: 480, cor: '#5fc6c6' },
  { nome: 'WC', x: 1185, y: 545, cor: '#f08dc0' }, { nome: 'Copa / Reunião', x: 1205, y: 640, cor: '#a07ad0' }, { nome: 'Entrada', x: 200, y: 248, cor: '#ffffff' },
  { nome: 'Depósito', x: 1460, y: 200, cor: '#c9c9c9' }, { nome: 'Estacionamento', x: 100, y: 200, cor: '#c9c9c9' },
]

// ---------- Prateleiras ----------
// Código de cada módulo do desenho: letra + número na ordem da planta (H1, H2…). Prateleira = módulo + lado + nível:
// ilhas: frente e costas com 4 níveis (F1–F4, C1–C4), topo único (T5) e laterais só para pendurar (LE, LD);
// paredes: frente com 4 níveis e topo (T5); pallets, checkouts, farmácia, luxo e cafeteria: posição única (U).
export const ILHAS = new Set(['P', 'N', 'K', 'H', 'E']), UNICOS = new Set(['D', 'Q', 'I', 'O', 'R'])
export function codigoBloco(i: number) { const b = BLOCOS[i]; return `${b.letra}${BLOCOS.slice(0, i + 1).filter(x => x.letra === b.letra).length}` }
export const CODIGOS = BLOCOS.map((_, i) => codigoBloco(i))

export type PratPadrao = { codigo: string; gondola: string; letra: string; lado: 'frente' | 'costas' | 'topo' | 'lateral_esq' | 'lateral_dir' | 'unico'; nivel: number | null; tipo: 'nivel' | 'gancheira' | 'unico' }
export function prateleirasPadrao(): PratPadrao[] {
  const out: PratPadrao[] = []
  BLOCOS.forEach((b, i) => {
    const g = CODIGOS[i], add = (suf: string, lado: PratPadrao['lado'], nivel: number | null, tipo: PratPadrao['tipo']) => out.push({ codigo: `${g}-${suf}`, gondola: g, letra: b.letra, lado, nivel, tipo })
    if (UNICOS.has(b.letra)) { add('U', 'unico', null, 'unico'); return }
    for (let n = 1; n <= 4; n++) add(`F${n}`, 'frente', n, 'nivel')
    if (ILHAS.has(b.letra)) for (let n = 1; n <= 4; n++) add(`C${n}`, 'costas', n, 'nivel')
    add('T5', 'topo', 5, 'nivel')
    // Ilha = uma gôndola por letra: a lateral esquerda fica no primeiro módulo e a direita no último (as pontas).
    if (ILHAS.has(b.letra)) {
      const num = Number(g.slice(1)), tot = BLOCOS.filter(x => x.letra === b.letra).length
      if (num === 1) add('LE', 'lateral_esq', null, 'gancheira')
      if (num === tot) add('LD', 'lateral_dir', null, 'gancheira')
    }
  })
  return out
}
