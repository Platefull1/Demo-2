import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { requireVpsApiKey } from './vps-api-auth.js';

function mockRes() {
  return {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

describe('requireVpsApiKey', () => {
  const prevKey = process.env.WHATSAPP_API_KEY;
  const prevNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    delete process.env.WHATSAPP_API_KEY;
    delete process.env.NODE_ENV;
  });

  afterEach(() => {
    if (prevKey === undefined) delete process.env.WHATSAPP_API_KEY;
    else process.env.WHATSAPP_API_KEY = prevKey;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
  });

  it('chave vazia em produção → nega 503', () => {
    process.env.NODE_ENV = 'production';
    process.env.WHATSAPP_API_KEY = '';
    const res = mockRes();
    let nextCalled = false;
    requireVpsApiKey({ headers: {} }, res, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 503);
    assert.equal(res.body?.success, false);
  });

  it('chave ausente em production → nega 503', () => {
    process.env.NODE_ENV = 'production';
    const res = mockRes();
    let nextCalled = false;
    requireVpsApiKey({ headers: {} }, res, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 503);
  });

  it('chave vazia em development → permite', () => {
    process.env.NODE_ENV = 'development';
    process.env.WHATSAPP_API_KEY = '';
    const res = mockRes();
    let nextCalled = false;
    requireVpsApiKey({ headers: {} }, res, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, true);
    assert.equal(res.statusCode, null);
  });

  it('chave errada → nega 401', () => {
    process.env.NODE_ENV = 'production';
    process.env.WHATSAPP_API_KEY = 'chave-esperada-sintetica';
    const res = mockRes();
    let nextCalled = false;
    requireVpsApiKey({ headers: { 'x-api-key': 'chave-errada-sintetica' } }, res, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
  });

  it('chave certa → permite', () => {
    process.env.NODE_ENV = 'production';
    process.env.WHATSAPP_API_KEY = 'chave-esperada-sintetica';
    const res = mockRes();
    let nextCalled = false;
    requireVpsApiKey({ headers: { 'x-api-key': 'chave-esperada-sintetica' } }, res, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, true);
    assert.equal(res.statusCode, null);
  });

  it('tamanho diferente → nega 401 sem exceção', () => {
    process.env.NODE_ENV = 'production';
    process.env.WHATSAPP_API_KEY = 'abc';
    const res = mockRes();
    let nextCalled = false;
    assert.doesNotThrow(() => {
      requireVpsApiKey({ headers: { 'x-api-key': 'abcdef' } }, res, () => {
        nextCalled = true;
      });
    });
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
  });
});
