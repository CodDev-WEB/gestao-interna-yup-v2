// Receita do Portal do veterinário: o documento impresso (usado no portal da clínica e no balcão da loja).
// Imprime só a receita: a classe no <body> esconde o resto da página durante a impressão.
import { useEffect } from 'react'

export type Disp = 'disponivel' | 'ultimas' | 'falta'
export type ItemReceita = { idmercadoriavariacao: number; descricao: string; qtd: number; posologia: string; indicacao?: { dose: string; unidade: string; via: string; intervalo: string; duracao: string; complemento: string } | null; dias?: number | null; preco: number | null; controlado: string | null; disponibilidade: Disp; estoque_agora?: number | null }
export type Receita = {
  id: number; codigo: string; medico_id: number; tutor_nome: string; tutor_telefone: string | null; tutor_email?: string | null; paciente_nome: string; especie: string | null; raca: string | null
  idade: string | null; peso: string | null; observacao: string | null; itens: ItemReceita[]; status: 'emitida' | 'separada' | 'retirada' | 'cancelada'; criado_em: string
  separada_em: string | null; separada_por: string | null; retirada_em: string | null; retirada_por: string | null
  cancelada_em: string | null; cancelada_por: string | null; motivo_cancelamento: string | null; impressoes: number
}
export type MedicoPub = { id: number; nome: string; crmv: string; uf: string; codigo: string; modo?: 'receita' | 'estoque' }
export type ConfigPub = {
  setores: string[]; mostrar_preco: boolean; mostrar_qtd: boolean; validade_dias: number
  clinica_nome: string | null; clinica_endereco: string | null; clinica_telefone: string | null
  loja_nome: string | null; loja_endereco: string | null; loja_telefone: string | null
}

export const STATUS_RECEITA: Record<Receita['status'], { label: string; tom: string }> = {
  emitida: { label: 'Aguardando a loja', tom: 'info' },
  separada: { label: 'Separada na loja', tom: 'warn' },
  retirada: { label: 'Retirada pelo tutor', tom: 'good' },
  cancelada: { label: 'Cancelada', tom: 'bad' },
}
export const DISP: Record<Disp, { label: string; tom: string }> = {
  disponivel: { label: 'Disponível', tom: 'good' },
  ultimas: { label: 'Últimas unidades', tom: 'warn' },
  falta: { label: 'Em falta', tom: 'bad' },
}
export const dataHora = (iso: string) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'America/Belem' })
export const dataSo = (iso: string | Date) => new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'America/Belem' })
export const telefone = (t: string | null) => {
  const d = (t ?? '').replace(/\D/g, '')
  if (d.length < 10) return t ?? ''
  return `(${d.slice(0, 2)}) ${d.slice(2, d.length - 4)}-${d.slice(-4)}`
}

/** Imprime só a receita da tela. */
export function imprimirReceita() {
  document.body.classList.add('imprimindo-receita')
  const fim = () => { document.body.classList.remove('imprimindo-receita'); window.removeEventListener('afterprint', fim) }
  window.addEventListener('afterprint', fim)
  window.print()
  setTimeout(fim, 1500)
}

export function ReceitaDoc({ r, medico, config }: { r: Receita; medico: MedicoPub | null; config: ConfigPub }) {
  useEffect(() => () => document.body.classList.remove('imprimindo-receita'), [])
  const validade = new Date(new Date(r.criado_em).getTime() + config.validade_dias * 86400_000)
  const controlados = r.itens.filter(i => i.controlado)
  const paciente = [r.especie, r.raca, r.idade && `${r.idade}`, r.peso && (/^\d+([.,]\d+)?$/.test(r.peso.trim()) ? `${r.peso.trim()} kg` : r.peso)].filter(Boolean).join(' · ')
  return (
    <article className="receita-doc" aria-label={`Receita ${r.codigo}`}>
      {r.status === 'cancelada' && <div className="receita-cancelada" aria-hidden>CANCELADA</div>}
      <header className="receita-cab">
        <div>
          <strong>{config.clinica_nome || 'Clínica veterinária'}</strong>
          {config.clinica_endereco && <span>{config.clinica_endereco}</span>}
          {config.clinica_telefone && <span>Tel. {config.clinica_telefone}</span>}
        </div>
        <div className="receita-cod">
          <span>Receita veterinária</span>
          <b>{r.codigo}</b>
          <span>{dataHora(r.criado_em)}</span>
        </div>
      </header>

      <section className="receita-partes">
        <div><small>Paciente</small><b>{r.paciente_nome}</b>{paciente && <span>{paciente}</span>}</div>
        <div><small>Tutor</small><b>{r.tutor_nome}</b>{r.tutor_telefone && <span>{telefone(r.tutor_telefone)}</span>}</div>
      </section>

      <ol className="receita-itens">
        {r.itens.map(i => (
          <li key={i.idmercadoriavariacao}>
            <div className="receita-item-l"><b>{i.descricao}</b><span>{i.qtd} {i.qtd === 1 ? 'unidade' : 'unidades'}</span></div>
            {i.posologia && <p>{i.posologia}</p>}
            {i.controlado && <small className="receita-ctrl">{i.controlado === 'antimicrobiano' ? 'Antimicrobiano' : 'Medicamento controlado'}: exige receituário próprio.</small>}
          </li>
        ))}
      </ol>

      {r.observacao && <section className="receita-obs"><small>Orientações</small><p>{r.observacao}</p></section>}

      {controlados.length > 0 && (
        <p className="receita-aviso">
          {controlados.length === 1 ? 'O item marcado' : 'Os itens marcados'} só {controlados.length === 1 ? 'é dispensado' : 'são dispensados'} com o receituário exigido pela legislação
          (receita de controle especial ou receita de antimicrobiano), preenchido e assinado pelo veterinário.
        </p>
      )}

      <footer className="receita-rodape">
        <div className="receita-assina">
          <span className="receita-linha" />
          <b>{medico ? `Dr(a). ${medico.nome}` : 'Médico(a) veterinário(a)'}</b>
          {medico && <span>CRMV-{medico.uf} {medico.crmv}</span>}
          <small>Assinatura e carimbo</small>
        </div>
        <div className="receita-loja">
          <small>Retire na loja · válida até {dataSo(validade)}</small>
          {config.loja_nome && <b>{config.loja_nome}</b>}
          {config.loja_endereco && <span>{config.loja_endereco}</span>}
          {config.loja_telefone && <span>Tel. {config.loja_telefone}</span>}
          <span>Apresente o código <b>{r.codigo}</b> no balcão.</span>
        </div>
      </footer>
    </article>
  )
}
