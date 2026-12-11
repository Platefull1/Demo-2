/**
 * Regra única de custo médio do saldo CMV Real.
 *
 * custoMedio = Σ(valor compras loja/mês) / Σ(qtd convertida loja/mês)
 * Sem compra na loja → null + PENDENTE (nunca herda outra loja/mês/planilha).
 * Bonificação/troca/devolução fora da média.
 * Fator de unidade suspeito → PENDENTE (não mistura unidade errada na média).
 * MANUAL só prevalece se MANUAL_TRAVADO com motivo.
 */

import { mediaPonderadaCompras } from './importar-saldo-custo-resolve';
import { storeLabel } from './lojas';
import {
  extrairCaixaComInternas,
  extrairMultipackDaDescricao,
} from './fator-sugerido';
import { ignorarNoCustoDoSaldo, quantidadeEValorDeCompra } from './bonificacao';

/** Origens permitidas pela regra nova (gravação). */
export type CustoOrigemRegra = 'COMPRA_LOJA' | 'MANUAL_TRAVADO' | 'PENDENTE';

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
  /** Dados do item NF (só COMPRA_NFE). */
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
  /** Se true e custoManual > 0, mantém MANUAL_TRAVADO. */
  manualTravado?: boolean;
  motivoManual?: string | null;
  custoManual?: number | null;
  comprasLoja: CompraParaCusto[];
};

export type ResolveCustoMedioResult = {
  custoMedio: number | null;
  custoOrigem: CustoOrigemRegra;
  custoOrigemDetalhe: string | null;
  motivoPendente: MotivoPendenteCusto | null;
  /** Compras que entraram na média. */
  nComprasUsadas: number;
  qtdTotal: number;
  valorTotal: number;
  /** Compras excluídas por fator de unidade. */
  nComprasFatorPendente: number;
  /** Compras excluídas por bonificação/troca/devolução. */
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

/** Pack size sugerido pela descrição (ex.: C 8 CX → 8). */
export function extrairPackDaDescricao(descricao: string | null | undefined): number | null {
  const text = String(descricao || '');
  const multi = extrairMultipackDaDescricao(text);
  if (multi != null) return multi;
  const caixa = extrairCaixaComInternas(text);
  if (caixa) return caixa.n;
  // "C 8 CX", "C8 CX CARTAO" (Stella etc.)
  const cCx = text.match(/\bC\s*(\d+)\s*CX\b/i);
  if (cCx) {
    const n = Number(cCx[1]);
    if (Number.isFinite(n) && n > 1 && n <= 100) return n;
  }
  return null;
}

/**
 * Compra NFe com fator ausente/suspeito — não entra na média.
 * COMPRA_MANUAL não passa por esta checagem.
 */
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

  // Compra em fardo/caixa comercial com fator 1 → quase sempre falta converter
  if ((und === 'CX' || und === 'CAIXA' || und === 'FD') && Math.abs(fator - 1) < 0.001) {
    return true;
  }

  // Multipack em UN (ex.: Stella "C 8 CX" com fator 1) — não aplica a KG já convertido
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

/**
 * Resolve custo médio para um (loja, competência, produto).
 * Função pura — única fonte da verdade.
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

  for (const c of params.comprasLoja) {
    if (
      ignorarNoCustoDoSaldo({
        cfop: c.cfop,
        alertas: c.alertas,
      })
    ) {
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
    });
    if (!Number.isFinite(compra.quantidade) || !Number.isFinite(compra.valor)) continue;
    if (compra.quantidade === 0 && compra.valor === 0) continue;
    partes.push({ quantidade: compra.quantidade, valor: compra.valor });
  }

  if (partes.length === 0) {
    const motivo: MotivoPendenteCusto =
      nFator > 0
        ? 'FATOR_UNIDADE'
        : nIgnNatureza > 0
          ? 'BONIFICACAO_OU_TROCA_SOMENTE'
          : 'SEM_COMPRA_LOJA';
    const detalhe =
      motivo === 'FATOR_UNIDADE'
        ? `Fator de unidade pendente (${nFator} compra(s))`
        : motivo === 'BONIFICACAO_OU_TROCA_SOMENTE'
          ? 'Somente bonificação/troca/devolução no mês'
          : null;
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

  const media = mediaPonderadaCompras(partes);
  if (!media) {
    return {
      custoMedio: null,
      custoOrigem: 'PENDENTE',
      custoOrigemDetalhe: 'Média inválida das compras da loja',
      motivoPendente: 'MEDIA_INVALIDA',
      nComprasUsadas: partes.length,
      qtdTotal: 0,
      valorTotal: 0,
      nComprasFatorPendente: nFator,
      nComprasIgnoradasNatureza: nIgnNatureza,
    };
  }

  // Havia compras com fator suspeito misturadas: não calcula (evita média contaminada)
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

/** Origem antiga MANUAL sem trava explícita → pode sobrescrever. */
export function origemManualTravada(
  custoOrigem: string | null | undefined,
  custoOrigemDetalhe?: string | null,
): boolean {
  if (custoOrigem === 'MANUAL_TRAVADO') {
    return Boolean(String(custoOrigemDetalhe || '').trim());
  }
  return false;
}
