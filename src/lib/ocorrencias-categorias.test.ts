import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolverCategorias } from './ocorrencias-categorias';

describe('resolverCategorias', () => {
  it('vazio vira OUTROS e exige descrição', () => {
    const fail = resolverCategorias([], 'curta');
    assert.equal(fail.ok, false);
    const ok = resolverCategorias([], 'Pedido chegou frio e atrasou');
    assert.deepEqual(ok, { ok: true, categorias: ['OUTROS'] });
  });

  it('chips sem OUTROS e descrição opcional', () => {
    const ok = resolverCategorias(['PEDIDO_ERRADO', 'FALTOU_BEBIDA'], '');
    assert.deepEqual(ok, {
      ok: true,
      categorias: ['PEDIDO_ERRADO', 'FALTOU_BEBIDA'],
    });
  });

  it('aceita FALTOU_ITEM no formulário', () => {
    const ok = resolverCategorias(['FALTOU_ITEM', 'FALTOU_BEBIDA'], '');
    assert.deepEqual(ok, {
      ok: true,
      categorias: ['FALTOU_ITEM', 'FALTOU_BEBIDA'],
    });
  });

  it('aceita FALTOU_NA_LOJA no formulário', () => {
    const ok = resolverCategorias(['FALTOU_NA_LOJA'], '');
    assert.deepEqual(ok, {
      ok: true,
      categorias: ['FALTOU_NA_LOJA'],
    });
  });

  it('QUALIDADE exige descrição', () => {
    const fail = resolverCategorias(['QUALIDADE'], '');
    assert.equal(fail.ok, false);
    const ok = resolverCategorias(['QUALIDADE'], 'Massa veio crua no centro');
    assert.deepEqual(ok, { ok: true, categorias: ['QUALIDADE'] });
  });

  it('aceita PEDIDO_ATRASADO no formulário', () => {
    const ok = resolverCategorias(['PEDIDO_ATRASADO'], '');
    assert.deepEqual(ok, {
      ok: true,
      categorias: ['PEDIDO_ATRASADO'],
    });
  });

  it('rejeita OUTROS misturado com chips', () => {
    const fail = resolverCategorias(['PEDIDO_ERRADO', 'OUTROS'], 'ok');
    assert.equal(fail.ok, false);
  });

  it('rejeita categoria desconhecida', () => {
    const fail = resolverCategorias(['XYZ'], 'descrição longa suficiente');
    assert.equal(fail.ok, false);
  });

  it('remove duplicatas dos chips', () => {
    const ok = resolverCategorias(['PEDIDO_ERRADO', 'PEDIDO_ERRADO'], '');
    assert.deepEqual(ok, { ok: true, categorias: ['PEDIDO_ERRADO'] });
  });

  it('espaços na descrição não bastam para OUTROS', () => {
    const fail = resolverCategorias([], '          ');
    assert.equal(fail.ok, false);
  });
});
