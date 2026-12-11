import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  calcularConsumoDaLinha,
  calcularValorMedio,
} from './calcular-linha-cmv';
import { quantidadeEValorDeCompra } from './bonificacao';

describe('calcularValorMedio / calcularConsumoDaLinha (planilha)', () => {
  it('(a) item com estoque inicial e custo inicial', () => {
    const r = calcularConsumoDaLinha({
      estoqueInicial: 10,
      custoMedioInicial: 5,
      comprasQtd: 10,
      comprasValor: 80,
      transfRecebidaQtd: 0,
      transfRecebidaValor: 0,
      transfEnviadaQtd: 0,
      desperdicioQtd: 0,
      estoqueFinal: 5,
    });
    // valorMedio = (10*5 + 80) / (10+10) = 130/20 = 6.5
    assert.equal(r.valorMedio, 6.5);
    // consumoQtd = 10+10-5 = 15
    assert.equal(r.consumoQtd, 15);
    assert.equal(r.consumoValor, 97.5);
  });

  it('(b) bonificação: qtd soma, valor zero (dilui média)', () => {
    const compra = quantidadeEValorDeCompra({
      quantidade: 10.2,
      valor: 131.28,
      cfop: '5910',
    });
    assert.deepEqual(compra, { quantidade: 10.2, valor: 0 });

    const r = calcularConsumoDaLinha({
      estoqueInicial: 10,
      custoMedioInicial: 20,
      comprasQtd: compra.quantidade,
      comprasValor: compra.valor,
      transfRecebidaQtd: 0,
      transfRecebidaValor: 0,
      transfEnviadaQtd: 0,
      desperdicioQtd: 0,
      estoqueFinal: 5,
    });
    // valorMedio = (10*20 + 0) / (10+10.2) = 200/20.2
    assert.ok(Math.abs(r.valorMedio - 200 / 20.2) < 1e-9);
    assert.equal(r.consumoQtd, 15.2);
    assert.equal(r.consumoValor, Math.round(15.2 * (200 / 20.2) * 100) / 100);
  });

  it('(c) consumo negativo → 0', () => {
    const r = calcularConsumoDaLinha({
      estoqueInicial: 1,
      custoMedioInicial: 10,
      comprasQtd: 0,
      comprasValor: 0,
      transfRecebidaQtd: 0,
      transfRecebidaValor: 0,
      transfEnviadaQtd: 0,
      desperdicioQtd: 0,
      estoqueFinal: 5,
    });
    assert.equal(r.consumoQtdBruto, -4);
    assert.equal(r.consumoQtd, 0);
    assert.equal(r.consumoValor, 0);
    assert.equal(r.valorMedio, 10);
  });

  it('(d) denominador zero herda custo inicial', () => {
    assert.equal(
      calcularValorMedio({
        estoqueInicial: 0,
        custoMedioInicial: 12.34,
        comprasQtd: 0,
        comprasValor: 0,
        transfRecebidaQtd: 0,
        transfRecebidaValor: 0,
      }),
      12.34,
    );
    const r = calcularConsumoDaLinha({
      estoqueInicial: 0,
      custoMedioInicial: 12.34,
      comprasQtd: 0,
      comprasValor: 0,
      transfRecebidaQtd: 0,
      transfRecebidaValor: 0,
      transfEnviadaQtd: 0,
      desperdicioQtd: 0,
      estoqueFinal: 0,
    });
    assert.equal(r.valorMedio, 12.34);
    assert.equal(r.consumoQtd, 0);
    assert.equal(r.consumoValor, 0);
  });

  it('(e) virada de mês: saldo M+1 usa valorMedio de M como custo inicial', () => {
    const nov = calcularConsumoDaLinha({
      estoqueInicial: 4,
      custoMedioInicial: 10,
      comprasQtd: 6,
      comprasValor: 90,
      transfRecebidaQtd: 0,
      transfRecebidaValor: 0,
      transfEnviadaQtd: 0,
      desperdicioQtd: 0,
      estoqueFinal: 3,
    });
    // valorMedio nov = (4*10 + 90) / 10 = 13
    assert.equal(nov.valorMedio, 13);

    const dez = calcularConsumoDaLinha({
      estoqueInicial: 3,
      custoMedioInicial: nov.valorMedio, // gravado no fechar de nov
      comprasQtd: 0,
      comprasValor: 0,
      transfRecebidaQtd: 0,
      transfRecebidaValor: 0,
      transfEnviadaQtd: 0,
      desperdicioQtd: 0,
      estoqueFinal: 1,
    });
    assert.equal(dez.valorMedio, 13);
    assert.equal(dez.consumoQtd, 2);
    assert.equal(dez.consumoValor, 26);
  });

  it('transf enviada e desperdício reduzem só a qtd (não o valor médio)', () => {
    const r = calcularConsumoDaLinha({
      estoqueInicial: 10,
      custoMedioInicial: 5,
      comprasQtd: 0,
      comprasValor: 0,
      transfRecebidaQtd: 0,
      transfRecebidaValor: 0,
      transfEnviadaQtd: 2,
      desperdicioQtd: 1,
      estoqueFinal: 3,
    });
    assert.equal(r.valorMedio, 5);
    // consumo = 10 - 2 - 1 - 3 = 4; valor = 4*5 = 20
    assert.equal(r.consumoQtd, 4);
    assert.equal(r.consumoValor, 20);
  });
});
