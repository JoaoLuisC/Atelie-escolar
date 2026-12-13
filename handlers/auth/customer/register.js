const { customerRegister } = require('../../../lib/customer-auth-handlers');
const { isSameOriginRequest } = require('../../../lib/admin-session');
const { ERROR_CODES, fail, guardMethod } = require('../../../lib/http');
const { enforceRateLimit, RATE_LIMITS } = require('../../../lib/rate-limit');

module.exports = async function registerHandler(req, res) {
  if (guardMethod(req, res, ['POST'])) return;
  // Login CSRF (M9): o cadastro também grava sessão (a provisória do
  // checkout), então um <form> de outro site não pode chamá-lo.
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
  const gate = await enforceRateLimit(req, res, RATE_LIMITS.customerRegister);
  if (gate.blocked) return;

  return customerRegister(req, res);
};
