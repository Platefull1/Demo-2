/**
 * Regra única de custo médio do saldo CMV Real.
 *
 * 1) Com compras na loja no mês → média ponderada (COMPRA_LOJA).
 * 2) Sem compra → preserva custo do fechamento anterior da MESMA loja (HERDADO_LOJA).
 *    Sem custo anterior na mesma loja → PENDENTE.
 * 3) MANUAL_TRAVADO com motivo prevalece.
 * 4) Bonificação/troca fora; fator de unidade suspeito → PENDENTE (só quando há compra).
 */

import { mediaPonderadaCompras } from './importar-saldo-custo-resolve';
import { storeLabel } from './lojas';
import {
  extrairCaixaComInternas,
  extrairMultipackDaDescricao,
} from './fator-sugerido';
import { ignorarNoCustoDoSaldo, quantidadeEValorDeCompra } from './bonificacao';

/** Origens permitidas pela regra nova (gravação). */
export type CustoOrigemRegra =
  | 'COMPRA_LOJA'
  | 'HERDADO_LOJA'
  | 'MANUAL_TRAVADO'
  | 'PENDENTE';

export type MotivoPendenteCusto =
  | 'SEM_COMPRA_LOJA'
  | 'FATOR_UNIDADE'
  | 'BONIFICACAO_OU_TROCA_SOMENTE'
  | 'MEDIA_INVALIDA';

export type CompraParaCusto = {
  quantidade: number;
  valor: number;
  tipo: 'COMPRA_NFE' | 'COMPRA_MANUAL' | string;
  cfop?: string | null;
  alertas?: unknown;
  nfe?: {
    descricao?: string | null;
    fatorConversao?: number | null;
    quantidadeNota?: number | null;
    quantidadeConvertida?: number | null;
    unidadeComercial?: string | null;
    unidadeConvertida?: string | null;
    secao?: 'MATERIA_PRIMA' | 'EMBALAGEM' | 'BEBIDA' | null;
  } | null;
};

export type ResolveCustoMedioInput = {
  storeSlug: string;
  competencia: string;
  manualTravado?: boolean;
  motivoManual?: string | null;
  custoManual?: number | null;
  comprasLoja: CompraParaCusto[];
  /**
   * Custo do saldo da mesma loja na competência anterior (fechamento anterior).
   * Usado só quando não há compra válida no mês.
   */
  custoAnteriorLoja?: number | null;
  competenciaAnterior?: string | null;
};

export type ResolveCustoMedioResult = {
  custoMedio: number | null;
  custoOrigem: CustoOrigemRegra;
  custoOrigemDetalhe: string | null;
  motivoPendente: MotivoPendenteCusto | null;
  nComprasUsadas: number;
  qtdTotal: number;
  valorTotal: number;
  nComprasFatorPendente: number;
  nComprasIgnoradasNatureza: number;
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
  const label = mi >= 0 && mi < 12 ? meses[mi]! : m;
  return `${label}/${y}`;
}

export function extrairPackDaDescricao(descricao: string | null | undefined): number | null {
  const text = String(descricao || '');
  const multi = extrairMultipackDaDescricao(text);
  if (multi != null) return multi;
  const caixa = extrairCaixaComInternas(text);
  if (caixa) return caixa.n;
  const cCx = text.match(/\bC\s*(\d+)\s*CX\b/i);
  if (cCx) {
    const n = Number(cCx[1]);
    if (Number.isFinite(n) && n > 1 && n <= 100) return n;
  }
  return null;
}

export function compraTemFatorUnidadePendente(compra: CompraParaCusto): boolean {
  if (compra.tipo !== 'COMPRA_NFE') return false;
  const nfe = compra.nfe;
  if (!nfe) return true;

  const alertas = Array.isArray(compra.alertas) ? compra.alertas.map(String) : [];
  if (
    alertas.some((a) =>
      ['FATOR_SUSPEITO', 'FATOR_AMBIGUO', 'FATOR_INVALIDO'].includes(a),
    )
  ) {
    return true;
  }

  const fator = nfe.fatorConversao != null ? Number(nfe.fatorConversao) : null;
  if (fator == null || !Number.isFinite(fator) || !(fator > 0)) return true;

  const qtdConv =
    nfe.quantidadeConvertida != null ? Number(nfe.quantidadeConvertida) : null;
  if (qtdConv == null || !Number.isFinite(qtdConv) || !(qtdConv > 0)) return true;

  const und = String(nfe.unidadeComercial || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  const undConv = String(nfe.unidadeConvertida || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');

  // FD/CX com fator 1: suspeito, EXCETO quando a qtd da nota já está na unidade base
  // (ex.: "10X1KG QTD. 2.00 FD" com qCom=20 → 2 fardos × 10 kg, fator 1 correto).
  if ((und === 'CX' || und === 'CAIXA' || und === 'FD') && Math.abs(fator - 1) < 0.001) {
    const desc = String(nfe.descricao || '');
    const kgPack = desc.match(/(\d+)\s*X\s*1\s*KG/i);
    const qtdFd = desc.match(/QTD\.?\s*([\d.,]+)\s*(?:FD|CX|CAIXA)\b/i);
    const qNota =
      nfe.quantidadeNota != null ? Number(nfe.quantidadeNota) : null;
    if (kgPack && qtdFd && qNota != null && Number.isFinite(qNota)) {
      const kgPorFardo = Number(kgPack[1]);
      const nFardos = Number(String(qtdFd[1]).replace(',', '.'));
      if (
        Number.isFinite(kgPorFardo) &&
        Number.isFinite(nFardos) &&
        kgPorFardo > 0 &&
        nFardos > 0 &&
        Math.abs(qNota - kgPorFardo * nFardos) < 0.05 &&
        Math.abs(qtdConv - qNota) < 0.05
      ) {
        return false;
      }
    }
    return true;
  }

  const pack = extrairPackDaDescricao(nfe.descricao);
  const unidadeDiscreta =
    und === 'UN' ||
    und === 'UND' ||
    undConv === 'UN' ||
    undConv === 'UND' ||
    (und === '' && undConv === '' && nfe.secao === 'BEBIDA');
  if (
    pack != null &&
    pack > 1 &&
    Math.abs(fator - 1) < 0.001 &&
    unidadeDiscreta
  ) {
    return true;
  }

  return false;
}

function isManualTravado(params: {
  manualTravado?: boolean;
  motivoManual?: string | null;
  custoManual?: number | null;
}): boolean {
  if (!params.manualTravado) return false;
  const motivo = String(params.motivoManual || '').trim();
  if (!motivo) return false;
  const c = params.custoManual;
  return c != null && Number.isFinite(c) && c > 0;
}

function herdarCustoLoja(params: {
  storeSlug: string;
  competenciaAnterior?: string | null;
  custoAnteriorLoja?: number | null;
  motivoPendente: MotivoPendenteCusto;
  detalhePend?: string | null;
  nFator: number;
  nIgnNatureza: number;
}): ResolveCustoMedioResult {
  const ant = params.custoAnteriorLoja;
  if (ant != null && Number.isFinite(ant) && ant > 0) {
    const compAnt = params.competenciaAnterior
      ? fmtCompetencia(params.competenciaAnterior)
      : 'mês anterior';
    return {
      custoMedio: ant,
      custoOrigem: 'HERDADO_LOJA',
      custoOrigemDetalhe: `Herdado ${storeLabel(params.storeSlug)} ${compAnt}`,
      motivoPendente: null,
      nComprasUsadas: 0,
      qtdTotal: 0,
      valorTotal: 0,
      nComprasFatorPendente: params.nFator,
      nComprasIgnoradasNatureza: params.nIgnNatureza,
    };
  }
  return {
    custoMedio: null,
    custoOrigem: 'PENDENTE',
    custoOrigemDetalhe: params.detalhePend ?? null,
    motivoPendente: params.motivoPendente,
    nComprasUsadas: 0,
    qtdTotal: 0,
    valorTotal: 0,
    nComprasFatorPendente: params.nFator,
    nComprasIgnoradasNatureza: params.nIgnNatureza,
  };
}

/**
 * Resolve custo médio para um (loja, competência, produto).
 */
export function resolveCustoMedio(params: ResolveCustoMedioInput): ResolveCustoMedioResult {
  if (
    isManualTravado({
      manualTravado: params.manualTravado,
      motivoManual: params.motivoManual,
      custoManual: params.custoManual,
    })
  ) {
    return {
      custoMedio: Number(params.custoManual),
      custoOrigem: 'MANUAL_TRAVADO',
      custoOrigemDetalhe: String(params.motivoManual).trim().slice(0, 240),
      motivoPendente: null,
      nComprasUsadas: 0,
      qtdTotal: 0,
      valorTotal: 0,
      nComprasFatorPendente: 0,
      nComprasIgnoradasNatureza: 0,
    };
  }

  let nIgnNatureza = 0;
  let nFator = 0;
  const partes: Array<{ quantidade: number; valor: number }> = [];
  const temCompraBruta = params.comprasLoja.length > 0;

  for (const c of params.comprasLoja) {
    if (ignorarNoCustoDoSaldo({ cfop: c.cfop, alertas: c.alertas })) {
      nIgnNatureza += 1;
      continue;
    }
    if (compraTemFatorUnidadePendente(c)) {
      nFator += 1;
      continue;
    }
    const compra = quantidadeEValorDeCompra({
      quantidade: c.quantidade,
      valor: c.valor,
      cfop: c.cfop,
      alertas: c.alertas,
    });
    if (!Number.isFinite(compra.quantidade) || !Number.isFinite(compra.valor)) continue;
    if (compra.quantidade === 0 && compra.valor === 0) continue;
    partes.push({ quantidade: compra.quantidade, valor: compra.valor });
  }

  // Sem compra na loja → herda custo da mesma loja (não zera)
  if (!temCompraBruta || (partes.length === 0 && nFator === 0 && nIgnNatureza === 0)) {
    return herdarCustoLoja({
      storeSlug: params.storeSlug,
      competenciaAnterior: params.competenciaAnterior,
      custoAnteriorLoja: params.custoAnteriorLoja,
      motivoPendente: 'SEM_COMPRA_LOJA',
      nFator: 0,
      nIgnNatureza: 0,
    });
  }

  // Houve compra(s) mas todas inválidas (fator / só bonificação)
  if (partes.length === 0) {
    const motivo: MotivoPendenteCusto =
      nFator > 0 ? 'FATOR_UNIDADE' : 'BONIFICACAO_OU_TROCA_SOMENTE';
    const detalhe =
      motivo === 'FATOR_UNIDADE'
        ? `Fator de unidade pendente (${nFator} compra(s))`
        : 'Somente bonificação/troca/devolução no mês';
    // Com compra problemática: PENDENTE (não herda — precisa revisão do fator)
    return {
      custoMedio: null,
      custoOrigem: 'PENDENTE',
      custoOrigemDetalhe: detalhe,
      motivoPendente: motivo,
      nComprasUsadas: 0,
      qtdTotal: 0,
      valorTotal: 0,
      nComprasFatorPendente: nFator,
      nComprasIgnoradasNatureza: nIgnNatureza,
    };
  }

  // Só bonificação (qtd>0, valor 0): dilui no fechamento; no saldo herda o mês anterior.
  const soBonusValorZero =
    partes.length > 0 &&
    partes.every((p) => p.valor === 0) &&
    partes.some((p) => p.quantidade > 0);
  if (soBonusValorZero) {
    return herdarCustoLoja({
      storeSlug: params.storeSlug,
      competenciaAnterior: params.competenciaAnterior,
      custoAnteriorLoja: params.custoAnteriorLoja,
      motivoPendente: 'BONIFICACAO_OU_TROCA_SOMENTE',
      detalhePend: 'Somente bonificação no mês (valor zero)',
      nFator,
      nIgnNatureza,
    });
  }

  const media = mediaPonderadaCompras(partes);
  if (!media) {
    return herdarCustoLoja({
      storeSlug: params.storeSlug,
      competenciaAnterior: params.competenciaAnterior,
      custoAnteriorLoja: params.custoAnteriorLoja,
      motivoPendente: 'MEDIA_INVALIDA',
      detalhePend: 'Média inválida das compras da loja',
      nFator,
      nIgnNatureza,
    });
  }

  // Mistura de compras boas + fator suspeito → PENDENTE
  if (nFator > 0) {
    return {
      custoMedio: null,
      custoOrigem: 'PENDENTE',
      custoOrigemDetalhe: `Fator de unidade pendente (${nFator} compra(s)); média não calculada`,
      motivoPendente: 'FATOR_UNIDADE',
      nComprasUsadas: 0,
      qtdTotal: media.qtdTotal,
      valorTotal: media.valorTotal,
      nComprasFatorPendente: nFator,
      nComprasIgnoradasNatureza: nIgnNatureza,
    };
  }

  return {
    custoMedio: media.custo,
    custoOrigem: 'COMPRA_LOJA',
    custoOrigemDetalhe: `Média ${media.nCompras} compra(s) ${storeLabel(params.storeSlug)} ${fmtCompetencia(params.competencia)}`,
    motivoPendente: null,
    nComprasUsadas: media.nCompras,
    qtdTotal: media.qtdTotal,
    valorTotal: media.valorTotal,
    nComprasFatorPendente: 0,
    nComprasIgnoradasNatureza: nIgnNatureza,
  };
}

export function origemManualTravada(
  custoOrigem: string | null | undefined,
  custoOrigemDetalhe?: string | null,
): boolean {
  if (custoOrigem === 'MANUAL_TRAVADO') {
    return Boolean(String(custoOrigemDetalhe || '').trim());
  }
  return false;
}

/** HERDADO_LOJA e MANUAL_TRAVADO não são “divergência” vs média de compras. */
export function origemExigeMediaCompras(custoOrigem: string | null | undefined): boolean {
  return custoOrigem === 'COMPRA_LOJA' || custoOrigem === 'MEDIA_MES_LOJA';
}
