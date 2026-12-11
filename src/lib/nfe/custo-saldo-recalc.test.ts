import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  compararUltimaCompra,
  custoSaldoEntraNoRecalculo,
  mediaPonderadaCompras,
  resolverUmCusto,
  variacaoCustoBloqueada,
} from './importar-saldo-custo-resolve';

describe('custo do saldo final', () => {
  it('fechamento recalculado refaz custo positivo que não é manual', () => {
    assert.equal(
      custoSaldoEntraNoRecalculo({
        fechamentoFechado: false,
        qtd: 124.55,
        custoOrigem: 'CMV_TEORICO',
        custoMedio: 9.8,
        recalcularExistentes: true,
      }),
      true,
    );
  });

  it('nota aprovada ou fator alterado usa o mesmo recálculo', () => {
    assert.equal(
      custoSaldoEntraNoRecalculo({
        fechamentoFechado: false,
        qtd: 10.1,
        custoOrigem: 'ULTIMA_COMPRA_LOJA',
        custoMedio: 23.87,
        recalcularExistentes: true,
      }),
      true,
    );
  });

  it('contagem aplicada recálcula o custo, inclusive o que estava pendente', () => {
    assert.equal(
      custoSaldoEntraNoRecalculo({
        fechamentoFechado: false,
        qtd: 52.8,
        custoOrigem: 'PENDENTE',
        custoMedio: null,
        recalcularExistentes: true,
      }),
      true,
    );
  });

  it('MANUAL_TRAVADO com motivo não é sobrescrito', () => {
    assert.equal(
      custoSaldoEntraNoRecalculo({
        fechamentoFechado: false,
        qtd: 10,
        custoOrigem: 'MANUAL_TRAVADO',
        custoMedio: 12,
        custoOrigemDetalhe: 'Acordo fornecedor',
        recalcularExistentes: true,
      }),
      false,
    );
  });

  it('MANUAL legado é sobrescrito pela regra', () => {
    assert.equal(
      custoSaldoEntraNoRecalculo({
        fechamentoFechado: false,
        qtd: 10,
        custoOrigem: 'MANUAL',
        custoMedio: 12,
        custoOrigemDetalhe: 'Informado manualmente no fechamento',
        recalcularExistentes: true,
      }),
      true,
    );
  });

  it('custo da planilha é sobrescrito com recalcularExistentes (média do mês)', () => {
    assert.equal(
      custoSaldoEntraNoRecalculo({
        fechamentoFechado: false,
        qtd: 53.795,
        custoOrigem: 'PLANILHA',
        custoMedio: 15.2589,
        recalcularExistentes: true,
      }),
      true,
    );
  });

  it('custo da planilha permanece sem o gatilho recalcularExistentes', () => {
    assert.equal(
      custoSaldoEntraNoRecalculo({
        fechamentoFechado: false,
        qtd: 53.795,
        custoOrigem: 'PLANILHA',
        custoMedio: 15.2589,
        recalcularExistentes: false,
      }),
      false,
    );
  });

  it('PENDENTE / ULTIMA_COMPRA_GRUPO / OUTRA_LOJA ainda recalculam', () => {
    assert.equal(
      custoSaldoEntraNoRecalculo({
        fechamentoFechado: false,
        qtd: 10,
        custoOrigem: 'PENDENTE',
        custoMedio: null,
        recalcularExistentes: true,
      }),
      true,
    );
    assert.equal(
      custoSaldoEntraNoRecalculo({
        fechamentoFechado: false,
        qtd: 10,
        custoOrigem: 'ULTIMA_COMPRA_GRUPO',
        custoMedio: 12,
        recalcularExistentes: true,
      }),
      true,
    );
    assert.equal(
      custoSaldoEntraNoRecalculo({
        fechamentoFechado: false,
        qtd: 10,
        custoOrigem: 'OUTRA_LOJA',
        custoMedio: 12,
        recalcularExistentes: true,
      }),
      true,
    );
  });

  it('mês fechado não recalcula, nem o custo pendente', () => {
    assert.equal(
      custoSaldoEntraNoRecalculo({
        fechamentoFechado: true,
        qtd: 10,
        custoOrigem: 'PENDENTE',
        custoMedio: null,
        recalcularExistentes: true,
      }),
      false,
    );
  });

  it('variação acima de 50% não grava sozinha', () => {
    assert.equal(variacaoCustoBloqueada(17.9, 1.6975), true);
    assert.equal(variacaoCustoBloqueada(9.8, 13.3791), false);
    assert.equal(variacaoCustoBloqueada(6.7, 6.5), false);
    assert.equal(variacaoCustoBloqueada(null, 13), false);
  });

  it('desempate: criação mais recente e, depois, o maior número da nota', () => {
    const dia = new Date('2026-10-26T03:00:00.000Z');
    const antiga = {
      dataEntrada: dia,
      createdAt: new Date('2026-10-26T12:00:00.000Z'),
      numero: '6735',
    };
    const recente = {
      dataEntrada: dia,
      createdAt: new Date('2026-10-27T12:00:00.000Z'),
      numero: '111764',
    };
    const mesmoInstante = {
      dataEntrada: dia,
      createdAt: recente.createdAt,
      numero: '6735',
    };
    const ordenadas = [antiga, recente].sort(compararUltimaCompra);
    assert.equal(ordenadas[0].numero, '111764');
    const porNumero = [mesmoInstante, recente].sort(compararUltimaCompra);
    assert.equal(porNumero[0].numero, '111764');
    const diaSeguinte = {
      dataEntrada: new Date('2026-10-27T03:00:00.000Z'),
      createdAt: new Date('2026-10-20T12:00:00.000Z'),
      numero: '1',
    };
    const porEntrada = [recente, diaSeguinte].sort(compararUltimaCompra);
    assert.equal(porEntrada[0].numero, '1');
  });

  it('sem o gatilho, custo positivo antigo permanece', () => {
    assert.equal(
      custoSaldoEntraNoRecalculo({
        fechamentoFechado: false,
        qtd: 10,
        custoOrigem: 'ULTIMA_COMPRA_LOJA',
        custoMedio: 1.32,
        recalcularExistentes: false,
      }),
      false,
    );
  });

  it('média ponderada das compras do mês (abacaxi)', () => {
    const m = mediaPonderadaCompras([
      { quantidade: 4.8, valor: 174.04 },
      { quantidade: 4.8, valor: 165.91 },
      { quantidade: 4.8, valor: 149.39 },
      { quantidade: 2.4, valor: 78.01 },
    ]);
    assert.ok(m);
    assert.equal(m!.nCompras, 4);
    assert.ok(Math.abs(m!.custo - 33.7708333333) < 0.0001);

    const r = resolverUmCusto({
      nomeProduto: 'ABACAXI',
      estoqueInsumoId: 'aba',
      competencia: '2026-11',
      mediaLoja: new Map([
        [
          'aba',
          {
            custo: m!.custo,
            storeSlug: 'uberaba',
            competencia: '2026-11',
            nCompras: m!.nCompras,
            qtdTotal: m!.qtdTotal,
            valorTotal: m!.valorTotal,
          },
        ],
      ]),
    });
    assert.equal(r.custoOrigem, 'MEDIA_MES_LOJA');
    assert.ok(Math.abs((r.custoMedio ?? 0) - 33.7708) < 0.001);
    assert.match(r.custoOrigemDetalhe || '', /Média 4 compra/i);
  });
});
