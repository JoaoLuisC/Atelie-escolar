const crypto = require('node:crypto');
const {
  getSupabaseConfig,
  serviceRoleHelpers: { getTableRow, insertIntoTable, updateTable },
} = require('../lib/supabase');
const { sendEmail } = require('../lib/email-sender');
const { optInConfirmation } = require('../lib/email-templates');
const { sanitizeAttribution } = require('../lib/attribution-sanitize');
const { enforceRateLimit, RATE_LIMITS } = require('../lib/rate-limit');
const { ERROR_CODES, fail, guardMethod, ok } = require('../lib/http');
const { createLogger } = require('../lib/logger');

const log = createLogger('subscribe');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Achado M14: a regex acima é quadrática em entrada sem ponto depois do `@`
// (10 mil caracteres = 98 ms; ~250 KB = ~66 s, acima do maxDuration). 254 é o
// teto prático de um endereço (RFC 5321), e a checagem vem ANTES da regex.
const MAX_EMAIL_LENGTH = 254;

// Achado M17: dentro desta janela o MESMO token é reaproveitado (o link
// anterior continua valendo e o dedup do envio é por token). O link vence em
// 72h (handlers/confirm-subscription.js); reaproveitar só nas primeiras 24h
// garante pelo menos 48h de validade para quem clicar no e-mail.
const TOKEN_REUSE_WINDOW_MS = 24 * 60 * 60 * 1000;

function newToken() {
  return crypto.randomBytes(32).toString('base64url');
}

/**
 * Chave de idempotência do e-mail de confirmação: uma por TOKEN.
 *
 * Achado M17: a chave era só o id do inscrito. Pedir um link novo depois que
 * o primeiro venceu trocava o token (matando o link antigo), mas o envio
 * caía em `already_sent` e nenhum e-mail saía — e a tela dizia
 * "Confirmação enviada".
 */
function confirmationEntityId(subscriberId, token) {
  const tokenHash = crypto.createHash('sha256').update(String(token)).digest('hex').slice(0, 16);
  return `${subscriberId}:${tokenHash}`;
}

function sendFailed(res) {
  return fail(res, {
    status: 503,
    code: ERROR_CODES.SERVICE_UNAVAILABLE,
    message:
      'Não conseguimos enviar o e-mail de confirmação agora. Tente de novo em alguns minutos.',
  });
}

const SENT_MESSAGE = 'Confirmação enviada para seu email. Verifique a caixa de entrada.';
const ALREADY_SENT_MESSAGE =
  'Já enviamos o link de confirmação há pouco. Confira a caixa de entrada e o spam.';

/**
 * POST /api/subscribe
 * Body: { email, source?, attribution? }
 *
 * Double opt-in (regra D1): cria registro com confirmed=false e
 * envia email de confirmação. Confirmação real acontece em
 * /api/confirm-subscription.
 *
 * Idempotente:
 * - Email já confirmado e ativo → 200 com `alreadyConfirmed=true` (sem reenvio)
 * - Email não confirmado, link enviado há menos de 24h → reenvia o MESMO link
 *   (o dedup por token faz o reenvio virar "já enviamos", sem e-mail repetido)
 * - Link mais antigo, ou descadastrado sem link emitido depois da saída →
 *   token novo, e só grava o token depois que o e-mail de fato saiu
 * - Descadastrado NÃO é reativado aqui (achado G6): `unsubscribed_at` fica, e
 *   só o clique no link novo (confirm-subscription) o limpa.
 *
 * "Confirmação enviada" só é dito quando o e-mail saiu. Falha no envio vira
 * 503 e nada muda no registro: o link anterior, se houver, segue válido.
 *
 * Rate limit: 5/min por IP. Este endpoint dispara um e-mail para um endereço
 * escolhido pelo cliente — sem contador ele é um relay de spam de graça (e a
 * reputação queimada é a NOSSA, no domínio de envio). O limite de dev
 * (routes/api-compat.routes.js: subscribeLimiter, 5/min) só existe no Express;
 * em produção quem conta é lib/rate-limit.js.
 */
module.exports = async function subscribeHandler(req, res) {
  // Ordem da regra A3: método ANTES do rate limit. O contador ficava antes,
  // com a justificativa de "contar mesmo a requisição malformada, pelo mesmo
  // alcance do router.all do Express" — mas aquele router não existe mais
  // (ADR 0007), e uma requisição que leva 405 não faz trabalho nenhum: contá-la
  // custa uma escrita no Postgres sem proteger nada.
  if (guardMethod(req, res, ['POST'])) return;

  const gate = await enforceRateLimit(req, res, RATE_LIMITS.subscribe);
  if (gate.blocked) return;

  try {
    if (!getSupabaseConfig()) {
      return fail(res, {
        status: 500,
        code: ERROR_CODES.INTERNAL_ERROR,
        message: 'Supabase não configurado.',
      });
    }

    const body = req.body || {};
    const email = String(body.email || '')
      .trim()
      .toLowerCase();

    if (!email || email.length > MAX_EMAIL_LENGTH || !EMAIL_REGEX.test(email)) {
      return fail(res, {
        status: 400,
        code: ERROR_CODES.VALIDATION_FAILED,
        message: 'Informe um e-mail válido.',
      });
    }

    const source = String(body.source || 'unknown').slice(0, 32);
    const attribution = sanitizeAttribution(body.attribution);

    const existing = await getTableRow('email_subscribers', {
      select: 'id,confirmed,confirmation_token,unsubscribed_at,confirmation_sent_at',
      filters: [{ column: 'email', value: email }],
    });

    if (existing?.confirmed && !existing.unsubscribed_at) {
      return ok(res, {
        success: true,
        alreadyConfirmed: true,
        message: 'Você já está inscrito.',
      });
    }

    const sendConfirmation = (subscriberId, token) => {
      const { subject, html } = optInConfirmation({ confirmationToken: token });
      return sendEmail({
        to: email,
        subject,
        html,
        kind: 'opt_in_confirmation',
        entityId: confirmationEntityId(subscriberId, token),
      });
    };

    if (!existing) {
      const confirmationToken = newToken();
      const [created] = await insertIntoTable('email_subscribers', {
        email,
        confirmed: false,
        confirmation_token: confirmationToken,
        // Explícito (o default do banco é o mesmo): é a base da janela de
        // reaproveitamento do link.
        confirmation_sent_at: new Date().toISOString(),
        unsubscribe_token: newToken(),
        source,
        attribution_data: attribution,
      });
      const result = await sendConfirmation(created.id, confirmationToken);
      // Sem envio, a linha fica (não confirmada, purgada em 30 dias) e a
      // próxima tentativa reaproveita o token dentro da janela.
      if (!result.sent) return sendFailed(res);
      return ok(res, { success: true, message: SENT_MESSAGE });
    }

    // Linha existente: não confirmada, ou confirmada e descadastrada.
    const sentAtMs = Date.parse(String(existing.confirmation_sent_at || ''));
    const sentAgoMs = Date.now() - sentAtMs;
    // Para quem está descadastrado, só vale um link emitido DEPOIS da saída
    // (G6) — o mesmo critério de confirm-subscription. Reaproveitá-lo nas 24h
    // seguintes é o que impede um terceiro de disparar um e-mail novo a cada
    // POST para o endereço de quem saiu. A linha de contato do cron tem
    // `confirmation_sent_at` numa sentinela no futuro e um token que ninguém
    // recebeu: nunca é reaproveitada.
    const unsubscribedAtMs = Date.parse(String(existing.unsubscribed_at || ''));
    const issuedAfterUnsubscribe =
      !existing.unsubscribed_at ||
      (Number.isFinite(unsubscribedAtMs) && sentAtMs > unsubscribedAtMs);
    const canReuse =
      issuedAfterUnsubscribe &&
      !existing.confirmed &&
      Boolean(existing.confirmation_token) &&
      Number.isFinite(sentAgoMs) &&
      sentAgoMs >= 0 &&
      sentAgoMs < TOKEN_REUSE_WINDOW_MS;

    if (canReuse) {
      const result = await sendConfirmation(existing.id, existing.confirmation_token);
      if (result.sent) return ok(res, { success: true, message: SENT_MESSAGE });
      if (result.reason === 'already_sent' || result.reason === 'in_progress') {
        return ok(res, { success: true, alreadySent: true, message: ALREADY_SENT_MESSAGE });
      }
      return sendFailed(res);
    }

    // Token novo. O e-mail sai ANTES de o token ser gravado: se o envio
    // falhar, o registro (e o link anterior) ficam como estavam.
    const confirmationToken = newToken();
    const result = await sendConfirmation(existing.id, confirmationToken);
    if (!result.sent) return sendFailed(res);

    await updateTable(
      'email_subscribers',
      { id: `eq.${existing.id}` },
      {
        confirmation_token: confirmationToken,
        confirmation_sent_at: new Date().toISOString(),
        // Achado G6: quem confirmou e depois saiu volta a "não confirmado". O
        // `unsubscribed_at` NÃO é limpo aqui — só o clique no link novo o
        // limpa. Antes, um POST de qualquer pessoa reativava o marketing para
        // quem tinha pedido para sair, sem clique nenhum.
        confirmed: false,
        source,
        attribution_data: attribution,
      },
    );

    return ok(res, { success: true, message: SENT_MESSAGE });
  } catch (error) {
    log.error('handler_failed', { reason: error.message });
    return fail(res, {
      status: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      message: 'Erro ao processar inscrição.',
    });
  }
};
