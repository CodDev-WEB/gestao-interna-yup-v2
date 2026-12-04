// Mapa 3D da loja: cada gôndola do desenho da loja, ligada aos setores comerciais que vende e pintada pelo número
// escolhido (venda, margem, estoque parado, validade, em falta, quanto o estoque dura). Clique numa gôndola para ver
// os números dela. Carregada à parte (three.js só baixa nesta tela).
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { useApi } from '../api'
import { brl, dec, int, pct } from '../format'
import { api, ApiError } from '../api'
import { ALA, AREAS_FIXAS, BLOCOS, CODIGOS, ESCALA, ILHAS, PISO, ZONAS, type Zona } from '../mapaLayout'
import { MovPrateleiras, PainelPrateleiras } from '../Prateleiras'
import { montarMovel } from '../mobiliario'
import { type Gondola, configPadrao, glbDaGondola, gondolasPadrao, juntarGondolas, liberarGondola, montarGondola, NOME_TIPO, RESERVADAS } from '../gondola3d'
import { MontarGondola } from '../MontarGondola'
import { ErrorState, Loading, PageHead, useParam } from '../ui'

type Setor = { setor: string; receita: number; lucro: number; margem_pct: number | null; unidades: number; estoque: number; itens_estoque: number; parado: number; itens_parados: number; parado_pct: number | null; em_falta: number; validade: number; vencido: number; lotes_validade: number; cobertura_dias: number | null }
type Resp = { de: string; ate: string; dias: number; setores: Setor[] }
type Modo = 'mapa' | 'prateleiras' | 'venda' | 'margem' | 'parado' | 'validade' | 'falta' | 'cobertura'
type Resumo = { gondolas: { gondola: string; prateleiras: number; produtos: number; unidades: number; valor: number; zerados: number; baixos: number }[]; total_prateleiras: number }
type Zn = { letra: string; receita: number; lucro: number; custo: number; estoque: number; parado: number; validade: number; falta: number; margem: number | null; cobertura: number | null; setores: Setor[] }

const MODOS: { id: Modo; nome: string; bom: 'alto' | 'baixo'; fmt: (z: Zn) => string; val: (z: Zn) => number | null }[] = [
  { id: 'mapa', nome: 'Cores do mapa', bom: 'alto', fmt: () => '', val: () => null },
  { id: 'prateleiras', nome: 'Prateleiras (reposição)', bom: 'alto', fmt: () => '', val: () => null },
  { id: 'venda', nome: 'Venda', bom: 'alto', fmt: z => brl(z.receita), val: z => z.receita },
  { id: 'margem', nome: 'Margem', bom: 'alto', fmt: z => pct(z.margem), val: z => z.margem },
  { id: 'parado', nome: 'Estoque parado', bom: 'baixo', fmt: z => brl(z.parado), val: z => z.parado },
  { id: 'validade', nome: 'Validade (até 30 dias)', bom: 'baixo', fmt: z => brl(z.validade), val: z => z.validade },
  { id: 'falta', nome: 'Produtos em falta', bom: 'baixo', fmt: z => `${int(Math.round(z.falta))} itens`, val: z => z.falta },
  { id: 'cobertura', nome: 'Quanto o estoque dura', bom: 'baixo', fmt: z => (z.cobertura === null ? '—' : `${int(z.cobertura)} dias`), val: z => z.cobertura },
]

// Escala de cor: verde (bom) → amarelo → vermelho (ruim).
function corEscala(t: number) { const c = new THREE.Color(); c.setHSL((1 - Math.max(0, Math.min(1, t))) * 0.33, 0.75, 0.5); return c }
const SEM_DADO = new THREE.Color('#c8cdd2')
const cx = (px: number) => (px - 790) * ESCALA, cz = (py: number) => (py - 212) * ESCALA
// Gôndola criada pelo usuário com letra que não está no desenho da loja: sem setor comercial, cor neutra.
const COR_NOVA = '#7a8a99'
const zonaDe = (l: string, nome?: string | null): Zona => ZONAS[l] ?? { letra: l, nome: nome || `Gôndola ${l}`, cor: COR_NOVA, setores: [] }
const LETRAS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')
type Edicao = { gd: Gondola; nova: boolean }
type GondolaApi = Omit<Gondola, 'salva'>

function rotulo(texto: string, cor = '#17283b', fundo = 'rgba(255,255,255,0.92)', tam = 64) {
  const cv = document.createElement('canvas'), ctx = cv.getContext('2d')!
  ctx.font = `bold ${tam}px Arial`; const w = Math.ceil(ctx.measureText(texto).width) + tam * 0.6
  cv.width = w; cv.height = tam * 1.4
  ctx.fillStyle = fundo; ctx.beginPath(); ctx.roundRect(0, 0, w, cv.height, tam * 0.3); ctx.fill()
  ctx.font = `bold ${tam}px Arial`; ctx.fillStyle = cor; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(texto, w / 2, cv.height / 2)
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(cv), depthTest: false }))
  const k = 0.45 / tam * 64; sp.scale.set(w / cv.height * k, k, 1); sp.renderOrder = 10
  return sp
}

type Montada = { json: string; raiz: THREE.Group; modulos: THREE.Group[] }

function Cena({ cores, sel, onSel, vista, gondolas }: { cores: Record<string, THREE.Color>; sel: string | null; onSel: (l: string | null) => void; vista: '3d' | 'cima'; gondolas: Gondola[] }) {
  const ref = useRef<HTMLDivElement>(null)
  const estado = useRef<{ scene: THREE.Scene; fixos: THREE.Group[]; gond: Map<string, Montada>; moveis: THREE.Group[]; contorno: THREE.Box3Helper; cam: THREE.PerspectiveCamera; ctl: OrbitControls } | null>(null)
  const onSelRef = useRef(onSel); onSelRef.current = onSel
  const [versao, setVersao] = useState(0)

  useEffect(() => {
    const el = ref.current!; const W = el.clientWidth, H = el.clientHeight
    const renderer = new THREE.WebGLRenderer({ antialias: true }); renderer.setPixelRatio(Math.min(2, window.devicePixelRatio)); renderer.setSize(W, H); el.appendChild(renderer.domElement)
    const scene = new THREE.Scene(); scene.background = new THREE.Color('#e9ecee')
    const cam = new THREE.PerspectiveCamera(45, W / H, 0.1, 200); const k0 = Math.max(1, 1.5 / (W / H)); cam.position.set(0, 22 * k0, 20 * k0)
    const ctl = new OrbitControls(cam, renderer.domElement); ctl.target.set(0, 0, 1); ctl.maxPolarAngle = Math.PI / 2.1; ctl.minDistance = 5; ctl.maxDistance = 60; ctl.enableDamping = true
    scene.add(new THREE.HemisphereLight('#ffffff', '#8d8a84', 1.6)); const sol = new THREE.DirectionalLight('#ffffff', 1.4); sol.position.set(-8, 20, 10); scene.add(sol); const sol2 = new THREE.DirectionalLight('#ffffff', 0.5); sol2.position.set(10, 12, -8); scene.add(sol2)
    const forma = (pts: [number, number][]) => { const s = new THREE.Shape(); pts.forEach(([x, y], i) => (i ? s.lineTo(cx(x), cz(y)) : s.moveTo(cx(x), cz(y)))); return s }
    const piso = new THREE.Mesh(new THREE.ShapeGeometry(forma(PISO)), new THREE.MeshStandardMaterial({ color: '#b3aa9c', roughness: 0.55 })); piso.rotation.x = Math.PI / 2; scene.add(piso)
    const ala = new THREE.Mesh(new THREE.ShapeGeometry(forma(ALA)), new THREE.MeshLambertMaterial({ color: '#e3ecd9' })); ala.rotation.x = Math.PI / 2; ala.position.y = 0.001; scene.add(ala)
    // Paredes (com a porta à esquerda)
    // Paredes do fundo e da direita altas; frente, esquerda e ala baixas, para não tapar as gôndolas.
    const parede = (x1: number, y1: number, x2: number, y2: number, alt = 2.6) => { const dx = cx(x2) - cx(x1), dz = cz(y2) - cz(y1), len = Math.hypot(dx, dz); const m = new THREE.Mesh(new THREE.BoxGeometry(len, alt, 0.15), new THREE.MeshStandardMaterial({ color: '#8e979b', roughness: 0.9 })); m.position.set((cx(x1) + cx(x2)) / 2, alt / 2, (cz(y1) + cz(y2)) / 2); m.rotation.y = -Math.atan2(dz, dx); scene.add(m) }
    parede(190, 15, 1390, 15, 3.2); parede(1390, 15, 1390, 410, 3.2); parede(190, 15, 190, 222, 0.3); parede(190, 275, 190, 410, 0.3); parede(190, 410, 1115, 410, 0.3)
    for (let i = 0; i < ALA.length; i++) { const [a, b] = [ALA[i], ALA[(i + 1) % ALA.length]]; if (i !== 0) parede(a[0], a[1], b[0], b[1], 0.3) }
    for (const a of AREAS_FIXAS) { const r = rotulo(a.nome, '#2b3a42', 'rgba(255,255,255,0.75)', 40); r.position.set(cx(a.x), 0.4, cz(a.y)); scene.add(r) }
    // Móveis (gôndolas, paredes com nichos, pallets e balcões), cada um com o código do módulo
    // As ilhas (P, N, K, H, E) não entram aqui: são gôndolas montáveis, desenhadas pelo efeito abaixo.
    const fixos: THREE.Group[] = []
    BLOCOS.forEach((b, bi) => {
      if (ILHAS.has(b.letra)) return
      const g = montarMovel(b, CODIGOS[bi], ZONAS[b.letra].cor, cx, cz, bi * 7919 + 13); scene.add(g); fixos.push(g)
      const r = rotulo(CODIGOS[bi], '#17283b', 'rgba(255,255,255,0.92)', 48); r.position.set(cx(b.x + b.w / 2), b.alt + 0.55, cz(b.y + b.h / 2)); scene.add(r)
    })
    const r = rotulo('Farmácia', '#ffffff', 'rgba(226,24,122,0.95)', 44); r.position.set(cx(1016), 2.0, cz(368)); scene.add(r)
    const contorno = new THREE.Box3Helper(new THREE.Box3(), new THREE.Color('#ff8a00')); contorno.visible = false; scene.add(contorno)
    estado.current = { scene, fixos, gond: new Map(), moveis: [...fixos], contorno, cam, ctl }
    // Clique
    const ray = new THREE.Raycaster(), mouse = new THREE.Vector2(); let baixo = { x: 0, y: 0 }
    const pd = (e: PointerEvent) => { baixo = { x: e.clientX, y: e.clientY } }
    const pu = (e: PointerEvent) => {
      if (Math.hypot(e.clientX - baixo.x, e.clientY - baixo.y) > 5) return // arrastou: era giro, não clique
      const rc = renderer.domElement.getBoundingClientRect(); mouse.set(((e.clientX - rc.left) / rc.width) * 2 - 1, -((e.clientY - rc.top) / rc.height) * 2 + 1)
      ray.setFromCamera(mouse, cam); const hit = ray.intersectObjects(estado.current?.moveis ?? [], true)[0]
      let o: THREE.Object3D | null = hit?.object ?? null; while (o && !o.userData.gondola) o = o.parent
      onSelRef.current(o ? o.userData.gondola : null)
    }
    renderer.domElement.addEventListener('pointerdown', pd); renderer.domElement.addEventListener('pointerup', pu)
    let raf = 0; const loop = () => { ctl.update(); renderer.render(scene, cam); raf = requestAnimationFrame(loop) }; loop()
    const ro = new ResizeObserver(() => { const w = el.clientWidth, h = el.clientHeight; renderer.setSize(w, h); cam.aspect = w / h; cam.updateProjectionMatrix() }); ro.observe(el)
    return () => { cancelAnimationFrame(raf); ro.disconnect(); ctl.dispose(); renderer.domElement.removeEventListener('pointerdown', pd); renderer.domElement.removeEventListener('pointerup', pu)
      scene.traverse(o => { const m = o as THREE.Mesh; m.geometry?.dispose(); const mat = m.material as THREE.Material | THREE.Material[] | undefined; if (Array.isArray(mat)) mat.forEach(x => x.dispose()); else mat?.dispose() })
      renderer.dispose(); el.removeChild(renderer.domElement); estado.current = null }
  }, [])

  // Gôndolas montáveis: refaz só as que mudaram (o rascunho do editor muda a cada clique).
  useEffect(() => {
    const s = estado.current; if (!s) return
    const vistas = new Set<string>()
    for (const gd of gondolas) {
      vistas.add(gd.letra)
      const json = JSON.stringify([gd.x, gd.z, gd.rotacao, gd.config, gd.nome])
      const velha = s.gond.get(gd.letra)
      if (velha?.json === json) continue
      if (velha) { s.scene.remove(velha.raiz); liberarGondola(velha.raiz) }
      const { raiz, modulos } = montarGondola(gd, zonaDe(gd.letra).cor)
      for (const m of modulos) { const rt = rotulo(m.userData.gondola, '#17283b', 'rgba(255,255,255,0.92)', 48); rt.position.copy(m.userData.centro); m.add(rt) }
      s.scene.add(raiz); raiz.updateMatrixWorld(true)
      s.gond.set(gd.letra, { json, raiz, modulos })
    }
    for (const [l, m] of s.gond) if (!vistas.has(l)) { s.scene.remove(m.raiz); liberarGondola(m.raiz); s.gond.delete(l) }
    s.moveis = [...s.fixos, ...[...s.gond.values()].flatMap(m => m.modulos)]
    setVersao(v => v + 1)
  }, [gondolas])

  // Cores (placas e faixas) e seleção (contorno amarelo)
  useEffect(() => {
    const s = estado.current; if (!s) return
    let selec: THREE.Group | null = null
    for (const g of s.moveis) {
      const l = g.userData.letra as string, cod = g.userData.gondola as string
      ;(g.userData.placa as THREE.MeshStandardMaterial).color.copy(cores[cod] ?? cores[l] ?? new THREE.Color(zonaDe(l).cor))
      if (sel && (sel === cod || (sel.length === 1 && sel === l && !selec))) selec = g
    }
    if (selec && sel && sel.length === 1) { const box = new THREE.Box3(); for (const g of s.moveis) if (g.userData.letra === sel) box.expandByObject(g.children[0]); s.contorno.box.copy(box) }
    else if (selec) s.contorno.box.setFromObject(selec.children[0])
    s.contorno.box.expandByScalar(0.12); s.contorno.visible = !!selec
  }, [cores, sel, versao])
  // Vista
  useEffect(() => {
    const s = estado.current; if (!s) return
    const k = Math.max(1, 1.5 / s.cam.aspect) // tela estreita (celular): afasta para caber a loja inteira
    if (vista === 'cima') { s.cam.position.set(0, 32 * k, 2.5); s.ctl.target.set(0, 0, 2) } else { s.cam.position.set(0, 22 * k, 20 * k); s.ctl.target.set(0, 0, 1) }
  }, [vista])

  return <div ref={ref} className="mapa-cena" role="img" aria-label="Mapa 3D da loja. Arraste para girar, use a roda do mouse ou dois dedos para aproximar e clique numa gôndola para ver os números dela. A mesma informação está na tabela abaixo." />
}

export default function MapaLoja() {
  const [modo, setModo] = useParam('cor', 'venda')
  const [dias, setDias] = useParam('dias', '30')
  const [sel, setSel] = useParam('gondola')
  const [vista, setVista] = useState<'3d' | 'cima'>('3d')
  const { data: r, error, loading, reload } = useApi<Resp>(`dash/mapa-loja?dias=${dias}`)
  const resumo = useApi<Resumo>('dash/prateleiras-resumo')
  const [mper, setMper] = useParam('mper', 'dia'), [mref, setMref] = useParam('mref')
  const letraSel = sel ? sel.charAt(0) : '', modulo = sel && sel.length > 1 ? sel : null
  const m = MODOS.find(x => x.id === modo) ?? MODOS[1]

  // Gôndolas montáveis: as salvas no banco valem; as ilhas do desenho entram como padrão até serem salvas.
  const lista = useApi<{ gondolas: GondolaApi[] }>('dash/gondolas')
  const padrao = useMemo(() => gondolasPadrao(cx, cz), [])
  const todas = useMemo(() => juntarGondolas(lista.data?.gondolas ?? [], padrao), [lista.data, padrao])
  const ativas = useMemo(() => todas.filter(g => g.ativa), [todas])
  const [edicao, setEdicao] = useState<Edicao | null>(null)
  const [salvando, setSalvando] = useState(false), [erroEd, setErroEd] = useState<string | null>(null), [aviso, setAviso] = useState<string | null>(null)
  const prontas = !!(lista.data || lista.error)
  const naCena = useMemo(() => !prontas ? [] : edicao ? [...ativas.filter(g => g.letra !== edicao.gd.letra), edicao.gd] : ativas, [prontas, ativas, edicao])
  const livres = useMemo(() => LETRAS.filter(l => !RESERVADAS.has(l) && !ativas.some(g => g.letra === l)), [ativas])
  const gdSel = letraSel ? ativas.find(g => g.letra === letraSel) ?? null : null
  // Códigos de módulo que existem agora (paredes e balcões do desenho + módulos das gôndolas montadas).
  const codigos = useMemo(() => [...CODIGOS.filter(c => !ILHAS.has(c.charAt(0))), ...ativas.flatMap(g => g.config.modulos.map((_, i) => `${g.letra}${i + 1}`))], [ativas])

  function novaGondola() {
    const letra = livres[0]
    if (!letra) { setAviso('Todas as letras livres já estão em uso.'); return }
    setErroEd(null); setAviso(null); setSel('')
    setEdicao({ nova: true, gd: { letra, nome: '', x: Math.round(cx(700) * 100) / 100, z: Math.round(cz(335) * 100) / 100, rotacao: 0, config: configPadrao(5, 5500), ativa: true, salva: false } })
  }
  async function enviar(acao: 'montar' | 'desmontar', gd: Gondola) {
    const r = await api<{ letra: string; prateleiras_ativas: number; retirado: number }>(`dash/gondolas/${acao}`, { method: 'POST', body: JSON.stringify({ letra: gd.letra, nome: gd.nome, x: gd.x, z: gd.z, rotacao: gd.rotacao, config: gd.config }) })
    lista.reload(); resumo.reload()
    return r
  }
  async function salvar() {
    if (!edicao) return
    setSalvando(true); setErroEd(null)
    try {
      const r = await enviar('montar', edicao.gd)
      setAviso(`Gôndola ${r.letra} ${edicao.nova ? 'criada' : 'montada'}: ${int(r.prateleiras_ativas)} prateleiras em uso.${r.retirado ? ` ${dec(r.retirado)} un. voltaram ao depósito.` : ''}`)
      setEdicao(null); setSel(r.letra)
    } catch (e) { setErroEd(e instanceof Error ? e.message : String(e)) } finally { setSalvando(false) }
  }
  async function desmontar(gd: Gondola) {
    if (!confirm(`Desmontar a gôndola ${gd.letra}? Ela sai do mapa, as prateleiras dela deixam de ser usadas e o saldo que estava nelas volta para o depósito. O histórico fica guardado e dá para montar de novo depois.`)) return
    setSalvando(true); setAviso(null)
    try { const r = await enviar('desmontar', gd); setAviso(`Gôndola ${gd.letra} desmontada.${r.retirado ? ` ${dec(r.retirado)} un. voltaram ao depósito.` : ''}`); setSel('') }
    catch (e) { setAviso(e instanceof ApiError || e instanceof Error ? e.message : String(e)) } finally { setSalvando(false) }
  }
  async function baixar(gd: Gondola) {
    const url = URL.createObjectURL(await glbDaGondola(gd))
    const a = document.createElement('a'); a.href = url; a.download = `gondola-${gd.letra}.glb`; a.click()
    setTimeout(() => URL.revokeObjectURL(url), 2000)
  }

  // Cada setor é dividido em partes iguais entre as gôndolas que o vendem.
  const zonas = useMemo(() => {
    const out: Record<string, Zn> = {}
    if (!r) return out
    const porSetor = new Map(r.setores.map(s => [s.setor, s]))
    const qtas = new Map<string, number>(); for (const z of Object.values(ZONAS)) for (const s of z.setores) qtas.set(s, (qtas.get(s) ?? 0) + 1)
    for (const z of Object.values(ZONAS)) {
      const ss = z.setores.map(s => porSetor.get(s)).filter((x): x is Setor => !!x)
      const parte = (f: (s: Setor) => number) => ss.reduce((a, s) => a + f(s) / (qtas.get(s.setor) ?? 1), 0)
      const receita = parte(s => s.receita), lucro = parte(s => s.lucro), custo = receita - lucro, estoque = parte(s => s.estoque)
      out[z.letra] = { letra: z.letra, receita, lucro, custo, estoque, parado: parte(s => s.parado), validade: parte(s => s.validade + s.vencido), falta: parte(s => s.em_falta),
        margem: receita ? lucro / receita * 100 : null, cobertura: custo > 0 ? estoque / (custo / r.dias) : null, setores: ss }
    }
    return out
  }, [r])
  const cores = useMemo(() => {
    const out: Record<string, THREE.Color> = {}
    if (m.id === 'prateleiras') {
      const g = new Map((resumo.data?.gondolas ?? []).map(x => [x.gondola, x]))
      for (const c of codigos) { const x = g.get(c); out[c] = !x || !x.produtos ? SEM_DADO : x.zerados ? new THREE.Color('#e04848') : x.baixos ? new THREE.Color('#f2c230') : new THREE.Color('#3fb950') }
      return out
    }
    if (m.id === 'mapa' || !r) return out
    const vs = Object.entries(zonas).filter(([l]) => ZONAS[l].setores.length).map(([, z]) => m.val(z)).filter((v): v is number => v !== null)
    const lim = m.id === 'cobertura' ? 180 : Math.max(...vs, 0), base = m.id === 'cobertura' ? 15 : 0
    for (const [l, z] of Object.entries(zonas)) {
      const v = m.val(z)
      if (!ZONAS[l].setores.length || v === null || lim <= base) { out[l] = SEM_DADO; continue }
      const t = (v - base) / (lim - base)
      out[l] = corEscala(m.bom === 'alto' ? 1 - t : t)
    }
    return out
  }, [zonas, m, r, resumo.data, codigos])
  const z: Zn | null = !letraSel ? null : zonas[letraSel] ?? (r && gdSel ? { letra: letraSel, receita: 0, lucro: 0, custo: 0, estoque: 0, parado: 0, validade: 0, falta: 0, margem: null, cobertura: null, setores: [] } : null)
  const zn = z ? zonaDe(z.letra, gdSel?.nome) : null
  const ladoTxt = (gd: Gondola, l: 'a' | 'b') => (['prateleiras', 'ganchos', 'misto'] as const).map(t => [t, gd.config.modulos.filter(x => x[l] === t).length] as const).filter(([, n]) => n).map(([t, n]) => `${n} ${NOME_TIPO[t].toLowerCase()}`).join(', ')
  const semSetor = r?.setores.find(s => s.setor === 'Sem categoria')

  return (
    <>
      <PageHead section="LOJA" title="Mapa da loja">
        A loja em 3D, com cada gôndola pintada pelo número escolhido. Arraste para girar, use a roda do mouse (ou dois dedos) para aproximar e clique num módulo para ver os números dele e as prateleiras: o que tem em cada uma, repor, contar e retirar.
      </PageHead>
      <div className="controls">
        <div className="chips" role="group" aria-label="Pintar as gôndolas por">
          {MODOS.map(x => <button key={x.id} className="chip" aria-pressed={m.id === x.id} onClick={() => setModo(x.id)}>{x.nome}</button>)}
        </div>
        <div className="chips" role="group" aria-label="Período">
          {[['7', '7 dias'], ['30', '30 dias'], ['90', '90 dias'], ['365', '12 meses']].map(([v, n]) => <button key={v} className="chip" aria-pressed={dias === v} onClick={() => setDias(v)}>{n}</button>)}
        </div>
        {!edicao && <button type="button" className="btn" onClick={novaGondola}>+ Nova gôndola</button>}
        <div className="chips" role="group" aria-label="Vista">
          <button className="chip" aria-pressed={vista === '3d'} onClick={() => setVista('3d')}>3D</button>
          <button className="chip" aria-pressed={vista === 'cima'} onClick={() => setVista('cima')}>Vista de cima</button>
        </div>
      </div>
      {error ? <ErrorState message={error} onRetry={reload} /> : (
        <div className="mapa-grid" aria-busy={loading || undefined}>
          <div className="mapa-palco">
            <Cena cores={cores} sel={edicao ? edicao.gd.letra : sel || null} onSel={l => { if (!edicao) setSel(l ?? '') }} vista={vista} gondolas={naCena} />
            {m.id === 'prateleiras' ? <div className="mapa-legenda" aria-hidden><b style={{ color: '#e04848' }}>■</b> produto zerado <b style={{ color: '#f2c230' }}>■</b> abaixo da metade <b style={{ color: '#3fb950' }}>■</b> ok <em>cinza: sem produtos</em></div>
              : m.id !== 'mapa' && <div className="mapa-legenda" aria-hidden><span>{m.bom === 'alto' ? 'mais' : 'menos'}</span><i /><span>{m.bom === 'alto' ? 'menos' : 'mais'}</span><em>cinza: sem dado</em></div>}
          </div>
          <aside className={`aud-card mapa-painel${sel || edicao ? ' aberto' : ''}`} aria-live="polite">
            {sel && !edicao && <button type="button" className="mapa-fechar" onClick={() => setSel('')} aria-label="Fechar e voltar ao mapa">✕</button>}
            {aviso && !edicao && <p className="notice ok" role="status">{aviso}</p>}
            {edicao ? (
              <MontarGondola gd={edicao.gd} nova={edicao.nova} livres={edicao.nova ? livres : [edicao.gd.letra]} salvando={salvando} erro={erroEd}
                onChange={gd => setEdicao({ ...edicao, gd })} onSalvar={() => void salvar()} onCancelar={() => { setEdicao(null); setErroEd(null) }} />
            ) : !r ? <Loading rows={4} /> : !z || !zn ? (
              <>
                <h2>Clique numa gôndola</h2>
                <p className="hint">Período: últimos {r.dias} dias. Os números de cada setor comercial são divididos em partes iguais entre as gôndolas que o vendem.</p>
                <p className="hint">Para pôr uma gôndola nova na loja use <b>+ Nova gôndola</b>. Para trocar prateleiras por ganchos, clique na gôndola e em <b>Montar</b>.</p>
                {lista.error && <p className="notice info" role="status">{lista.error}</p>}
                {semSetor && semSetor.estoque > 0 && <p className="notice info">{brl(semSetor.estoque)} de estoque está em produtos sem setor comercial definido e não aparece em nenhuma gôndola. <Link to="/setores">Classificar produtos</Link></p>}
              </>
            ) : (
              <>
                <h2><span className="mapa-letra" style={{ background: zn.cor }}>{modulo ?? z.letra}</span> {zn.nome}</h2>
                {gdSel && (
                  <div className="gd-resumo">
                    <p className="hint">Gôndola {gdSel.letra}: {gdSel.config.modulos.length} módulos, {dec(gdSel.config.comprimento / 1000)} m. Lado A: {ladoTxt(gdSel, 'a')}. Lado B: {ladoTxt(gdSel, 'b')}.</p>
                    <div className="gd-botoes">
                      <button type="button" className="btn" disabled={salvando} onClick={() => { setErroEd(null); setAviso(null); setEdicao({ nova: false, gd: structuredClone(gdSel) }) }}>Montar / mover</button>
                      <button type="button" className="btn secondary" onClick={() => void baixar(gdSel)}>Baixar 3D (.glb)</button>
                      <button type="button" className="btn secondary" disabled={salvando} onClick={() => void desmontar(gdSel)}>Desmontar</button>
                    </div>
                  </div>
                )}
                {modulo && <><h3 className="fech-sub">Prateleiras do módulo {modulo}</h3><Link className="btn" to={`/coletor?modulo=${modulo}`}>Contar no Coletor (leitor de código)</Link><PainelPrateleiras key={`${modulo}-${lista.data ? JSON.stringify(gdSel?.config.modulos) : ''}`} gondola={modulo} onGerou={resumo.reload} /><h3 className="fech-sub">Setor {z.letra} na loja toda</h3></>}
                {!zn.setores.length ?<p className="hint">Esta área não tem setor comercial ligado no sistema.</p> : (
                  <>
                    <dl className="mapa-kpis">
                      <div><dt>Venda</dt><dd>{brl(z.receita)}</dd></div><div><dt>Margem</dt><dd>{pct(z.margem)}</dd></div>
                      <div><dt>Estoque a custo</dt><dd>{brl(z.estoque)}</dd></div><div><dt>Estoque dura</dt><dd>{z.cobertura === null ? '—' : `${int(z.cobertura)} dias`}</dd></div>
                      <div><dt>Parado (90+ dias)</dt><dd>{brl(z.parado)}</dd></div><div><dt>Validade em 30 dias</dt><dd>{brl(z.validade)}</dd></div>
                    </dl>
                    <h3 className="fech-sub">Setores desta gôndola</h3>
                    <ul className="mapa-setores">{z.setores.map(s => (
                      <li key={s.setor}><b>{s.setor}</b><small>venda {brl(s.receita)} · margem {pct(s.margem_pct)} · estoque {brl(s.estoque)} · {int(s.em_falta)} em falta · {int(s.itens_parados)} parados</small>
                        <Link to={`/relatorios?fonte=vendas&g=item&m=qtd,liquido,lucro,margem&ordem=liquido&f_setor_comercial=${encodeURIComponent(s.setor)}`}>ver produtos vendidos</Link></li>))}
                    </ul>
                    {z.setores.some(s => Object.values(ZONAS).filter(x => x.setores.includes(s.setor)).length > 1) && <p className="hint">Setores que aparecem em mais de uma gôndola têm os números divididos entre elas.</p>}
                  </>
                )}
                <button type="button" className="btn secondary" onClick={() => setSel('')}>Ver a loja toda</button>
              </>
            )}
          </aside>
        </div>
      )}
      {r && (
        <div className="table-wrap section" tabIndex={0} role="region" aria-label="Gôndolas da loja"><table>
          <caption className="sr-only">Números por gôndola</caption>
          <thead><tr><th>Gôndola</th><th className="r">Venda</th><th className="r">Margem</th><th className="r">Estoque a custo</th><th className="r">Estoque dura</th><th className="r">Parado</th><th className="r">Validade 30 dias</th><th className="r">Em falta</th></tr></thead>
          <tbody>{Object.values(ZONAS).map(zz => { const x = zonas[zz.letra]; return (
            <tr key={zz.letra} className={letraSel === zz.letra ? 'linha-atual' : undefined}><td className="wrap"><button type="button" className="ver-mais" onClick={() => setSel(zz.letra)}>{zz.letra}</button> {zz.nome}</td>
              <td className="r money">{zz.setores.length ? brl(x.receita) : '—'}</td><td className="r">{zz.setores.length ? pct(x.margem) : '—'}</td><td className="r money">{zz.setores.length ? brl(x.estoque) : '—'}</td>
              <td className="r">{x.cobertura === null ? '—' : `${int(x.cobertura)} dias`}</td><td className="r money">{zz.setores.length ? brl(x.parado) : '—'}</td><td className="r money">{zz.setores.length ? brl(x.validade) : '—'}</td><td className="r">{zz.setores.length ? int(Math.round(x.falta)) : '—'}</td></tr>) })}</tbody>
        </table></div>
      )}
      {resumo.error ? <p className="notice info section" role="status">{resumo.error}</p> : <MovPrateleiras gondola={modulo} tipo={mper} refData={mref} setTipo={setMper} setRef={setMref} />}
    </>
  )
}
