// Leitura completa do XML da NF-e no navegador (DOMParser): alimenta a DANFE e a lista com todas as informações.

const filhos = (e: Element | null | undefined, nome?: string) => e ? [...e.children].filter(c => !nome || c.localName === nome) : []
const um = (e: Element | null | undefined, nome: string): Element | null => e ? [...e.getElementsByTagNameNS('*', nome)][0] ?? null : null
const filho = (e: Element | null | undefined, nome: string) => filhos(e, nome)[0] ?? null
const t = (e: Element | null | undefined, nome: string): string | null => { const x = filho(e, nome); return x ? (x.textContent ?? '').trim() : null }
const nm = (e: Element | null | undefined, nome: string) => { const v = t(e, nome); const x = v === null ? 0 : Number(v); return Number.isFinite(x) ? x : 0 }
const opt = (e: Element | null | undefined, nome: string) => { const v = t(e, nome); return v === null ? null : Number(v) }

export function abrirXml(xml: string): Document | null {
  const d = new DOMParser().parseFromString(xml, 'application/xml')
  return d.getElementsByTagName('parsererror').length ? null : d
}

const end = (e: Element | null) => ({ lgr: t(e, 'xLgr'), nro: t(e, 'nro'), cpl: t(e, 'xCpl'), bairro: t(e, 'xBairro'), mun: t(e, 'xMun'), uf: t(e, 'UF'), cep: t(e, 'CEP'), fone: t(e, 'fone') })
const local = (e: Element | null) => e ? [t(e, 'xNome'), t(e, 'CNPJ') ?? t(e, 'CPF'), [t(e, 'xLgr'), t(e, 'nro')].filter(Boolean).join(', '), t(e, 'xCpl'), t(e, 'xBairro'), [t(e, 'xMun'), t(e, 'UF')].filter(Boolean).join(' - '), t(e, 'CEP')].filter(Boolean).join(' · ') : null
const dmy = (iso: string | null) => iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : ''
const qbr = (v: number) => v.toLocaleString('pt-BR', { maximumFractionDigits: 4 })
const mbr = (v: number) => v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const FINALIDADE: Record<string, string> = { '1': '1 - NF-e normal', '2': '2 - NF-e complementar', '3': '3 - NF-e de ajuste', '4': '4 - Devolução de mercadoria' }

/** Nota no formato usado pela DANFE, com todos os campos que a DANFE imprime. */
export function notaDoXml(doc: Document) {
  const inf = um(doc.documentElement, 'infNFe')!
  const ide = filho(inf, 'ide'), emit = filho(inf, 'emit'), dest = filho(inf, 'dest'), tot = filho(filho(inf, 'total'), 'ICMSTot'), iss = filho(filho(inf, 'total'), 'ISSQNtot')
  const prot = um(doc.documentElement, 'infProt'), transp = filho(inf, 'transp'), ta = filho(transp, 'transporta'), vei = filho(transp, 'veicTransp')
  const cobr = filho(inf, 'cobr'), fat = filho(cobr, 'fat'), adic = filho(inf, 'infAdic')
  const chave = (inf.getAttribute('Id') ?? '').replace(/^NFe/, '') || t(prot, 'chNFe') || ''
  const itens = filhos(inf, 'det').map(det => {
    const prod = filho(det, 'prod'), imp = filho(det, 'imposto')
    const icms = filhos(filho(imp, 'ICMS'))[0] ?? null, ipi = filho(imp, 'IPI'), ipiTrib = filho(ipi, 'IPITrib')
    const ean = t(prod, 'cEAN'), info = t(det, 'infAdProd')
    const lotes = filhos(prod, 'rastro').map(r => ({ lote: t(r, 'nLote') ?? '', qtd: opt(r, 'qLote'), validade: t(r, 'dVal'), fabricacao: t(r, 'dFab') }))
    const med = filho(prod, 'med')
    const extras = [
      [ean && ean !== 'SEM GTIN' ? `EAN ${ean}` : null, t(prod, 'cEANTrib') && t(prod, 'cEANTrib') !== ean && t(prod, 'cEANTrib') !== 'SEM GTIN' ? `EAN trib. ${t(prod, 'cEANTrib')}` : null, t(prod, 'CEST') ? `CEST ${t(prod, 'CEST')}` : null, t(prod, 'cBenef') ? `cBenef ${t(prod, 'cBenef')}` : null, t(prod, 'EXTIPI') ? `EX TIPI ${t(prod, 'EXTIPI')}` : null].filter(Boolean).join(' · '),
      t(prod, 'uTrib') && (t(prod, 'uTrib') !== t(prod, 'uCom') || nm(prod, 'qTrib') !== nm(prod, 'qCom')) ? `Unid. tributável ${t(prod, 'uTrib')} · qtd ${qbr(nm(prod, 'qTrib'))} · valor unit. ${qbr(nm(prod, 'vUnTrib'))}` : '',
      [nm(prod, 'vFrete') ? `Frete ${mbr(nm(prod, 'vFrete'))}` : null, nm(prod, 'vSeg') ? `Seguro ${mbr(nm(prod, 'vSeg'))}` : null, nm(prod, 'vOutro') ? `Outras desp. ${mbr(nm(prod, 'vOutro'))}` : null].filter(Boolean).join(' · '),
      [t(prod, 'xPed') ? `Pedido ${t(prod, 'xPed')}` : null, t(prod, 'nItemPed') ? `item ${t(prod, 'nItemPed')}` : null, t(prod, 'nFCI') ? `FCI ${t(prod, 'nFCI')}` : null].filter(Boolean).join(' · '),
      lotes.map(l => `Lote ${l.lote}${l.qtd !== null ? ` qtd ${qbr(l.qtd)}` : ''}${l.fabricacao ? ` fab. ${dmy(l.fabricacao)}` : ''}${l.validade ? ` val. ${dmy(l.validade)}` : ''}`).join(' · '),
      med ? [t(med, 'cProdANVISA') ? `Reg. Anvisa ${t(med, 'cProdANVISA')}` : null, t(med, 'xMotivoIsencao'), t(med, 'vPMC') ? `PMC R$ ${mbr(nm(med, 'vPMC'))}` : null].filter(Boolean).join(' · ') : '',
      [icms && nm(icms, 'vICMSST') ? `ICMS ST: base ${mbr(nm(icms, 'vBCST'))} · alíq. ${mbr(nm(icms, 'pICMSST'))}% · valor ${mbr(nm(icms, 'vICMSST'))}` : null, icms && nm(icms, 'vFCP') ? `FCP ${mbr(nm(icms, 'vFCP'))}` : null, icms && nm(icms, 'vICMSDeson') ? `ICMS desonerado ${mbr(nm(icms, 'vICMSDeson'))}` : null].filter(Boolean).join(' · '),
      info ?? '',
    ].filter(Boolean)
    return {
      n: Number(det.getAttribute('nItem')), cprod: t(prod, 'cProd') ?? '', ean, descricao: t(prod, 'xProd') ?? '', ncm: t(prod, 'NCM'), cfop: t(prod, 'CFOP') ?? '', unidade: t(prod, 'uCom') ?? '',
      qtd: nm(prod, 'qCom'), vunit: nm(prod, 'vUnCom'), vprod: nm(prod, 'vProd'), vdesc: nm(prod, 'vDesc'), vipi: nm(ipi, 'vIPI') || nm(ipiTrib, 'vIPI'), vicms: nm(icms, 'vICMS'),
      lotes, info, fiscal: { orig: t(icms, 'orig'), cst: t(icms, 'CST') ?? t(icms, 'CSOSN'), vbc: nm(icms, 'vBC'), picms: nm(icms, 'pICMS'), pipi: nm(ipiTrib, 'pIPI') }, extras,
    }
  })
  const obs = [...filhos(adic, 'obsCont'), ...filhos(adic, 'obsFisco')].map(o => `${o.getAttribute('xCampo') ?? ''}: ${t(o, 'xTexto') ?? ''}`)
  for (const r of filhos(adic, 'procRef')) obs.push(`Processo ${t(r, 'nProc') ?? ''} (origem ${t(r, 'indProc') ?? ''})`)
  const refs = filhos(ide, 'NFref').map(r => t(r, 'refNFe') ?? t(r, 'refCTe') ?? '').filter(Boolean)
  if (refs.length) obs.push(`Documento(s) referenciado(s): ${refs.join(', ')}`)
  const compra = filho(inf, 'compra')
  if (compra) obs.push([t(compra, 'xPed') ? `Pedido ${t(compra, 'xPed')}` : null, t(compra, 'xCont') ? `Contrato ${t(compra, 'xCont')}` : null, t(compra, 'xNEmp') ? `Empenho ${t(compra, 'xNEmp')}` : null].filter(Boolean).join(' · '))
  const emContingencia = t(ide, 'tpEmis') && t(ide, 'tpEmis') !== '1'
  return {
    chave, numero: String(Number(t(ide, 'nNF') ?? 0)), serie: t(ide, 'serie'), emissao: t(ide, 'dhEmi') ?? t(ide, 'dEmi'), saida: t(ide, 'dhSaiEnt'), natureza: t(ide, 'natOp') ?? '',
    protocolo: t(prot, 'nProt'), autorizada: ['100', '150'].includes(t(prot, 'cStat') ?? ''),
    emit: { cnpj: t(emit, 'CNPJ') ?? t(emit, 'CPF'), nome: t(emit, 'xNome'), uf: t(filho(emit, 'enderEmit'), 'UF') }, dest: { cnpj: t(dest, 'CNPJ') ?? t(dest, 'CPF') ?? t(dest, 'idEstrangeiro'), nome: t(dest, 'xNome') },
    total: { vprod: nm(tot, 'vProd'), vdesc: nm(tot, 'vDesc'), vfrete: nm(tot, 'vFrete'), vseg: nm(tot, 'vSeg'), voutro: nm(tot, 'vOutro'), vst: nm(tot, 'vST'), vipi: nm(tot, 'vIPI'), vnf: nm(tot, 'vNF'), vicms: nm(tot, 'vICMS') },
    itens,
    mais: {
      im: t(emit, 'IM'), cnae: t(emit, 'CNAE'), finalidade: t(ide, 'finNFe') && t(ide, 'finNFe') !== '1' ? FINALIDADE[t(ide, 'finNFe')!] ?? t(ide, 'finNFe') : null,
      entrega: local(filho(inf, 'entrega')), retirada: local(filho(inf, 'retirada')),
      contingencia: emContingencia ? [t(ide, 'dhCont') ? `desde ${dmy(t(ide, 'dhCont'))}` : null, t(ide, 'xJust')].filter(Boolean).join(' · ') || `tipo de emissão ${t(ide, 'tpEmis')}` : null,
      obs, issqn: iss ? { vserv: nm(iss, 'vServ'), vbc: nm(iss, 'vBC'), viss: nm(iss, 'vISS') } : null, dest_im: t(dest, 'IM'), dest_suframa: t(dest, 'ISUF'),
    },
    danfe: {
      tpnf: t(ide, 'tpNF'),
      emit: { fantasia: t(emit, 'xFant'), ie: t(emit, 'IE'), iest: t(emit, 'IEST'), crt: t(emit, 'CRT'), end: end(filho(emit, 'enderEmit')) },
      dest: { ie: t(dest, 'IE'), email: t(dest, 'email'), end: end(filho(dest, 'enderDest')) },
      transp: {
        modfrete: t(transp, 'modFrete'), nome: t(ta, 'xNome'), doc: t(ta, 'CNPJ') ?? t(ta, 'CPF'), ie: t(ta, 'IE'), end: t(ta, 'xEnder'), mun: t(ta, 'xMun'), uf: t(ta, 'UF'),
        placa: t(vei, 'placa') ?? t(filho(transp, 'reboque'), 'placa'), placa_uf: t(vei, 'UF') ?? t(filho(transp, 'reboque'), 'UF'),
        vols: filhos(transp, 'vol').map(v => ({ qtd: opt(v, 'qVol'), esp: t(v, 'esp'), marca: t(v, 'marca'), nvol: t(v, 'nVol'), pesol: opt(v, 'pesoL'), pesob: opt(v, 'pesoB') })),
      },
      fatura: fat ? { nfat: t(fat, 'nFat'), vorig: nm(fat, 'vOrig'), vdesc: nm(fat, 'vDesc'), vliq: nm(fat, 'vLiq') } : null,
      dups: filhos(cobr, 'dup').map(d => ({ n: t(d, 'nDup'), venc: t(d, 'dVenc'), valor: nm(d, 'vDup') })),
      pag: filhos(filho(inf, 'pag'), 'detPag').map(d => ({ forma: t(d, 'tPag'), valor: nm(d, 'vPag') })),
      totais: { vbc: nm(tot, 'vBC'), vbcst: nm(tot, 'vBCST'), vii: nm(tot, 'vII'), vpis: nm(tot, 'vPIS'), vcofins: nm(tot, 'vCOFINS'), vtottrib: nm(tot, 'vTotTrib'), vicmsdeson: nm(tot, 'vICMSDeson'), vfcp: nm(tot, 'vFCP'), vfcpst: nm(tot, 'vFCPST') },
      infcpl: t(adic, 'infCpl'), infadfisco: t(adic, 'infAdFisco'), protocolo_em: t(prot, 'dhRecbto'),
    },
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Nomes em português dos grupos e campos do leiaute da NF-e 4.00 (campo sem nome aparece com a sigla do XML).

export const ROTULOS: Record<string, string> = {
  nfeProc: 'NF-e processada', NFe: 'NF-e', infNFe: 'Informações da NF-e', protNFe: 'Protocolo', infProt: 'Autorização de uso (SEFAZ)',
  ide: 'Identificação da nota', emit: 'Emitente', dest: 'Destinatário', enderEmit: 'Endereço do emitente', enderDest: 'Endereço do destinatário',
  retirada: 'Local de retirada', entrega: 'Local de entrega', autXML: 'Autorizado a baixar o XML', det: 'Item', prod: 'Produto', imposto: 'Impostos do item',
  ICMS: 'ICMS', IPI: 'IPI', IPITrib: 'IPI tributado', IPINT: 'IPI não tributado', II: 'Imposto de importação', PIS: 'PIS', PISAliq: 'PIS por alíquota', PISNT: 'PIS não tributado', PISOutr: 'PIS outras operações', PISQtde: 'PIS por quantidade', PISST: 'PIS ST',
  COFINS: 'COFINS', COFINSAliq: 'COFINS por alíquota', COFINSNT: 'COFINS não tributado', COFINSOutr: 'COFINS outras operações', COFINSQtde: 'COFINS por quantidade', COFINSST: 'COFINS ST', ISSQN: 'ISSQN', ICMSUFDest: 'ICMS para a UF de destino', impostoDevol: 'Imposto devolvido',
  total: 'Totais', ICMSTot: 'Totais do ICMS e da nota', ISSQNtot: 'Totais do ISSQN', retTrib: 'Retenção de tributos',
  transp: 'Transporte', transporta: 'Transportadora', retTransp: 'Retenção do ICMS do transporte', veicTransp: 'Veículo', reboque: 'Reboque', vol: 'Volume', lacres: 'Lacre',
  cobr: 'Cobrança', fat: 'Fatura', dup: 'Duplicata', pag: 'Pagamento', detPag: 'Forma de pagamento', card: 'Cartão', infIntermed: 'Intermediador', infAdic: 'Informações adicionais', obsCont: 'Observação do contribuinte', obsFisco: 'Observação ao fisco', procRef: 'Processo referenciado',
  exporta: 'Exportação', compra: 'Compra', cana: 'Cana-de-açúcar', infRespTec: 'Responsável técnico pelo sistema emissor', infNFeSupl: 'Informações suplementares (NFC-e)',
  NFref: 'Documento referenciado', rastro: 'Rastreabilidade (lote)', med: 'Medicamento', arma: 'Arma', comb: 'Combustível', veicProd: 'Veículo novo', DI: 'Declaração de importação', adi: 'Adição', detExport: 'Exportação do item', gCred: 'Crédito presumido',
  Signature: 'Assinatura digital', SignedInfo: 'Dados assinados', SignatureValue: 'Valor da assinatura', KeyInfo: 'Certificado', X509Data: 'Certificado X.509', X509Certificate: 'Certificado (base64)', Reference: 'Referência', DigestValue: 'Resumo (digest)', DigestMethod: 'Método do resumo', CanonicalizationMethod: 'Canonicalização', SignatureMethod: 'Método da assinatura', Transforms: 'Transformações', Transform: 'Transformação',
  cUF: 'Código da UF', cNF: 'Código numérico', natOp: 'Natureza da operação', mod: 'Modelo', serie: 'Série', nNF: 'Número da nota', dhEmi: 'Data e hora de emissão', dEmi: 'Data de emissão', dhSaiEnt: 'Data e hora de saída/entrada', tpNF: 'Tipo (0 entrada, 1 saída)', idDest: 'Destino da operação',
  cMunFG: 'Município do fato gerador', tpImp: 'Formato da DANFE', tpEmis: 'Tipo de emissão', cDV: 'Dígito verificador', tpAmb: 'Ambiente (1 produção)', finNFe: 'Finalidade', indFinal: 'Consumidor final', indPres: 'Presença do comprador', indIntermed: 'Intermediador', procEmi: 'Processo de emissão', verProc: 'Versão do emissor', dhCont: 'Entrada em contingência', xJust: 'Justificativa',
  refNFe: 'Chave referenciada', refCTe: 'CT-e referenciado',
  CNPJ: 'CNPJ', CPF: 'CPF', idEstrangeiro: 'Documento estrangeiro', xNome: 'Nome / razão social', xFant: 'Nome fantasia', IE: 'Inscrição estadual', IEST: 'IE do substituto tributário', IM: 'Inscrição municipal', CNAE: 'CNAE', CRT: 'Regime tributário', indIEDest: 'Indicador da IE', ISUF: 'Inscrição Suframa', email: 'E-mail',
  xLgr: 'Logradouro', nro: 'Número', xCpl: 'Complemento', xBairro: 'Bairro', cMun: 'Código do município', xMun: 'Município', UF: 'UF', CEP: 'CEP', cPais: 'Código do país', xPais: 'País', fone: 'Telefone',
  cProd: 'Código do produto', cEAN: 'Código de barras (EAN)', cBarra: 'Código de barras próprio', xProd: 'Descrição', NCM: 'NCM', NVE: 'NVE', CEST: 'CEST', indEscala: 'Produzido em escala relevante', CNPJFab: 'CNPJ do fabricante', cBenef: 'Benefício fiscal', EXTIPI: 'EX TIPI', CFOP: 'CFOP',
  uCom: 'Unidade comercial', qCom: 'Quantidade comercial', vUnCom: 'Valor unitário comercial', vProd: 'Valor dos produtos', cEANTrib: 'EAN da unidade tributável', cBarraTrib: 'Código de barras tributável', uTrib: 'Unidade tributável', qTrib: 'Quantidade tributável', vUnTrib: 'Valor unitário tributável',
  vFrete: 'Frete', vSeg: 'Seguro', vDesc: 'Desconto', vOutro: 'Outras despesas', indTot: 'Compõe o total da nota', xPed: 'Pedido de compra', nItemPed: 'Item do pedido', nFCI: 'Ficha de conteúdo de importação', infAdProd: 'Informações adicionais do produto',
  nLote: 'Lote', qLote: 'Quantidade do lote', dFab: 'Fabricação', dVal: 'Validade', cAgreg: 'Código de agregação', cProdANVISA: 'Registro na Anvisa', xMotivoIsencao: 'Motivo da isenção da Anvisa', vPMC: 'Preço máximo ao consumidor',
  vTotTrib: 'Total aproximado de tributos', orig: 'Origem da mercadoria', CST: 'CST', CSOSN: 'CSOSN', modBC: 'Modalidade da base', pRedBC: 'Redução da base (%)', vBC: 'Base de cálculo', pICMS: 'Alíquota do ICMS (%)', vICMS: 'Valor do ICMS', vICMSOp: 'ICMS da operação', pDif: 'Diferimento (%)', vICMSDif: 'ICMS diferido',
  modBCST: 'Modalidade da base ST', pMVAST: 'MVA ST (%)', pRedBCST: 'Redução da base ST (%)', vBCST: 'Base de cálculo ST', pICMSST: 'Alíquota ST (%)', vICMSST: 'ICMS ST', vBCSTRet: 'Base ST retida', pST: 'Alíquota consumidor final (%)', vICMSSubstituto: 'ICMS do substituto', vICMSSTRet: 'ICMS ST retido',
  vBCFCP: 'Base do FCP', pFCP: 'FCP (%)', vFCP: 'FCP', vBCFCPST: 'Base do FCP ST', pFCPST: 'FCP ST (%)', vFCPST: 'FCP ST', vBCFCPSTRet: 'Base FCP ST retido', pFCPSTRet: 'FCP ST retido (%)', vFCPSTRet: 'FCP ST retido', vICMSDeson: 'ICMS desonerado', motDesICMS: 'Motivo da desoneração', pCredSN: 'Crédito do Simples (%)', vCredICMSSN: 'Crédito de ICMS do Simples',
  vBCEfet: 'Base efetiva', pRedBCEfet: 'Redução base efetiva (%)', pICMSEfet: 'Alíquota efetiva (%)', vICMSEfet: 'ICMS efetivo',
  cEnq: 'Enquadramento do IPI', CNPJProd: 'CNPJ do produtor', cSelo: 'Selo de controle', qSelo: 'Quantidade de selos', pIPI: 'Alíquota do IPI (%)', vIPI: 'Valor do IPI', qUnid: 'Quantidade', vUnid: 'Valor por unidade',
  pPIS: 'Alíquota do PIS (%)', vPIS: 'Valor do PIS', pCOFINS: 'Alíquota da COFINS (%)', vCOFINS: 'Valor da COFINS', qBCProd: 'Quantidade da base', vAliqProd: 'Alíquota por quantidade',
  vNF: 'Valor total da nota', vII: 'Imposto de importação', vIPIDevol: 'IPI devolvido', vFCPUFDest: 'FCP UF destino', vICMSUFDest: 'ICMS UF destino', vICMSUFRemet: 'ICMS UF remetente', vServ: 'Valor dos serviços', vISS: 'Valor do ISS',
  modFrete: 'Modalidade do frete', xEnder: 'Endereço', placa: 'Placa', RNTC: 'RNTC', qVol: 'Quantidade de volumes', esp: 'Espécie', marca: 'Marca', nVol: 'Numeração', pesoL: 'Peso líquido (kg)', pesoB: 'Peso bruto (kg)', nLacre: 'Lacre',
  nFat: 'Número da fatura', vOrig: 'Valor original', vLiq: 'Valor líquido', nDup: 'Número da duplicata', dVenc: 'Vencimento', vDup: 'Valor da duplicata',
  indPag: 'Pagamento à vista/prazo', tPag: 'Meio de pagamento', xPag: 'Descrição do pagamento', vPag: 'Valor pago', vTroco: 'Troco', tpIntegra: 'Integração do pagamento', tBand: 'Bandeira', cAut: 'Autorização',
  infAdFisco: 'Informações ao fisco', infCpl: 'Informações complementares', xCampo: 'Campo', xTexto: 'Texto', nProc: 'Número do processo', indProc: 'Origem do processo',
  xNEmp: 'Nota de empenho', xCont: 'Contrato', xContato: 'Contato', idCSRT: 'Identificador do CSRT', hashCSRT: 'Hash do CSRT',
  verAplic: 'Versão do aplicativo', chNFe: 'Chave de acesso', dhRecbto: 'Data e hora da autorização', nProt: 'Número do protocolo', digVal: 'Resumo do XML', cStat: 'Situação (código)', xMotivo: 'Situação', versao: 'Versão', Id: 'Identificador', nItem: 'Número do item',
}
export const ENUMS: Record<string, Record<string, string>> = {
  tpNF: { '0': 'Entrada', '1': 'Saída' }, idDest: { '1': 'Interna', '2': 'Interestadual', '3': 'Com o exterior' }, tpEmis: { '1': 'Normal', '2': 'Contingência FS-IA', '4': 'Contingência EPEC', '5': 'Contingência FS-DA', '6': 'Contingência SVC-AN', '7': 'Contingência SVC-RS', '9': 'Contingência offline NFC-e' },
  finNFe: { '1': 'Normal', '2': 'Complementar', '3': 'Ajuste', '4': 'Devolução' }, indFinal: { '0': 'Não', '1': 'Sim' }, tpAmb: { '1': 'Produção', '2': 'Homologação' },
  indPres: { '0': 'Não se aplica', '1': 'Presencial', '2': 'Internet', '3': 'Teleatendimento', '4': 'Entrega em domicílio (NFC-e)', '5': 'Presencial fora do estabelecimento', '9': 'Outros' },
  CRT: { '1': 'Simples Nacional', '2': 'Simples Nacional com excesso de sublimite', '3': 'Regime normal', '4': 'MEI' }, indIEDest: { '1': 'Contribuinte do ICMS', '2': 'Contribuinte isento', '9': 'Não contribuinte' },
  orig: { '0': 'Nacional', '1': 'Estrangeira (importação direta)', '2': 'Estrangeira (mercado interno)', '3': 'Nacional com mais de 40% de conteúdo importado', '4': 'Nacional (processo produtivo básico)', '5': 'Nacional com até 40% importado', '6': 'Estrangeira sem similar (importação direta)', '7': 'Estrangeira sem similar (mercado interno)', '8': 'Nacional com mais de 70% importado' },
  modFrete: { '0': 'Por conta do emitente', '1': 'Por conta do destinatário', '2': 'Por conta de terceiros', '3': 'Próprio, do remetente', '4': 'Próprio, do destinatário', '9': 'Sem frete' },
  tPag: { '01': 'Dinheiro', '02': 'Cheque', '03': 'Cartão de crédito', '04': 'Cartão de débito', '05': 'Crédito loja', '10': 'Vale alimentação', '11': 'Vale refeição', '12': 'Vale presente', '13': 'Vale combustível', '15': 'Boleto bancário', '16': 'Depósito bancário', '17': 'PIX', '18': 'Transferência', '19': 'Fidelidade', '90': 'Sem pagamento', '99': 'Outros' },
  indPag: { '0': 'À vista', '1': 'A prazo' }, indTot: { '0': 'Não', '1': 'Sim' }, indEscala: { S: 'Sim', N: 'Não' }, procEmi: { '0': 'Aplicativo do contribuinte', '1': 'Avulsa pelo fisco', '2': 'Avulsa pelo contribuinte no site do fisco', '3': 'Aplicativo do fisco' },
  tpImp: { '0': 'Sem DANFE', '1': 'Retrato', '2': 'Paisagem', '3': 'Simplificada', '4': 'DANFE NFC-e', '5': 'NFC-e em mensagem eletrônica' }, modBC: { '0': 'Margem de valor agregado', '1': 'Pauta', '2': 'Preço tabelado máximo', '3': 'Valor da operação' },
  modBCST: { '0': 'Preço tabelado', '1': 'Lista negativa', '2': 'Lista positiva', '3': 'Lista neutra', '4': 'MVA', '5': 'Pauta', '6': 'Valor da operação' },
}

/** Valor do campo com a explicação do código, data legível e números em formato brasileiro. */
export function valorLegivel(tag: string, v: string) {
  const e = ENUMS[tag]?.[v]
  if (e) return `${v} - ${e}`
  if (/^(CNPJ|CNPJFab|CNPJProd)$/.test(tag) && /^\d{14}$/.test(v)) return v.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')
  if (tag === 'CPF' && /^\d{11}$/.test(v)) return v.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4')
  if (tag === 'CEP' && /^\d{8}$/.test(v)) return `${v.slice(0, 5)}-${v.slice(5)}`
  if (tag === 'fone') { const d = v.replace(/\D/g, ''); if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`; if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` }
  if (tag === 'chNFe' || tag === 'refNFe') return v.replace(/(\d{4})(?=\d)/g, '$1 ')
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) return `${v.slice(8, 10)}/${v.slice(5, 7)}/${v.slice(0, 4)} ${v.slice(11, 19)}${v.length > 19 ? ` (${v.slice(19)})` : ''}`
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return dmy(v)
  if (/^-?\d+\.\d+$/.test(v)) { const casas = v.split('.')[1].length; return Number(v).toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas }) }
  return v
}

/** Nome em português de um grupo ou campo (inclui as variações do ICMS, PIS e COFINS por CST). */
export function rotulo(tag: string) {
  if (ROTULOS[tag]) return ROTULOS[tag]
  const m = tag.match(/^ICMS(SN)?(\d+)$/)
  if (m) return m[1] ? `ICMS Simples Nacional (CSOSN ${m[2]})` : `ICMS (CST ${m[2]})`
  if (tag === 'ICMSPart') return 'ICMS em partilha'
  if (tag === 'ICMSST') return 'ICMS ST retido anteriormente'
  return tag
}
