// Leitor de código de barras pela câmera do celular: usa o leitor nativo do navegador (Android/Chrome) e, onde
// ele não existe (iPhone), a biblioteca ZXing, carregada só quando a câmera abre.
import { useEffect, useRef, useState } from 'react'

type Detector = { detect: (v: HTMLVideoElement) => Promise<{ rawValue: string }[]> }
declare global { interface Window { BarcodeDetector?: new (o: { formats: string[] }) => Detector } }

export default function LeitorCodigo({ onLer, onFechar }: { onLer: (codigo: string) => void; onFechar: () => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const [erro, setErro] = useState<string | null>(null)
  useEffect(() => {
    let parar = false, stream: MediaStream | null = null, raf = 0, controles: { stop: () => void } | null = null
    const achou = (c: string) => { if (parar) return; parar = true; try { navigator.vibrate?.(80) } catch { /* sem vibração */ } onLer(c.trim()) }
    ;(async () => {
      try {
        if (window.BarcodeDetector) {
          stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })
          const v = video.current!; v.srcObject = stream; await v.play()
          const det = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'codabar'] })
          const loop = async () => { if (parar) return; try { const r = await det.detect(v); if (r[0]?.rawValue) return achou(r[0].rawValue) } catch { /* quadro ruim */ } raf = requestAnimationFrame(() => void loop()) }
          void loop()
        } else {
          const { BrowserMultiFormatReader } = await import('@zxing/browser')
          const leitor = new BrowserMultiFormatReader()
          controles = await leitor.decodeFromConstraints({ video: { facingMode: { ideal: 'environment' } } }, video.current!, r => { if (r) achou(r.getText()) })
        }
      } catch (e) { setErro(e instanceof Error && /Permission|NotAllowed/i.test(e.name + e.message) ? 'Permita o uso da câmera para ler o código.' : 'Não foi possível abrir a câmera. Digite o código.') }
    })()
    return () => { parar = true; cancelAnimationFrame(raf); controles?.stop(); stream?.getTracks().forEach(t => t.stop()) }
  }, [onLer])
  return (
    <div className="leitor" role="dialog" aria-label="Ler código de barras">
      <video ref={video} playsInline muted />
      <div className="leitor-mira" aria-hidden />
      {erro && <p className="leitor-erro" role="alert">{erro}</p>}
      <button type="button" className="btn secondary" onClick={onFechar}>Fechar câmera</button>
    </div>
  )
}
