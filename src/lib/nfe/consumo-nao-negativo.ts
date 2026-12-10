/**
 * Regra CMV Real: consumo negativo (qtd ou R$) é zerado.
 * Vale para todas as competências / contagens.
 */
export function aplicarRegraConsumoNaoNegativo(consumoQtd: number, consumoValor: number) {
  return {
    consumoQtd: Math.max(0, consumoQtd),
    consumoValor: Math.max(0, consumoValor),
  };
}
