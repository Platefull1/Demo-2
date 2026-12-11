/**
 * Importação do MÊS da planilha CMV DESPERDÍCIO.
 * Grava: estoque inicial (comp. anterior), estoque final, compras manuais,
 * desperdício, transferências recebidas e CMV por seção no fechamento.
 * Parser puro em importar-saldo-parse.ts; aqui: match, fallbacks e persistência.
 */

import type { CmvCustoOrigem, CmvRealUnidade } from '@prisma/client';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import {
  matchCatalogoPorNome,
  type EstoqueCatalogoItem,
} from '@/lib/estoque/catalogo';
import { listarAbas } from './importar-catalogo';
import { ignorarNoCustoDoSaldo, quantidadeEValorDeCompra } from './bonificacao';
import {
  custoSaldoEntraNoRecalculo,
  mediaPonderadaCompras,
  resolverUmCusto,
  type MediaMesHit,
  type CustoResolvido,
} from './importar-saldo-custo-resolve';
import { competenciaAnterior } from './lojas';
import { normalizarDescricao } from './normalize';
import { carregarComprasLojaParaCusto as carregarComprasLojaParaCustoDb } from './carregar-compras-custo';
import {
  origemManualTravada,
  resolveCustoMedio,
} from './resolve-custo-medio';
import {
  buscarCustoAgAbasAnteriores,
  fimCompetenciaUtc,
  isCustoPlanilhaValido,
  lerSaldoDoBuffer,
  parseSaldoDaAba,
  totaisCmvPorSecao,
  type AgAnteriorHit,
  type CustoOrigemSaldo,
  type LinhaSaldoPlanilha,
} from './importar-saldo-parse';

export type { CustoOrigemSaldo, LinhaSaldoPlanilha, CustoResolvido };
export {
  fimCompetenciaUtc,
  isCustoPlanilhaValido,
  lerSaldoDoBuffer,
  parseSaldoDaAba,
  totaisCmvPorSecao,
  buscarCustoAgAbasAnteriores,
  resolverUmCusto,
};
export { resolveCustoMedio } from './resolve-custo-medio';

const OBS_IMPORT = 'IMPORTACAO_PLANILHA';

function decimal(n: number): Prisma.Decimal {
  return new Prisma.Decimal(n);
}

function dataMeioCompetencia(competencia: string): Date {
  const [y, m] = competencia.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 15, 12, 0, 0));
}

function unidadeDeRaw(raw: string | undefined): CmvRealUnidade {
  const u = String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .trim();
  if (u === 'UN' || u === 'UND' || u === 'UNIDADE' || u === 'PC' || u === 'PÇ') {
    return 'UN';
  }
  return 'KG';
}

export type MatchStatusSaldo = 'casado' | 'sugerido' | 'nao_encontrado';

export type PreviewSaldoItem = LinhaSaldoPlanilha & {
  status: MatchStatusSaldo;
  statusExibicao:
    | MatchStatusSaldo
    | 'custo_pendente'
    | 'fora_do_catalogo';
  /** Casado no Estoque, mas sem CmvRealInsumoConfig ativo */
  foraDoCatalogoCmv?: boolean;
  estoqueInsumoId?: string;
  estoqueNome?: string;
  score?: number;
};

export function previewSaldoComCatalogo(
  linhas: LinhaSaldoPlanilha[],
  catalogo: EstoqueCatalogoItem[],
): PreviewSaldoItem[] {
  return linhas.map((l) => {
    const match = matchCatalogoPorNome(l.nome, catalogo);
    if (match.status === 'nao_encontrado' || !match.item) {
      return {
        ...l,
        status: 'nao_encontrado' as const,
        statusExibicao: 'nao_encontrado' as const,
      };
    }
    return {
      ...l,
      status: match.status,
      statusExibicao: match.status,
      estoqueInsumoId: match.item.id,
      estoqueNome: match.item.nome,
      score: match.score,
    };
  });
}

/** Marca itens casados no Estoque que ainda não estão no catálogo CMV Real. */
export async function marcarForaDoCatalogoCmv(
  tenantUserId: string,
  itens: PreviewSaldoItem[],
): Promise<PreviewSaldoItem[]> {
  const { idsNoCatalogoCmv } = await import('./cmv-catalogo');
  const inCfg = await idsNoCatalogoCmv(tenantUserId);
  return itens.map((i) => {
    if (!i.estoqueInsumoId || i.status === 'nao_encontrado') return i;
    const fora = !inCfg.has(i.estoqueInsumoId);
    if (!fora) return { ...i, foraDoCatalogoCmv: false };
    return {
      ...i,
      foraDoCatalogoCmv: true,
      statusExibicao:
        i.statusExibicao === 'custo_pendente'
          ? 'custo_pendente'
          : 'fora_do_catalogo',
    };
  });
}

function statusExibicaoDe(item: PreviewSaldoItem): PreviewSaldoItem['statusExibicao'] {
  if (item.status === 'nao_encontrado') return 'nao_encontrado';
  if (item.custoOrigem === 'PENDENTE' || (item.qtdFinal > 0 && item.custoMedio == null)) {
    return 'custo_pendente';
  }
  if (item.foraDoCatalogoCmv) return 'fora_do_catalogo';
  return item.status;
}

/**
 * Média ponderada (Σ valor ÷ Σ qtd) das compras da competência.
 * Fonte: CmvLancamento COMPRA_NFE + COMPRA_MANUAL (respeita CFOP/bonificação).
 */
async function buscarMediaComprasCompetencia(params: {
  tenantUserId: string;
  storeSlug: string;
  competencia: string;
  estoqueInsumoIds: string[];
}): Promise<{
  mesmaLoja: Map<string, MediaMesHit>;
  qualquerLoja: Map<string, MediaMesHit>;
}> {
  const mesmaLoja = new Map<string, MediaMesHit>();
  const qualquerLoja = new Map<string, MediaMesHit>();
  if (params.estoqueInsumoIds.length === 0) return { mesmaLoja, qualquerLoja };

  const lancs = await prisma.cmvLancamento.findMany({
    where: {
      userId: params.tenantUserId,
      competencia: params.competencia,
      estoqueInsumoId: { in: params.estoqueInsumoIds },
      tipo: { in: ['COMPRA_NFE', 'COMPRA_MANUAL'] },
    },
    select: {
      estoqueInsumoId: true,
      storeSlug: true,
      quantidade: true,
      valorTotal: true,
      tipo: true,
      nfeItem: { select: { cfop: true, alertas: true } },
    },
  });

  type Acc = { partes: Array<{ quantidade: number; valor: number }>; storeSlug: string };
  const accLoja = new Map<string, Acc>();
  const accGrupo = new Map<string, Acc>();

  const push = (map: Map<string, Acc>, id: string, storeSlug: string, q: number, v: number) => {
    const cur = map.get(id) ?? { partes: [], storeSlug };
    cur.partes.push({ quantidade: q, valor: v });
    // Guarda a loja alvo (ou a primeira vista no grupo)
    if (!map.has(id)) cur.storeSlug = storeSlug;
    map.set(id, cur);
  };

  for (const l of lancs) {
    if (l.tipo === 'COMPRA_NFE' && l.nfeItem) {
      if (ignorarNoCustoDoSaldo({ cfop: l.nfeItem.cfop, alertas: l.nfeItem.alertas })) {
        continue;
      }
    }
    const brutoQ = Number(l.quantidade);
    const brutoV = Number(l.valorTotal);
    const compra = quantidadeEValorDeCompra({
      quantidade: brutoQ,
      valor: brutoV,
      cfop: l.tipo === 'COMPRA_NFE' ? l.nfeItem?.cfop : null,
    });
    if (!Number.isFinite(compra.quantidade) || !Number.isFinite(compra.valor)) continue;
    if (compra.quantidade === 0 && compra.valor === 0) continue;

    push(accGrupo, l.estoqueInsumoId, l.storeSlug, compra.quantidade, compra.valor);
    if (l.storeSlug === params.storeSlug) {
      push(accLoja, l.estoqueInsumoId, l.storeSlug, compra.quantidade, compra.valor);
    }
  }

  const toHit = (id: string, acc: Acc): MediaMesHit | null => {
    const m = mediaPonderadaCompras(acc.partes);
    if (!m) return null;
    return {
      custo: m.custo,
      storeSlug: acc.storeSlug === params.storeSlug ? params.storeSlug : acc.storeSlug,
      competencia: params.competencia,
      nCompras: m.nCompras,
      qtdTotal: m.qtdTotal,
      valorTotal: m.valorTotal,
    };
  };

  for (const [id, acc] of accLoja) {
    const hit = toHit(id, acc);
    if (hit) mesmaLoja.set(id, { ...hit, storeSlug: params.storeSlug });
  }
  for (const [id, acc] of accGrupo) {
    const hit = toHit(id, acc);
    if (hit) qualquerLoja.set(id, hit);
  }

  return { mesmaLoja, qualquerLoja };
}

async function buscarCustoOutraLoja(params: {
  tenantUserId: string;
  storeSlug: string;
  competencia: string;
  estoqueInsumoIds: string[];
}): Promise<Map<string, { custo: number; storeSlug: string }>> {
  const out = new Map<string, { custo: number; storeSlug: string }>();
  if (!params.estoqueInsumoIds.length) return out;
  const rows = await prisma.cmvSaldoEstoque.findMany({
    where: {
      userId: params.tenantUserId,
      competencia: params.competencia,
      estoqueInsumoId: { in: params.estoqueInsumoIds },
      storeSlug: { not: params.storeSlug },
      custoMedio: { gt: 0 },
    },
    select: {
      estoqueInsumoId: true,
      storeSlug: true,
      custoMedio: true,
      updatedAt: true,
    },
    orderBy: { updatedAt: 'desc' },
  });
  for (const r of rows) {
    if (out.has(r.estoqueInsumoId)) continue;
    const c = Number(r.custoMedio);
    if (c > 0) out.set(r.estoqueInsumoId, { custo: c, storeSlug: r.storeSlug });
  }
  return out;
}

type IngTeorico = { id: string; nome: string; precoPorKg: number; unidade?: string };

function extrairIngredientesTeoricos(data: unknown): IngTeorico[] {
  if (!data || typeof data !== 'object') return [];
  const o = data as Record<string, unknown>;
  const list = Array.isArray(o.ingredientes) ? o.ingredientes : [];
  const out: IngTeorico[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const i = raw as Record<string, unknown>;
    const nome = String(i.nome || '').trim();
    const preco = Number(i.precoPorKg);
    if (!nome || !(preco > 0)) continue;
    out.push({
      id: String(i.id || nome),
      nome,
      precoPorKg: preco,
      unidade: i.unidade != null ? String(i.unidade) : undefined,
    });
  }
  return out;
}

async function buscarCustoCmvTeorico(params: {
  tenantUserId: string;
  storeSlug: string;
  nomesPorInsumoId: Map<string, string>;
}): Promise<Map<string, { custo: number; nomeIng: string }>> {
  const out = new Map<string, { custo: number; nomeIng: string }>();
  const record = await prisma.cmvStoreData.findFirst({
    where: {
      OR: [
        { userId: params.tenantUserId, storeSlug: params.storeSlug },
        { storeSlug: params.storeSlug },
      ],
    },
    orderBy: { updatedAt: 'desc' },
    select: { data: true },
  });
  if (!record) return out;
  const ings = extrairIngredientesTeoricos(record.data);
  if (!ings.length) return out;

  for (const [insumoId, nome] of params.nomesPorInsumoId) {
    const alvo = normalizarDescricao(nome);
    let best: { score: number; ing: IngTeorico } | null = null;
    for (const ing of ings) {
      const n = normalizarDescricao(ing.nome);
      if (n === alvo) {
        best = { score: 1, ing };
        break;
      }
      if (n.includes(alvo) || alvo.includes(n)) {
        const score = Math.min(n.length, alvo.length) / Math.max(n.length, alvo.length);
        if (!best || score > best.score) best = { score, ing };
      }
    }
    if (best && best.score >= 0.7) {
      out.set(insumoId, { custo: best.ing.precoPorKg, nomeIng: best.ing.nome });
    }
  }
  return out;
}

/**
 * Preview de custo na importação — mesma regra COMPRA_LOJA (sem planilha/outra loja).
 */
export async function resolverCustosSaldo(params: {
  tenantUserId: string;
  storeSlug: string;
  competencia: string;
  itens: PreviewSaldoItem[];
  planilhaBuffer?: ArrayBuffer | null;
}): Promise<PreviewSaldoItem[]> {
  const ids = [
    ...new Set(
      params.itens
        .filter((i) => i.qtdFinal > 0 && i.estoqueInsumoId)
        .map((i) => i.estoqueInsumoId!),
    ),
  ];
  const comprasPorProduto = await carregarComprasLojaParaCustoDb(prisma, {
    tenantUserId: params.tenantUserId,
    storeSlug: params.storeSlug,
    competencia: params.competencia,
    estoqueInsumoIds: ids,
  });
  const compAntPreview = competenciaAnterior(params.competencia);
  const saldosAntPreview = ids.length
    ? await prisma.cmvSaldoEstoque.findMany({
        where: {
          userId: params.tenantUserId,
          storeSlug: params.storeSlug,
          competencia: compAntPreview,
          estoqueInsumoId: { in: ids },
        },
        select: { estoqueInsumoId: true, custoMedio: true },
      })
    : [];
  const custoAntPreview = new Map(
    saldosAntPreview.map((s) => [
      s.estoqueInsumoId,
      s.custoMedio != null ? Number(s.custoMedio) : null,
    ]),
  );

  return params.itens.map((i) => {
    if (!(i.qtdFinal > 0)) {
      const next: PreviewSaldoItem = {
        ...i,
        custoMedio: null,
        custoOrigem: null,
        custoOrigemDetalhe: null,
        custoAntigo: false,
      };
      next.statusExibicao = statusExibicaoDe(next);
      return next;
    }
    if (!i.estoqueInsumoId) {
      const next: PreviewSaldoItem = {
        ...i,
        custoMedio: null,
        custoOrigem: 'PENDENTE',
        custoOrigemDetalhe: null,
        custoAntigo: false,
      };
      next.statusExibicao = statusExibicaoDe(next);
      return next;
    }
    const resolved = resolveCustoMedio({
      storeSlug: params.storeSlug,
      competencia: params.competencia,
      comprasLoja: comprasPorProduto.get(i.estoqueInsumoId) ?? [],
      custoAnteriorLoja: custoAntPreview.get(i.estoqueInsumoId) ?? null,
      competenciaAnterior: compAntPreview,
    });
    const next: PreviewSaldoItem = {
      ...i,
      custoMedio: resolved.custoMedio,
      custoOrigem: resolved.custoOrigem,
      custoOrigemDetalhe: resolved.custoOrigemDetalhe,
      custoAntigo: false,
    };
    next.statusExibicao = statusExibicaoDe(next);
    return next;
  });
}

export type CustoForaDoPadrao = {
  estoqueInsumoId: string;
  nome: string;
  custoAtual: number;
  custoNovo: number;
  detalhe: string | null;
};

/**
 * Preenche custo faltante no fechamento (produto com qtd e sem custo).
 * Persiste no CmvSaldoEstoque correspondente.
 * Variação acima de 50% não grava e volta em `bloqueados`.
 */
export async function preencherCustosPendentesFechamento(params: {
  tenantUserId: string;
  storeSlug: string;
  competenciaSaldo: string;
  /**
   * true no fechamento aberto, na aprovação/edição de nota e na contagem:
   * refaz custo pela regra COMPRA_LOJA (MANUAL_TRAVADO permanece protegido).
   */
  recalcularExistentes?: boolean;
  /** Backfill: ignora status FECHADO do mês. */
  ignorarFechamento?: boolean;
  /** Backfill: também sobrescreve MANUAL_TRAVADO. */
  sobrescreverProtegidos?: boolean;
  /** @deprecated Ignorado — a média da loja é a fonte da verdade. */
  ignorarBloqueioVariacao?: boolean;
  itens: Array<{
    estoqueInsumoId: string;
    nome: string;
    qtd: number;
    custoMedio: number | null;
    custoOrigem: string | null;
    custoOrigemDetalhe?: string | null;
  }>;
}): Promise<{ atualizados: number; bloqueados: CustoForaDoPadrao[] }> {
  const fechamento = await prisma.cmvFechamento.findUnique({
    where: {
      userId_storeSlug_competencia: {
        userId: params.tenantUserId,
        storeSlug: params.storeSlug,
        competencia: params.competenciaSaldo,
      },
    },
    select: { status: true },
  });
  const fechamentoFechado = fechamento?.status === 'FECHADO';
  const precisa = params.itens.filter((i) =>
    custoSaldoEntraNoRecalculo({
      fechamentoFechado,
      qtd: i.qtd,
      custoOrigem: i.custoOrigem,
      custoMedio: i.custoMedio,
      custoOrigemDetalhe: i.custoOrigemDetalhe,
      recalcularExistentes: params.recalcularExistentes === true,
      ignorarFechamento: params.ignorarFechamento === true,
      sobrescreverProtegidos: params.sobrescreverProtegidos === true,
    }),
  );
  if (!precisa.length) return { atualizados: 0, bloqueados: [] as CustoForaDoPadrao[] };

  const ids = precisa.map((i) => i.estoqueInsumoId);
  const comprasPorProduto = await carregarComprasLojaParaCustoDb(prisma, {
    tenantUserId: params.tenantUserId,
    storeSlug: params.storeSlug,
    competencia: params.competenciaSaldo,
    estoqueInsumoIds: ids,
  });
  const compAnt = competenciaAnterior(params.competenciaSaldo);
  const saldosAnteriores = await prisma.cmvSaldoEstoque.findMany({
    where: {
      userId: params.tenantUserId,
      storeSlug: params.storeSlug,
      competencia: compAnt,
      estoqueInsumoId: { in: ids },
    },
    select: { estoqueInsumoId: true, custoMedio: true },
  });
  const custoAntPorProduto = new Map(
    saldosAnteriores.map((s) => [
      s.estoqueInsumoId,
      s.custoMedio != null ? Number(s.custoMedio) : null,
    ]),
  );

  let updated = 0;
  const bloqueados: CustoForaDoPadrao[] = [];

  for (const it of precisa) {
    const travado = origemManualTravada(it.custoOrigem, it.custoOrigemDetalhe);
    const resolved = resolveCustoMedio({
      storeSlug: params.storeSlug,
      competencia: params.competenciaSaldo,
      manualTravado: travado,
      motivoManual: it.custoOrigemDetalhe,
      custoManual: it.custoMedio,
      comprasLoja: comprasPorProduto.get(it.estoqueInsumoId) ?? [],
      custoAnteriorLoja: custoAntPorProduto.get(it.estoqueInsumoId) ?? null,
      competenciaAnterior: compAnt,
    });

    let detalhe = resolved.custoOrigemDetalhe;
    if (
      resolved.custoOrigem === 'PENDENTE' &&
      it.custoMedio != null &&
      it.custoMedio > 0 &&
      !detalhe
    ) {
      detalhe = `Custo anterior R$ ${Number(it.custoMedio).toFixed(4)}`;
    } else if (
      resolved.custoOrigem === 'PENDENTE' &&
      it.custoMedio != null &&
      it.custoMedio > 0 &&
      detalhe &&
      !/custo anterior/i.test(detalhe)
    ) {
      detalhe = `${detalhe} · Custo anterior R$ ${Number(it.custoMedio).toFixed(4)}`;
    }

    const sameCusto =
      (resolved.custoMedio == null && it.custoMedio == null) ||
      (resolved.custoMedio != null &&
        it.custoMedio != null &&
        Math.abs(resolved.custoMedio - Number(it.custoMedio)) < 0.00005);
    const sameOrigem = it.custoOrigem === resolved.custoOrigem;
    const sameDetalhe = String(it.custoOrigemDetalhe ?? '') === String(detalhe ?? '');
    if (sameCusto && sameOrigem && sameDetalhe) continue;

    const r = await prisma.cmvSaldoEstoque.updateMany({
      where: {
        userId: params.tenantUserId,
        storeSlug: params.storeSlug,
        competencia: params.competenciaSaldo,
        estoqueInsumoId: it.estoqueInsumoId,
      },
      data: {
        custoMedio: resolved.custoMedio,
        custoOrigem: resolved.custoOrigem as CmvCustoOrigem,
        custoOrigemDetalhe: detalhe,
      },
    });
    updated += r.count;
  }
  return { atualizados: updated, bloqueados };
}

export async function carregarComprasLojaParaCusto(params: {
  tenantUserId: string;
  storeSlug: string;
  competencia: string;
  estoqueInsumoIds: string[];
}) {
  return carregarComprasLojaParaCustoDb(prisma, params);
}

export function contadoresPreviewSaldo(itens: PreviewSaldoItem[]) {
  const porSecao = {
    MATERIA_PRIMA: {
      total: 0,
      casados: 0,
      sugeridos: 0,
      naoEncontrados: 0,
      custoPendente: 0,
      foraDoCatalogo: 0,
    },
    EMBALAGEM: {
      total: 0,
      casados: 0,
      sugeridos: 0,
      naoEncontrados: 0,
      custoPendente: 0,
      foraDoCatalogo: 0,
    },
    BEBIDA: {
      total: 0,
      casados: 0,
      sugeridos: 0,
      naoEncontrados: 0,
      custoPendente: 0,
      foraDoCatalogo: 0,
    },
  };

  let casados = 0;
  let sugeridos = 0;
  let naoEncontrados = 0;
  let custoPendente = 0;
  let foraDoCatalogo = 0;
  let qtdSemCorrespondencia = 0;

  for (const i of itens) {
    const bucket = porSecao[i.secao];
    bucket.total += 1;
    if (i.status === 'casado') {
      casados += 1;
      bucket.casados += 1;
    } else if (i.status === 'sugerido') {
      sugeridos += 1;
      bucket.sugeridos += 1;
    } else {
      naoEncontrados += 1;
      bucket.naoEncontrados += 1;
      if (i.qtdFinal > 0) qtdSemCorrespondencia += 1;
    }
    if (i.statusExibicao === 'custo_pendente' || i.custoOrigem === 'PENDENTE') {
      custoPendente += 1;
      bucket.custoPendente += 1;
    }
    if (i.foraDoCatalogoCmv) {
      foraDoCatalogo += 1;
      bucket.foraDoCatalogo += 1;
    }
  }

  return {
    total: itens.length,
    casados,
    sugeridos,
    naoEncontrados,
    custoPendente,
    foraDoCatalogo,
    qtdSemCorrespondencia,
    porSecao,
  };
}

export type ConfirmSaldoItem = {
  estoqueInsumoId: string;
  qtdFinal: number;
  custoMedio: number | null;
  custoOrigem?: CustoOrigemSaldo | null;
  custoOrigemDetalhe?: string | null;
  /** Seção da planilha — usada para criar config CMV se faltar */
  secao?: 'MATERIA_PRIMA' | 'EMBALAGEM' | 'BEBIDA';
  unidade?: 'KG' | 'UN';
  /** Campos do mês completo (opcionais para compat) */
  qtdInicial?: number;
  custoInicial?: number | null;
  comprasQtd?: number;
  comprasValor?: number;
  transfQtd?: number;
  transfValor?: number;
  desperdicioQtd?: number;
  desperdicioValor?: number;
  consumoValor?: number;
  unidadeRaw?: string;
};

export async function confirmarSaldo(params: {
  tenantUserId: string;
  storeSlug: string;
  competencia: string;
  itens: ConfirmSaldoItem[];
  /** Totais da planilha inteira (inclui não casados) — preferidos nos cards CMV */
  totaisPlanilha?: {
    cmvMp: number;
    cmvEmbalagens: number;
    cmvBebidas: number;
    estoqueInicial: number;
    estoqueFinal: number;
  };
}): Promise<{
  upserted: number;
  configsCriadas: number;
  saldosIniciais: number;
  lancamentos: number;
  valoresManuais: {
    cmvMp: number;
    cmvEmbalagens: number;
    cmvBebidas: number;
    estoqueInicial: number;
    estoqueFinal: number;
  };
}> {
  const {
    ensureCmvRealInsumoConfig,
    secaoFromCategoriaId,
    secaoFromNomeProduto,
    unidadeFromEstoque,
  } = await import('./cmv-catalogo');

  const compAnt = competenciaAnterior(params.competencia);
  const dataLanc = dataMeioCompetencia(params.competencia);
  const obsTag = `${OBS_IMPORT}:${params.competencia}`;

  // Remove lançamentos anteriores desta mesma importação (reimport seguro)
  await prisma.cmvLancamento.deleteMany({
    where: {
      userId: params.tenantUserId,
      storeSlug: params.storeSlug,
      competencia: params.competencia,
      observacao: obsTag,
      tipo: {
        in: [
          'COMPRA_MANUAL',
          'DESPERDICIO',
          'TRANSFERENCIA_ENTRADA',
          'TRANSFERENCIA_SAIDA',
        ],
      },
    },
  });

  // Agrega linhas que casaram no mesmo estoqueInsumoId (evita sobrescrita)
  const agregados = new Map<string, ConfirmSaldoItem>();
  for (const raw of params.itens) {
    if (!raw.estoqueInsumoId) continue;
    const prev = agregados.get(raw.estoqueInsumoId);
    if (!prev) {
      agregados.set(raw.estoqueInsumoId, { ...raw });
      continue;
    }
    const qtdIni = (prev.qtdInicial ?? 0) + (raw.qtdInicial ?? 0);
    const valIni =
      (prev.qtdInicial ?? 0) * (prev.custoInicial ?? 0) +
      (raw.qtdInicial ?? 0) * (raw.custoInicial ?? 0);
    const qtdFim = (prev.qtdFinal ?? 0) + (raw.qtdFinal ?? 0);
    const valFim =
      (prev.qtdFinal ?? 0) * (prev.custoMedio ?? 0) +
      (raw.qtdFinal ?? 0) * (raw.custoMedio ?? 0);
    agregados.set(raw.estoqueInsumoId, {
      ...prev,
      qtdInicial: qtdIni,
      custoInicial: qtdIni > 0 ? valIni / qtdIni : prev.custoInicial ?? raw.custoInicial,
      qtdFinal: qtdFim,
      custoMedio: qtdFim > 0 ? valFim / qtdFim : prev.custoMedio ?? raw.custoMedio,
      comprasQtd: (prev.comprasQtd ?? 0) + (raw.comprasQtd ?? 0),
      comprasValor: (prev.comprasValor ?? 0) + (raw.comprasValor ?? 0),
      transfQtd: (prev.transfQtd ?? 0) + (raw.transfQtd ?? 0),
      transfValor: (prev.transfValor ?? 0) + (raw.transfValor ?? 0),
      desperdicioQtd: (prev.desperdicioQtd ?? 0) + (raw.desperdicioQtd ?? 0),
      desperdicioValor: (prev.desperdicioValor ?? 0) + (raw.desperdicioValor ?? 0),
      consumoValor: (prev.consumoValor ?? 0) + (raw.consumoValor ?? 0),
    });
  }

  let upserted = 0;
  let configsCriadas = 0;
  let saldosIniciais = 0;
  let lancamentos = 0;

  let cmvMp = 0;
  let cmvEmbalagens = 0;
  let cmvBebidas = 0;
  let estoqueInicialTotal = 0;
  let estoqueFinalTotal = 0;

  for (const it of agregados.values()) {
    if (!it.estoqueInsumoId) continue;

    const insumo = await prisma.estoqueInsumo.findUnique({
      where: { id: it.estoqueInsumoId },
      select: { unidade: true, nome: true, categoriaId: true },
    });
    const secao =
      it.secao ??
      (() => {
        const byNome = secaoFromNomeProduto(insumo?.nome || '');
        return byNome !== 'MATERIA_PRIMA'
          ? byNome
          : secaoFromCategoriaId(insumo?.categoriaId);
      })();
    const unidade: CmvRealUnidade =
      it.unidade ??
      unidadeFromEstoque(insumo?.unidade) ??
      unidadeDeRaw(it.unidadeRaw);

    const { created } = await ensureCmvRealInsumoConfig({
      tenantUserId: params.tenantUserId,
      estoqueInsumoId: it.estoqueInsumoId,
      secao,
      unidade,
    });
    if (created) configsCriadas += 1;

    // Regra única: import NÃO grava custo de planilha — só quantidade.
    // Custo vem depois via resolveCustoMedio (compras da loja/mês).
    await prisma.cmvSaldoEstoque.upsert({
      where: {
        userId_storeSlug_competencia_estoqueInsumoId: {
          userId: params.tenantUserId,
          storeSlug: params.storeSlug,
          competencia: params.competencia,
          estoqueInsumoId: it.estoqueInsumoId,
        },
      },
      create: {
        userId: params.tenantUserId,
        storeSlug: params.storeSlug,
        competencia: params.competencia,
        estoqueInsumoId: it.estoqueInsumoId,
        qtdFinal: it.qtdFinal,
        custoMedio: null,
        custoOrigem: 'PENDENTE',
        custoOrigemDetalhe: null,
        origem: 'IMPORTACAO',
      },
      update: {
        qtdFinal: it.qtdFinal,
        origem: 'IMPORTACAO',
      },
    });
    upserted++;

    const qtdIni = it.qtdInicial ?? 0;
    if (qtdIni > 0) {
      // Mês anterior: só quantidade. Não sobrescreve custo legado com PLANILHA.
      await prisma.cmvSaldoEstoque.upsert({
        where: {
          userId_storeSlug_competencia_estoqueInsumoId: {
            userId: params.tenantUserId,
            storeSlug: params.storeSlug,
            competencia: compAnt,
            estoqueInsumoId: it.estoqueInsumoId,
          },
        },
        create: {
          userId: params.tenantUserId,
          storeSlug: params.storeSlug,
          competencia: compAnt,
          estoqueInsumoId: it.estoqueInsumoId,
          qtdFinal: qtdIni,
          custoMedio: null,
          custoOrigem: 'PENDENTE',
          custoOrigemDetalhe: `Estoque inicial importado de ${params.competencia}`,
          origem: 'IMPORTACAO',
        },
        update: {
          qtdFinal: qtdIni,
          origem: 'IMPORTACAO',
        },
      });
      saldosIniciais++;
    }

    const comprasQtd = it.comprasQtd ?? 0;
    const comprasValor = it.comprasValor ?? 0;
    if (comprasQtd > 0 || comprasValor > 0) {
      await prisma.cmvLancamento.create({
        data: {
          userId: params.tenantUserId,
          storeSlug: params.storeSlug,
          competencia: params.competencia,
          data: dataLanc,
          tipo: 'COMPRA_MANUAL',
          estoqueInsumoId: it.estoqueInsumoId,
          quantidade: decimal(comprasQtd),
          unidade,
          valorTotal: decimal(Math.round(comprasValor * 100) / 100),
          observacao: obsTag,
        },
      });
      lancamentos++;
    }

    const despQtd = it.desperdicioQtd ?? 0;
    const despValor = it.desperdicioValor ?? 0;
    if (despQtd > 0 || despValor > 0) {
      await prisma.cmvLancamento.create({
        data: {
          userId: params.tenantUserId,
          storeSlug: params.storeSlug,
          competencia: params.competencia,
          data: dataLanc,
          tipo: 'DESPERDICIO',
          estoqueInsumoId: it.estoqueInsumoId,
          quantidade: decimal(despQtd),
          unidade,
          valorTotal: decimal(Math.round(despValor * 100) / 100),
          observacao: obsTag,
        },
      });
      lancamentos++;
    }

    const transfQtd = it.transfQtd ?? 0;
    const transfValor = it.transfValor ?? 0;
    if (transfQtd > 0 || transfValor > 0) {
      await prisma.cmvLancamento.create({
        data: {
          userId: params.tenantUserId,
          storeSlug: params.storeSlug,
          competencia: params.competencia,
          data: dataLanc,
          tipo: 'TRANSFERENCIA_ENTRADA',
          estoqueInsumoId: it.estoqueInsumoId,
          quantidade: decimal(transfQtd),
          unidade,
          valorTotal: decimal(Math.round(transfValor * 100) / 100),
          observacao: obsTag,
        },
      });
      lancamentos++;
    } else if (transfQtd < 0 || transfValor < 0) {
      await prisma.cmvLancamento.create({
        data: {
          userId: params.tenantUserId,
          storeSlug: params.storeSlug,
          competencia: params.competencia,
          data: dataLanc,
          tipo: 'TRANSFERENCIA_SAIDA',
          estoqueInsumoId: it.estoqueInsumoId,
          quantidade: decimal(Math.abs(transfQtd)),
          unidade,
          valorTotal: decimal(Math.round(Math.abs(transfValor) * 100) / 100),
          observacao: obsTag,
        },
      });
      lancamentos++;
    }

    const consumo = it.consumoValor ?? 0;
    if (secao === 'MATERIA_PRIMA') cmvMp += consumo;
    else if (secao === 'EMBALAGEM') cmvEmbalagens += consumo;
    else if (secao === 'BEBIDA') cmvBebidas += consumo;
  }

  // Aplica regra COMPRA_LOJA na competência importada (não no mês anterior).
  const saldosFim = await prisma.cmvSaldoEstoque.findMany({
    where: {
      userId: params.tenantUserId,
      storeSlug: params.storeSlug,
      competencia: params.competencia,
    },
  });
  const nomesFim = await prisma.estoqueInsumo.findMany({
    where: { id: { in: saldosFim.map((s) => s.estoqueInsumoId) } },
    select: { id: true, nome: true },
  });
  const nomeFimById = new Map(nomesFim.map((n) => [n.id, n.nome]));
  await preencherCustosPendentesFechamento({
    tenantUserId: params.tenantUserId,
    storeSlug: params.storeSlug,
    competenciaSaldo: params.competencia,
    recalcularExistentes: true,
    itens: saldosFim.map((s) => ({
      estoqueInsumoId: s.estoqueInsumoId,
      nome: nomeFimById.get(s.estoqueInsumoId) || s.estoqueInsumoId,
      qtd: Number(s.qtdFinal),
      custoMedio: s.custoMedio != null ? Number(s.custoMedio) : null,
      custoOrigem: s.custoOrigem,
      custoOrigemDetalhe: s.custoOrigemDetalhe,
    })),
  });

  const saldosFimPos = await prisma.cmvSaldoEstoque.findMany({
    where: {
      userId: params.tenantUserId,
      storeSlug: params.storeSlug,
      competencia: params.competencia,
    },
    select: { qtdFinal: true, custoMedio: true },
  });
  let estoqueFinalResolvido = 0;
  for (const s of saldosFimPos) {
    estoqueFinalResolvido +=
      Number(s.qtdFinal || 0) *
      (s.custoMedio != null ? Number(s.custoMedio) : 0);
  }

  const round2 = (n: number) => Math.round(n * 100) / 100;
  const valoresManuais = params.totaisPlanilha
    ? {
        cmvMp: round2(params.totaisPlanilha.cmvMp),
        cmvEmbalagens: round2(params.totaisPlanilha.cmvEmbalagens),
        cmvBebidas: round2(params.totaisPlanilha.cmvBebidas),
        estoqueInicial: round2(params.totaisPlanilha.estoqueInicial),
        estoqueFinal: round2(params.totaisPlanilha.estoqueFinal),
      }
    : {
        cmvMp: round2(cmvMp),
        cmvEmbalagens: round2(cmvEmbalagens),
        cmvBebidas: round2(cmvBebidas),
        estoqueInicial: round2(estoqueInicialTotal),
        estoqueFinal: round2(estoqueFinalResolvido),
      };

  await prisma.cmvFechamento.upsert({
    where: {
      userId_storeSlug_competencia: {
        userId: params.tenantUserId,
        storeSlug: params.storeSlug,
        competencia: params.competencia,
      },
    },
    create: {
      userId: params.tenantUserId,
      storeSlug: params.storeSlug,
      competencia: params.competencia,
      status: 'ABERTO',
      ajustes: [],
      refeicoesFuncionarios: [],
      valoresManuais,
    },
    update: {
      valoresManuais,
    },
  });

  return {
    upserted,
    configsCriadas,
    saldosIniciais,
    lancamentos,
    valoresManuais,
  };
}

export { listarAbas, normalizarDescricao };
