const { customerGoogleCallback } = require('../../../../lib/customer-auth-handlers');
const { isSameOriginRequest } = require('../../../../lib/admin-session');
const { ERROR_CODES, fail, guardMethod } = require('../../../../lib/http');
const { enforceRateLimit, RATE_LIMITS } = require('../../../../lib/rate-limit');

module.exports = async function callbackHandler(req, res) {
  if (guardMethod(req, res, ['POST'])) return;
  // Login CSRF (M9): quem troca o token do Google pela sessão é a página
  // /auth/callback da própria loja; um <form> de outro site com o token do
  // atacante logaria a vítima na conta dele.
  if (!isSameOriginRequest(req)) {
    return fail(res, {
      status: 403,
      code: ERROR_CODES.FORBIDDEN,
      message: 'Origem não permitida (possível CSRF).',
    });
  }

  // Rate limit DEPOIS do 405 (requisição rejeitada por método não faz trabalho
  // nenhum, então cobrá-la custaria uma escrita no Postgres sem proteger nada)
  // e ANTES de qualquer trabalho caro — a ordem que a regra A3 fixa.
  const gate = await enforceRateLimit(req, res, RATE_LIMITS.customerGoogleCallback);
  if (gate.blocked) return;

  return customerGoogleCallback(req, res);
};
