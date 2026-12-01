// Devoluções do mês, uma a uma: quando, cliente, quem lançou (usuário do ERP), vendedora do item, a venda de
// origem (data, número, quem vendeu, quantos dias depois voltou), cada item devolvido com valor, e os totais
// por quem lançou, por vendedora e por produto. Só a loja (empresa 1). Valores ao centavo.

import type { Supabase } from './supabase/client'

const c = (v: unknown) => Math.round(Number(v ?? 0) * 100)
const r$ = (centavos: number) => centavos / 100
function emBlocos<T>(lista: T[], tam: number) { const out: T[][] = []; for (let i = 0; i < lista.length; i += tam) out.push(lista.slice(i, i + tam)); return out }
const nomeDe = (p?: { nome: string | null; sobrenome: string | null }) => (p ? [p.nome, p.sobrenome].filter(Boolean).join(' ').trim() || null : null)

type Doc = { _iddocumento: number; datahora: string; idusuario: number | null; idpessoa: number | null; numero: string | null; serie: string | null; modelo: string | null }
type Item = { _iddocumento: number; _idsequencia: number; idmercadoriavariacao: number; descricao: string | null; qtd: number; valunitarioliquido: number | null; valtotalbruto: number | null; valdesconto: number | null; valtotalliquido: number; idpessoafuncionario: number | null; iddocumentoorigem: number | null }

export async function devolucoesMes(db: Supabase, mes: string) {
  const [y, m] = mes.split('-').map(Number)
  const de = `${mes}-01`, ate = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
  const linhasView = await db.selectAll<{ iddocumento: number }>('vw_devolucao_item', `idempresa=eq.1&data=gte.${de}&data=lte.${ate}&select=iddocumento&order=iddocumento.asc,idsequencia.asc`)
  const ids = [...new Set(linhasView.map(l => Number(l.iddocumento)))]

  const docs: Doc[] = [], itens: Item[] = []
  for (const b of emBlocos(ids, 200)) {
    const [d, i] = await Promise.all([
      db.selectAll<Doc>('erp_documento', `_iddocumento=in.(${b.join(',')})&select=_iddocumento,datahora,idusuario,idpessoa,numero,serie,modelo`),
      db.selectAll<Item>('erp_documento_mercadoria', `_iddocumento=in.(${b.join(',')})&sync_deleted_at=is.null&select=_iddocumento,_idsequencia,idmercadoriavariacao,descricao,qtd,valunitarioliquido,valtotalbruto,valdesconto,valtotalliquido,idpessoafuncionario,iddocumentoorigem&order=_iddocumento.asc,_idsequencia.asc`),
    ])
    docs.push(...d); itens.push(...i)
  }

  // Vendas de origem: documento e o total de cada uma.
  const origensIds = [...new Set(itens.map(i => Number(i.iddocumentoorigem)).filter(x => x > 0))]
  const origens = new Map<number, Doc>(), totalOrigem = new Map<number, number>()
  for (const b of emBlocos(origensIds, 200)) {
    const [d, i] = await Promise.all([
      db.selectAll<Doc>('erp_documento', `_iddocumento=in.(${b.join(',')})&select=_iddocumento,datahora,idusuario,idpessoa,numero,serie,modelo`),
      db.selectAll<{ _iddocumento: number; valtotalliquido: number }>('erp_documento_mercadoria', `_iddocumento=in.(${b.join(',')})&sync_deleted_at=is.null&select=_iddocumento,valtotalliquido&order=_iddocumento.asc,_idsequencia.asc`),
    ])
    for (const x of d) origens.set(Number(x._iddocumento), x)
    for (const x of i) totalOrigem.set(Number(x._iddocumento), (totalOrigem.get(Number(x._iddocumento)) ?? 0) + c(x.valtotalliquido))
  }

  // Nomes: clientes e vendedoras (cadastro de pessoas), usuários do ERP (vw_usuario_nome), setor de cada item.
  const pessoasIds = [...new Set([...docs.map(d => Number(d.idpessoa)), ...itens.map(i => Number(i.idpessoafuncionario))].filter(x => x > 0))]
  const usuariosIds = [...new Set([...docs, ...origens.values()].map(d => Number(d.idusuario)).filter(x => x > 0))]
  const variacoes = [...new Set(itens.map(i => Number(i.idmercadoriavariacao)))]
  const pessoas = new Map<number, string | null>(), usuarios = new Map<number, string | null>(), setor = new Map<number, string>()
  await Promise.all([
    ...emBlocos(pessoasIds, 300).map(async b => { for (const p of await db.selectAll<{ _idpessoa: number; nome: string | null; sobrenome: string | null }>('erp_pessoa', `_idpessoa=in.(${b.join(',')})&select=_idpessoa,nome,sobrenome`)) pessoas.set(Number(p._idpessoa), nomeDe(p)) }),
    ...emBlocos(usuariosIds, 300).map(async b => { for (const u of await db.selectAll<{ idusuario: number; nome: string | null }>('vw_usuario_nome', `idusuario=in.(${b.join(',')})&select=idusuario,nome`).catch(() => [])) usuarios.set(Number(u.idusuario), u.nome) }),
    ...emBlocos(variacoes, 300).map(async b => { for (const s of await db.selectAll<{ idmercadoriavariacao: number; setor: string }>('cad_setor_comercial', `idmercadoriavariacao=in.(${b.join(',')})&select=idmercadoriavariacao,setor`).catch(() => [])) setor.set(Number(s.idmercadoriavariacao), s.setor) }),
  ])
  const usuario = (id: number | null) => (id ? usuarios.get(Number(id)) ?? `Usuário nº ${id}` : null)
  const pessoa = (id: number | null) => (id ? pessoas.get(Number(id)) ?? `Pessoa nº ${id}` : null)

  const porDoc = new Map<number, Item[]>()
  for (const i of itens) { const l = porDoc.get(Number(i._iddocumento)) ?? []; l.push(i); porDoc.set(Number(i._iddocumento), l) }

  const documentos = docs.map(d => {
    const its = (porDoc.get(Number(d._iddocumento)) ?? []).sort((a, b) => a._idsequencia - b._idsequencia)
    const total = its.reduce((a, i) => a + c(i.valtotalliquido), 0)
    const oid = its.map(i => Number(i.iddocumentoorigem)).find(x => x > 0) ?? null
    const o = oid ? origens.get(oid) : undefined
    const vendedoras = [...new Set(its.map(i => pessoa(i.idpessoafuncionario)).filter(Boolean))] as string[]
    const dias = o ? Math.round((new Date(d.datahora).getTime() - new Date(o.datahora).getTime()) / 86400_000) : null
    return {
      iddocumento: Number(d._iddocumento), datahora: d.datahora, numero: d.numero, serie: d.serie,
      idcliente: d.idpessoa ? Number(d.idpessoa) : null, cliente: pessoa(d.idpessoa),
      idusuario: d.idusuario ? Number(d.idusuario) : null, lancado_por: usuario(d.idusuario), vendedoras,
      total: r$(total), unidades: its.reduce((a, i) => a + Number(i.qtd ?? 0), 0),
      venda_origem: oid ? { iddocumento: oid, datahora: o?.datahora ?? null, numero: o?.numero ?? null, modelo: o?.modelo ?? null, vendido_por: o ? usuario(o.idusuario) : null,
        total: totalOrigem.has(oid) ? r$(totalOrigem.get(oid)!) : null, devolvido_pct: totalOrigem.get(oid) ? Math.round(total * 10000 / totalOrigem.get(oid)!) / 100 : null, dias_depois: dias } : null,
      itens: its.map(i => ({ idmercadoriavariacao: Number(i.idmercadoriavariacao), descricao: i.descricao, setor: setor.get(Number(i.idmercadoriavariacao)) ?? 'Sem categoria',
        qtd: Number(i.qtd ?? 0), unitario: i.valunitarioliquido === null ? null : Number(i.valunitarioliquido), desconto: Number(i.valdesconto ?? 0), total: Number(i.valtotalliquido ?? 0), vendedora: pessoa(i.idpessoafuncionario) })),
    }
  }).sort((a, b) => b.datahora.localeCompare(a.datahora))

  const agrupar = (chaves: (d: typeof documentos[number]) => { chave: string; valor: number; unidades: number }[]) => {
    const g = new Map<string, { nome: string; devolucoes: Set<number>; valor: number; unidades: number }>()
    for (const d of documentos) for (const k of chaves(d)) {
      const x = g.get(k.chave) ?? { nome: k.chave, devolucoes: new Set<number>(), valor: 0, unidades: 0 }
      x.devolucoes.add(d.iddocumento); x.valor += k.valor; x.unidades += k.unidades; g.set(k.chave, x)
    }
    return [...g.values()].map(x => ({ nome: x.nome, devolucoes: x.devolucoes.size, valor: r$(x.valor), unidades: x.unidades })).sort((a, b) => b.valor - a.valor)
  }
  const totalC = documentos.reduce((a, d) => a + c(d.total), 0)
  return {
    mes, de, ate, devolucoes: documentos.length, total: r$(totalC), unidades: documentos.reduce((a, d) => a + d.unidades, 0),
    itens: itens.length, clientes: new Set(documentos.map(d => d.idcliente).filter(Boolean)).size,
    dias_medios: (() => { const v = documentos.map(d => d.venda_origem?.dias_depois).filter((x): x is number => x !== null && x !== undefined); return v.length ? Math.round(v.reduce((a, x) => a + x, 0) / v.length * 10) / 10 : null })(),
    por_usuario: agrupar(d => [{ chave: d.lancado_por ?? 'Não informado', valor: c(d.total), unidades: d.unidades }]),
    por_vendedora: agrupar(d => d.itens.map(i => ({ chave: i.vendedora ?? 'Sem vendedora', valor: c(i.total), unidades: i.qtd }))),
    por_produto: agrupar(d => d.itens.map(i => ({ chave: `${i.idmercadoriavariacao} · ${i.descricao ?? ''}`.trim(), valor: c(i.total), unidades: i.qtd }))).slice(0, 15),
    por_setor: agrupar(d => d.itens.map(i => ({ chave: i.setor, valor: c(i.total), unidades: i.qtd }))),
    documentos,
  }
}
