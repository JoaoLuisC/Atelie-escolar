const {
  clearSessionCookie,
  getStaffSession,
  isSameOriginRequest,
  revokeStaffSessions,
} = require('../../lib/admin-session');
const {
  ERROR_CODES,
  fail,
  guardMethod,
  ok,
  setAdminCorsHeaders,
  setCachePolicy,
} = require('../../lib/http');

module.exports = async function adminLogoutHandler(req, res) {
  setAdminCorsHeaders(req, res);
  // Nenhuma resposta admin vai para o cache do navegador (ADM-01/ADM-41).
  setCachePolicy(res, 'adminReport');

  if (guardMethod(req, res, ['POST'])) return;

  // Defesa anti-CSRF: impede logout forçado por página maliciosa cross-site.
  if (!isSameOriginRequest(req)) {
    return fail(res, {
      status: 403,
      code: ERROR_CODES.FORBIDDEN,
      message: 'Origem nao permitida (possivel CSRF).',
    });
  }

  // Apagar o cookie só limpava ESTE navegador: um token copiado seguia
  // valendo até 8h (M11 da revisão de 12/12). Subir a versão de sessão da
  // conta derruba todos os cookies emitidos antes — inclusive os de outros
  // aparelhos da mesma pessoa, que precisam entrar de novo. Best-effort: se o
  // banco falhar, o logout local acontece mesmo assim.
  const session = getStaffSession(req);
  if (session?.userId) {
    await revokeStaffSessions(session.userId);
  }

  clearSessionCookie(res);
  return ok(res, { success: true });
};
