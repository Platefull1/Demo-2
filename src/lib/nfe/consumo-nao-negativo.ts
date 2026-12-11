/**
 * Regra CMV Real: consumo negativo (qtd ou R$) é zerado.
 * Vale para todas as competências / contagens.
 *
 * No fechamento atual o valor já vem de max(0, qtd) × valorMedio
 * (`calcularConsumoDaLinha`); esta função permanece para callers legados/testes.
 */
export function aplicarRegraConsumoNaoNegativo(consumoQtd: number, consumoValor: number) {
  return {
    consumoQtd: Math.max(0, consumoQtd),
    consumoValor: Math.max(0, consumoValor),
  };
}
