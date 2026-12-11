/**
 * Cálculo de valor médio e consumo por linha — alinhado à planilha Calenzano.
 *
 * valorMedio (coluna AG) =
 *   (estoqueInicial × custoMedioInicial + comprasValor + transfRecebidaValor)
 *   / (estoqueInicial + comprasQtd + transfRecebidaQtd)
 * Se denominador = 0 → valorMedio = custoMedioInicial (herda).
 *
 * consumoQtd = inicial + compras + recebida − enviada − desperdício − final
 * consumoValor = max(0, consumoQtd) × valorMedio
 *
 * Transferência enviada e desperdício reduzem só a quantidade (não o valor).
 */

export type EntradaValorMedio = {
  estoqueInicial: number;
  custoMedioInicial: number | null;
  comprasQtd: number;
  comprasValor: number;
  transfRecebidaQtd: number;
  transfRecebidaValor: number;
};

export type EntradaConsumoLinha = EntradaValorMedio & {
  transfEnviadaQtd: number;
  desperdicioQtd: number;
  estoqueFinal: number;
};

export type ResultadoConsumoLinha = {
  valorMedio: number;
  consumoQtdBruto: number;
  consumoQtd: number;
  consumoValor: number;
};

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/** Média ponderada da planilha (AG). Denominador 0 → herda custoMedioInicial. */
export function calcularValorMedio(params: EntradaValorMedio): number {
  const denom =
    params.estoqueInicial + params.comprasQtd + params.transfRecebidaQtd;
  if (denom === 0) {
    return params.custoMedioInicial ?? 0;
  }
  const numerador =
    params.estoqueInicial * (params.custoMedioInicial ?? 0) +
    params.comprasValor +
    params.transfRecebidaValor;
  return numerador / denom;
}

/** Consumo em qtd/R$ com regra de não-negativo na quantidade. */
export function calcularConsumoDaLinha(
  params: EntradaConsumoLinha,
): ResultadoConsumoLinha {
  const valorMedio = calcularValorMedio(params);
  const consumoQtdBruto =
    params.estoqueInicial +
    params.comprasQtd +
    params.transfRecebidaQtd -
    params.transfEnviadaQtd -
    params.desperdicioQtd -
    params.estoqueFinal;
  const consumoQtd = Math.max(0, consumoQtdBruto);
  const consumoValor = round2(consumoQtd * valorMedio);
  return { valorMedio, consumoQtdBruto, consumoQtd, consumoValor };
}
