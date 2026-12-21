// Posologia guiada do Portal do veterinário: dose, unidade, via, intervalo e duração viram a frase da receita
// ("1 comprimido por via oral a cada 8 horas, durante 8 dias."). O veterinário pode completar ou escrever livre.

export type Indicacao = { dose: string; unidade: string; via: string; intervalo: string; duracao: string; complemento: string }
export const INDICACAO_VAZIA: Indicacao = { dose: '', unidade: 'comprimido', via: 'oral', intervalo: '', duracao: '', complemento: '' }

export const UNIDADES: { id: string; um: string; varios: string }[] = [
  { id: 'comprimido', um: 'comprimido', varios: 'comprimidos' },
  { id: 'capsula', um: 'cápsula', varios: 'cápsulas' },
  { id: 'gota', um: 'gota', varios: 'gotas' },
  { id: 'ml', um: 'mL', varios: 'mL' },
  { id: 'sache', um: 'sachê', varios: 'sachês' },
  { id: 'pipeta', um: 'pipeta', varios: 'pipetas' },
  { id: 'aplicacao', um: 'aplicação', varios: 'aplicações' },
  { id: 'medida', um: 'medida', varios: 'medidas' },
  { id: 'g', um: 'g', varios: 'g' },
  { id: 'unidade', um: 'unidade', varios: 'unidades' },
]
export const VIAS = [
  { id: 'oral', label: 'oral' }, { id: 'topica', label: 'tópica' }, { id: 'ocular', label: 'ocular' }, { id: 'otologica', label: 'otológica (ouvido)' },
  { id: 'subcutanea', label: 'subcutânea' }, { id: 'intramuscular', label: 'intramuscular' }, { id: '', label: '—' },
]
export const INTERVALOS = [
  { id: '4', label: 'a cada 4 horas' }, { id: '6', label: 'a cada 6 horas' }, { id: '8', label: 'a cada 8 horas' }, { id: '12', label: 'a cada 12 horas' },
  { id: '24', label: 'uma vez ao dia' }, { id: '48', label: 'a cada 48 horas' }, { id: '168', label: 'uma vez por semana' }, { id: '720', label: 'uma vez por mês' },
  { id: 'unica', label: 'dose única' }, { id: 'necessario', label: 'se necessário' },
]
export const DURACOES = [
  { id: '1', label: '1 dia' }, { id: '3', label: '3 dias' }, { id: '5', label: '5 dias' }, { id: '7', label: '7 dias' }, { id: '8', label: '8 dias' }, { id: '10', label: '10 dias' },
  { id: '14', label: '14 dias' }, { id: '15', label: '15 dias' }, { id: '21', label: '21 dias' }, { id: '28', label: '28 dias' }, { id: '30', label: '30 dias' },
  { id: '60', label: '60 dias' }, { id: '90', label: '90 dias' }, { id: 'continuo', label: 'uso contínuo' }, { id: '', label: '—' },
]

const numero = (d: string) => { const t = d.trim().replace(',', '.'); if (/^\d+\/\d+$/.test(t)) { const [a, b] = t.split('/').map(Number); return b ? a / b : NaN } return Number(t) }
const VIA_TXT: Record<string, string> = { oral: 'por via oral', topica: 'por via tópica', ocular: 'no olho', otologica: 'no ouvido', subcutanea: 'por via subcutânea', intramuscular: 'por via intramuscular' }

/** Frase da posologia a partir dos campos. */
export function montarPosologia(i: Indicacao) {
  const u = UNIDADES.find(x => x.id === i.unidade)
  const n = numero(i.dose)
  const dose = i.dose.trim() ? `${i.dose.trim().replace('.', ',')} ${u ? (Number.isFinite(n) && n > 1 ? u.varios : u.um) : ''}`.trim() : ''
  const via = VIA_TXT[i.via] ?? ''
  const intervalo = i.intervalo === 'unica' ? 'em dose única' : i.intervalo === 'necessario' ? 'se necessário' : INTERVALOS.find(x => x.id === i.intervalo)?.label ?? ''
  const unica = i.intervalo === 'unica'
  const duracao = unica || !i.duracao ? '' : i.duracao === 'continuo' ? 'uso contínuo' : `durante ${i.duracao} ${i.duracao === '1' ? 'dia' : 'dias'}`
  const base = [dose, via, intervalo].filter(Boolean).join(' ')
  const frase = [base, duracao].filter(Boolean).join(', ')
  const c0 = i.complemento.trim(), compl = c0 && c0.charAt(0).toUpperCase() + c0.slice(1)
  const fim = (s: string) => (s && !/[.!?]$/.test(s) ? `${s}.` : s)
  return [fim(frase ? frase.charAt(0).toUpperCase() + frase.slice(1) : ''), fim(compl)].filter(Boolean).join(' ')
}

/** Total que o tratamento usa (na unidade da dose), quando dá para calcular: dose × vezes ao dia × dias. */
export function totalTratamento(i: Indicacao) {
  const n = numero(i.dose), h = Number(i.intervalo), d = Number(i.duracao)
  if (!Number.isFinite(n) || n <= 0) return null
  if (i.intervalo === 'unica') return n
  if (!Number.isFinite(h) || h <= 0 || !Number.isFinite(d) || d <= 0) return null
  return Math.round(n * Math.ceil((d * 24) / h) * 100) / 100
}
