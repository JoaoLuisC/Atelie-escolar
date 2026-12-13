const crypto = require('node:crypto');
const { ERROR_CODES, fail, guardMethod, ok } = require('../lib/http');
const { createLogger } = require('../lib/logger');
const { enforceRateLimit, RATE_LIMITS } = require('../lib/rate-limit');
const { liftSuppression } = require('../lib/email-suppression');

const log = createLogger('confirm-subscription');
const {
  getSupabaseConfig,
  serviceRoleHelpers: { getTableRow, updateTable },
} = require('../lib/supabase');

// Expiração real do token de confirmação (double opt-in exige posse recente).
const CONFIRMATION_TTL_MS = 72 * 60 * 60 * 1000; // 72h
// Folga para relógios levemente fora de sincronia entre servidor e banco.
const CLOCK_SKEW_MS = 5 * 60 * 1000;

/**
 * GET /api/confirm-subscription?token=...
 *
 * Conclui o double opt-in. Token de uso único: a confirmação troca o token
 * por outro que ninguém recebe, então clicar de novo no mesmo link responde
 * 404 — o registro segue `confirmed=true`.
 *
 * Responde sempre 200 com `{ confirmed, alreadyConfirmed?, error? }`
 * — o frontend (página `/confirmar-inscricao`) decide a UI. Mantém o
 * fluxo simples: nada de redirect 302 que confunde tracking.
 */
module.exports = async function confirmSubscriptionHandler(req, res) {
  if (guardMethod(req, res, ['GET'])) return;

  // Rate limit DEPOIS do 405 (requisição rejeitada por método não faz trabalho
  // nenhum, então cobrá-la custaria uma escrita no Postgres sem proteger nada)
  // e ANTES de qualquer trabalho caro — a ordem que a regra A3 fixa.
  const gate = await enforceRateLimit(req, res, RATE_LIMITS.confirmSubscription);
  if (gate.blocked) return;

  try {
    if (!getSupabaseConfig()) {
      return fail(res, {
        status: 500,
        code: ERROR_CODES.SERVICE_UNAVAILABLE,
        message: 'Supabase não configurado.',
      });
    }

    const token = String(req.query?.token || '').trim();
    if (!token) {
      return fail(res, {
        status: 400,
        code: ERROR_CODES.VALIDATION_FAILED,
        message: 'Token ausente.',
      });
    }

    const subscriber = await getTableRow('email_subscribers', {
      select: 'id,email,confirmed,confirmed_at,unsubscribed_at,confirmation_sent_at',
      filters: [{ column: 'confirmation_token', value: token }],
    });

    // ── POR QUE ESTES CASOS DEIXARAM DE SER 200 ───────────────────────
    // Este handler devolvia 200 com `{ confirmed: false, error: 'texto' }` para
    // token inválido, inscrição cancelada e link expirado. Três problemas:
    // o corpo era um QUARTO formato de resposta no projeto (nem `success`, nem
    // `error` objeto); um 200 dizendo "não deu certo" mente para qualquer
    // monitoramento que olhe status; e sem `code` a página só podia ramificar
    // pelo texto em português.
    //
    // O motivo escrito no topo do arquivo para não usar redirect continua
    // valendo e não é afetado: seguimos devolvendo JSON, sem 302. O que muda é
    // o status refletir o resultado.
    if (!subscriber) {
      return fail(res, {
        status: 404,
        code: ERROR_CODES.NOT_FOUND,
        message: 'Token inválido ou expirado.',
      });
    }

    // Já confirmado e ativo → idempotente.
    if (subscriber.confirmed && !subscriber.unsubscribed_at) {
      return ok(res, {
        confirmed: true,
        alreadyConfirmed: true,
        email: subscriber.email,
      });
    }

    const sentAt = new Date(subscriber.confirmation_sent_at || 0).getTime();

    // Registro descadastrado NÃO é reativado por um link de confirmação antigo:
    // só por um link emitido DEPOIS da saída (achado G6). /api/subscribe gera
    // esse link sem limpar `unsubscribed_at` — quem limpa é este clique, que é
    // a prova de posse do endereço e de vontade de voltar.
    if (subscriber.unsubscribed_at) {
      const unsubscribedAt = new Date(subscriber.unsubscribed_at).getTime();
      if (!sentAt || !(sentAt > unsubscribedAt)) {
        return fail(res, {
          status: 409,
          code: ERROR_CODES.CONFLICT,
          message: 'Inscrição cancelada. Inscreva-se novamente para reativar.',
        });
      }
    }

    // `confirmation_sent_at` no futuro é a sentinela das linhas de contato
    // criadas pelo cron (handlers/cron-email-jobs.js): o token delas nunca foi
    // enviado a ninguém, então não confirma nada.
    if (
      !sentAt ||
      Date.now() - sentAt > CONFIRMATION_TTL_MS ||
      sentAt > Date.now() + CLOCK_SKEW_MS
    ) {
      // 410 Gone: o recurso existiu e não existe mais. Distingue "esse token
      // nunca valeu" (404) de "valeu e passou do prazo" (410), que é a
      // diferença entre "confira o link" e "peça um novo".
      return fail(res, {
        status: 410,
        code: ERROR_CODES.CONFIRMATION_EXPIRED,
        message: 'Link de confirmação expirado. Solicite um novo.',
      });
    }

    // Tira o endereço da lista de supressão (achado G5) ANTES de confirmar: se
    // falhar, nada muda e a pessoa pode clicar de novo. Na ordem inversa ela
    // veria "inscrição confirmada" e continuaria sem receber nada.
    await liftSuppression(subscriber.email);

    // Confirma e invalida o token (uso único real).
    await updateTable(
      'email_subscribers',
      { id: `eq.${subscriber.id}` },
      {
        confirmed: true,
        confirmed_at: new Date().toISOString(),
        unsubscribed_at: null,
        // Achado M16: `confirmation_token` é NOT NULL (migration phase3), e
        // gravar `null` fazia este UPDATE falhar — ninguém conseguia
        // confirmar. Um token aleatório novo, que ninguém recebe, invalida o
        // link do e-mail do mesmo jeito.
        confirmation_token: crypto.randomBytes(32).toString('base64url'),
      },
    );

    return ok(res, {
      confirmed: true,
      email: subscriber.email,
    });
  } catch (error) {
    log.error('handler_failed', { reason: error.message });
    return fail(res, {
      status: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      message: 'Erro ao confirmar inscrição.',
    });
  }
};
