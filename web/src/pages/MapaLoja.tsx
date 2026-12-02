// Mapa 3D da loja: cada gôndola do desenho da loja, ligada aos setores comerciais que vende e pintada pelo número
// escolhido (venda, margem, estoque parado, validade, em falta, quanto o estoque dura). Clique numa gôndola para ver
// os números dela. Carregada à parte (three.js só baixa nesta tela).
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { useApi } from '../api'
import { brl, dec, int, pct } from '../format'
import { ALA, AREAS_FIXAS, BLOCOS, CODIGOS, ESCALA, PISO, ZONAS } from '../mapaLayout'
import { MovPrateleiras, PainelPrateleiras } from '../Prateleiras'
import { montarMovel } from '../mobiliario'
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

function Cena({ cores, sel, onSel, vista }: { cores: Record<string, THREE.Color>; sel: string | null; onSel: (l: string | null) => void; vista: '3d' | 'cima' }) {
  const ref = useRef<HTMLDivElement>(null)
  const estado = useRef<{ moveis: THREE.Group[]; contorno: THREE.Box3Helper; cam: THREE.PerspectiveCamera; ctl: OrbitControls } | null>(null)
  const onSelRef = useRef(onSel); onSelRef.current = onSel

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
    const moveis = BLOCOS.map((b, bi) => { const g = montarMovel(b, CODIGOS[bi], ZONAS[b.letra].cor, cx, cz, bi * 7919 + 13); scene.add(g); return g })
    BLOCOS.forEach((b, bi) => { const r = rotulo(CODIGOS[bi], '#17283b', 'rgba(255,255,255,0.92)', 48); r.position.set(cx(b.x + b.w / 2), b.alt + 0.55, cz(b.y + b.h / 2)); scene.add(r) })
    const r = rotulo('Farmácia', '#ffffff', 'rgba(226,24,122,0.95)', 44); r.position.set(cx(1016), 2.0, cz(368)); scene.add(r)
    const contorno = new THREE.Box3Helper(new THREE.Box3(), new THREE.Color('#ff8a00')); contorno.visible = false; scene.add(contorno)
    estado.current = { moveis, contorno, cam, ctl }
    // Clique
    const ray = new THREE.Raycaster(), mouse = new THREE.Vector2(); let baixo = { x: 0, y: 0 }
    const pd = (e: PointerEvent) => { baixo = { x: e.clientX, y: e.clientY } }
    const pu = (e: PointerEvent) => {
      if (Math.hypot(e.clientX - baixo.x, e.clientY - baixo.y) > 5) return // arrastou: era giro, não clique
      const rc = renderer.domElement.getBoundingClientRect(); mouse.set(((e.clientX - rc.left) / rc.width) * 2 - 1, -((e.clientY - rc.top) / rc.height) * 2 + 1)
      ray.setFromCamera(mouse, cam); const hit = ray.intersectObjects(moveis, true)[0]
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

  // Cores (placas e faixas) e seleção (contorno amarelo)
  useEffect(() => {
    const s = estado.current; if (!s) return
    let selec: THREE.Group | null = null
    for (const g of s.moveis) {
      const l = g.userData.letra as string, cod = g.userData.gondola as string
      ;(g.userData.placa as THREE.MeshStandardMaterial).color.copy(cores[cod] ?? cores[l] ?? new THREE.Color(ZONAS[l].cor))
      if (sel && (sel === cod || (sel.length === 1 && sel === l && !selec))) selec = g
    }
    if (selec && sel && sel.length === 1) { const box = new THREE.Box3(); for (const g of s.moveis) if (g.userData.letra === sel) box.expandByObject(g.children[0]); s.contorno.box.copy(box) }
    else if (selec) s.contorno.box.setFromObject(selec.children[0])
    s.contorno.box.expandByScalar(0.12); s.contorno.visible = !!selec
  }, [cores, sel])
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
      for (const c of CODIGOS) { const x = g.get(c); out[c] = !x || !x.produtos ? SEM_DADO : x.zerados ? new THREE.Color('#e04848') : x.baixos ? new THREE.Color('#f2c230') : new THREE.Color('#3fb950') }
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
  }, [zonas, m, r, resumo.data])
  const z = letraSel ? zonas[letraSel] : null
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
        <div className="chips" role="group" aria-label="Vista">
          <button className="chip" aria-pressed={vista === '3d'} onClick={() => setVista('3d')}>3D</button>
          <button className="chip" aria-pressed={vista === 'cima'} onClick={() => setVista('cima')}>Vista de cima</button>
        </div>
      </div>
      {error ? <ErrorState message={error} onRetry={reload} /> : (
        <div className="mapa-grid" aria-busy={loading || undefined}>
          <div className="mapa-palco">
            <Cena cores={cores} sel={sel || null} onSel={l => setSel(l ?? '')} vista={vista} />
            {m.id === 'prateleiras' ? <div className="mapa-legenda" aria-hidden><b style={{ color: '#e04848' }}>■</b> produto zerado <b style={{ color: '#f2c230' }}>■</b> abaixo da metade <b style={{ color: '#3fb950' }}>■</b> ok <em>cinza: sem produtos</em></div>
              : m.id !== 'mapa' && <div className="mapa-legenda" aria-hidden><span>{m.bom === 'alto' ? 'mais' : 'menos'}</span><i /><span>{m.bom === 'alto' ? 'menos' : 'mais'}</span><em>cinza: sem dado</em></div>}
          </div>
          <aside className={`aud-card mapa-painel${sel ? ' aberto' : ''}`} aria-live="polite">
            {sel && <button type="button" className="mapa-fechar" onClick={() => setSel('')} aria-label="Fechar e voltar ao mapa">✕</button>}
            {!r ? <Loading rows={4} /> : !z ? (
              <>
                <h2>Clique numa gôndola</h2>
                <p className="hint">Período: últimos {r.dias} dias. Os números de cada setor comercial são divididos em partes iguais entre as gôndolas que o vendem.</p>
                {semSetor && semSetor.estoque > 0 && <p className="notice info">{brl(semSetor.estoque)} de estoque está em produtos sem setor comercial definido e não aparece em nenhuma gôndola. <Link to="/setores">Classificar produtos</Link></p>}
              </>
            ) : (
              <>
                <h2><span className="mapa-letra" style={{ background: ZONAS[z.letra].cor }}>{modulo ?? z.letra}</span> {ZONAS[z.letra].nome}</h2>
                {modulo && <><h3 className="fech-sub">Prateleiras do módulo {modulo}</h3><Link className="btn" to={`/coletor?modulo=${modulo}`}>Contar no Coletor (leitor de código)</Link><PainelPrateleiras gondola={modulo} onGerou={resumo.reload} /><h3 className="fech-sub">Setor {z.letra} na loja toda</h3></>}
                {!ZONAS[z.letra].setores.length ? <p className="hint">Esta área não tem setor comercial ligado no sistema.</p> : (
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
