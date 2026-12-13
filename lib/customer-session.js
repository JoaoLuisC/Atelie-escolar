const crypto = require('node:crypto');
const { parseCookies, safeCompare } = require('./admin-session');
const { resolveSecret, shouldUseSecureCookie } = require('./env-secret');

const CUSTOMER_SESSION_COOKIE_NAME = 'customer_session';
const CUSTOMER_SESSION_TTL_SECONDS = 60 * 60 * 8;
// Sessão PROVISÓRIA: conta criada no checkout com o e-mail ainda não
// confirmado. Dura só o bastante para pagar e baixar; depois disso a pessoa
// entra pelo login normal, que exige o e-mail confirmado.
const PENDING_SESSION_TTL_SECONDS = 60 * 60;

function sessionTtlSeconds(user) {
  return user?.pending ? PENDING_SESSION_TTL_SECONDS : CUSTOMER_SESSION_TTL_SECONDS;
}

function toBase64Url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

function fromBase64Url(input) {
  const normalized = String(input || '')
    .replaceAll('-', '+')
    .replaceAll('_', '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return Buffer.from(padded, 'base64').toString('utf8');
}

function getCustomerSessionSecret() {
  return resolveSecret('CUSTOMER_SESSION_SECRET', 'dev-customer-session-secret-change-me');
}

function buildCookieHeader(value, maxAgeSeconds) {
  const parts = [
    `${CUSTOMER_SESSION_COOKIE_NAME}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAgeSeconds}`,
  ];

  if (shouldUseSecureCookie()) {
    parts.push('Secure');
  }

  return parts.join('; ');
}

function signPayload(payload) {
  const payloadEncoded = toBase64Url(JSON.stringify(payload));
  const signature = crypto
    .createHmac('sha256', getCustomerSessionSecret())
    .update(payloadEncoded)
    .digest('base64url');

  return `${payloadEncoded}.${signature}`;
}

function createCustomerSessionToken(user) {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    sub: 'customer',
    uid: String(user?.uid || '').trim(),
    email: String(user?.email || '').trim(),
    name: String(user?.name || '').trim(),
    role: String(user?.role || '')
      .trim()
      .toLowerCase(),
    iat: now,
    // Momento do login (ou do cadastro no checkout). Fica fixo para sempre
    // neste token: a verificação recusa a sessão quando passa o TTL a partir
    // dele, mesmo que alguém reemita o cookie (M8 da revisão de 12/12).
    auth_time: now,
    exp: now + sessionTtlSeconds(user),
  };
  if (user?.pending) payload.pending = true;

  return signPayload(payload);
}

/** Início absoluto da sessão: auth_time; em tokens antigos, o iat. */
function sessionAuthTime(payload) {
  const authTime = Number(payload?.auth_time);
  if (Number.isFinite(authTime) && authTime > 0) return authTime;
  return Number(payload?.iat) || 0;
}

function verifyCustomerSessionToken(token) {
  if (!token || !String(token).includes('.')) {
    return { valid: false };
  }

  const [payloadEncoded, signature] = String(token).split('.');
  const expectedSignature = crypto
    .createHmac('sha256', getCustomerSessionSecret())
    .update(payloadEncoded)
    .digest('base64url');

  if (!safeCompare(signature, expectedSignature)) {
    return { valid: false };
  }

  try {
    const payload = JSON.parse(fromBase64Url(payloadEncoded));
    const now = Math.floor(Date.now() / 1000);
    if (payload?.sub !== 'customer' || Number(payload?.exp) <= now) {
      return { valid: false };
    }

    // Teto absoluto contado do login: nenhuma reemissão estende a sessão
    // além do TTL original (1h para a provisória, 8h para a normal).
    const authTime = sessionAuthTime(payload);
    if (now - authTime >= sessionTtlSeconds(payload)) {
      return { valid: false };
    }

    return {
      valid: true,
      payload,
      user: {
        uid: String(payload.uid || '').trim(),
        email: String(payload.email || '').trim(),
        name: String(payload.name || '').trim(),
        role: String(payload.role || '')
          .trim()
          .toLowerCase(),
        // pendingSince: quando a sessão provisória nasceu. As rotas da conta
        // usam para mostrar só o que foi comprado DEPOIS disso (G4).
        ...(payload.pending
          ? { pending: true, pendingSince: new Date(authTime * 1000).toISOString() }
          : {}),
      },
    };
  } catch {
    return { valid: false };
  }
}

function setCustomerSessionCookie(res, user) {
  const token = createCustomerSessionToken(user);
  res.setHeader('Set-Cookie', buildCookieHeader(token, sessionTtlSeconds(user)));
}

/**
 * Reemite o cookie da sessão ATUAL com dados novos (ex.: nome trocado no
 * perfil) SEM estender a validade: mantém `exp` e `auth_time` do token
 * original e o Max-Age é só o tempo que ainda falta. Antes o me-profile
 * chamava `setCustomerSessionCookie`, que gerava `exp` novo a cada chamada — a
 * sessão provisória de 1h virava eterna (M8).
 *
 * Devolve false (sem gravar nada) se a requisição não tem sessão válida.
 */
function renewCustomerSessionCookie(req, res, changes = {}) {
  const cookies = parseCookies(req);
  const parsed = verifyCustomerSessionToken(cookies[CUSTOMER_SESSION_COOKIE_NAME] || '');
  if (!parsed.valid) return false;

  const now = Math.floor(Date.now() / 1000);
  const payload = {
    ...parsed.payload,
    auth_time: sessionAuthTime(parsed.payload),
    iat: now,
  };
  if (changes.name !== undefined) payload.name = String(changes.name || '').trim();

  const remaining = Math.max(0, Number(payload.exp) - now);
  res.setHeader('Set-Cookie', buildCookieHeader(signPayload(payload), remaining));
  return true;
}

function clearCustomerSessionCookie(res) {
  res.setHeader('Set-Cookie', buildCookieHeader('', 0));
}

function getCustomerSessionFromRequest(req) {
  const cookies = parseCookies(req);
  const token = cookies[CUSTOMER_SESSION_COOKIE_NAME] || '';
  const parsed = verifyCustomerSessionToken(token);
  if (!parsed.valid) {
    return null;
  }

  return parsed.user;
}

module.exports = {
  clearCustomerSessionCookie,
  getCustomerSessionFromRequest,
  renewCustomerSessionCookie,
  setCustomerSessionCookie,
};
