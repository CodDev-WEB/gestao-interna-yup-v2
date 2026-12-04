// Mapa da loja em 3D. Dois modos:
//   Ver: a loja inteira, limpa; clicar num móvel leva a câmera até ele, mostra só ele e abre o relatório dele
//        (prateleiras, produtos, prateleira x depósito x ERP e a auditoria por amostra).
//   Montar a loja: arrastar os móveis na planta, mudar medidas e montagem, criar, desmontar ou começar do zero.
// Carregada à parte (three.js só baixa nesta tela).
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { api, useApi } from '../api'
import { dec } from '../format'
import { ALA, AREAS_FIXAS, ESCALA, PISO } from '../mapaLayout'
import { MovPrateleiras, PainelPrateleiras } from '../Prateleiras'
import { type Movel, NOME_MOVEL, NOME_TIPO, configPadrao, glbDoMovel, juntarMoveis, liberar, lojaPadrao, modulosDe, montarMovel3d, temModulos } from '../moveis3d'
import { EditorMovel, codigosLivres } from '../EditorMovel'
import { RelatorioMovel } from '../RelatorioMovel'
import { PageHead, useParam, useParamsSet } from '../ui'

const cx = (px: number) => (px - 790) * ESCALA, cz = (py: number) => (py - 212) * ESCALA
type MovelApi = Omit<Movel, 'salva'>
type Edicao = { m: Movel; nova: boolean; original: string }
const SNAP = 0.05
const snap = (v: number) => Math.round(v / SNAP) * SNAP

function rotulo(texto: string, tam = 40, forte = true) {
  const cv = document.createElement('canvas'), ctx = cv.getContext('2d')!
  const fonte = `${forte ? 600 : 400} ${tam}px Inter, Arial`
  ctx.font = fonte; const w = Math.ceil(ctx.measureText(texto).width) + tam * 0.7
  cv.width = w; cv.height = tam * 1.5
  ctx.fillStyle = forte ? 'rgba(255,255,255,0.95)' : 'rgba(255,255,255,0)'; ctx.beginPath(); ctx.roundRect(0, 0, w, cv.height, tam * 0.25); ctx.fill()
  if (forte) { ctx.strokeStyle = 'rgba(0,0,0,0.12)'; ctx.lineWidth = 2; ctx.stroke() }
  ctx.font = fonte; ctx.fillStyle = forte ? '#1d1d1f' : '#6b7178'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(texto, w / 2, cv.height / 2)
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false }))
  const k = 0.3 * tam / 40; sp.scale.set(w / cv.height * k, k, 1); sp.renderOrder = 10
  return sp
}

type Montado = { cfg: string; m: Movel; raiz: THREE.Group; modulos: THREE.Group[]; rotulo: THREE.Sprite; rotMods: THREE.Sprite[] }

function Cena({ moveis, sel, mod, foco, editavel, vista, onSel, onMover }: {
  moveis: Movel[]; sel: string | null; mod: string | null; foco: boolean; editavel: boolean; vista: '3d' | 'planta'
  onSel: (codigo: string | null, modulo: string | null) => void; onMover: (codigo: string, x: number, z: number) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const est = useRef<{ scene: THREE.Scene; mont: Map<string, Montado>; contorno: THREE.Box3Helper; cam: THREE.PerspectiveCamera; ctl: OrbitControls; voo: { pos: THREE.Vector3; alvo: THREE.Vector3 } | null } | null>(null)
  const cb = useRef({ onSel, onMover, editavel, foco }); cb.current = { onSel, onMover, editavel, foco }
  const [versao, setVersao] = useState(0)
  const alvoCam = foco ? sel : null

  useEffect(() => {
    const el = ref.current!; const W = el.clientWidth, H = el.clientHeight
    const renderer = new THREE.WebGLRenderer({ antialias: true }); renderer.setPixelRatio(Math.min(2, window.devicePixelRatio)); renderer.setSize(W, H); el.appendChild(renderer.domElement)
    const scene = new THREE.Scene(); scene.background = new THREE.Color('#f4f5f6')
    const cam = new THREE.PerspectiveCamera(42, W / H, 0.1, 200)
    const ctl = new OrbitControls(cam, renderer.domElement); ctl.maxPolarAngle = Math.PI / 2.05; ctl.minDistance = 1.5; ctl.maxDistance = 70; ctl.enableDamping = true; ctl.screenSpacePanning = true
    scene.add(new THREE.HemisphereLight('#ffffff', '#b9b6b0', 1.9)); const sol = new THREE.DirectionalLight('#ffffff', 1.1); sol.position.set(-8, 20, 10); scene.add(sol)
    const forma = (pts: [number, number][]) => { const s = new THREE.Shape(); pts.forEach(([x, y], i) => (i ? s.lineTo(cx(x), cz(y)) : s.moveTo(cx(x), cz(y)))); return s }
    const piso = new THREE.Mesh(new THREE.ShapeGeometry(forma(PISO)), new THREE.MeshStandardMaterial({ color: '#e4e2dd', roughness: 0.9 })); piso.rotation.x = Math.PI / 2; scene.add(piso)
    const ala = new THREE.Mesh(new THREE.ShapeGeometry(forma(ALA)), new THREE.MeshStandardMaterial({ color: '#ecebe7', roughness: 0.9 })); ala.rotation.x = Math.PI / 2; ala.position.y = 0.001; scene.add(ala)
    // Grade de 1 m no piso da loja (referência de medida)
    const grade = new THREE.GridHelper(60, 60, '#d3d1cb', '#dcdad5'); grade.position.y = 0.002; (grade.material as THREE.Material).transparent = true; (grade.material as THREE.Material).opacity = 0.6; scene.add(grade)
    const parede = (x1: number, y1: number, x2: number, y2: number, alt = 2.6) => { const dx = cx(x2) - cx(x1), dz = cz(y2) - cz(y1), len = Math.hypot(dx, dz); const m = new THREE.Mesh(new THREE.BoxGeometry(len, alt, 0.12), new THREE.MeshStandardMaterial({ color: '#c9ccd0', roughness: 0.95 })); m.position.set((cx(x1) + cx(x2)) / 2, alt / 2, (cz(y1) + cz(y2)) / 2); m.rotation.y = -Math.atan2(dz, dx); scene.add(m) }
    parede(190, 15, 1390, 15, 0.4); parede(1390, 15, 1390, 410, 0.4); parede(190, 15, 190, 222, 0.2); parede(190, 275, 190, 410, 0.2); parede(190, 410, 1115, 410, 0.2)
    for (let i = 1; i < ALA.length; i++) { const [a, b] = [ALA[i], ALA[(i + 1) % ALA.length]]; parede(a[0], a[1], b[0], b[1], 0.2) }
    for (const a of AREAS_FIXAS) { const r = rotulo(a.nome, 34, false); r.position.set(cx(a.x), 0.3, cz(a.y)); scene.add(r) }
    const contorno = new THREE.Box3Helper(new THREE.Box3(), new THREE.Color('#0f766e')); contorno.visible = false; scene.add(contorno)
    est.current = { scene, mont: new Map(), contorno, cam, ctl, voo: null }

    // Clique, seleção e arrasto (modo montar)
    const ray = new THREE.Raycaster(), mouse = new THREE.Vector2(), chao = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), p = new THREE.Vector3()
    let baixo = { x: 0, y: 0 }, arrasto: { codigo: string; dx: number; dz: number; moveu: boolean } | null = null
    const apontar = (e: PointerEvent) => { const rc = renderer.domElement.getBoundingClientRect(); mouse.set(((e.clientX - rc.left) / rc.width) * 2 - 1, -((e.clientY - rc.top) / rc.height) * 2 + 1); ray.setFromCamera(mouse, cam) }
    const acertar = () => {
      const s = est.current!; const alvos = [...s.mont.values()].filter(x => x.raiz.visible).flatMap(x => x.modulos)
      let o: THREE.Object3D | null = ray.intersectObjects(alvos, true)[0]?.object ?? null
      while (o && !o.userData.modulo) o = o.parent
      return o ? { codigo: o.userData.codigo as string, modulo: o.userData.modulo as string } : null
    }
    const pd = (e: PointerEvent) => {
      baixo = { x: e.clientX, y: e.clientY }
      if (!cb.current.editavel || e.button !== 0) return
      apontar(e); const h = acertar(); if (!h) return
      const mt = est.current!.mont.get(h.codigo)!; ray.ray.intersectPlane(chao, p)
      arrasto = { codigo: h.codigo, dx: mt.raiz.position.x - p.x, dz: mt.raiz.position.z - p.z, moveu: false }
      ctl.enabled = false; renderer.domElement.setPointerCapture(e.pointerId)
      cb.current.onSel(h.codigo, null)
    }
    const pm = (e: PointerEvent) => {
      if (!arrasto) return
      if (!arrasto.moveu && Math.hypot(e.clientX - baixo.x, e.clientY - baixo.y) < 4) return
      arrasto.moveu = true; apontar(e)
      if (ray.ray.intersectPlane(chao, p)) cb.current.onMover(arrasto.codigo, Math.round(snap(p.x + arrasto.dx) * 100) / 100, Math.round(snap(p.z + arrasto.dz) * 100) / 100)
    }
    const pu = (e: PointerEvent) => {
      if (arrasto) { arrasto = null; ctl.enabled = true; return }
      if (Math.hypot(e.clientX - baixo.x, e.clientY - baixo.y) > 5 || e.button !== 0) return // arrastou a câmera
      apontar(e); const h = acertar()
      if (h) cb.current.onSel(h.codigo, cb.current.foco ? (h.modulo === h.codigo ? null : h.modulo) : null)
      else if (!cb.current.foco) cb.current.onSel(null, null)
    }
    renderer.domElement.addEventListener('pointerdown', pd); renderer.domElement.addEventListener('pointermove', pm); renderer.domElement.addEventListener('pointerup', pu)
    let raf = 0
    const loop = () => {
      const s = est.current
      if (s?.voo) { cam.position.lerp(s.voo.pos, 0.14); ctl.target.lerp(s.voo.alvo, 0.14); if (cam.position.distanceTo(s.voo.pos) < 0.02) s.voo = null }
      ctl.update(); renderer.render(scene, cam); raf = requestAnimationFrame(loop)
    }
    loop()
    const ro = new ResizeObserver(() => { const w = el.clientWidth, h = el.clientHeight; renderer.setSize(w, h); cam.aspect = w / h; cam.updateProjectionMatrix() }); ro.observe(el)
    return () => {
      cancelAnimationFrame(raf); ro.disconnect(); ctl.dispose()
      renderer.domElement.removeEventListener('pointerdown', pd); renderer.domElement.removeEventListener('pointermove', pm); renderer.domElement.removeEventListener('pointerup', pu)
      for (const m of est.current?.mont.values() ?? []) liberar(m.raiz)
      scene.traverse(o => { const m = o as THREE.Mesh; if (m.geometry && !(o as THREE.Sprite).isSprite) m.geometry.dispose(); const mat = m.material as THREE.Material | undefined; if (mat && !Array.isArray(mat)) { (mat as THREE.SpriteMaterial).map?.dispose(); mat.dispose() } })
      renderer.dispose(); el.removeChild(renderer.domElement); est.current = null
    }
  }, [])

  // Móveis: refaz só o que mudou de montagem; mudança só de lugar ou direção move o grupo (arrasto fluido).
  useEffect(() => {
    const s = est.current; if (!s) return
    const vistos = new Set<string>()
    for (const m of moveis) {
      vistos.add(m.codigo)
      const cfg = JSON.stringify([m.tipo, m.config]), velho = s.mont.get(m.codigo)
      if (velho && velho.cfg === cfg) {
        velho.raiz.position.set(m.x, 0, m.z); velho.raiz.rotation.y = m.rotacao * Math.PI / 180; velho.m = m; continue
      }
      if (velho) { s.scene.remove(velho.raiz); liberar(velho.raiz) }
      const { raiz, modulos } = montarMovel3d(m)
      const r = rotulo(m.codigo, 44); r.position.set(0, m.config.altura / 1000 + 0.35, 0); raiz.add(r)
      const rotMods = temModulos(m.tipo) ? modulos.map(md => { const t = rotulo(md.userData.modulo, 30); t.position.copy(md.userData.centro); t.visible = false; md.add(t); return t }) : []
      s.scene.add(raiz)
      s.mont.set(m.codigo, { cfg, m, raiz, modulos, rotulo: r, rotMods })
    }
    for (const [c, x] of s.mont) if (!vistos.has(c)) { s.scene.remove(x.raiz); liberar(x.raiz); s.mont.delete(c) }
    setVersao(v => v + 1)
  }, [moveis])

  // Foco (só o móvel escolhido), rótulos e contorno da seleção
  useEffect(() => {
    const s = est.current; if (!s) return
    for (const [c, x] of s.mont) {
      const este = c === sel
      x.raiz.visible = !foco || este
      x.rotulo.visible = !foco
      x.rotMods.forEach(t => { t.visible = foco && este })
    }
    const alvo = sel ? s.mont.get(sel) : null
    const obj = alvo ? (mod ? alvo.modulos.find(m => m.userData.modulo === mod) ?? alvo.raiz : alvo.raiz) : null
    if (obj) { obj.updateWorldMatrix(true, true); const b = new THREE.Box3(); obj.traverse(o => { if ((o as THREE.Mesh).isMesh) b.expandByObject(o) }); s.contorno.box.copy(b.expandByScalar(0.05)) }
    s.contorno.visible = !!obj && (editavel || !!mod)
  }, [sel, mod, foco, editavel, versao])

  // Câmera: loja inteira, planta (de cima) ou voando até o móvel em foco
  useEffect(() => {
    const s = est.current; if (!s) return
    const k = Math.max(1, 1.5 / s.cam.aspect)
    s.ctl.enableRotate = vista === '3d'
    s.ctl.mouseButtons = vista === 'planta' ? { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN } : { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN }
    s.ctl.touches = vista === 'planta' ? { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_PAN } : { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN }
    const alvo = alvoCam ? s.mont.get(alvoCam) : null
    if (alvo) {
      const m = alvo.m, L = m.config.comprimento / 1000, H = m.config.altura / 1000, a = m.rotacao * Math.PI / 180
      // Frente: lado A da gôndola (-z local), frente da parede e dos balcões (+z local)
      const fz = m.tipo === 'gondola' ? -1 : 1, nx = fz * Math.sin(a), nz = fz * Math.cos(a)
      const d = Math.max(3.4, L * 1.05 + 1.6), centro = new THREE.Vector3(m.x, H * 0.4, m.z)
      s.voo = vista === 'planta' ? { pos: new THREE.Vector3(m.x, Math.max(5, L * 1.4), m.z + 0.01), alvo: new THREE.Vector3(m.x, 0, m.z) }
        : { pos: new THREE.Vector3(m.x + nx * d, H + 1.5, m.z + nz * d), alvo: centro }
    } else s.voo = vista === 'planta' ? { pos: new THREE.Vector3(0, 30 * k, 2.01), alvo: new THREE.Vector3(0, 0, 2) } : { pos: new THREE.Vector3(0, 19 * k, 17 * k), alvo: new THREE.Vector3(0, 0, 1) }
  }, [vista, alvoCam, versao > 0])

  return <div ref={ref} className="mapa-cena" role="img" aria-label="Mapa 3D da loja. Clique num móvel para ir até ele e ver o relatório. A lista ao lado tem os mesmos móveis." />
}

export default function MapaLoja() {
  const [sel] = useParam('m'), [mod, setMod] = useParam('mod')
  const setP = useParamsSet(), ir = (m: string, md = '') => setP({ m, mod: md })
  const [modoP] = useParam('modo', 'ver'), modo: 'ver' | 'montar' = modoP === 'montar' ? 'montar' : 'ver'
  const [vista, setVista] = useState<'3d' | 'planta'>(modo === 'montar' ? 'planta' : '3d')
  const [busca, setBusca] = useState('')
  const [mper, setMper] = useParam('mper', 'dia'), [mref, setMref] = useParam('mref')
  const lista = useApi<{ moveis: MovelApi[] }>('dash/moveis')
  const padrao = useMemo(() => lojaPadrao(cx, cz), [])
  const todos = useMemo(() => juntarMoveis(lista.data?.moveis ?? [], padrao), [lista.data, padrao])
  const ativos = useMemo(() => todos.filter(m => m.ativa), [todos])
  const [ed, setEd] = useState<Edicao | null>(null)
  const [salvando, setSalvando] = useState(false), [erro, setErro] = useState<string | null>(null), [aviso, setAviso] = useState<string | null>(null)
  const pronto = !!(lista.data || lista.error)
  const naCena = useMemo(() => !pronto ? [] : ed ? [...ativos.filter(m => m.codigo !== ed.m.codigo), ed.m] : ativos, [pronto, ativos, ed])
  const movel = sel ? (ed?.m.codigo === sel ? ed.m : ativos.find(m => m.codigo === sel)) ?? null : null
  const foco = modo === 'ver' && !!movel
  const titulo = (m: Movel) => `${NOME_MOVEL[m.tipo]} ${m.codigo}${m.nome ? ` · ${m.nome}` : ''}`
  const sujo = !!ed && JSON.stringify(ed.m) !== ed.original

  function abrirEdicao(m: Movel, nova = false) { setErro(null); setEd({ m: structuredClone(m), nova, original: nova ? '' : JSON.stringify(m) }) }
  function escolher(codigo: string | null, modulo: string | null) {
    if (modo === 'montar') {
      if (ed && codigo === ed.m.codigo) return
      if (sujo && !confirm('Descartar as mudanças não salvas deste móvel?')) return
      const m = codigo ? ativos.find(x => x.codigo === codigo) : null
      ir(codigo ?? ''); if (m) abrirEdicao(m); else setEd(null)
      return
    }
    ir(codigo ?? '', modulo ?? '')
  }
  function trocarModo(m: 'ver' | 'montar') {
    if (m === modo) return
    if (sujo && !confirm('Descartar as mudanças não salvas?')) return
    setEd(null); setErro(null); setAviso(null); setP({ modo: m === 'ver' ? null : m, mod: null })
    if (m === 'montar') { setVista('planta'); const x = sel ? ativos.find(a => a.codigo === sel) : null; if (x) abrirEdicao(x) } else setVista('3d')
  }
  async function enviar(acao: 'montar' | 'desmontar', m: Movel) {
    return api<{ codigo: string; prateleiras_ativas: number; retirado: number }>(`dash/moveis/${acao}`, { method: 'POST', body: JSON.stringify({ codigo: m.codigo, tipo: m.tipo, nome: m.nome, x: m.x, z: m.z, rotacao: m.rotacao, config: m.config }) })
  }
  async function salvar() {
    if (!ed) return
    setSalvando(true); setErro(null)
    try {
      const r = await enviar('montar', ed.m)
      setAviso(`${titulo(ed.m)}: montagem salva, ${r.prateleiras_ativas} prateleira(s) em uso.${r.retirado ? ` ${dec(r.retirado)} un. voltaram ao depósito.` : ''}`)
      lista.reload(); setEd({ ...ed, nova: false, original: JSON.stringify(ed.m) }); ir(ed.m.codigo)
    } catch (e) { setErro(e instanceof Error ? e.message : String(e)) } finally { setSalvando(false) }
  }
  async function desmontar(m: Movel) {
    if (!confirm(`Desmontar ${titulo(m)}? Ele sai do mapa, as prateleiras dele deixam de ser usadas e o saldo que estava nelas volta para o depósito. O histórico fica guardado.`)) return
    setSalvando(true); setErro(null)
    try { const r = await enviar('desmontar', m); setAviso(`${titulo(m)}: desmontado(a).${r.retirado ? ` ${dec(r.retirado)} un. voltaram ao depósito.` : ''}`); setEd(null); ir(''); lista.reload() }
    catch (e) { setErro(e instanceof Error ? e.message : String(e)) } finally { setSalvando(false) }
  }
  async function doZero() {
    if (!confirm(`Começar a loja do zero? Os ${ativos.length} móveis saem do mapa e o saldo de todas as prateleiras volta para o depósito. O histórico fica guardado e dá para montar tudo de novo.`)) return
    setSalvando(true); setErro(null); setEd(null); ir('')
    try { for (const m of ativos) await enviar('desmontar', m); setAviso('Loja vazia. Use "Novo móvel" para montar.') }
    catch (e) { setAviso(e instanceof Error ? e.message : String(e)) } finally { setSalvando(false); lista.reload() }
  }
  function novo() {
    if (sujo && !confirm('Descartar as mudanças não salvas?')) return
    const tipo = 'gondola', codigo = codigosLivres(tipo, ativos)[0] ?? ''
    abrirEdicao({ codigo, tipo, nome: '', x: 0, z: 2, rotacao: 0, config: configPadrao(tipo, 5), ativa: true, salva: false }, true); ir(codigo)
  }
  async function baixar(m: Movel) {
    const url = URL.createObjectURL(await glbDoMovel(m))
    const a = document.createElement('a'); a.href = url; a.download = `movel-${m.codigo}.glb`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 2000)
  }

  const grupos = useMemo(() => {
    const q = busca.trim().toLowerCase()
    const f = ativos.filter(m => !q || m.codigo.toLowerCase().includes(q) || (m.nome ?? '').toLowerCase().includes(q) || NOME_MOVEL[m.tipo].toLowerCase().includes(q))
    return (['gondola', 'parede', 'pallet', 'balcao', 'checkout'] as const).map(t => ({ t, l: f.filter(m => m.tipo === t) })).filter(g => g.l.length)
  }, [ativos, busca])
  const descr = (m: Movel) => temModulos(m.tipo) ? `${m.config.modulos?.length ?? 0} módulos · ${dec(m.config.comprimento / 1000)} m` : `${dec(m.config.comprimento / 1000)} × ${dec(m.config.profundidade / 1000)} m`

  return (
    <>
      <PageHead section="LOJA" title="Mapa da loja">
        Clique num móvel para ir até ele e ver o relatório: o que tem em cada prateleira, o saldo na prateleira, no depósito e no ERP, e a auditoria por amostra. Em Montar a loja você arrasta, mede e monta cada móvel.
      </PageHead>
      <div className="mapa-barra">
        <div className="segs" role="group" aria-label="Modo">
          <button type="button" className="seg" aria-pressed={modo === 'ver'} onClick={() => trocarModo('ver')}>Ver</button>
          <button type="button" className="seg" aria-pressed={modo === 'montar'} onClick={() => trocarModo('montar')}>Montar a loja</button>
        </div>
        <div className="segs" role="group" aria-label="Vista">
          <button type="button" className="seg" aria-pressed={vista === '3d'} onClick={() => setVista('3d')}>3D</button>
          <button type="button" className="seg" aria-pressed={vista === 'planta'} onClick={() => setVista('planta')}>Planta</button>
        </div>
        {foco && <button type="button" className="btn secondary" onClick={() => ir('')}>← Loja inteira</button>}
        {modo === 'montar' && <>
          <button type="button" className="btn" onClick={novo} disabled={salvando}>+ Novo móvel</button>
          <button type="button" className="btn secondary" onClick={() => void doZero()} disabled={salvando || !ativos.length}>Começar do zero</button>
        </>}
        <small className="muted mapa-dica">{vista === 'planta' ? 'Arraste para mover a vista · roda do mouse aproxima' : 'Arraste para girar · botão direito move · roda aproxima'}{modo === 'montar' ? ' · arraste um móvel para mudar o lugar (passo de 5 cm)' : ''}</small>
      </div>
      {lista.error && <p className="notice info" role="status">{lista.error} Enquanto isso, o mapa mostra a loja do desenho e não salva mudanças.</p>}
      {aviso && <p className="notice ok" role="status">{aviso}</p>}

      <div className="mapa-grid">
        <div className="mapa-palco">
          <Cena moveis={naCena} sel={sel || null} mod={mod || null} foco={foco} editavel={modo === 'montar'} vista={vista} onSel={escolher}
            onMover={(c, x, z) => setEd(e => (e && e.m.codigo === c ? { ...e, m: { ...e.m, x, z } } : e))} />
        </div>
        <aside className={`aud-card mapa-painel${sel || ed ? ' aberto' : ''}`}>
          {modo === 'montar' ? (ed ? (
            <EditorMovel m={ed.m} nova={ed.nova} todos={naCena} salvando={salvando} erro={erro} onChange={m => { setEd({ ...ed, m }); if (ed.nova) ir(m.codigo) }}
              onSalvar={() => void salvar()} onCancelar={() => { setEd(null); setErro(null); if (ed.nova) ir('') }} onDesmontar={() => void desmontar(ed.m)} onBaixar={() => void baixar(ed.m)} />
          ) : (
            <>
              <h2>Montar a loja</h2>
              <p className="hint">Clique num móvel (no mapa ou na lista) para editar. Arraste no mapa para mudar o lugar; o painel mostra o espaço livre até os vizinhos. Nada muda no estoque até você salvar.</p>
              <ListaMoveis grupos={grupos} busca={busca} setBusca={setBusca} sel={sel} descr={descr} onEscolher={c => escolher(c, null)} />
            </>
          )) : movel ? (
            <>
              <button type="button" className="mapa-fechar" onClick={() => ir('')} aria-label="Voltar à loja inteira">✕</button>
              <h2 className="mov-tit"><span className="mov-cod">{movel.codigo}</span>{NOME_MOVEL[movel.tipo]}{movel.nome ? ` · ${movel.nome}` : ''}</h2>
              <p className="hint">{descr(movel)} · altura {dec(movel.config.altura / 1000)} m{!movel.salva ? ' · do desenho da loja (ainda não salvo)' : ''}</p>
              {temModulos(movel.tipo) && (
                <div className="mov-mods" role="group" aria-label="Módulos">
                  {(movel.config.modulos ?? []).map((md, i) => { const c = `${movel.codigo}${i + 1}`; return (
                    <button key={c} type="button" className="seg" aria-pressed={mod === c} onClick={() => setMod(mod === c ? '' : c)} title={movel.tipo === 'gondola' ? `A: ${NOME_TIPO[md.a]} · B: ${NOME_TIPO[md.b]}` : NOME_TIPO[md.a]}>{c}</button>) })}
                </div>
              )}
              <div className="ed-botoes">
                <button type="button" className="btn secondary" onClick={() => trocarModo('montar')}>Editar montagem</button>
                {(mod || !temModulos(movel.tipo)) && <Link className="btn secondary" to={`/coletor?modulo=${mod || movel.codigo}`}>Contar no Coletor</Link>}
              </div>
              {(mod || !temModulos(movel.tipo)) ? <><h3 className="fech-sub">Prateleiras {mod || movel.codigo}</h3><PainelPrateleiras gondola={mod || movel.codigo} /></>
                : <p className="hint">Escolha um módulo (no 3D ou acima) para repor, contar e ligar produtos às prateleiras dele.</p>}
            </>
          ) : (
            <>
              <h2>Móveis da loja</h2>
              <ListaMoveis grupos={grupos} busca={busca} setBusca={setBusca} sel={sel} descr={descr} onEscolher={c => escolher(c, null)} />
            </>
          )}
        </aside>
      </div>

      {foco && movel && (
        <section className="aud-card section" aria-labelledby="rel-h">
          <h2 id="rel-h">Relatório · {titulo(movel)}</h2>
          <RelatorioMovel key={movel.codigo} codigo={movel.codigo} titulo={titulo(movel)} modulo={mod || null} onModulo={m => setMod(m ?? '')} />
        </section>
      )}
      <details className="section mapa-mov"><summary>Entradas e saídas das prateleiras{mod ? ` · ${mod}` : ''}</summary>
        <MovPrateleiras gondola={mod || (movel && !temModulos(movel.tipo) ? movel.codigo : null)} tipo={mper} refData={mref} setTipo={setMper} setRef={setMref} />
      </details>
    </>
  )
}

function ListaMoveis({ grupos, busca, setBusca, sel, descr, onEscolher }: { grupos: { t: Movel['tipo']; l: Movel[] }[]; busca: string; setBusca: (s: string) => void; sel: string; descr: (m: Movel) => string; onEscolher: (c: string) => void }) {
  return (
    <div className="mov-lista">
      <input className="input" value={busca} onChange={e => setBusca(e.target.value)} placeholder="Procurar móvel (código ou nome)" aria-label="Procurar móvel" />
      {!grupos.length && <p className="hint">Nenhum móvel.</p>}
      {grupos.map(g => (
        <section key={g.t}><h3>{NOME_MOVEL[g.t]}{g.l.length > 1 ? 's' : ''} <small>{g.l.length}</small></h3>
          <ul>{g.l.map(m => (
            <li key={m.codigo}><button type="button" aria-current={sel === m.codigo || undefined} onClick={() => onEscolher(m.codigo)}>
              <b>{m.codigo}</b><span>{m.nome || descr(m)}</span>{m.nome && <small>{descr(m)}</small>}
            </button></li>))}
          </ul>
        </section>
      ))}
      <p className="hint">{grupos.reduce((s, g) => s + g.l.length, 0)} móveis · {grupos.reduce((s, g) => s + g.l.reduce((a, m) => a + modulosDe(m).length, 0), 0)} posições</p>
    </div>
  )
}
