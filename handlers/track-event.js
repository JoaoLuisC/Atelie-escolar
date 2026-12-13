const { isClientEventAllowed, recordEvent } = require('../lib/analytics-events');
const { getSupabaseConfig } = require('../lib/supabase'); // helpers vêm de lib/analytics-events.js
const { enforceRateLimit, RATE_LIMITS } = require('../lib/rate-limit');
const { ERROR_CODES, fail, guardMethod } = require('../lib/http');
const { createLogger } = require('../lib/logger');

const log = createLogger('track-event');

// Achado G2: o parser JSON global aceita 1 MB (lib/express-app.js), e era esse
// o tamanho que chegava aqui e ia para o banco. Um evento legítimo tem poucas
// centenas de bytes; 16 KB é folga larga. O teto fica NESTE handler (e não no
// parser global) porque só este endpoint é anônimo e grava o corpo quase como
// veio. O tamanho do que é gravado tem outro teto, menor, em
// lib/analytics-events.js.
const MAX_BODY_BYTES = 16 * 1024;

/**
 * Tamanho do corpo recebido: o `content-length` declarado ou, sem ele (envio
 * em partes), o do JSON já lido.
 */
function bodySize(req) {
  const declared = Number(req.headers?.['content-length']);
  if (Number.isFinite(declared) && declared >= 0) return declared;
  try {
    return Buffer.byteLength(JSON.stringify(req.body ?? {}), 'utf8');
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

module.exports = async function trackEventHandler(req, res) {
  if (guardMethod(req, res, ['POST'])) return;

  // RATE_LIMITS.trackEvent existia desde a rodada do P1-3, mas nenhum handler o
  // chamava — o preset era configuração morta e este endpoint seguia sem teto
  // nenhum em produção (o trackEventLimiter de 120/min mora em
  // routes/api-compat.routes.js, que só roda no Express de dev).
  //
  // Importa mais aqui do que parece: a migration de hardening REVOGOU o INSERT
  // anônimo em analytics_events justamente para que esta função, com service
  // role, fosse o único caminho de escrita. Isso concentrou toda a superfície de
  // flood em um endpoint público e sem autenticação — sem contador, um laço
  // simples enche a tabela e a conta do Supabase.
  //
  // O 429 daqui não quebra o cliente: o front dispara tracking como efeito
  // colateral e ignora o resultado, exatamente como já ignora os 204.
  const gate = await enforceRateLimit(req, res, RATE_LIMITS.trackEvent);
  if (gate.blocked) return;

  // 413 em vez do 204 silencioso: o front ignora a resposta de qualquer jeito,
  // e um status de erro deixa o abuso visível nos logs da plataforma.
  if (bodySize(req) > MAX_BODY_BYTES) {
    return fail(res, {
      status: 413,
      code: ERROR_CODES.VALIDATION_FAILED,
      message: 'Evento grande demais.',
    });
  }

  try {
    if (!getSupabaseConfig()) {
      // Falha silenciosa: tracking não pode quebrar o cliente.
      return res.status(204).end();
    }

    const body = req.body || {};
    const eventName = String(body.event_name || '').slice(0, 64);

    if (!eventName || !isClientEventAllowed(eventName)) {
      return res.status(204).end();
    }

    await recordEvent({
      eventName,
      sessionId: body.session_id,
      properties: body.properties || {},
      source: 'web',
    });

    return res.status(204).end();
  } catch (error) {
    if (process.env.NODE_ENV === 'development') {
      log.warn('handler_failed', { reason: error.message });
    }
    return res.status(204).end();
  }
};
