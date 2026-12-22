// Leitor de código de barras USB (ou Bluetooth em modo teclado).
// O leitor "digita" o código muito rápido (poucos milissegundos entre as teclas) e termina com Enter ou Tab.
// Este gancho escuta o teclado da página inteira, reconhece essa rajada e entrega o código, esteja o cursor onde
// estiver. Se a rajada caiu dentro de um campo, o campo volta ao valor que tinha antes (o código não fica digitado
// na quantidade). Digitação humana é mais lenta e passa direto, sem ser tocada.

import { useEffect, useRef } from 'react'

const INTERVALO_MAX = 45 // ms entre teclas para contar como leitor
const MIN_CARACTERES = 6
const SILENCIO_SEM_ENTER = 120 // leitor configurado sem Enter: fecha a leitura após este silêncio

type Estado = { texto: string; ultimo: number; rapidas: number; campo: HTMLInputElement | HTMLTextAreaElement | null; valorAntes: string }

function restaurar(campo: HTMLInputElement | HTMLTextAreaElement, valor: string) {
  const proto = campo instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(campo, valor)
  campo.dispatchEvent(new Event('input', { bubbles: true }))
}

export function useLeitorUsb(onLer: (codigo: string) => void, ativo = true) {
  const cb = useRef(onLer)
  cb.current = onLer
  useEffect(() => {
    if (!ativo) return
    const e0 = (): Estado => ({ texto: '', ultimo: 0, rapidas: 0, campo: null, valorAntes: '' })
    let st = e0(), timer: ReturnType<typeof setTimeout> | null = null
    const ehLeitura = () => st.texto.length >= MIN_CARACTERES && st.rapidas >= st.texto.length - 1
    const concluir = () => {
      if (timer) { clearTimeout(timer); timer = null }
      const codigo = st.texto.trim(), campo = st.campo, antes = st.valorAntes
      st = e0()
      if (campo) restaurar(campo, antes)
      cb.current(codigo)
    }
    const tecla = (ev: KeyboardEvent) => {
      if (ev.ctrlKey || ev.altKey || ev.metaKey) return
      const agora = performance.now()
      if (ev.key === 'Enter' || ev.key === 'Tab') {
        if (ehLeitura() && agora - st.ultimo < 200) { ev.preventDefault(); ev.stopPropagation(); concluir() }
        else st = e0()
        return
      }
      if (ev.key.length !== 1) return
      if (st.texto && agora - st.ultimo > INTERVALO_MAX) st = e0()
      if (!st.texto) {
        const alvo = ev.target
        st.campo = alvo instanceof HTMLInputElement || alvo instanceof HTMLTextAreaElement ? alvo : null
        st.valorAntes = st.campo?.value ?? ''
      } else st.rapidas++
      st.texto += ev.key
      st.ultimo = agora
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => { if (ehLeitura() && st.texto.length >= 8) concluir(); else st = e0() }, SILENCIO_SEM_ENTER)
    }
    window.addEventListener('keydown', tecla, true)
    return () => { window.removeEventListener('keydown', tecla, true); if (timer) clearTimeout(timer) }
  }, [ativo])
}

/** Bipe curto de confirmação (ok) ou grave e longo (erro). */
export function bipe(ok: boolean) {
  try {
    const W = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }
    const Ctx = W.AudioContext ?? W.webkitAudioContext
    if (!Ctx) return
    const ctx = new Ctx(), o = ctx.createOscillator(), g = ctx.createGain()
    o.frequency.value = ok ? 1250 : 240
    o.type = ok ? 'sine' : 'square'
    g.gain.value = 0.08
    o.connect(g).connect(ctx.destination)
    o.start(); o.stop(ctx.currentTime + (ok ? 0.09 : 0.35))
    o.onended = () => ctx.close()
  } catch { /* sem som */ }
}
