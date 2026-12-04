// Editor de uma gôndola montável do mapa da loja: letra (ao criar), posição e direção, medidas, quantos módulos e,
// em cada módulo, o que vai de cada lado (prateleiras, ganchos ou misto). O 3D do mapa mostra o rascunho ao vivo;
// só vale depois de salvar (aí as prateleiras de estoque acompanham a montagem).
import { type Gondola, type GondolaCfg, type LadoTipo, NOME_TIPO, TIPOS } from './gondola3d'

const PASSO = 0.25 // metros por clique nas setas
const prox = (t: LadoTipo) => TIPOS[(TIPOS.indexOf(t) + 1) % TIPOS.length]

function Medida({ rotulo, valor, min, max, onChange }: { rotulo: string; valor: number; min: number; max: number; onChange: (mm: number) => void }) {
  return (
    <label className="gd-campo">{rotulo}
      <span><input className="input" type="number" step={0.01} min={min / 1000} max={max / 1000} defaultValue={valor / 1000} key={valor}
        onBlur={e => { const v = e.target.valueAsNumber; if (Number.isFinite(v)) onChange(Math.round(Math.min(max, Math.max(min, v * 1000)))) }}
        onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} /> m</span>
    </label>
  )
}

export function MontarGondola({ gd, nova, livres, salvando, erro, onChange, onSalvar, onCancelar }: {
  gd: Gondola; nova: boolean; livres: string[]; salvando: boolean; erro: string | null
  onChange: (g: Gondola) => void; onSalvar: () => void; onCancelar: () => void
}) {
  const c = gd.config
  const cfg = (p: Partial<GondolaCfg>) => onChange({ ...gd, config: { ...c, ...p } })
  const mover = (dx: number, dz: number) => onChange({ ...gd, x: Math.round((gd.x + dx) * 100) / 100, z: Math.round((gd.z + dz) * 100) / 100 })
  const setModulos = (n: number) => {
    n = Math.max(1, Math.min(12, n))
    const ult = c.modulos[c.modulos.length - 1] ?? { a: 'prateleiras', b: 'prateleiras' }
    cfg({ modulos: Array.from({ length: n }, (_, i) => c.modulos[i] ?? { ...ult }) })
  }
  const lado = (i: number, l: 'a' | 'b') => cfg({ modulos: c.modulos.map((m, j) => (j === i ? { ...m, [l]: prox(m[l]) } : m)) })
  const todos = (t: LadoTipo) => cfg({ modulos: c.modulos.map(() => ({ a: t, b: t })) })
  const larg = c.comprimento / c.modulos.length / 1000

  return (
    <form className="gd-editor" onSubmit={e => { e.preventDefault(); onSalvar() }}>
      <h2>{nova ? 'Nova gôndola' : `Montar a gôndola ${gd.letra}`}</h2>
      <p className="hint">O mapa mostra a montagem enquanto você mexe. Ela só vale depois de salvar: aí as prateleiras do estoque acompanham (ganchos viram gancheira e prateleira tirada devolve o saldo ao depósito).</p>

      {nova && (
        <div className="gd-linha">
          <label className="gd-campo">Letra
            <select className="input" value={gd.letra} onChange={e => onChange({ ...gd, letra: e.target.value })}>
              {livres.map(l => <option key={l} value={l}>{l}</option>)}
            </select>
          </label>
          <label className="gd-campo gd-largo">Nome (opcional)
            <input className="input" maxLength={80} value={gd.nome ?? ''} onChange={e => onChange({ ...gd, nome: e.target.value })} placeholder="Ex.: Promoções do mês" />
          </label>
        </div>
      )}

      <fieldset className="gd-grupo"><legend>Lugar na loja</legend>
        <div className="gd-setas" role="group" aria-label="Mover a gôndola">
          <button type="button" className="btn secondary icon" onClick={() => mover(0, -PASSO)} aria-label="Mover para o fundo da loja">↑</button>
          <button type="button" className="btn secondary icon" onClick={() => mover(-PASSO, 0)} aria-label="Mover para a esquerda">←</button>
          <button type="button" className="btn secondary icon" onClick={() => mover(PASSO, 0)} aria-label="Mover para a direita">→</button>
          <button type="button" className="btn secondary icon" onClick={() => mover(0, PASSO)} aria-label="Mover para a frente da loja">↓</button>
          <button type="button" className="btn secondary" onClick={() => onChange({ ...gd, rotacao: (gd.rotacao + 90) % 360 })}>Girar 90°</button>
        </div>
        <small className="muted">Cada clique anda 25 cm. Posição {gd.x.toFixed(2).replace('.', ',')} m × {gd.z.toFixed(2).replace('.', ',')} m · direção {gd.rotacao}°</small>
      </fieldset>

      <fieldset className="gd-grupo"><legend>Medidas</legend>
        <div className="gd-linha">
          <Medida rotulo="Comprimento" valor={c.comprimento} min={1000} max={15000} onChange={v => cfg({ comprimento: v })} />
          <Medida rotulo="Largura" valor={c.profundidade} min={400} max={1500} onChange={v => cfg({ profundidade: v })} />
          <Medida rotulo="Altura (cabeceira)" valor={c.altura} min={800} max={2500} onChange={v => cfg({ altura: v, alturaTampo: Math.min(c.alturaTampo, v - 100) })} />
          <Medida rotulo="Altura do tampo" valor={c.alturaTampo} min={600} max={c.altura - 100} onChange={v => cfg({ alturaTampo: v })} />
        </div>
        <div className="gd-linha">
          <label className="gd-campo">Prateleiras por lado
            <select className="input" value={c.prateleiras} onChange={e => cfg({ prateleiras: Number(e.target.value) })}>{[1, 2, 3, 4].map(n => <option key={n} value={n}>{n}</option>)}</select>
          </label>
          <label className="gd-check"><input type="checkbox" checked={c.pontaInicio} onChange={e => cfg({ pontaInicio: e.target.checked })} /> Ponta no início</label>
          <label className="gd-check"><input type="checkbox" checked={c.pontaFim} onChange={e => cfg({ pontaFim: e.target.checked })} /> Ponta no fim</label>
        </div>
      </fieldset>

      <fieldset className="gd-grupo"><legend>Módulos</legend>
        <div className="gd-linha">
          <div className="gd-setas" role="group" aria-label="Quantos módulos">
            <button type="button" className="btn secondary icon" onClick={() => setModulos(c.modulos.length - 1)} disabled={c.modulos.length <= 1} aria-label="Tirar um módulo">−</button>
            <b aria-live="polite">{c.modulos.length} módulos</b>
            <button type="button" className="btn secondary icon" onClick={() => setModulos(c.modulos.length + 1)} disabled={c.modulos.length >= 12} aria-label="Pôr mais um módulo">+</button>
          </div>
          <small className="muted">{larg.toFixed(2).replace('.', ',')} m cada</small>
        </div>
        <div className="gd-todos" role="group" aria-label="Montar todos os módulos igual">
          {TIPOS.map(t => <button key={t} type="button" className="chip" onClick={() => todos(t)}>Tudo {NOME_TIPO[t].toLowerCase()}</button>)}
        </div>
        <table className="gd-mods">
          <caption className="sr-only">Montagem de cada módulo. Clique num lado para trocar entre prateleiras, ganchos e misto.</caption>
          <thead><tr><th>Módulo</th><th>Lado A</th><th>Lado B</th></tr></thead>
          <tbody>{c.modulos.map((m, i) => (
            <tr key={i}><th scope="row">{gd.letra}{i + 1}</th>
              {(['a', 'b'] as const).map(l => (
                <td key={l}><button type="button" className={`gd-tipo gd-${m[l]}`} onClick={() => lado(i, l)} aria-label={`${gd.letra}${i + 1} lado ${l.toUpperCase()}: ${NOME_TIPO[m[l]]}. Clique para trocar.`}>{NOME_TIPO[m[l]]}</button></td>
              ))}
            </tr>))}
          </tbody>
        </table>
        <small className="muted">Misto: prateleiras embaixo e ganchos em cima.</small>
      </fieldset>

      <fieldset className="gd-grupo"><legend>Faixas de categoria</legend>
        {(['A', 'B'] as const).map(l => (
          <div className="gd-linha" key={l}>
            <label className="gd-campo gd-largo">Lado {l}
              <input className="input" maxLength={20} value={l === 'A' ? c.categoriaA : c.categoriaB} onChange={e => cfg(l === 'A' ? { categoriaA: e.target.value } : { categoriaB: e.target.value })} placeholder="Ex.: Brinquedos" />
            </label>
            <label className="gd-campo">Cor
              <select className="input" value={l === 'A' ? c.corA : c.corB} onChange={e => cfg(l === 'A' ? { corA: e.target.value as GondolaCfg['corA'] } : { corB: e.target.value as GondolaCfg['corB'] })}>
                <option value="azul">Azul</option><option value="amarelo">Amarelo</option>
              </select>
            </label>
          </div>
        ))}
      </fieldset>

      {erro && <p className="notice error" role="alert">{erro}</p>}
      <div className="gd-botoes">
        <button type="submit" className="btn" disabled={salvando || !gd.letra}>{salvando ? 'Salvando…' : nova ? 'Criar gôndola' : 'Salvar montagem'}</button>
        <button type="button" className="btn secondary" onClick={onCancelar} disabled={salvando}>Cancelar</button>
      </div>
    </form>
  )
}
