import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  compraTemFatorUnidadePendente,
  extrairPackDaDescricao,
  resolveCustoMedio,
} from './resolve-custo-medio';
import { MARCA_BONIFICACAO } from './bonificacao';

describe('resolveCustoMedio', () => {
  it('média ponderada só das compras da loja', () => {
    const r = resolveCustoMedio({
      storeSlug: 'uberaba',
      competencia: '2026-11',
      comprasLoja: [
        { quantidade: 1, valor: 40, tipo: 'COMPRA_MANUAL' },
        { quantidade: 1, valor: 38, tipo: 'COMPRA_MANUAL' },
      ],
    });
    assert.equal(r.custoOrigem, 'COMPRA_LOJA');
    assert.equal(r.custoMedio, 39);
    assert.equal(r.nComprasUsadas, 2);
  });

  it('loja sem compra → null + PENDENTE', () => {
    const r = resolveCustoMedio({
      storeSlug: 'uberaba',
      competencia: '2026-11',
      comprasLoja: [],
    });
    assert.equal(r.custoMedio, null);
    assert.equal(r.custoOrigem, 'PENDENTE');
    assert.equal(r.motivoPendente, 'SEM_COMPRA_LOJA');
  });

  it('compra de outra loja não entra (só recebe comprasLoja)', () => {
    // Caller filtra por loja; aqui garantimos que só o array passado conta.
    const r = resolveCustoMedio({
      storeSlug: 'uberaba',
      competencia: '2026-11',
      comprasLoja: [{ quantidade: 0.5, valor: 19.5, tipo: 'COMPRA_NFE', nfe: { fatorConversao: 1, quantidadeConvertida: 0.5, descricao: 'CEBOLA' } }],
    });
    assert.equal(r.custoMedio, 39);
    assert.equal(r.custoOrigem, 'COMPRA_LOJA');
  });

  it('bonificação excluída da média', () => {
    const r = resolveCustoMedio({
      storeSlug: 'ahu',
      competencia: '2026-11',
      comprasLoja: [
        {
          quantidade: 10,
          valor: 1,
          tipo: 'COMPRA_NFE',
          cfop: '5910',
          alertas: [MARCA_BONIFICACAO],
          nfe: { fatorConversao: 1, quantidadeConvertida: 10, descricao: 'BONIF' },
        },
        {
          quantidade: 2,
          valor: 80,
          tipo: 'COMPRA_NFE',
          nfe: { fatorConversao: 1, quantidadeConvertida: 2, descricao: 'NORMAL' },
        },
      ],
    });
    assert.equal(r.custoMedio, 40);
    assert.equal(r.nComprasIgnoradasNatureza, 1);
    assert.equal(r.custoOrigem, 'COMPRA_LOJA');
  });

  it('só bonificação → PENDENTE', () => {
    const r = resolveCustoMedio({
      storeSlug: 'ahu',
      competencia: '2026-11',
      comprasLoja: [
        {
          quantidade: 10,
          valor: 1,
          tipo: 'COMPRA_NFE',
          cfop: '5910',
          nfe: { fatorConversao: 1, quantidadeConvertida: 10 },
        },
      ],
    });
    assert.equal(r.custoMedio, null);
    assert.equal(r.motivoPendente, 'BONIFICACAO_OU_TROCA_SOMENTE');
  });

  it('fator de unidade ausente/suspeito → PENDENTE', () => {
    const r = resolveCustoMedio({
      storeSlug: 'uberaba',
      competencia: '2026-11',
      comprasLoja: [
        {
          quantidade: 4,
          valor: 151.32,
          tipo: 'COMPRA_NFE',
          nfe: {
            descricao: 'STELLA ARTOIS LT SLEEK 350ML C 8 CX CARTAO',
            fatorConversao: 1,
            quantidadeConvertida: 4,
            unidadeComercial: 'UN',
            unidadeConvertida: 'UN',
            secao: 'BEBIDA',
          },
        },
      ],
    });
    assert.equal(r.custoMedio, null);
    assert.equal(r.custoOrigem, 'PENDENTE');
    assert.equal(r.motivoPendente, 'FATOR_UNIDADE');
  });

  it('KG com sufixo CX COM N e fator 1 NÃO é pendente (qtd já em kg)', () => {
    const r = resolveCustoMedio({
      storeSlug: 'uberaba',
      competencia: '2026-11',
      comprasLoja: [
        {
          quantidade: 8,
          valor: 176.8,
          tipo: 'COMPRA_NFE',
          nfe: {
            descricao: 'LOMBO CANADENSE FATIADO SIGMA PCT 25X1KG - 1 CX COM 8',
            fatorConversao: 1,
            quantidadeConvertida: 8,
            unidadeComercial: 'KG',
            unidadeConvertida: 'KG',
          },
        },
      ],
    });
    assert.equal(r.custoOrigem, 'COMPRA_LOJA');
    assert.equal(r.custoMedio, 22.1);
  });

  it('compra boa + compra com fator suspeito → PENDENTE (não mistura)', () => {
    const r = resolveCustoMedio({
      storeSlug: 'uberaba',
      competencia: '2026-11',
      comprasLoja: [
        {
          quantidade: 12,
          valor: 44.22,
          tipo: 'COMPRA_NFE',
          nfe: {
            descricao: 'STELLA LATA UNITARIA',
            fatorConversao: 1,
            quantidadeConvertida: 12,
            unidadeComercial: 'UN',
            unidadeConvertida: 'UN',
          },
        },
        {
          quantidade: 2,
          valor: 78.73,
          tipo: 'COMPRA_NFE',
          nfe: {
            descricao: 'STELLA ARTOIS LT SLEEK 350ML C 8 CX CARTAO',
            fatorConversao: 1,
            quantidadeConvertida: 2,
            unidadeComercial: 'UN',
            unidadeConvertida: 'UN',
          },
        },
      ],
    });
    assert.equal(r.motivoPendente, 'FATOR_UNIDADE');
    assert.equal(r.custoMedio, null);
  });

  it('MANUAL_TRAVADO com motivo prevalece', () => {
    const r = resolveCustoMedio({
      storeSlug: 'uberaba',
      competencia: '2026-11',
      manualTravado: true,
      motivoManual: 'Acordo fornecedor nov/26',
      custoManual: 12.5,
      comprasLoja: [{ quantidade: 1, valor: 99, tipo: 'COMPRA_MANUAL' }],
    });
    assert.equal(r.custoOrigem, 'MANUAL_TRAVADO');
    assert.equal(r.custoMedio, 12.5);
    assert.match(r.custoOrigemDetalhe || '', /Acordo/);
  });

  it('manual sem motivo NÃO trava — usa compras', () => {
    const r = resolveCustoMedio({
      storeSlug: 'uberaba',
      competencia: '2026-11',
      manualTravado: true,
      motivoManual: '   ',
      custoManual: 12.5,
      comprasLoja: [{ quantidade: 1, valor: 39, tipo: 'COMPRA_MANUAL' }],
    });
    assert.equal(r.custoOrigem, 'COMPRA_LOJA');
    assert.equal(r.custoMedio, 39);
  });
});

describe('compraTemFatorUnidadePendente / pack', () => {
  it('detecta C 8 CX na Stella', () => {
    assert.equal(extrairPackDaDescricao('STELLA ARTOIS LT SLEEK 350ML C 8 CX CARTAO'), 8);
    assert.equal(
      compraTemFatorUnidadePendente({
        quantidade: 4,
        valor: 100,
        tipo: 'COMPRA_NFE',
        nfe: {
          descricao: 'STELLA ARTOIS LT SLEEK 350ML C 8 CX CARTAO',
          fatorConversao: 1,
          quantidadeConvertida: 4,
          unidadeComercial: 'UN',
          unidadeConvertida: 'UN',
          secao: 'BEBIDA',
        },
      }),
      true,
    );
  });

  it('fator 8 OK para pack 8', () => {
    assert.equal(
      compraTemFatorUnidadePendente({
        quantidade: 32,
        valor: 100,
        tipo: 'COMPRA_NFE',
        nfe: {
          descricao: 'STELLA ARTOIS LT SLEEK 350ML C 8 CX CARTAO',
          fatorConversao: 8,
          quantidadeConvertida: 32,
        },
      }),
      false,
    );
  });

  it('COMPRA_MANUAL nunca pendente de fator', () => {
    assert.equal(
      compraTemFatorUnidadePendente({
        quantidade: 1,
        valor: 39.8,
        tipo: 'COMPRA_MANUAL',
      }),
      false,
    );
  });
});
