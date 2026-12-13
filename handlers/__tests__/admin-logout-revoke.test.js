import { createRequire } from 'node:module';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// M11 da revisão de 12/12: o logout do painel só apagava o cookie DESTE
// navegador, e um token copiado seguia valendo até 8 h. Agora ele sobe a versão
// de sessão da conta (profiles.session_version), o que derruba todo cookie
// emitido antes.

const requireCjs = createRequire(import.meta.url);
const logoutHandler = requireCjs('../admin/logout.js');
const { resetStaffSessionCache, setSessionCookie } = requireCjs('../../lib/admin-session.js');

const ORIGEM_DA_LOJA = 'http://localhost:5173';
const BUMP_FRAGMENT = '/rest/v1/rpc/bump_profile_session_version';

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function createRes() {
  const res = {
    statusCode: 200,
    body: undefined,
    headers: {},
    setHeader: vi.fn((k, v) => {
      res.headers[k] = v;
    }),
    getHeader: (k) => res.headers[k],
    status: vi.fn((code) => {
      res.statusCode = code;
      return res;
    }),
    json: vi.fn((payload) => {
      res.body = payload;
      return res;
    }),
    end: vi.fn(() => res),
  };
  return res;
}

function staffCookie(identity) {
  const holder = createRes();
  setSessionCookie(holder, identity);
  return String(holder.headers['Set-Cookie']).split(';')[0];
}

describe('logout do painel derruba as sessões da conta (M11)', () => {
  let envOriginal;
  let originalFetch;
  let bumpStatus;

  beforeEach(() => {
    envOriginal = {
      APP_ENV: process.env.APP_ENV,
      NODE_ENV: process.env.NODE_ENV,
      ADMIN_SESSION_SECRET: process.env.ADMIN_SESSION_SECRET,
      SUPABASE_URL: process.env.SUPABASE_URL,
      SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
      SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    };
    process.env.APP_ENV = 'test';
    process.env.NODE_ENV = 'test';
    process.env.ADMIN_SESSION_SECRET = 'segredo-admin-fixo-para-teste';
    process.env.SUPABASE_URL = 'https://stub.supabase.test';
    process.env.SUPABASE_ANON_KEY = 'anon';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service';
    resetStaffSessionCache();
    bumpStatus = 200;
    originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url) =>
      String(url).includes(BUMP_FRAGMENT)
        ? jsonResponse(bumpStatus === 200 ? 4 : { message: 'falhou' }, bumpStatus)
        : jsonResponse({ message: 'inesperado' }, 500),
    );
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

  async function logout({ cookie, origin = ORIGEM_DA_LOJA } = {}) {
    const res = createRes();
    const headers = {};
    if (origin) headers.origin = origin;
    if (cookie) headers.cookie = cookie;
    await logoutHandler({ method: 'POST', headers }, res);
    return res;
  }

  const bumps = () =>
    globalThis.fetch.mock.calls.filter(([url]) => String(url).includes(BUMP_FRAGMENT));

  it('sobe a versão de sessão da conta e apaga o cookie', async () => {
    const cookie = staffCookie({ email: 'prof@escola.com', role: 'seller', userId: 'UID-1' });
    const res = await logout({ cookie });

    expect(res.statusCode).toBe(200);
    expect(bumps()).toHaveLength(1);
    expect(JSON.parse(bumps()[0][1].body)).toEqual({ p_user_id: 'uid-1' });
    expect(String(res.headers['Set-Cookie'])).toMatch(/Max-Age=0/);
  });

  it('sem sessão, só apaga o cookie (nada a revogar)', async () => {
    const res = await logout();
    expect(res.statusCode).toBe(200);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('falha no banco não impede o logout local', async () => {
    bumpStatus = 503;
    const cookie = staffCookie({ email: 'prof@escola.com', role: 'seller', userId: 'uid-1' });
    const res = await logout({ cookie });

    expect(res.statusCode).toBe(200);
    expect(String(res.headers['Set-Cookie'])).toMatch(/Max-Age=0/);
  });

  it('origem externa: 403, sem revogar nada', async () => {
    const cookie = staffCookie({ email: 'prof@escola.com', role: 'seller', userId: 'uid-1' });
    const res = await logout({ cookie, origin: 'https://site-malicioso.example' });

    expect(res.statusCode).toBe(403);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
