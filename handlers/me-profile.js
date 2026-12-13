const {
  getCustomerSessionFromRequest,
  renewCustomerSessionCookie,
} = require('../lib/customer-session');
const {
  getSupabaseConfig,
  serviceRoleHelpers: { getTableRow, updateTable },
} = require('../lib/supabase');
const { enforceRateLimit } = require('../lib/rate-limit');
const { ERROR_CODES, fail, guardMethod, ok, setCachePolicy } = require('../lib/http');
const { createLogger } = require('../lib/logger');
const { parse } = require('../validation');
const { profileUpdateSchema } = require('../validation/customer.schemas');

// /api/me-profile — o nome do cliente logado (GET lê, PUT grava em profiles).

const log = createLogger('me-profile');
const PROFILE_LIMIT = Object.freeze({
  bucket: 'me-profile',
  limit: 20,
  windowSeconds: 10 * 60,
  message: 'Muitas alterações de perfil. Aguarde alguns minutos.',
});

module.exports = async function meProfileHandler(req, res) {
  // Ordem da regra A3: método → rate limit → autenticação → schema → try.
  if (guardMethod(req, res, ['GET', 'PUT'])) return;
  // Dados pessoais: nada de cache de disco no navegador compartilhado (B3).
  setCachePolicy(res, 'sensitive');
  const gate = await enforceRateLimit(req, res, PROFILE_LIMIT);
  if (gate.blocked) return;
  const session = getCustomerSessionFromRequest(req);
  if (!session?.uid) {
    return fail(res, {
      status: 401,
      code: ERROR_CODES.CUSTOMER_SESSION_INVALID,
      message: 'Entre na sua conta.',
    });
  }
  if (!getSupabaseConfig()) {
    return fail(res, {
      status: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      message: 'Serviço indisponível.',
    });
  }

  // Sessão provisória do checkout (e-mail ainda não confirmado): serve para
  // pagar e baixar, não para ler ou mexer no perfil. Ninguém provou ainda que
  // é dono do e-mail (G4 da revisão de 12/12).
  if (session.pending) {
    if (req.method === 'GET') return ok(res, { user: session });
    return fail(res, {
      status: 403,
      code: ERROR_CODES.FORBIDDEN,
      message: 'Confirme seu e-mail pelo link que enviamos para alterar seu perfil.',
    });
  }

  try {
    if (req.method === 'GET') {
      const profile = await getTableRow('profiles', {
        select: 'display_name,email',
        filters: [{ column: 'id', value: session.uid }],
      });
      return ok(res, { user: { ...session, name: profile?.display_name || session.name } });
    }

    const parsed = parse(profileUpdateSchema, req.body || {});
    if (!parsed.ok) {
      return fail(res, {
        status: 400,
        code: ERROR_CODES.VALIDATION_FAILED,
        message: parsed.message || 'Informe um nome entre 2 e 120 caracteres.',
      });
    }
    const { name } = parsed.data;
    const updated = await updateTable(
      'profiles',
      { id: `eq.${session.uid}` },
      { display_name: name, updated_at: new Date().toISOString() },
    );
    // Sem linha atualizada, o nome iria só para o cookie e sumiria no próximo
    // login: melhor dizer que não salvou.
    if (Array.isArray(updated) && updated.length === 0) {
      return fail(res, {
        status: 404,
        code: ERROR_CODES.NOT_FOUND,
        message: 'Não encontramos seu perfil. Saia e entre de novo na sua conta.',
      });
    }
    const user = { ...session, name };
    // Só troca o nome no cookie: validade e início da sessão ficam os do
    // login (M8 — antes cada PUT dava mais um TTL inteiro à sessão).
    renewCustomerSessionCookie(req, res, { name });
    return ok(res, { user });
  } catch (error) {
    log.error('handler_failed', { reason: error?.message || String(error) });
    return fail(res, {
      status: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      message: 'Não foi possível salvar seu perfil.',
    });
  }
};
