/**
 * Resolução pura de custo do saldo (sem Prisma).
 */

import { storeLabel } from './lojas';
import {
  isCustoPlanilhaValido,
  type AgAnteriorHit,
  type CustoOrigemSaldo,
} from './importar-saldo-parse';

/** Hit legado (última compra) — mantido para testes/ordenação. */
export type CompraHit = {
  custo: number;
  storeSlug: string;
  numero: string;
  dataEntrada: Date;
};

/** Média ponderada das compras (NFs + manuais) de uma competência. */
export type MediaMesHit = {
  custo: number;
  storeSlug: string;
  competencia: string;
  nCompras: number;
  qtdTotal: number;
  valorTotal: number;
};

export type CompraOrdenavel = {
  dataEntrada: Date;
  createdAt: Date;
  numero: string;
};

export function numeroNota(numero: string): number {
  const n = Number(String(numero).replace(/\D/g, ''));
  return Number.isFinite(n) ? n : 0;
}

/**
 * Mais recente primeiro. Empate na data de entrada: criação/importação,
 * depois o maior número de nota.
 * Retorno negativo quando `a` deve vir antes de `b`.
 */
export function compararUltimaCompra(a: CompraOrdenavel, b: CompraOrdenavel): number {
  const entrada = b.dataEntrada.getTime() - a.dataEntrada.getTime();
  if (entrada !== 0) return entrada;
  const criada = b.createdAt.getTime() - a.createdAt.getTime();
  if (criada !== 0) return criada;
  const num = numeroNota(b.numero) - numeroNota(a.numero);
  if (num !== 0) return num;
  return String(b.numero).localeCompare(String(a.numero), 'pt-BR');
}

/** Soma qtd/valor e devolve média ponderada (ou null se denominador ≤ 0). */
export function mediaPonderadaCompras(
  partes: Array<{ quantidade: number; valor: number }>,
): { custo: number; qtdTotal: number; valorTotal: number; nCompras: number } | null {
  let qtdTotal = 0;
  let valorTotal = 0;
  let nCompras = 0;
  for (const p of partes) {
    if (!Number.isFinite(p.quantidade) || !Number.isFinite(p.valor)) continue;
    // Devolução entra com sinal negativo e reduz a média corretamente.
    qtdTotal += p.quantidade;
    valorTotal += p.valor;
    nCompras += 1;
  }
  if (!(qtdTotal > 0) || !(valorTotal > 0)) return null;
  const custo = valorTotal / qtdTotal;
  if (!(custo > 0) || !Number.isFinite(custo)) return null;
  return { custo, qtdTotal, valorTotal, nCompras };
}

export type CustoResolvido = {
  custoMedio: number | null;
  custoOrigem: CustoOrigemSaldo | null;
  custoOrigemDetalhe: string | null;
  custoAntigo?: boolean;
};

function fmtCompetencia(comp: string): string {
  const [y, m] = comp.split('-');
  const meses = [
    'jan',
    'fev',
    'mar',
    'abr',
    'mai',
    'jun',
    'jul',
    'ago',
    'set',
    'out',
    'nov',
    'dez',
  ];
  const mi = Number(m) - 1;
  const label = mi >= 0 && mi < 12 ? meses[mi] : m;
  return `${label}/${y}`;
}

function detalheMedia(hit: MediaMesHit, escopo: 'loja' | 'grupo'): string {
  const onde =
    escopo === 'loja' ? storeLabel(hit.storeSlug) : `grupo (${storeLabel(hit.storeSlug)})`;
  return `Média ${hit.nCompras} compra(s) ${onde} ${fmtCompetencia(hit.competencia)}`;
}

/**
 * Ordem:
 * 1) recalcular linha (planilha)
 * 2) média das compras do mês na loja
 * 3) mês anterior planilha (por nome)
 * 4) média das compras do mês no grupo / outra loja
 * 5) CMV teórico
 * 6) pendente
 */
/**
 * O saldo entra no recálculo quando a quantidade é positiva.
 * Só MANUAL_TRAVADO (com motivo) é protegido — MANUAL legado e PLANILHA
 * são sobrescritos pela regra COMPRA_LOJA quando `recalcularExistentes`.
 * Fechamento fechado bloqueia, salvo `ignorarFechamento`.
 */
/** Variação acima de 50% para cima ou para baixo não grava sozinha. */
export function variacaoCustoBloqueada(
  atual: number | null,
  novo: number,
): boolean {
  if (atual == null || !(atual > 0) || !(novo > 0)) return false;
  return Math.abs(novo - atual) / atual > 0.5;
}

export function custoSaldoEntraNoRecalculo(params: {
  fechamentoFechado: boolean;
  qtd: number;
  custoOrigem: string | null;
  custoMedio: number | null;
  /** Detalhe — necessário para validar MANUAL_TRAVADO. */
  custoOrigemDetalhe?: string | null;
  recalcularExistentes: boolean;
  /** Backfill histórico: recalcula mesmo com mês FECHADO. */
  ignorarFechamento?: boolean;
  /** Backfill: também sobrescreve MANUAL_TRAVADO. */
  sobrescreverProtegidos?: boolean;
}): boolean {
  if (params.fechamentoFechado && !params.ignorarFechamento) return false;
  if (!(params.qtd > 0)) return false;
  if (!params.sobrescreverProtegidos) {
    // Só trava explícita com motivo sobrevive à regra.
    if (
      params.custoOrigem === 'MANUAL_TRAVADO' &&
      Boolean(String(params.custoOrigemDetalhe || '').trim())
    ) {
      return false;
    }
  }
  const vazio =
    params.custoOrigem === 'PENDENTE' ||
    params.custoMedio == null ||
    !(params.custoMedio > 0);
  if (vazio) return true;
  return params.recalcularExistentes || params.sobrescreverProtegidos === true;
}

export function resolverUmCusto(params: {
  nomeProduto: string;
  custoRecalculado?: number | null;
  estoqueInsumoId?: string;
  competencia: string;
  agAnterior?: Map<string, AgAnteriorHit>;
  /** Média ponderada das compras do mês na loja. */
  mediaLoja?: Map<string, MediaMesHit>;
  /** Média ponderada das compras do mês no grupo. */
  mediaGrupo?: Map<string, MediaMesHit>;
  /** @deprecated Preferir mediaLoja — aceito por compatibilidade de testes. */
  comprasLoja?: Map<string, CompraHit | MediaMesHit>;
  /** @deprecated Preferir mediaGrupo. */
  comprasGrupo?: Map<string, CompraHit | MediaMesHit>;
  outraLoja?: Map<string, { custo: number; storeSlug: string }>;
  cmvTeorico?: Map<string, { custo: number; nomeIng: string }>;
}): CustoResolvido {
  if (isCustoPlanilhaValido(params.custoRecalculado ?? null)) {
    return {
      custoMedio: params.custoRecalculado!,
      custoOrigem: 'PLANILHA_RECALCULADO',
      custoOrigemDetalhe: 'Planilha (recalculado)',
    };
  }

  const id = params.estoqueInsumoId;
  const mediaLoja = params.mediaLoja ?? params.comprasLoja;
  const mediaGrupo = params.mediaGrupo ?? params.comprasGrupo;

  if (id) {
    const loja = mediaLoja?.get(id);
    if (loja && loja.custo > 0) {
      const isMedia = 'nCompras' in loja || 'competencia' in loja;
      if (isMedia && 'nCompras' in loja && 'competencia' in loja) {
        const hit = loja as MediaMesHit;
        return {
          custoMedio: hit.custo,
          custoOrigem: 'MEDIA_MES_LOJA',
          custoOrigemDetalhe: detalheMedia(hit, 'loja'),
        };
      }
      // Compat: CompraHit legado tratado como média de 1 compra
      const hit = loja as CompraHit;
      return {
        custoMedio: hit.custo,
        custoOrigem: 'MEDIA_MES_LOJA',
        custoOrigemDetalhe: `Média compras ${storeLabel(hit.storeSlug)} ${fmtCompetencia(params.competencia)}`,
      };
    }
  }

  const ag = params.agAnterior?.get(params.nomeProduto);
  if (ag) {
    return {
      custoMedio: ag.custo,
      custoOrigem: 'PLANILHA_MES_ANTERIOR',
      custoOrigemDetalhe: ag.custoAntigo
        ? `${ag.aba} AG · custo antigo (>3 meses)`
        : `${ag.aba} AG`,
      custoAntigo: ag.custoAntigo,
    };
  }

  if (id) {
    const grupo = mediaGrupo?.get(id);
    if (grupo && grupo.custo > 0) {
      if ('nCompras' in grupo && 'competencia' in grupo) {
        const hit = grupo as MediaMesHit;
        return {
          custoMedio: hit.custo,
          custoOrigem: 'MEDIA_MES_GRUPO',
          custoOrigemDetalhe: detalheMedia(hit, 'grupo'),
        };
      }
      const hit = grupo as CompraHit;
      return {
        custoMedio: hit.custo,
        custoOrigem: 'MEDIA_MES_GRUPO',
        custoOrigemDetalhe: `Média compras grupo ${fmtCompetencia(params.competencia)}`,
      };
    }

    const outra = params.outraLoja?.get(id);
    if (outra) {
      return {
        custoMedio: outra.custo,
        custoOrigem: 'OUTRA_LOJA',
        custoOrigemDetalhe: `Saldo ${storeLabel(outra.storeSlug)} ${params.competencia}`,
      };
    }

    const teo = params.cmvTeorico?.get(id);
    if (teo) {
      return {
        custoMedio: teo.custo,
        custoOrigem: 'CMV_TEORICO',
        custoOrigemDetalhe: `CMV teórico: ${teo.nomeIng}`,
      };
    }
  }

  return {
    custoMedio: null,
    custoOrigem: 'PENDENTE',
    custoOrigemDetalhe: null,
  };
}
