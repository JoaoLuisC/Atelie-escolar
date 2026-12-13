const crypto = require('node:crypto');
const { resolveSecret, shouldUseSecureCookie } = require('./env-secret');
const { ERROR_CODES, fail, getAllowedOrigins } = require('./http');

const SESSION_COOKIE_NAME = 'admin_session';
const SESSION_TTL_SECONDS = 60 * 60 * 8;
const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const ADMIN_ROLES = new Set(['admin', 'master']);
const STAFF_ROLES = new Set(['admin', 'master', 'seller']);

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

function getSessionSecret() {
  return resolveSecret('ADMIN_SESSION_SECRET', 'dev-admin-session-secret-change-me');
}

/** Versão de sessão como inteiro não negativo; qualquer coisa estranha vira 0. */
function toSessionVersion(value) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
}

/**
 * Decodifica o valor de um cookie sem confiar que ele venha bem formado.
 *
 * O cabeçalho traz TODOS os cookies do domínio, não só os nossos. Um cookie
 * alheio com `%` solto (`promo=50%`, gravado por extensão, outro app em
 * `.ateliedaescola.com.br` ou script antigo) fazia `decodeURIComponent` lançar
 * URIError, que subia até o errorHandler: painel, checkout, download e conta
 * respondiam 500 naquele navegador, sem recuperação (M10 da revisão de
 * 12/12). Valor que não decodifica fica como veio — mesma tolerância de
 * lib/storage-signed-url.js.
 */
function safeDecodeCookieValue(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseCookies(req) {
  const raw = req?.headers?.cookie || '';
  const cookies = {};

  for (const part of raw.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (!name) continue;
    cookies[name] = safeDecodeCookieValue(rest.join('='));
  }

  return cookies;
}

function safeCompare(left, right) {
  const a = Buffer.from(String(left || ''));
  const b = Buffer.from(String(right || ''));

  if (a.length !== b.length) {
    return false;
  }

  return crypto.timingSafeEqual(a, b);
}

function createSessionToken(identity = {}) {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    sub: 'admin',
    // Identidade individual do admin autenticado (login por e-mail/senha
    // via Supabase). Sem isso o audit log atribuía tudo a um 'admin'
    // genérico, quebrando o não-repúdio.
    email:
      String(identity?.email || '')
        .trim()
        .toLowerCase() || null,
    role:
      String(identity?.role || '')
        .trim()
        .toLowerCase() || null,
    userId:
      String(identity?.userId || '')
        .trim()
        .toLowerCase() || null,
    // Professor(a) dona da loja (white label): abre o painel da loja. Decidido
    // no login (lib/store-owner.js) e assinado junto. Trocar a dona incrementa
    // a versão de sessão das duas contas (`sv` abaixo), o que força as duas a
    // entrar de novo.
    storeOwner: identity?.storeOwner === true,
    // Versão de sessão da conta (profiles.session_version) no momento do
    // login. loadStaffSessionState compara com o banco: logout e troca da
    // dona incrementam a versão e derrubam os cookies antigos (M11).
    sv: toSessionVersion(identity?.sessionVersion),
    iat: now,
    exp: now + SESSION_TTL_SECONDS,
  };

  const payloadEncoded = toBase64Url(JSON.stringify(payload));
  const signature = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payloadEncoded)
    .digest('base64url');

  return `${payloadEncoded}.${signature}`;
}

function verifySessionToken(token) {
  if (!token || !String(token).includes('.')) {
    return { valid: false };
  }

  const [payloadEncoded, signature] = String(token).split('.');
  const expectedSignature = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payloadEncoded)
    .digest('base64url');

  if (!safeCompare(signature, expectedSignature)) {
    return { valid: false };
  }

  try {
    const payload = JSON.parse(fromBase64Url(payloadEncoded));
    const now = Math.floor(Date.now() / 1000);

    if (payload?.sub !== 'admin' || Number(payload?.exp) <= now) {
      return { valid: false };
    }

    return { valid: true, payload };
  } catch {
    return { valid: false };
  }
}

function buildCookieHeader(value, maxAgeSeconds) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    // Strict (antes Lax): o painel admin é same-site (SPA no mesmo origin),
    // então Strict não atrapalha e barra o envio do cookie em requisições
    // cross-site — defesa primária de CSRF.
    'SameSite=Strict',
    `Max-Age=${maxAgeSeconds}`,
  ];

  if (shouldUseSecureCookie()) {
    parts.push('Secure');
  }

  return parts.join('; ');
}

function setSessionCookie(res, identity = {}) {
  const token = createSessionToken(identity);
  res.setHeader('Set-Cookie', buildCookieHeader(token, SESSION_TTL_SECONDS));
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', buildCookieHeader('', 0));
}

function hasValidAdminSession(req) {
  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE_NAME] || '';
  return verifySessionToken(token).valid;
}

function readSessionFromCookie(req) {
  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE_NAME] || '';
  const parsed = verifySessionToken(token);
  if (!parsed.valid) return null;

  const role =
    String(parsed.payload?.role || '')
      .trim()
      .toLowerCase() || 'admin';
  return {
    email:
      String(parsed.payload?.email || '')
        .trim()
        .toLowerCase() || 'admin',
    role,
    userId: String(parsed.payload?.userId || '').trim() || null,
    storeOwner: parsed.payload?.storeOwner === true,
    sessionVersion: toSessionVersion(parsed.payload?.sv),
  };
}

// ════════════════════════════════════════════════════════════════════
// REVOGAÇÃO DA SESSÃO DA EQUIPE (M11 da revisão de 12/12)
//
// O cookie é assinado e vale 8h. Antes, papel e "dona da loja" só eram lidos
// do banco no login: uma professora revogada ou rebaixada continuava criando
// produtos até o cookie vencer, a dona trocada mantinha o painel e o logout não
// invalidava um token copiado.
//
// Escolha: conferir o cookie com `profiles` (papel + `session_version`) UMA
// vez por requisição, ANTES do handler, com cache curto por instância. Por que
// não reler o papel só nas escritas sensíveis: são ~20 handlers e cada um
// precisaria lembrar de chamar a checagem (o esquecimento seria silencioso), e
// a leitura também importa (pedidos e dados pessoais). Por que não tornar
// `ensure*Session` assíncrono: os handlers chamam `if (!ensureX(req, res))`
// sem await, e uma Promise é sempre "verdadeira" — trocar a assinatura deixaria
// qualquer chamada esquecida liberada sem aviso.
//
// Então: `mountHandler` (lib/route-mount.js) chama `loadStaffSessionState`
// antes de todo handler; quando há cookie de equipe válido, ele lê o perfil
// (cache de 30 s) e marca a requisição como revogada se o perfil sumiu, se o
// papel mudou ou se a versão de sessão subiu. `getStaffSession` — usado por
// todos os `ensure*` — passa a devolver null nesse caso, e o painel volta para
// o login (401 ADMIN_SESSION_INVALID).
//
// Quem sobe a versão (`revokeStaffSessions`): o logout (derruba cópias do
// token) e a troca da dona (as duas contas). Rebaixar ou revogar não precisa:
// o papel diferente ou o perfil apagado já derrubam o cookie.
//
// Custo: 1 leitura por conta a cada 30 s por instância. Com várias instâncias,
// a revogação leva no máximo esse tempo para valer em todas. Se o banco falhar,
// a requisição segue com o cookie (falha aberta, com log): o banco fora do ar já
// impede o painel de funcionar, e transformar falha transitória em logout
// geral seria pior.
// ════════════════════════════════════════════════════════════════════
// Symbol.for: a marca precisa ser a mesma mesmo se o módulo for carregado duas
// vezes (o vitest carrega ESM e CJS em registros separados).
const STAFF_SESSION_STATE = Symbol.for('atelie.staffSessionState');
const STAFF_STATE_CACHE_TTL_MS = 30_000;
const STAFF_STATE_FAILURE_TTL_MS = 5_000;
const staffStateCache = new Map();

function getSupabaseModule() {
  // require tardio: lib/supabase não é necessário para validar o cookie, e os
  // testes que trocam o módulo por mock continuam valendo.
  return require('./supabase');
}

async function fetchStaffProfileState(userId) {
  const { serviceRoleHelpers } = getSupabaseModule();
  const filters = [{ column: 'id', operator: 'eq', value: userId }];
  try {
    const row = await serviceRoleHelpers.getTableRow('profiles', {
      select: 'role,session_version',
      filters,
    });
    if (!row) return { exists: false, role: null, version: null };
    return {
      exists: true,
      role: String(row.role || '')
        .trim()
        .toLowerCase(),
      version: toSessionVersion(row.session_version),
    };
  } catch (error) {
    // 42703 = coluna inexistente: a migration de session_version ainda não
    // rodou. Confere só o papel, sem quebrar o painel.
    if (String(error?.details?.code || '') !== '42703') throw error;
    const row = await serviceRoleHelpers.getTableRow('profiles', { select: 'role', filters });
    if (!row) return { exists: false, role: null, version: null };
    return {
      exists: true,
      role: String(row.role || '')
        .trim()
        .toLowerCase(),
      version: null,
    };
  }
}

async function getCachedStaffProfileState(userId) {
  const key = String(userId).toLowerCase();
  const cached = staffStateCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.state;

  let state;
  let ttl = STAFF_STATE_CACHE_TTL_MS;
  try {
    state = await fetchStaffProfileState(key);
  } catch (error) {
    console.warn('[admin-session] não foi possível conferir a sessão da equipe:', error?.message);
    state = { unavailable: true };
    ttl = STAFF_STATE_FAILURE_TTL_MS;
  }
  staffStateCache.set(key, { state, expiresAt: Date.now() + ttl });
  return state;
}

function isRevokedBy(session, state) {
  if (!state || state.unavailable) return false;
  if (!state.exists) return true;
  if (state.role !== session.role) return true;
  return state.version !== null && state.version !== session.sessionVersion;
}

/**
 * Confere o cookie de equipe da requisição com o banco e guarda o resultado
 * na própria requisição. Nunca lança. Sem cookie válido, não consulta nada.
 */
async function loadStaffSessionState(req) {
  if (!req || typeof req !== 'object') return;
  const session = readSessionFromCookie(req);
  if (!session) return;

  // Token sem userId é de antes da identidade individual (e não sai mais de
  // nenhum login): não há perfil para conferir, então não vale.
  if (!session.userId) {
    req[STAFF_SESSION_STATE] = { revoked: true };
    return;
  }

  try {
    const state = await getCachedStaffProfileState(session.userId);
    req[STAFF_SESSION_STATE] = { revoked: isRevokedBy(session, state) };
  } catch (error) {
    console.warn('[admin-session] conferência da sessão falhou:', error?.message);
  }
}

/**
 * Versão de sessão atual da conta, lida na hora (sem cache), para gravar no
 * cookie do login. Falha → 0: no pior caso a sessão nova cai e a pessoa entra
 * de novo, nunca o contrário.
 */
async function readStaffSessionVersion(userId) {
  if (!userId) return 0;
  try {
    const state = await fetchStaffProfileState(String(userId).toLowerCase());
    return toSessionVersion(state?.version);
  } catch {
    return 0;
  }
}

/**
 * Derruba todas as sessões de equipe da conta (cookies emitidos antes desta
 * chamada). Best-effort: devolve false se não conseguiu, sem lançar.
 */
async function revokeStaffSessions(userId) {
  if (!userId) return false;
  const key = String(userId).toLowerCase();
  staffStateCache.delete(key);
  try {
    const { supabaseRequest } = getSupabaseModule();
    await supabaseRequest('rpc/bump_profile_session_version', {
      method: 'POST',
      useServiceRole: true,
      body: JSON.stringify({ p_user_id: key }),
    });
    return true;
  } catch (error) {
    console.warn('[admin-session] não foi possível revogar as sessões:', error?.message);
    return false;
  } finally {
    staffStateCache.delete(key);
  }
}

/** Só para testes: esvazia o cache de conferência. */
function resetStaffSessionCache() {
  staffStateCache.clear();
}

function getStaffSession(req) {
  if (req?.[STAFF_SESSION_STATE]?.revoked === true) return null;
  const session = readSessionFromCookie(req);
  if (!session) return null;
  const { sessionVersion: _sv, ...publicSession } = session;
  return publicSession;
}

/**
 * Quem pode usar o painel da LOJA (produtos, pedidos, cupons, vendas, página):
 * admin/master e a professora dona da loja. Usuários, Segurança e a gestão de
 * professores continuam só de admin (`ensureAdminSession`).
 */
function canManageStore(session) {
  if (!session) return false;
  return ADMIN_ROLES.has(session.role) || (session.role === 'seller' && session.storeOwner);
}

/**
 * Identidade do admin da sessão atual (e-mail individual, quando presente
 * no token). Usado pelo audit log para não-repúdio. Volta 'admin' se o
 * token for antigo (sem identidade) — retrocompatível.
 */
function getAdminIdentity(req) {
  return getStaffSession(req)?.email || null;
}

/**
 * Verifica se a requisição vem de uma origem confiável (mesma origem do
 * app). Defesa anti-CSRF em profundidade: mesmo com SameSite=Strict,
 * exigimos que Origin (ou Referer) bata com a allowlist em métodos de
 * escrita. Browsers sempre enviam Origin ou Referer em POST/PUT/DELETE.
 */
function isSameOriginRequest(req) {
  const allowed = getAllowedOrigins();

  const origin = String(req?.headers?.origin || '').trim();
  if (origin) {
    return allowed.includes(origin.replace(/\/+$/, ''));
  }

  const referer = String(req?.headers?.referer || req?.headers?.referrer || '').trim();
  if (referer) {
    try {
      return allowed.includes(new URL(referer).origin);
    } catch {
      return false;
    }
  }

  // Sem Origin nem Referer: bloqueia mutação (fail-closed).
  return false;
}

/**
 * Portão dos 18 endpoints administrativos.
 *
 * ── POR QUE ESTAS DUAS RESPOSTAS PASSAM POR `fail()` (regra A2) ──────
 * Elas eram o único lugar do repositório que nunca migrou, e a consequência
 * era um bug em produção, não uma inconsistência de estilo: sem `code`, o
 * cliente caía no fallback por TEXTO de `isSessionError`, que procurava
 * `'sessao admin'` SEM ACENTO dentro de `'Sessão admin inválida ou expirada.'`
 *
 *     'Sessão admin inválida ou expirada.'.toLowerCase().includes('sessao admin')
 *     // → false
 *
 * `onAuthExpired()` nunca disparava e a dona da loja via um erro genérico em
 * vez de voltar para o login. `ADMIN_SESSION_INVALID` já existia no catálogo
 * de `lib/http.js` E no espelho de `src/constants/error-codes.js` desde
 * 13/08/2026 — o `if` que a regra A2 foi escrita para criar estava morto desde
 * que foi escrito.
 */
function ensureRoleSession(req, res, allowedRoles = ADMIN_ROLES) {
  const allowed = allowedRoles instanceof Set ? allowedRoles : new Set(allowedRoles);
  return ensureSession(req, res, (session) => allowed.has(session.role));
}

function ensureSession(req, res, isAllowed) {
  const session = getStaffSession(req);
  if (!session) {
    fail(res, {
      status: 401,
      code: ERROR_CODES.ADMIN_SESSION_INVALID,
      message: 'Sessão admin inválida ou expirada.',
    });
    return false;
  }

  if (!isAllowed(session)) {
    fail(res, {
      status: 403,
      code: ERROR_CODES.FORBIDDEN,
      message: 'Seu perfil não tem permissão para acessar este recurso.',
    });
    return false;
  }

  if (
    STATE_CHANGING_METHODS.has(String(req?.method || '').toUpperCase()) &&
    !isSameOriginRequest(req)
  ) {
    fail(res, {
      status: 403,
      code: ERROR_CODES.FORBIDDEN,
      message: 'Origem não permitida (possível CSRF).',
    });
    return false;
  }

  return true;
}

function ensureAdminSession(req, res) {
  return ensureRoleSession(req, res, ADMIN_ROLES);
}

function ensureStaffSession(req, res) {
  return ensureRoleSession(req, res, STAFF_ROLES);
}

function ensureStoreSession(req, res) {
  return ensureSession(req, res, canManageStore);
}

module.exports = {
  SESSION_COOKIE_NAME,
  ADMIN_ROLES,
  STAFF_ROLES,
  canManageStore,
  clearSessionCookie,
  ensureAdminSession,
  ensureRoleSession,
  ensureStaffSession,
  ensureStoreSession,
  getAdminIdentity,
  getStaffSession,
  hasValidAdminSession,
  isSameOriginRequest,
  loadStaffSessionState,
  parseCookies,
  readStaffSessionVersion,
  resetStaffSessionCache,
  revokeStaffSessions,
  safeCompare,
  setSessionCookie,
};
