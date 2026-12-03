import crypto from 'crypto';
import logger from '../utils/logger.js';

/**
 * Autenticação servidor→servidor (Vercel → VPS).
 * Header: x-api-key
 * Env na VPS: WHATSAPP_API_KEY
 *
 * Fail-closed: sem chave (exceto NODE_ENV=development) → 503.
 * Não usa BOT_API_KEY (essa é VPS → Plateful).
 * Health (/health) não passa por este middleware.
 */
function keysEqual(provided, expected) {
  const a = Buffer.from(String(provided), 'utf8');
  const b = Buffer.from(String(expected), 'utf8');
  if (a.length !== b.length) {
    // Evita throw do timingSafeEqual; compara com buffer dummy do mesmo tamanho
    // só para manter trabalho constante aproximado quando os tamanhos diferem.
    crypto.timingSafeEqual(a, Buffer.alloc(a.length));
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

export function requireVpsApiKey(req, res, next) {
  const expected = (process.env.WHATSAPP_API_KEY || '').trim();
  const isDev = process.env.NODE_ENV === 'development';

  if (!expected) {
    if (isDev) {
      logger.warn(
        '[auth] WHATSAPP_API_KEY ausente — bypass permitido somente em NODE_ENV=development.',
      );
      return next();
    }
    logger.error(
      '[auth] WHATSAPP_API_KEY ausente ou vazia — /api negado. Defina a key na VPS e o mesmo valor em WHATSAPP_VPS_API_KEY no Vercel.',
    );
    return res.status(503).json({
      success: false,
      message: 'Serviço temporariamente indisponível.',
    });
  }

  const provided = (req.headers['x-api-key'] || '').toString().trim();
  if (!provided || !keysEqual(provided, expected)) {
    return res.status(401).json({
      success: false,
      message: 'Não autorizado. Envie o header x-api-key.',
    });
  }

  return next();
}
