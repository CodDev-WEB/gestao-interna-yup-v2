// Auditoria de bonificação (Fornecedores → Auditoria de bonificação).
// O fornecedor manda a mercadoria faturada numa NF-e e a bonificação em outra NF-e (ou em linhas da mesma nota, com a
// marca de bonificação). O ERP não liga uma nota à outra; aqui a ligação é feita assim:
//  - nota de bonificação = nota de entrada (55 ou 1A) com itens marcados como bonificação;
//  - nota faturada = a nota de entrada do mesmo fornecedor (cadastros unificados contam como um) com itens normais,
//    de 4 dias antes a 4 dias depois, com mais produtos em comum e mais perto no tempo; bonificação dentro da própria
//    nota faturada fica com ela. Várias notas de bonificação da mesma nota faturada viram um só evento.
// Diluição (custo correto):
//  - mesmo produto (vem faturado e bonificado): custo = valor pago ÷ (unidades faturadas + bonificadas);
//  - produto diferente (brinde, amostra, outro item): o item bonificado custa zero; com rateio, o valor dele na nota
//    reduz o custo de todos os itens faturados na proporção do valor (custo × (1 − valor desses itens ÷ valor faturado)).
// Conferência do lançamento no ERP: a nota de bonificação deve usar a natureza BONIFICAÇÃO (não gera conta a pagar nem
// custo); item bonificado lançado com custo cheio aumenta o custo médio; o custo de cada item é comparado com o diluído.
// Validade e saída: validade do bonificado comparada com a do mesmo item faturado, dias até vencer, se vende a tempo
// no ritmo dos últimos 90 dias e se o item tem saída.
import type { Supabase } from './supabase/client'
import { DashError } from './dash'

type Num = number | string | null
const n = (v: Num | undefined) => (v === null || v === undefined || v === '' ? 0 : Number(v))
const r2 = (v: number) => Math.round(v * 100) / 100
const r4 = (v: number) => Math.round(v * 10000) / 10000
const ISO = /^\d{4}-\d{2}-\d{2}$/
const DIA = 86_400_000
const diaDe = (iso: string) => new Date(Date.parse(iso) - 3 * 3_600_000).toISOString().slice(0, 10)
const soma = (d: string, k: number) => new Date(Date.parse(`${d}T12:00:00Z`) + k * DIA).toISOString().slice(0, 10)
const dias = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DIA)
const blocos = (ids: number[], t = 150) => { const out: number[][] = []; for (let i = 0; i < ids.length; i += t) out.push(ids.slice(i, i + t)); return out }
const nomePessoa = (p?: { nome: string | null; sobrenome: string | null }) => p ? [p.nome, p.sobrenome].map(x => String(x ?? '').trim()).filter(Boolean).join(' ') || null : null
// Produto da linha: o código do item; linha sem produto vinculado (código 0) fica separada pela descrição.
export const chaveDe = (l: { idmercadoriavariacao: number | null; descricao: string | null }) => Number(l.idmercadoriavariacao) > 0 ? String(Number(l.idmercadoriavariacao)) : `d:${String(l.descricao ?? '').trim().toUpperCase()}`
const loteReal = (l: string | null) => { const t = String(l ?? '').trim(); return t && !/^0*1?$/.test(t) ? t : null }
const JANELA = 4
const NATUREZA_BONIF = new Set([10005, 10006])
const NATUREZA_NOME: Record<number, string> = { 4: 'COMPRA DENTRO DO ESTADO', 5: 'COMPRA FORA DO ESTADO' }
const VALIDADE_CURTA = 90

type Doc = { _iddocumento: number; datahora: string; idpessoa: number | null; modelo: string | null; numero: string | null; idnaturezaoperacao: number | null; tipomovimentofinanceiro: string | null; status: string | null }
export type Lin = { _iddocumento: number; _idsequencia: number; idmercadoriavariacao: number | null; descricao: string | null; qtd: Num; qtdestoque: Num; valtotalliquido: Num; flagbonificacao: string | null; lote: string | null; dtvalidade: string | null }
/** texto: o que aconteceu (com nota, quantidades e valores); impacto: quanto custa em R$; acao: como corrigir. */
export type Sinal = { nivel: 'erro' | 'atencao' | 'info'; codigo: string; texto: string; item?: string; impacto?: number; acao?: string }

export async function auditoriaBonificacao(db: Supabase, q: URLSearchParams, hoje: string) {
  const ate = ISO.test(q.get('ate') ?? '') ? q.get('ate')! : hoje
  const de = ISO.test(q.get('de') ?? '') ? q.get('de')! : soma(ate, -89)
  if (de > ate) throw new DashError('Período inválido.')
  if (dias(de, ate) > 400) throw new DashError('Escolha um período de até 400 dias.')
  const fq = q.get('fornecedor'), fornFiltro = fq && /^\d{1,10}$/.test(fq) ? Number(fq) : null
  const ratear = q.get('ratear') !== '0'

  const { doc, porDoc, fat, bon, grupos, fornDe, docsBon } = await parear(db, de, ate, fornFiltro)
  if (!docsBon.length) return { de, ate, ratear, eventos: [], total: resumo([]) }

  // Custos lançados, produtos, ritmo de venda e vendas desde a entrada.
  const todasLin = [...grupos.values()].flatMap(g => [...(g.faturada ? porDoc.get(g.faturada) ?? [] : []), ...g.bonificacoes.flatMap(b => g.faturada === b ? [] : bon(b))])
  const docsLin = [...new Set(todasLin.map(l => Number(l._iddocumento)))]
  const itens = [...new Set(todasLin.map(l => Number(l.idmercadoriavariacao)).filter(x => x > 0))]
  const inicio = [...grupos.values()].reduce((m, g) => { const d = diaDe(doc.get(g.faturada ?? g.bonificacoes[0])!.datahora); return d < m ? d : m }, ate)
  const pessoas = [...new Set(docsBon.map(id => fornDe(doc.get(id)!)))]
  const [custos, prods, repo, vendas, nomes] = await Promise.all([
    Promise.all(blocos(docsLin).map(b => db.selectAll<{ _iddocumento: number; _idsequencia: number; valcusto: Num }>('erp_documento_mercadoria_custo', `_iddocumento=in.(${b.join(',')})&select=_iddocumento,_idsequencia,valcusto`))).then(x => x.flat()),
    Promise.all(blocos(itens).map(b => db.select<{ idmercadoriavariacao: number; descricao: string | null; estoque_atual: Num }>('vw_produto_lista', `idmercadoriavariacao=in.(${b.join(',')})&select=idmercadoriavariacao,descricao,estoque_atual`))).then(x => x.flat()),
    Promise.all(blocos(itens).map(b => db.select<{ idmercadoriavariacao: number; classe: string | null; venda_media_diaria: Num }>('vw_reposicao', `idmercadoriavariacao=in.(${b.join(',')})&select=idmercadoriavariacao,classe,venda_media_diaria`))).then(x => x.flat()),
    Promise.all(blocos(itens).map(b => db.selectAll<{ idmercadoriavariacao: number; data: string; qtd: Num }>('vw_venda_item', `idempresa=eq.1&idmercadoriavariacao=in.(${b.join(',')})&data=gte.${inicio}&select=idmercadoriavariacao,data,qtd`))).then(x => x.flat()),
    pessoas.length ? db.select<{ _idpessoa: number; nome: string | null; sobrenome: string | null }>('erp_pessoa', `_idpessoa=in.(${pessoas.join(',')})&select=_idpessoa,nome,sobrenome`) : Promise.resolve([]),
  ])
  const custo = new Map(custos.map(c => [`${c._iddocumento}|${c._idsequencia}`, n(c.valcusto)]))
  const prod = new Map(prods.map(p => [Number(p.idmercadoriavariacao), p]))
  const rep = new Map(repo.map(r => [Number(r.idmercadoriavariacao), r]))
  const nome = new Map(nomes.map(p => [Number(p._idpessoa), nomePessoa(p) ?? `Fornecedor ${p._idpessoa}`]))

  const eventos = [...grupos.values()].map(g => {
    const fd = g.faturada ? doc.get(g.faturada)! : null, bd = g.bonificacoes.map(id => doc.get(id)!)
    const data = diaDe((fd ?? bd[0]).datahora)
    const lf = g.faturada ? fat(g.faturada) : []
    const lb = linhasBonificadas(g, bon)
    const valorBon = lb.reduce((a, l) => a + n(l.valtotalliquido), 0)
    const { k, taxa, valorFat, valorOutros } = rateio(lf, lb, custo, ratear)
    const sinais: Sinal[] = []
    const nf = (id: number) => `NF ${doc.get(id)?.numero ?? id}`
    const nfsDe = (ls: Lin[]) => [...new Set(ls.map(l => Number(l._iddocumento)))].map(nf).join(', ')
    const fmtDia = (iso: string) => br(diaDe(iso))

    // Natureza da operação das notas de bonificação: uma por nota, com o valor que virou conta a pagar.
    for (const d of bd.filter(d => Number(d._iddocumento) !== g.faturada && !NATUREZA_BONIF.has(Number(d.idnaturezaoperacao)))) {
      const id = Number(d._iddocumento), valor = bon(id).reduce((a, l) => a + n(l.valtotalliquido), 0)
      const nat = Number(d.idnaturezaoperacao), certa = nat === 5 ? 'BONIFICAÇÃO FORA DO ESTADO' : 'BONIFICAÇÃO DENTRO DO ESTADO'
      sinais.push({ nivel: 'erro', codigo: 'natureza', impacto: valor,
        texto: `${nf(id)} de ${fmtDia(d.datahora)} (${fmt(valor)} em mercadoria bonificada) foi lançada com a natureza ${NATUREZA_NOME[nat] ?? `nº ${nat}`}${d.tipomovimentofinanceiro === 'P' ? `, que gera conta a pagar de ${fmt(valor)} e dá custo cheio aos itens` : ''}.`,
        acao: `No ERP, abra a ${nf(id)}, troque a natureza da operação para ${certa} e confira se ficou conta a pagar dessa nota no financeiro (a loja não deve pagar a bonificação).` })
    }
    if (!fd && bd.every(d => Number(d.idpessoa ?? 0) <= 1)) sinais.push({ nivel: 'atencao', codigo: 'sem_fornecedor',
      texto: `${bd.map(d => nf(Number(d._iddocumento))).join(', ')} foi lançada no cadastro genérico (consumidor), não no cadastro do fornecedor. Assim a nota não aparece nas compras do fornecedor e não dá para ligá-la à nota faturada.`,
      acao: 'No ERP, troque o participante da nota para o fornecedor que mandou a mercadoria.' })
    else if (!fd) sinais.push({ nivel: 'atencao', codigo: 'sem_faturada',
      texto: `Não há nota faturada deste fornecedor de ${JANELA} dias antes a ${JANELA} dias depois de ${bd.map(d => `${nf(Number(d._iddocumento))} (${fmtDia(d.datahora)})`).join(', ')}. Ou a bonificação veio sozinha (mercadoria grátis, sem compra), ou a compra foi lançada em outra data ou em outro cadastro.`,
      acao: 'Confira com o fornecedor a qual pedido a bonificação pertence. Se veio sozinha, o custo certo dos itens é zero.' })

    // Itens: um por produto, com faturado e bonificado lado a lado.
    const ids = [...new Set([...lf, ...lb].map(chaveDe))]
    let custoIndevido = 0
    const linhasItem = ids.map(id => {
      const f = lf.filter(l => chaveDe(l) === id), b = lb.filter(l => chaveDe(l) === id)
      const idm = id.startsWith('d:') ? null : Number(id)
      const qf = f.reduce((a, l) => a + un(l), 0), qb = b.reduce((a, l) => a + un(l), 0)
      const pago = f.reduce((a, l) => a + n(l.valtotalliquido), 0), valorB = b.reduce((a, l) => a + n(l.valtotalliquido), 0)
      const custoNota = qf > 0 ? pago / qf : null
      // Custo do faturado: o custo que o ERP lançou nas linhas faturadas (já com impostos e frete); sem ele, o valor da nota.
      const cl = (l: Lin) => custo.get(`${l._iddocumento}|${l._idsequencia}`)
      const custoFat = f.length && f.every(l => cl(l) !== undefined) ? f.reduce((a, l) => a + cl(l)! * un(l), 0) : pago
      // Custo correto (diluído) por unidade de estoque.
      // Mesmo produto: o pago se divide pelas unidades faturadas + bonificadas. Brinde: com rateio, a parte dele no valor pago.
      const custoCerto = qf > 0 ? (custoFat * k) / (qf + qb) : qb > 0 && k < 1 ? (valorB * taxa * k) / qb : 0
      // O que o ERP lançou: média do custo lançado nas linhas (faturadas e bonificadas) deste produto.
      const lancadoTot = [...f, ...b].reduce((a, l) => a + custo.get(`${l._iddocumento}|${l._idsequencia}`)! * un(l), 0)
      const temCusto = [...f, ...b].every(l => custo.has(`${l._iddocumento}|${l._idsequencia}`))
      const custoErp = temCusto && qf + qb > 0 ? lancadoTot / (qf + qb) : null
      const custoBonLancado = b.reduce((a, l) => a + (custo.get(`${l._iddocumento}|${l._idsequencia}`) ?? 0) * un(l), 0)
      custoIndevido += custoBonLancado
      const p = idm ? prod.get(idm) : undefined, r = idm ? rep.get(idm) : undefined, vd = n(r?.venda_media_diaria)
      const vendido = vendas.filter(v => idm !== null && Number(v.idmercadoriavariacao) === idm && v.data >= data).reduce((a, v) => a + n(v.qtd), 0)
      const valB = b.map(l => l.dtvalidade?.slice(0, 10)).filter((x): x is string => !!x).sort()[0] ?? null
      const valF = f.map(l => l.dtvalidade?.slice(0, 10)).filter((x): x is string => !!x).sort().reverse()[0] ?? null
      const lotesB = [...new Set(b.map(l => loteReal(l.lote)).filter(Boolean))] as string[], lotesF = [...new Set(f.map(l => loteReal(l.lote)).filter(Boolean))] as string[]
      const diasVencer = valB ? dias(data, valB) : null
      const diasVender = vd > 0 && qb > 0 ? Math.ceil((qf + qb) / vd) : null
      const descricao = p?.descricao ?? b[0]?.descricao ?? f[0]?.descricao ?? `Item ${id}`
      const q = (x: number) => `${fmtQ(x)} ${x === 1 ? 'unidade' : 'unidades'}`
      if (idm === null && qb > 0) sinais.push({ nivel: 'atencao', codigo: 'sem_cadastro', item: id, impacto: valorB,
        texto: `${descricao}: na ${nfsDe(b)}, a linha com ${q(qb)} bonificadas (${fmt(valorB)}) está sem produto vinculado no ERP. Essas unidades não entram no estoque do item: o sistema mostra menos estoque do que há na prateleira.`,
        acao: `No ERP, abra a ${nfsDe(b)} e vincule a linha "${descricao}" ao cadastro do produto.` })
      if (qb > 0) {
        if (custoBonLancado > 0.005) {
          const unid = custoBonLancado / qb, aMaisUn = custoErp !== null ? custoErp - custoCerto : null
          sinais.push({ nivel: 'erro', codigo: 'custo_bonificado', item: id, impacto: custoBonLancado,
            texto: `${descricao}: ${q(qb)} bonificadas entraram com custo de ${fmt(unid)} cada (${fmt(custoBonLancado)} no total, ${nfsDe(b)}), mas a loja não pagou por elas.` +
              (custoErp === null ? '' : qf > 0
                ? ` Com as ${q(qf)} compradas a ${fmt(custoFat / qf)}, o custo do item ficou em ${fmt(custoErp)} por unidade; o certo, dividindo o valor pago por ${q(qf + qb)}, é ${fmt(custoCerto)} (${fmt(aMaisUn!)} a mais por unidade).`
                : k < 1 ? ` O produto não veio na nota faturada (é brinde); com o rateio do valor pago, o custo certo é ${fmt(custoCerto)} por unidade, não ${fmt(custoErp)}.`
                : ` O produto não veio em nenhuma compra; o custo certo é zero, não ${fmt(custoErp)}.`),
            acao: `Corrija a natureza da ${nfsDe(b)} para BONIFICAÇÃO (o custo dessas unidades vira zero) ou ajuste no ERP o custo médio do item para ${fmt(custoCerto)}.` })
        }
        if (valB && valF && dias(valB, valF) > 30) sinais.push({ nivel: 'atencao', codigo: 'validade_menor', item: id,
          texto: `${descricao}: as ${q(qb)} bonificadas vencem em ${br(valB)}; as compradas, em ${br(valF)}. São ${dias(valB, valF)} dias a menos: o fornecedor mandou na bonificação um lote mais velho.`,
          acao: 'Venda primeiro as unidades da bonificação (deixe-as na frente da prateleira) e cobre do fornecedor bonificação no mesmo lote da compra.' })
        if (diasVencer !== null && diasVencer < 0) sinais.push({ nivel: 'erro', codigo: 'validade_curta', item: id, impacto: custoCerto * qb || valorB,
          texto: `${descricao}: a validade lançada para as ${q(qb)} bonificadas é ${br(valB!)}, antes da entrada (${br(data)}). Ou a mercadoria chegou vencida, ou a validade foi digitada errada na ${nfsDe(b)}.`,
          acao: 'Confira a validade na embalagem. Se chegou vencida, devolva ao fornecedor; se foi erro de digitação, corrija a validade da nota no ERP.' })
        else if (diasVencer !== null && diasVencer < VALIDADE_CURTA) sinais.push({ nivel: diasVencer < 30 ? 'erro' : 'atencao', codigo: 'validade_curta', item: id,
          texto: `${descricao}: as ${q(qb)} bonificadas chegaram vencendo em ${br(valB!)}, só ${diasVencer} dias depois da entrada.`,
          acao: diasVencer < 30 ? 'Coloque em promoção já ou negocie a troca com o fornecedor.' : 'Programe a venda dessas unidades primeiro; se não girar, negocie a troca com o fornecedor.' })
        if (diasVencer !== null && diasVencer >= 0 && diasVender !== null && diasVender > diasVencer) {
          const sobra = Math.max(0, Math.ceil(qf + qb - vd * diasVencer))
          sinais.push({ nivel: 'erro', codigo: 'vence_antes', item: id, impacto: sobra * (custoCerto || (custoNota ?? 0)),
            texto: `${descricao}: vende ${fmtQ(vd)} por dia; para vender as ${q(qf + qb)} (compradas + bonificadas) leva ${diasVender} dias, mas a bonificação vence em ${diasVencer} dias (${br(valB!)}). Devem sobrar cerca de ${q(sobra)} vencidas.`,
            acao: 'Faça promoção ou combo desse item agora, ou negocie com o fornecedor bonificação com validade maior (ou em outro produto que gire).' })
        }
        if (idm !== null && vd <= 0 && vendido <= 0) sinais.push({ nivel: 'atencao', codigo: 'sem_saida', item: id, impacto: valorB,
          texto: `${descricao}: não vendeu nenhuma unidade nos últimos 90 dias nem desde a entrada. As ${q(qb)} bonificadas (${fmt(valorB)}) devem ficar paradas no estoque.`,
          acao: 'Na próxima negociação, peça a bonificação em itens de giro (curva A). Para estas unidades, faça exposição ou promoção.' })
        if (lotesB.length && lotesF.length && !lotesB.some(x => lotesF.includes(x))) sinais.push({ nivel: 'info', codigo: 'lote_diferente', item: id,
          texto: `${descricao}: lote da bonificação ${lotesB.join(', ')}, diferente do lote da compra ${lotesF.join(', ')}.`,
          acao: 'Separe os lotes no estoque e venda primeiro o que vence antes.' })
      }
      // Preço por unidade na nota de bonificação diferente do preço pago no mesmo produto.
      if (qf > 0 && qb > 0 && custoNota && valorB > 0) {
        const pb = valorB / qb, d = (pb - custoNota) / custoNota
        if (Math.abs(d) > 0.05) sinais.push({ nivel: 'info', codigo: 'valor_diferente', item: id, impacto: d > 0 && custoBonLancado > 0.005 ? (pb - custoNota) * qb : undefined,
          texto: `${descricao}: na ${nfsDe(b)} a unidade bonificada vale ${fmt(pb)}; na compra, ${fmt(custoNota)} (${d > 0 ? '+' : '−'}${fmtQ(Math.abs(d) * 100)}%). ${d > 0 ? `A bonificação parece valer mais do que vale de verdade${custoBonLancado > 0.005 ? `, e o ERP usou esse valor maior como custo (${fmt((pb - custoNota) * qb)} a mais)` : ''}.` : 'O valor declarado da bonificação está abaixo do preço de compra; o desconto real é maior do que o valor da nota mostra.'}`,
          acao: d > 0 ? 'Use a quantidade (não o valor da nota) para medir o desconto da bonificação. Se a nota for corrigida para BONIFICAÇÃO, esse valor não entra no custo.' : undefined })
      }
      if (qf > 0 && qb > 0 && custoBonLancado <= 0.005 && custoErp !== null && custoCerto > 0 && Math.abs(custoErp - custoCerto) / custoCerto > 0.01)
        sinais.push({ nivel: 'atencao', codigo: 'custo_nao_diluido', item: id, impacto: Math.abs(custoErp - custoCerto) * (qf + qb),
          texto: `${descricao}: o custo do item ficou em ${fmt(custoErp)} por unidade; com as ${q(qb)} bonificadas diluindo as ${q(qf)} compradas, o certo é ${fmt(custoCerto)}.`,
          acao: `Ajuste no ERP o custo médio do item para ${fmt(custoCerto)}.` })
      return {
        id, idmercadoriavariacao: idm, descricao, classe: (r?.classe as string | null) ?? null, mesmo_produto: qf > 0 && qb > 0, so_bonificado: qf === 0 && qb > 0,
        qtd_faturada: qf, qtd_bonificada: qb, valor_pago: r2(pago), valor_bonificado: r2(valorB),
        custo_nota: custoNota === null ? null : r4(custoNota), custo_faturado: qf > 0 ? r4(custoFat / qf) : null, custo_bonificado_lancado: r2(custoBonLancado), custo_diluido: r4(custoCerto), custo_erp: custoErp === null ? null : r4(custoErp),
        desconto_pct: qf + qb > 0 && qf > 0 ? r2(qb * 100 / (qf + qb)) : null,
        validade_faturado: valF, validade_bonificado: valB, lotes_faturado: lotesF, lotes_bonificado: lotesB, dias_para_vencer: diasVencer,
        venda_dia: r4(vd), dias_para_vender: diasVender, vendido_desde: vendido, estoque: n(p?.estoque_atual),
      }
    }).sort((a, b) => Number(b.qtd_bonificada > 0) - Number(a.qtd_bonificada > 0) || a.descricao.localeCompare(b.descricao, 'pt-BR'))

    const soOutros = linhasItem.filter(i => i.so_bonificado)
    if (fd && soOutros.length) sinais.push({ nivel: 'info', codigo: 'outro_produto', impacto: valorOutros,
      texto: `${soOutros.length === 1 ? 'Um produto bonificado não veio' : `${soOutros.length} produtos bonificados não vieram`} na ${nf(fd._iddocumento)} (brinde, amostra ou outro item): ${soOutros.map(i => `${i.descricao} (${fmtQ(i.qtd_bonificada)} un, ${fmt(i.valor_bonificado)})`).join('; ')}. ${k < 1 ? `Com o rateio, o valor pago se divide entre os itens comprados e o brinde: o custo dos comprados cai ${fmtQ((1 - k) * 100)}% e o brinde fica com a parte dele.` : 'Sem rateio, o custo certo desses itens é zero.'}` })
    const mesmo = linhasItem.filter(i => i.mesmo_produto).length
    const nivel = sinais.some(s => s.nivel === 'erro') ? 'erro' : sinais.some(s => s.nivel === 'atencao') ? 'atencao' : 'ok'
    const forn = fornDe(fd ?? bd[0])
    return {
      chave: `${fd?._iddocumento ?? 'b'}-${g.bonificacoes.join('-')}`, data, idfornecedor: forn, fornecedor: nome.get(forn) ?? `Fornecedor ${forn}`,
      faturada: fd ? { id: Number(fd._iddocumento), numero: fd.numero, data: diaDe(fd.datahora), modelo: fd.modelo } : null,
      bonificacoes: bd.map(d => ({ id: Number(d._iddocumento), numero: d.numero, data: diaDe(d.datahora), natureza: d.idnaturezaoperacao, como_compra: Number(d._iddocumento) !== g.faturada && !NATUREZA_BONIF.has(Number(d.idnaturezaoperacao)), na_faturada: Number(d._iddocumento) === g.faturada })),
      valor_faturado: r2(valorFat), valor_bonificado: r2(valorBon), bonificacao_pct: valorFat > 0 ? r2(valorBon * 100 / valorFat) : null,
      valor_outro_produto: r2(valorOutros), rateio_pct: r2((1 - k) * 100), itens_bonificados: linhasItem.filter(i => i.qtd_bonificada > 0).length, itens_mesmo_produto: mesmo, itens_outro_produto: soOutros.length,
      custo_indevido: r2(custoIndevido), nivel, sinais, itens: linhasItem,
    }
  }).sort((a, b) => b.data.localeCompare(a.data))
  return { de, ate, ratear, eventos, total: resumo(eventos) }
}

function resumo(es: { valor_faturado: number; valor_bonificado: number; custo_indevido: number; nivel: string; sinais: Sinal[] }[]) {
  const fat = es.reduce((a, e) => a + e.valor_faturado, 0), bon = es.reduce((a, e) => a + e.valor_bonificado, 0)
  return {
    eventos: es.length, valor_faturado: r2(fat), valor_bonificado: r2(bon), bonificacao_pct: fat > 0 ? r2(bon * 100 / fat) : null,
    com_erro: es.filter(e => e.nivel === 'erro').length, com_atencao: es.filter(e => e.nivel === 'atencao').length, ok: es.filter(e => e.nivel === 'ok').length,
    custo_indevido: r2(es.reduce((a, e) => a + e.custo_indevido, 0)),
    lancadas_como_compra: es.filter(e => e.sinais.some(s => s.codigo === 'natureza')).length,
    validade_problema: es.filter(e => e.sinais.some(s => s.codigo === 'validade_curta' || s.codigo === 'vence_antes' || s.codigo === 'validade_menor')).length,
    sem_saida: es.filter(e => e.sinais.some(s => s.codigo === 'sem_saida')).length,
  }
}
const fmt = (v: number) => `R$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const fmtQ = (v: number) => v.toLocaleString('pt-BR', { maximumFractionDigits: 2 })
const br = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`

export type Grupo = { faturada: number | null; bonificacoes: number[] }
/** Notas de bonificação com entrada de `de` a `ate`, cada uma ligada à sua nota faturada (grupos por nota faturada). */
export async function parear(db: Supabase, de: string, ate: string, fornFiltro: number | null) {
  // Notas de entrada do período (com folga da janela) e cadastros unificados de fornecedor.
  const [docs, unif] = await Promise.all([
    db.selectAll<Doc>('erp_documento', `idempresa=eq.1&tipomovimento=eq.E&modelo=in.(55,1A)&status=not.in.(C,X)&sync_deleted_at=is.null&datahora=gte.${soma(de, -JANELA)}T03:00:00Z&datahora=lt.${soma(ate, JANELA + 1)}T03:00:00Z&select=_iddocumento,datahora,idpessoa,modelo,numero,idnaturezaoperacao,tipomovimentofinanceiro,status&order=datahora.asc`),
    db.select<{ idpessoa: number; idprincipal: number }>('fornecedor_unificado', 'select=idpessoa,idprincipal').catch(() => []),
  ])
  const principal = new Map(unif.map(u => [Number(u.idpessoa), Number(u.idprincipal)]))
  const fornDe = (d: Doc) => { const p = Number(d.idpessoa ?? 0); return principal.get(p) ?? p }
  const doc = new Map(docs.map(d => [Number(d._iddocumento), d]))

  // Linhas de bonificação do período.
  const bonLin = (await Promise.all(blocos(docs.map(d => Number(d._iddocumento))).map(b => db.selectAll<Lin>('erp_documento_mercadoria', `_iddocumento=in.(${b.join(',')})&flagbonificacao=eq.T&sync_deleted_at=is.null&select=_iddocumento,_idsequencia,idmercadoriavariacao,descricao,qtd,qtdestoque,valtotalliquido,flagbonificacao,lote,dtvalidade`)))).flat()
  const docsBon = [...new Set(bonLin.map(l => Number(l._iddocumento)))].filter(id => {
    const d = doc.get(id)!; const dia = diaDe(d.datahora)
    return dia >= de && dia <= ate && (fornFiltro === null || fornDe(d) === fornFiltro)
  })

  if (!docsBon.length) return { doc, porDoc: new Map<number, Lin[]>(), fat: (_: number): Lin[] => [], bon: (_: number): Lin[] => [], grupos: new Map<string, Grupo>(), fornDe, docsBon }

  // Candidatas a nota faturada: notas do mesmo fornecedor dentro da janela.
  const fornBon = new Set(docsBon.map(id => fornDe(doc.get(id)!)))
  const candidatas = docs.filter(d => fornBon.has(fornDe(d)))
  const linhas = (await Promise.all(blocos([...new Set([...candidatas.map(d => Number(d._iddocumento)), ...docsBon])]).map(b => db.selectAll<Lin>('erp_documento_mercadoria', `_iddocumento=in.(${b.join(',')})&sync_deleted_at=is.null&select=_iddocumento,_idsequencia,idmercadoriavariacao,descricao,qtd,qtdestoque,valtotalliquido,flagbonificacao,lote,dtvalidade&order=_iddocumento.asc,_idsequencia.asc`)))).flat()
  const porDoc = new Map<number, Lin[]>()
  for (const l of linhas) { const k = Number(l._iddocumento); porDoc.set(k, [...(porDoc.get(k) ?? []), l]) }
  const fat = (id: number) => (porDoc.get(id) ?? []).filter(l => l.flagbonificacao !== 'T')
  const bon = (id: number) => (porDoc.get(id) ?? []).filter(l => l.flagbonificacao === 'T')

  // Cada nota de bonificação com a sua nota faturada.
  const grupos = new Map<string, Grupo>()
  for (const id of docsBon) {
    const d = doc.get(id)!, t = Date.parse(d.datahora)
    let alvo: number | null = fat(id).length ? id : null
    // Cadastro genérico (consumidor/cliente especial) não identifica fornecedor: não dá para achar a nota faturada.
    if (alvo === null && Number(d.idpessoa ?? 0) > 1) {
      const itensBon = new Set(bon(id).map(chaveDe))
      const c = candidatas.filter(x => Number(x._iddocumento) !== id && fornDe(x) === fornDe(d) && fat(Number(x._iddocumento)).length > 0 && Math.abs(Date.parse(x.datahora) - t) <= JANELA * DIA)
        .map(x => ({ id: Number(x._iddocumento), comum: new Set(fat(Number(x._iddocumento)).map(chaveDe).filter(i => itensBon.has(i))).size, dt: Math.abs(Date.parse(x.datahora) - t), nf: x.modelo === '55' ? 0 : 1 }))
        .sort((a, b) => b.comum - a.comum || a.nf - b.nf || a.dt - b.dt)
      alvo = c[0]?.id ?? null
    }
    const k = alvo === null ? `b${id}` : `f${alvo}`
    const g = grupos.get(k) ?? { faturada: alvo, bonificacoes: [] }
    if (!g.bonificacoes.includes(id)) g.bonificacoes.push(id)
    grupos.set(k, g)
  }

  return { doc, porDoc, fat, bon, grupos, fornDe, docsBon }
}

/** Linhas bonificadas de um grupo (as da própria nota faturada e as das notas de bonificação). */
export const linhasBonificadas = (g: Grupo, bon: (id: number) => Lin[]) => [...(g.faturada && g.bonificacoes.includes(g.faturada) ? bon(g.faturada) : []), ...g.bonificacoes.filter(b => b !== g.faturada).flatMap(b => bon(b))]
/** Rateio do brinde: o valor pago na nota faturada se divide entre os itens faturados e os bonificados que não vieram
 *  faturados, na proporção do valor na nota. k = parte que fica com os faturados; taxa = custo do ERP ÷ valor da nota
 *  (impostos e frete), para dar ao brinde o mesmo acréscimo. Sem rateio (ou sem nota faturada), k = 1 e o brinde custa zero. */
export function rateio(lf: Lin[], lb: Lin[], custo: Map<string, number>, ratear: boolean) {
  const valorFat = lf.reduce((a, l) => a + n(l.valtotalliquido), 0)
  const noFat = new Set(lf.map(chaveDe))
  const valorOutros = lb.filter(l => !noFat.has(chaveDe(l))).reduce((a, l) => a + n(l.valtotalliquido), 0)
  const custoFat = lf.every(l => custo.has(`${l._iddocumento}|${l._idsequencia}`)) ? lf.reduce((a, l) => a + custo.get(`${l._iddocumento}|${l._idsequencia}`)! * un(l), 0) : 0
  const k = ratear && valorFat > 0 ? valorFat / (valorFat + valorOutros) : 1
  const taxa = valorFat > 0 && custoFat > 0 ? custoFat / valorFat : 1
  return { k, taxa, valorFat, valorOutros, noFat, comRateio: ratear && valorFat > 0 && valorOutros > 0 }
}
export const un = (l: { qtd: Num; qtdestoque: Num }) => (n(l.qtdestoque) > 0 ? n(l.qtdestoque) : n(l.qtd))
