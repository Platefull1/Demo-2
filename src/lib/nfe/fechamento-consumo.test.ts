import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { aplicarRegraConsumoNaoNegativo } from './consumo-nao-negativo';

describe('aplicarRegraConsumoNaoNegativo', () => {
  it('mantém consumo positivo', () => {
    assert.deepEqual(aplicarRegraConsumoNaoNegativo(1.5, 42.3), {
      consumoQtd: 1.5,
      consumoValor: 42.3,
    });
  });

  it('zera qtd e valor quando negativos (ex.: contagem sem entradas)', () => {
    assert.deepEqual(aplicarRegraConsumoNaoNegativo(-0.832, -33.11), {
      consumoQtd: 0,
      consumoValor: 0,
    });
  });

  it('zera só o lado negativo', () => {
    assert.deepEqual(aplicarRegraConsumoNaoNegativo(-1, 10), {
      consumoQtd: 0,
      consumoValor: 10,
    });
    assert.deepEqual(aplicarRegraConsumoNaoNegativo(2, -5), {
      consumoQtd: 2,
      consumoValor: 0,
    });
  });

  it('mantém zero', () => {
    assert.deepEqual(aplicarRegraConsumoNaoNegativo(0, 0), {
      consumoQtd: 0,
      consumoValor: 0,
    });
  });
});
