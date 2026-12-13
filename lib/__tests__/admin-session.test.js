import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SESSION_COOKIE_NAME,
  setSessionCookie,
  clearSessionCookie,
  ensureAdminSession,
  hasValidAdminSession,
  getAdminIdentity,
  parseCookies,
  safeCompare,
  ensureStaffSession,
  getStaffSession,
  loadStaffSessionState,
  readStaffSessionVersion,
  resetStaffSessionCache,
  revokeStaffSessions,
} from '../admin-session.js';
import { mountHandler } from '../route-mount.js';

// createSessionToken/verifySessionToken não são exportados: o round-trip é
// exercido através de setSessionCookie -> (cookie) -> hasValidAdminSession /
// getAdminIdentity, que é exatamente o caminho usado em produção.

function createMockRes() {
  const res = {
    headers: {},
    setHeader: vi.fn((k, v) => {
      res.headers[k] = v;
    }),
  };
  return res;
}

function parseSetCookie(header) {
  const first = String(header).split(';')[0];
  const eq = first.indexOf('=');
  return { name: first.slice(0, eq), value: first.slice(eq + 1) };
}

function reqWithCookie(name, value) {
  return { headers: { cookie: `${name}=${value}` } };
}

// `res` completo: `ensureAdminSession` RESPONDE, não devolve descrição de
// resposta. É o corpo emitido que interessa ao item P0.1.
function createRespondingRes() {
  const res = {
    statusCode: 0,
    body: undefined,
    headers: {},
    setHeader: vi.fn((k, v) => {
      res.headers[k] = v;
    }),
    status: vi.fn((code) => {
      res.statusCode = code;
      return res;
    }),
    json: vi.fn((payload) => {
      res.body = payload;
      return res;
    }),
  };
  return res;
}

// Emite um cookie de sessão e devolve tanto o header cru quanto uma req já
// montada com o token, pronta para verificação.
function issueSession(identity) {
  const res = createMockRes();
  setSessionCookie(res, identity);
  const header = res.headers['Set-Cookie'];
  const { name, value } = parseSetCookie(header);
  return { header, name, value, req: reqWithCookie(name, value) };
}

describe('admin-session', () => {
  let original;

  beforeEach(() => {
    original = {
      APP_ENV: process.env.APP_ENV,
      NODE_ENV: process.env.NODE_ENV,
      ADMIN_SESSION_SECRET: process.env.ADMIN_SESSION_SECRET,
    };
    // Segredo fixo -> assinatura determinística, independente do fallback.
    process.env.ADMIN_SESSION_SECRET = 'fixed-admin-secret-for-tests';
    process.env.APP_ENV = 'test';
    process.env.NODE_ENV = 'test';
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('round-trip de token', () => {
    it('assina e verifica uma sessão válida, expondo a identidade (lowercased)', () => {
      const { req } = issueSession({ email: 'Admin@Shop.com', role: 'Owner' });
      expect(hasValidAdminSession(req)).toBe(true);
      expect(getAdminIdentity(req)).toBe('admin@shop.com');
    });

    it('retrocompatível: token sem e-mail cai na identidade genérica "admin"', () => {
      const { req } = issueSession({});
      expect(hasValidAdminSession(req)).toBe(true);
      expect(getAdminIdentity(req)).toBe('admin');
    });

    it('usa o nome de cookie canônico admin_session', () => {
      const { name } = issueSession({ email: 'a@b.com' });
      expect(name).toBe(SESSION_COOKIE_NAME);
      expect(SESSION_COOKIE_NAME).toBe('admin_session');
    });
  });

  describe('rejeição de tokens inválidos', () => {
    it('rejeita assinatura adulterada', () => {
      const { name, value } = issueSession({ email: 'a@b.com' });
      const flipped = value.slice(0, -1) + (value.endsWith('A') ? 'B' : 'A');
      const req = reqWithCookie(name, flipped);
      expect(hasValidAdminSession(req)).toBe(false);
      expect(getAdminIdentity(req)).toBeNull();
    });

    it('rejeita payload adulterado (assinatura não confere mais)', () => {
      const { name, value } = issueSession({ email: 'a@b.com' });
      const [payload, sig] = value.split('.');
      const tamperedPayload = 'X' + payload.slice(1);
      const req = reqWithCookie(name, `${tamperedPayload}.${sig}`);
      expect(hasValidAdminSession(req)).toBe(false);
    });

    it('rejeita token sem separador de assinatura', () => {
      const req = reqWithCookie(SESSION_COOKIE_NAME, 'naoehumtoken');
      expect(hasValidAdminSession(req)).toBe(false);
    });

    it('rejeita quando não há cookie de sessão', () => {
      expect(hasValidAdminSession({ headers: {} })).toBe(false);
      expect(getAdminIdentity({ headers: {} })).toBeNull();
    });

    it('rejeita token assinado com outro segredo (binding do segredo)', () => {
      const { name, value } = issueSession({ email: 'a@b.com' });
      process.env.ADMIN_SESSION_SECRET = 'um-segredo-completamente-diferente';
      const req = reqWithCookie(name, value);
      expect(hasValidAdminSession(req)).toBe(false);
    });

    it('rejeita token expirado (exp no passado)', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2020-01-01T00:00:00Z'));
      const { name, value } = issueSession({ email: 'a@b.com' });

      // TTL da sessão admin é 8h; avança 24h para garantir expiração.
      vi.setSystemTime(new Date('2020-01-02T00:00:00Z'));
      const req = reqWithCookie(name, value);
      expect(hasValidAdminSession(req)).toBe(false);
      expect(getAdminIdentity(req)).toBeNull();
    });
  });

  describe('flags do cookie (Set-Cookie)', () => {
    it('em produção inclui HttpOnly, SameSite=Strict, Path=/, Secure e Max-Age', () => {
      process.env.APP_ENV = 'production';
      process.env.NODE_ENV = 'production';
      const res = createMockRes();
      setSessionCookie(res, { email: 'a@b.com' });
      const header = res.headers['Set-Cookie'];

      expect(header).toContain(`${SESSION_COOKIE_NAME}=`);
      expect(header).toContain('Path=/');
      expect(header).toContain('HttpOnly');
      expect(header).toContain('SameSite=Strict');
      expect(header).toContain('Secure');
      expect(header).toMatch(/Max-Age=\d+/);
    });

    it('em desenvolvimento omite Secure mas mantém as demais flags', () => {
      process.env.APP_ENV = 'development';
      process.env.NODE_ENV = 'development';
      const res = createMockRes();
      setSessionCookie(res, { email: 'a@b.com' });
      const header = res.headers['Set-Cookie'];

      expect(header).toContain('HttpOnly');
      expect(header).toContain('SameSite=Strict');
      expect(header).toContain('Path=/');
      expect(header).not.toContain('Secure');
    });

    it('clearSessionCookie zera o valor e o Max-Age', () => {
      const res = createMockRes();
      clearSessionCookie(res);
      const header = res.headers['Set-Cookie'];
      const { value } = parseSetCookie(header);
      expect(value).toBe('');
      expect(header).toContain('Max-Age=0');
      expect(header).toContain('HttpOnly');
    });
  });

  describe('safeCompare (timing-safe)', () => {
    it('retorna true para strings idênticas', () => {
      expect(safeCompare('segredo-igual', 'segredo-igual')).toBe(true);
    });

    it('retorna false para conteúdo diferente de mesmo tamanho', () => {
      expect(safeCompare('abcdef', 'abcdeg')).toBe(false);
    });

    it('é sensível a maiúsculas/minúsculas', () => {
      expect(safeCompare('Token', 'token')).toBe(false);
    });

    it('retorna false para tamanhos diferentes (sem lançar)', () => {
      expect(safeCompare('curto', 'bem-mais-longo')).toBe(false);
    });

    it('trata nullish como string vazia sem lançar', () => {
      expect(safeCompare(null, undefined)).toBe(true);
      expect(safeCompare('x', null)).toBe(false);
    });
  });

  // ── P0.1: o re-login do admin ────────────────────────────────────
  // Estas duas respostas eram o único lugar do repositório que nunca migrou
  // para `fail()`. Sem `code`, o cliente comparava TEXTO em português e o
  // `includes('sessao admin')` (sem acento) nunca casava com
  // 'Sessão admin inválida ou expirada.' (com acento) — `onAuthExpired()`
  // não disparava e a dona da loja via um erro genérico.
  describe('ensureAdminSession (envelope da regra A1/A2)', () => {
    it('sem cookie: 401 com code ADMIN_SESSION_INVALID', () => {
      const res = createRespondingRes();
      const allowed = ensureAdminSession({ method: 'GET', headers: {} }, res);

      expect(allowed).toBe(false);
      expect(res.statusCode).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('ADMIN_SESSION_INVALID');
      expect(res.body.error.message).toBe('Sessão admin inválida ou expirada.');
    });

    it('nunca devolve `error` como string (formato extinto)', () => {
      const res = createRespondingRes();
      ensureAdminSession({ method: 'GET', headers: {} }, res);
      expect(typeof res.body.error).toBe('object');
    });

    it('sessão válida em método de escrita sem Origin: 403 com code FORBIDDEN', () => {
      const { req } = issueSession('dona@loja.com');
      const res = createRespondingRes();
      const allowed = ensureAdminSession({ ...req, method: 'POST' }, res);

      expect(allowed).toBe(false);
      expect(res.statusCode).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('sessão válida em leitura: deixa passar sem responder', () => {
      const { req } = issueSession('dona@loja.com');
      const res = createRespondingRes();

      expect(ensureAdminSession({ ...req, method: 'GET' }, res)).toBe(true);
      expect(res.status).not.toHaveBeenCalled();
      expect(res.json).not.toHaveBeenCalled();
    });
  });

  describe('parseCookies', () => {
    it('decompõe múltiplos cookies e decodifica os valores', () => {
      const req = { headers: { cookie: 'a=1; b=two%20words; admin_session=tok.sig' } };
      const cookies = parseCookies(req);
      expect(cookies.a).toBe('1');
      expect(cookies.b).toBe('two words');
      expect(cookies.admin_session).toBe('tok.sig');
    });

    it('retorna objeto vazio sem header de cookie', () => {
      expect(parseCookies({ headers: {} })).toEqual({});
      expect(parseCookies({})).toEqual({});
    });

    // M10: `promo=50%` gravado por outro app do domínio fazia
    // decodeURIComponent lançar URIError e TODA rota autenticada virava 500.
    it('cookie alheio com % malformado não lança e não esconde a sessão', () => {
      const { name, value } = issueSession({ email: 'a@b.com' });
      const req = { headers: { cookie: `promo=50%; ${name}=${value}; x=%E0%A4%A` } };
      expect(() => parseCookies(req)).not.toThrow();
      expect(parseCookies(req).promo).toBe('50%');
      expect(hasValidAdminSession(req)).toBe(true);
    });
  });

  // ── M11: revogação da sessão da equipe ───────────────────────────
  // Antes, papel e "dona da loja" só eram lidos no login: uma professora
  // revogada seguia criando produtos por até 8h e o logout não invalidava um
  // token copiado. Agora o cookie é conferido com profiles (papel +
  // session_version) antes do handler.
  describe('revogação (loadStaffSessionState)', () => {
    let fetchMock;
    let originalFetch;
    let profileRow;
    let envOriginal;

    function jsonResponse(body, status = 200) {
      return {
        ok: status >= 200 && status < 300,
        status,
        headers: { get: () => 'application/json' },
        json: async () => body,
        text: async () => JSON.stringify(body),
      };
    }

    beforeEach(() => {
      envOriginal = {
        SUPABASE_URL: process.env.SUPABASE_URL,
        SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
        SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
      };
      process.env.SUPABASE_URL = 'https://stub.supabase.test';
      process.env.SUPABASE_ANON_KEY = 'anon';
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'service';
      resetStaffSessionCache();
      profileRow = { role: 'seller', session_version: 2 };
      fetchMock = vi.fn(async (url) => {
        if (String(url).includes('/rest/v1/rpc/bump_profile_session_version')) {
          return jsonResponse(3);
        }
        if (String(url).includes('/rest/v1/profiles')) {
          return jsonResponse(profileRow ? [profileRow] : []);
        }
        return jsonResponse({ message: 'inesperado' }, 500);
      });
      originalFetch = globalThis.fetch;
      globalThis.fetch = fetchMock;
    });

    afterEach(() => {
      // Volta ao fetch bloqueado do setup (src/test/setupNodeTests.js).
      globalThis.fetch = originalFetch;
      for (const [key, value] of Object.entries(envOriginal)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      resetStaffSessionCache();
    });

    function sellerSession(overrides = {}) {
      return issueSession({
        email: 'prof@escola.com',
        role: 'seller',
        userId: 'AAAA-1111',
        sessionVersion: 2,
        ...overrides,
      }).req;
    }

    it('mesma versão e mesmo papel: a sessão continua, com cache de 30 s', async () => {
      const req = sellerSession();
      await loadStaffSessionState(req);
      expect(getStaffSession(req)).toMatchObject({ role: 'seller', userId: 'aaaa-1111' });
      expect(getStaffSession(req)).not.toHaveProperty('sessionVersion');

      const outra = sellerSession();
      await loadStaffSessionState(outra);
      expect(getStaffSession(outra)).not.toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0][0])).toContain('id=eq.aaaa-1111');
    });

    it('versão subiu (logout ou troca da dona): a sessão antiga cai com 401', async () => {
      profileRow = { role: 'seller', session_version: 3 };
      const req = { ...sellerSession(), method: 'GET' };
      await loadStaffSessionState(req);
      expect(getStaffSession(req)).toBeNull();

      const res = createRespondingRes();
      expect(ensureStaffSession(req, res)).toBe(false);
      expect(res.statusCode).toBe(401);
      expect(res.body.error.code).toBe('ADMIN_SESSION_INVALID');
    });

    it('papel mudou no banco (professora rebaixada): a sessão cai', async () => {
      profileRow = { role: 'customer', session_version: 2 };
      const req = sellerSession();
      await loadStaffSessionState(req);
      expect(getStaffSession(req)).toBeNull();
    });

    it('perfil apagado (professora revogada): a sessão cai', async () => {
      profileRow = null;
      const req = sellerSession();
      await loadStaffSessionState(req);
      expect(getStaffSession(req)).toBeNull();
    });

    it('token sem userId (formato antigo) não vale mais', async () => {
      const req = issueSession({ email: 'a@b.com', role: 'admin' }).req;
      await loadStaffSessionState(req);
      expect(getStaffSession(req)).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('banco fora do ar: segue com o cookie (falha aberta) e não lança', async () => {
      fetchMock.mockRejectedValue(new Error('rede caiu'));
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const req = sellerSession();
      await expect(loadStaffSessionState(req)).resolves.toBeUndefined();
      expect(getStaffSession(req)).not.toBeNull();
    });

    it('sem cookie de equipe não consulta o banco', async () => {
      const req = { headers: {} };
      await loadStaffSessionState(req);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('revokeStaffSessions sobe a versão no banco e limpa o cache', async () => {
      const req = sellerSession();
      await loadStaffSessionState(req);
      expect(getStaffSession(req)).not.toBeNull();

      await expect(revokeStaffSessions('AAAA-1111')).resolves.toBe(true);
      const bump = fetchMock.mock.calls.find(([url]) =>
        String(url).includes('rpc/bump_profile_session_version'),
      );
      expect(JSON.parse(bump[1].body)).toEqual({ p_user_id: 'aaaa-1111' });

      // Depois da revogação o banco está na versão 3: o mesmo cookie cai já na
      // próxima requisição desta instância (o cache foi limpo).
      profileRow = { role: 'seller', session_version: 3 };
      const depois = sellerSession();
      await loadStaffSessionState(depois);
      expect(getStaffSession(depois)).toBeNull();
    });

    it('readStaffSessionVersion lê a versão atual; falha vira 0', async () => {
      profileRow = { role: 'seller', session_version: 7 };
      await expect(readStaffSessionVersion('AAAA-1111')).resolves.toBe(7);
      fetchMock.mockRejectedValue(new Error('rede caiu'));
      await expect(readStaffSessionVersion('AAAA-1111')).resolves.toBe(0);
    });

    it('mountHandler confere a sessão antes de chamar o handler', async () => {
      profileRow = { role: 'seller', session_version: 9 };
      const handler = vi.fn((req, res) => {
        if (!ensureStaffSession(req, res)) return;
        res.status(200).json({ success: true });
      });
      const mounted = mountHandler(handler);
      const req = { ...sellerSession(), method: 'GET' };
      const res = createRespondingRes();
      await mounted(req, res, vi.fn());
      expect(handler).toHaveBeenCalledTimes(1);
      expect(res.statusCode).toBe(401);
    });
  });
});
