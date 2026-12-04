// Editor de um móvel da loja (no modo "Montar a loja"): tipo e código (ao criar), lugar, direção, medidas, espaço livre
// até os vizinhos e, em gôndolas e paredes, os módulos (prateleiras, ganchos ou misto em cada lado). O 3D mostra o
// rascunho ao vivo; só vale depois de salvar (aí as prateleiras de estoque acompanham).
import { type LadoTipo, type Movel, type MovelCfg, type TipoMovel, NOME_MOVEL, NOME_TIPO, TIPOS, TIPOS_MOVEL, configPadrao, corredores, sobrepoe, temModulos } from './moveis3d'

const prox = (t: LadoTipo) => TIPOS[(TIPOS.indexOf(t) + 1) % TIPOS.length]
const m2 = (v: number) => v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const LETRAS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')

/** Códigos livres para um tipo: uma letra (gôndola, parede) ou letra + número (pallet, balcão, checkout). */
export function codigosLivres(tipo: TipoMovel, ativos: Movel[]) {
  const usados = new Set(ativos.map(m => m.codigo))
  const letraUnico = new Set(ativos.filter(m => !temModulos(m.tipo)).map(m => m.codigo[0]))
  if (temModulos(tipo)) return LETRAS.filter(l => !usados.has(l) && !letraUnico.has(l))
  // Primeiro as letras que já são deste tipo (checkout Q → Q6), depois as livres; letra de outro tipo fica por último.
  const doTipo = new Set(ativos.filter(m => m.tipo === tipo).map(m => m.codigo[0])), outroTipo = new Set(ativos.filter(m => m.tipo !== tipo).map(m => m.codigo[0]))
  const ordem = [...LETRAS.filter(l => doTipo.has(l)), ...LETRAS.filter(l => !doTipo.has(l) && !outroTipo.has(l)), ...LETRAS.filter(l => !doTipo.has(l) && outroTipo.has(l))]
  const out: string[] = []
  for (const l of ordem) { if (usados.has(l)) continue; let i = 1; while (usados.has(`${l}${i}`)) i++; out.push(`${l}${i}`) }
  return out
}

function Num({ rotulo, valor, min, max, passo = 0.01, sufixo = 'm', escala = 1000, onChange }: { rotulo: string; valor: number; min: number; max: number; passo?: number; sufixo?: string; escala?: number; onChange: (v: number) => void }) {
  return (
    <label className="ed-campo">{rotulo}
      <span><input className="input" type="number" step={passo} min={min / escala} max={max / escala} defaultValue={Math.round(valor / escala * 1000) / 1000} key={valor}
        onBlur={e => { const v = e.target.valueAsNumber; if (Number.isFinite(v)) onChange(Math.round(Math.min(max, Math.max(min, v * escala)) * 1000) / 1000) }}
        onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />{sufixo}</span>
    </label>
  )
}

export function EditorMovel({ m, nova, todos, salvando, erro, onChange, onSalvar, onCancelar, onDesmontar, onBaixar }: {
  m: Movel; nova: boolean; todos: Movel[]; salvando: boolean; erro: string | null
  onChange: (m: Movel) => void; onSalvar: () => void; onCancelar: () => void; onDesmontar: () => void; onBaixar: () => void
}) {
  const c = m.config, mods = c.modulos ?? []
  const cfg = (p: Partial<MovelCfg>) => onChange({ ...m, config: { ...c, ...p } })
  const setModulos = (n: number) => { n = Math.max(1, Math.min(12, n)); const ult = mods[mods.length - 1] ?? { a: 'prateleiras', b: 'prateleiras' }; cfg({ modulos: Array.from({ length: n }, (_, i) => mods[i] ?? { ...ult }) }) }
  const outros = todos.filter(o => o.codigo !== m.codigo)
  const cor = corredores(m, outros), bate = sobrepoe(m, outros)
  const parede = m.tipo === 'parede'

  return (
    <form className="ed" onSubmit={e => { e.preventDefault(); onSalvar() }}>
      <header className="ed-cab">
        <h2>{nova ? 'Novo móvel' : `${NOME_MOVEL[m.tipo]} ${m.codigo}`}</h2>
        {!nova && <button type="button" className="btn secondary" onClick={onBaixar}>Baixar .glb</button>}
      </header>

      {nova && (
        <div className="ed-linha">
          <label className="ed-campo">Tipo
            <select className="input" value={m.tipo} onChange={e => { const t = e.target.value as TipoMovel; onChange({ ...m, tipo: t, codigo: codigosLivres(t, outros)[0] ?? '', config: configPadrao(t) }) }}>
              {TIPOS_MOVEL.map(t => <option key={t} value={t}>{NOME_MOVEL[t]}</option>)}
            </select>
          </label>
          <label className="ed-campo">Código
            <select className="input" value={m.codigo} onChange={e => onChange({ ...m, codigo: e.target.value })}>
              {codigosLivres(m.tipo, outros).map(l => <option key={l} value={l}>{l}</option>)}
            </select>
          </label>
        </div>
      )}
      <label className="ed-campo ed-largo">Nome (opcional)<input className="input" maxLength={80} value={m.nome ?? ''} onChange={e => onChange({ ...m, nome: e.target.value })} placeholder="Ex.: Rações secas" /></label>

      <fieldset className="ed-grupo"><legend>Lugar</legend>
        <p className="hint">No mapa, arraste o móvel para mudar o lugar. Ou digite a posição do centro.</p>
        <div className="ed-linha">
          <Num rotulo="Posição X" valor={m.x} min={-60} max={60} escala={1} onChange={v => onChange({ ...m, x: v })} />
          <Num rotulo="Posição Z" valor={m.z} min={-60} max={60} escala={1} onChange={v => onChange({ ...m, z: v })} />
          <Num rotulo="Direção" valor={m.rotacao} min={0} max={359} passo={1} escala={1} sufixo="°" onChange={v => onChange({ ...m, rotacao: v })} />
          <button type="button" className="btn secondary" onClick={() => onChange({ ...m, rotacao: (m.rotacao + 90) % 360 })}>Girar 90°</button>
        </div>
        <table className="ed-corr"><caption>Espaço livre até o vizinho</caption><tbody>
          {(['fundo', 'frente', 'esquerda', 'direita'] as const).map(k => (
            <tr key={k}><th scope="row">{k[0].toUpperCase() + k.slice(1)}</th><td>{cor[k] ? `${m2(cor[k]!.d)} m` : '—'}</td><td className="muted">{cor[k] ? `até ${cor[k]!.codigo}` : 'sem vizinho'}</td></tr>))}
        </tbody></table>
        {bate && <p className="notice error" role="alert">Este móvel está sobreposto a outro.</p>}
      </fieldset>

      <fieldset className="ed-grupo"><legend>Medidas</legend>
        <div className="ed-linha">
          <Num rotulo="Comprimento" valor={c.comprimento} min={300} max={15000} onChange={v => cfg({ comprimento: v })} />
          <Num rotulo="Largura" valor={c.profundidade} min={200} max={3000} onChange={v => cfg({ profundidade: v })} />
          <Num rotulo="Altura" valor={c.altura} min={300} max={3000} onChange={v => cfg({ altura: v, alturaTampo: Math.min(c.alturaTampo ?? v, v) })} />
          {m.tipo === 'gondola' && <Num rotulo="Altura do tampo" valor={c.alturaTampo ?? c.altura - 270} min={300} max={c.altura} onChange={v => cfg({ alturaTampo: v })} />}
        </div>
      </fieldset>

      {temModulos(m.tipo) && (
        <fieldset className="ed-grupo"><legend>Módulos</legend>
          <div className="ed-linha">
            <span className="ed-passo" role="group" aria-label="Quantos módulos">
              <button type="button" className="btn secondary icon" onClick={() => setModulos(mods.length - 1)} disabled={mods.length <= 1} aria-label="Tirar um módulo">−</button>
              <b aria-live="polite">{mods.length}</b>
              <button type="button" className="btn secondary icon" onClick={() => setModulos(mods.length + 1)} disabled={mods.length >= 12} aria-label="Pôr mais um módulo">+</button>
            </span>
            <small className="muted">de {m2(c.comprimento / Math.max(1, mods.length) / 1000)} m</small>
            <label className="ed-campo">Prateleiras por lado
              <select className="input" value={c.prateleiras ?? 4} onChange={e => cfg({ prateleiras: Number(e.target.value) })}>{[1, 2, 3, 4].map(n => <option key={n} value={n}>{n}</option>)}</select>
            </label>
          </div>
          <div className="ed-linha">
            {m.tipo === 'gondola' && <><label className="ed-check"><input type="checkbox" checked={!!c.pontaInicio} onChange={e => cfg({ pontaInicio: e.target.checked })} /> Ponta no início</label>
              <label className="ed-check"><input type="checkbox" checked={!!c.pontaFim} onChange={e => cfg({ pontaFim: e.target.checked })} /> Ponta no fim</label></>}
            <label className="ed-check"><input type="checkbox" checked={!!c.inverter} onChange={e => cfg({ inverter: e.target.checked })} /> Numerar do outro lado</label>
          </div>
          <table className="ed-mods">
            <caption className="sr-only">Clique num lado para trocar entre prateleiras, ganchos e misto.</caption>
            <thead><tr><th>Módulo</th><th>{parede ? 'Frente' : 'Lado A'}</th>{!parede && <th>Lado B</th>}</tr></thead>
            <tbody>{mods.map((md, i) => (
              <tr key={i}><th scope="row">{m.codigo}{i + 1}</th>
                {(parede ? ['a'] as const : ['a', 'b'] as const).map(l => (
                  <td key={l}><button type="button" className="ed-tipo" data-t={md[l]} onClick={() => cfg({ modulos: mods.map((x, j) => (j === i ? { ...x, [l]: prox(x[l]) } : x)) })}
                    aria-label={`${m.codigo}${i + 1} ${parede ? 'frente' : `lado ${l.toUpperCase()}`}: ${NOME_TIPO[md[l]]}. Clique para trocar.`}>{NOME_TIPO[md[l]]}</button></td>))}
              </tr>))}
            </tbody>
          </table>
          <div className="ed-linha">{TIPOS.map(t => <button key={t} type="button" className="seg" onClick={() => cfg({ modulos: mods.map(() => ({ a: t, b: t })) })}>Tudo {NOME_TIPO[t].toLowerCase()}</button>)}</div>
          <details className="ed-mais"><summary>Faixas de categoria</summary>
            {(parede ? ['A'] as const : ['A', 'B'] as const).map(l => (
              <div className="ed-linha" key={l}>
                <label className="ed-campo ed-largo">{parede ? 'Texto' : `Lado ${l}`}<input className="input" maxLength={20} value={(l === 'A' ? c.categoriaA : c.categoriaB) ?? ''} onChange={e => cfg(l === 'A' ? { categoriaA: e.target.value } : { categoriaB: e.target.value })} placeholder="Ex.: Brinquedos" /></label>
                <label className="ed-campo">Cor<select className="input" value={(l === 'A' ? c.corA : c.corB) ?? 'azul'} onChange={e => cfg(l === 'A' ? { corA: e.target.value as 'azul' } : { corB: e.target.value as 'azul' })}><option value="azul">Azul</option><option value="amarelo">Amarelo</option></select></label>
              </div>))}
          </details>
        </fieldset>
      )}

      {erro && <p className="notice error" role="alert">{erro}</p>}
      <div className="ed-botoes">
        <button type="submit" className="btn" disabled={salvando || !m.codigo}>{salvando ? 'Salvando…' : nova ? 'Criar' : 'Salvar'}</button>
        <button type="button" className="btn secondary" onClick={onCancelar} disabled={salvando}>Cancelar</button>
        {!nova && <button type="button" className="btn secondary ed-perigo" onClick={onDesmontar} disabled={salvando}>Desmontar</button>}
      </div>
      <p className="hint">Ao salvar, as prateleiras do estoque acompanham: ganchos viram gancheira e prateleira que sai da montagem devolve o saldo ao depósito.</p>
    </form>
  )
}
