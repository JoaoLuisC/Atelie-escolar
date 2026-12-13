import { createRequire } from 'node:module';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  installModuleMock,
  resetModuleRegistry,
} from '../../handlers/__tests__/money-path-harness.js';

// A camada Supabase (perfil/role) é mockada: estes testes não tocam a rede.
// O acesso HTTP ao /auth/v1 é interceptado via global.fetch mockado.
vi.mock('../../services/supabase-auth', () => ({
  getProfileRoleByUserId: vi.fn(async () => ''),
  getProfileRoleByEmail: vi.fn(async () => ''),
  getAnonClient: vi.fn(() => null),
  getAdminClient: vi.fn(() => null),
}));

import { customerLogin, customerRegister, customerGoogleStart } from '../customer-auth-handlers.js';
import { PASSWORD_RULE_MESSAGE } from '../password-policy.js';

const requireCjs = createRequire(import.meta.url);

function createMockRes() {
  const res = {
    statusCode: 200,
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
    end: vi.fn(() => res),
  };
  return res;
}

function makeFetchResponse({ ok = false, status = 400, json = {} }) {
  return {
    ok,
    status,
    headers: {
      get: (name) => (String(name).toLowerCase() === 'content-type' ? 'application/json' : null),
    },
    json: async () => json,
    text: async () => JSON.stringify(json),
  };
}

describe('customer-auth-handlers', () => {
  let original;
  let originalFetch;

  beforeEach(() => {
    original = {
      APP_ENV: process.env.APP_ENV,
      NODE_ENV: process.env.NODE_ENV,
      SUPABASE_URL: process.env.SUPABASE_URL,
      SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
      SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
      APP_URL: process.env.APP_URL,
      CUSTOMER_SESSION_SECRET: process.env.CUSTOMER_SESSION_SECRET,
    };
    process.env.APP_ENV = 'test';
    process.env.NODE_ENV = 'test';
    process.env.SUPABASE_URL = 'https://stub.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-stub-key';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-stub-key';
    process.env.APP_URL = 'https://loja.example.com';
    process.env.CUSTOMER_SESSION_SECRET = 'fixed-customer-secret-for-tests';

    originalFetch = global.fetch;
    global.fetch = vi.fn();
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe('customerRegister — anti-enumeração de e-mail', () => {
    const NEUTRAL = 'Não foi possível concluir o cadastro. Verifique os dados e tente novamente.';

    it('e-mail já existente (422) retorna mensagem NEUTRA que não confirma existência', async () => {
      global.fetch.mockResolvedValue(
        makeFetchResponse({
          ok: false,
          status: 422,
          json: { error_code: 'user_already_exists', msg: 'User already registered' },
        }),
      );

      const req = {
        body: { name: 'Fulano de Tal', email: 'existente@test.com', password: 'Password1!' },
      };
      const res = createMockRes();
      await customerRegister(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(res.body.error.message).toBe(NEUTRAL);
      // Não pode vazar que a conta já existe.
      expect(res.body.error.message).not.toMatch(/já cadastrad|existe|already|registrad/i);
      // Confirma que atingiu o endpoint de signup.
      expect(global.fetch).toHaveBeenCalledTimes(1);
      expect(String(global.fetch.mock.calls[0][0])).toContain('/auth/v1/signup');
    });

    it('mesma mensagem neutra quando o Supabase sinaliza "already been registered" via 400', async () => {
      global.fetch.mockResolvedValue(
        makeFetchResponse({
          ok: false,
          status: 400,
          json: { msg: 'Email address has already been registered' },
        }),
      );

      const req = { body: { name: 'Fulano', email: 'existente@test.com', password: 'Password1!' } };
      const res = createMockRes();
      await customerRegister(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.error.message).toBe(NEUTRAL);
    });

    it('falha no ENVIO do e-mail (5xx do Supabase) não culpa os dados (LOJA-37)', async () => {
      // O que a validação viu: SMTP com credencial inválida no Supabase Auth.
      global.fetch.mockResolvedValue(
        makeFetchResponse({
          ok: false,
          status: 500,
          json: { code: 'unexpected_failure', message: 'Error sending confirmation email' },
        }),
      );

      const req = { body: { name: 'Fulano', email: 'novo@test.com', password: 'Password1!' } };
      const res = createMockRes();
      await customerRegister(req, res);

      expect(res.statusCode).toBe(503);
      expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
      expect(res.body.error.message).toMatch(/e-mail de confirmação/);
      expect(res.body.error.message).not.toMatch(/Verifique os dados/);
    });

    it('limite de envio do Supabase vira 429, não 400', async () => {
      global.fetch.mockResolvedValue(
        makeFetchResponse({
          ok: false,
          status: 429,
          json: { error_code: 'over_email_send_rate_limit', msg: 'email rate limit exceeded' },
        }),
      );

      const req = { body: { name: 'Fulano', email: 'novo@test.com', password: 'Password1!' } };
      const res = createMockRes();
      await customerRegister(req, res);

      expect(res.statusCode).toBe(429);
      expect(res.body.error.code).toBe('RATE_LIMITED');
    });

    it('valida entrada antes de chamar o Supabase (senha curta)', async () => {
      const req = { body: { name: 'Fulano', email: 'a@b.com', password: 'curta' } };
      const res = createMockRes();
      await customerRegister(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.error.message).toMatch(/8 caracteres/i);
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('recusa senha sem caractere especial antes de cadastrar', async () => {
      const res = createMockRes();
      await customerRegister(
        { body: { name: 'Fulano', email: 'a@b.com', password: 'Password1' } },
        res,
      );
      expect(res.statusCode).toBe(400);
      expect(res.body.error.message).toMatch(/caractere especial/);
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('a mensagem da senha fraca é a de lib/password-policy.js — local e vinda do Supabase', async () => {
      // Uma regra, uma redação: o que o servidor recusa antes de chamar o
      // Supabase e o que traduz do "weak_password" dele dizem a mesma coisa.
      const local = createMockRes();
      await customerRegister({ body: { name: 'F', email: 'a@b.com', password: 'curta' } }, local);
      expect(local.body.error.message).toBe(PASSWORD_RULE_MESSAGE);

      global.fetch.mockResolvedValue(
        makeFetchResponse({
          ok: false,
          status: 400,
          json: { error_code: 'weak_password', msg: 'Password should contain at least one…' },
        }),
      );
      const remoto = createMockRes();
      await customerRegister(
        { body: { name: 'F', email: 'a@b.com', password: 'Password1!' } },
        remoto,
      );
      expect(remoto.statusCode).toBe(400);
      expect(remoto.body.error.message).toBe(PASSWORD_RULE_MESSAGE);
    });
  });

  describe('resolveCustomerIdentity (pelo customerLogin) — perfil e papel', () => {
    // O módulo é recarregado pelo require.cache (ver money-path-harness.js):
    // é a única camada em que o mock de services/supabase-auth vale de fato
    // para um handler CommonJS.
    let getProfileByUserId;
    let getProfileRoleByUserId;

    function loadWithProfile(profile, role = 'seller') {
      resetModuleRegistry();
      getProfileByUserId = vi.fn(async () => profile);
      getProfileRoleByUserId = vi.fn(async () => role);
      installModuleMock('../../services/supabase-auth', {
        getProfileByUserId,
        getProfileRoleByUserId,
      });
      return requireCjs('../customer-auth-handlers.js');
    }

    async function login(handlers) {
      global.fetch.mockResolvedValue(
        makeFetchResponse({
          ok: true,
          status: 200,
          json: {
            access_token: 't',
            user: { id: 'u1', email: 'a@b.com', user_metadata: { name: 'Ana do Auth' } },
          },
        }),
      );
      const res = createMockRes();
      await handlers.customerLogin({ body: { email: 'a@b.com', password: 'Password1!' } }, res);
      return res;
    }

    afterEach(() => resetModuleRegistry());

    it('perfil com role vazio é resposta completa: não reconsulta o papel', async () => {
      const res = await login(loadWithProfile({ display_name: 'Ana P.', role: '' }));
      expect(res.statusCode).toBe(200);
      expect(res.body.user).toMatchObject({ uid: 'u1', name: 'Ana P.', role: '' });
      expect(getProfileByUserId).toHaveBeenCalledTimes(1);
      expect(getProfileRoleByUserId).not.toHaveBeenCalled();
    });

    it('perfil com role preenchido sai normalizado, sem segunda consulta', async () => {
      const res = await login(loadWithProfile({ display_name: 'Ana', role: '  Seller ' }));
      expect(res.body.user.role).toBe('seller');
      expect(getProfileRoleByUserId).not.toHaveBeenCalled();
    });

    it('sem perfil, consulta o papel uma vez e usa o nome do Auth', async () => {
      const res = await login(loadWithProfile(null, 'admin'));
      expect(res.body.user).toMatchObject({ name: 'Ana do Auth', role: 'admin' });
      expect(getProfileRoleByUserId).toHaveBeenCalledTimes(1);
    });
  });

  describe('customerRegister — conta criada no checkout', () => {
    // Formato REAL do GoTrue sem sessão: o usuário no topo, sem `{ user }`.
    const novoUsuario = (extra = {}) => ({
      id: 'u1',
      email: 'a@b.com',
      identities: [{ provider: 'email' }],
      created_at: new Date().toISOString(),
      ...extra,
    });
    const SENHA = 'Senha#Forte1';
    const LOOKUP_FRAGMENT = '/rest/v1/rpc/find_profile_id_by_email';

    /**
     * Roteia o fetch por URL: a busca de conta pelo e-mail (PostgREST) e o
     * /auth/v1/signup (GoTrue). `contaExistente` é o que a RPC devolve.
     */
    function routeFetch({ signup, contaExistente = null, buscaFalha = false }) {
      global.fetch.mockImplementation(async (url) => {
        const alvo = String(url);
        if (alvo.includes(LOOKUP_FRAGMENT)) {
          return buscaFalha
            ? makeFetchResponse({ ok: false, status: 503, json: { message: 'fora do ar' } })
            : makeFetchResponse({ ok: true, status: 200, json: contaExistente });
        }
        if (alvo.includes('/auth/v1/signup')) {
          return makeFetchResponse({ ok: true, status: 200, json: signup });
        }
        // Resposta rápida (e não exceção): o cliente do supabase-js repete a
        // chamada em erro de rede, e o teste estouraria o tempo.
        return makeFetchResponse({ ok: false, status: 404, json: {} });
      });
    }

    async function cadastrarNoCheckout(email = 'a@b.com') {
      const res = createMockRes();
      await customerRegister(
        { body: { name: 'Ana', email, password: SENHA, source: 'checkout' } },
        res,
      );
      return res;
    }

    const urlsChamadas = () => global.fetch.mock.calls.map(([url]) => String(url));

    it('abre sessão PROVISÓRIA (1 h) sem confirmar o e-mail nem chamar a Admin API', async () => {
      routeFetch({ signup: novoUsuario() });
      const res = await cadastrarNoCheckout();

      expect(res.statusCode).toBe(200);
      expect(res.body.user).toMatchObject({ uid: 'u1', email: 'a@b.com', pending: true });
      expect(urlsChamadas().some((u) => u.includes('/auth/v1/admin'))).toBe(false);
      const cookie = res.setHeader.mock.calls.find(([h]) => h === 'Set-Cookie')[1];
      expect(cookie).toContain('Max-Age=3600');
      const payload = JSON.parse(
        Buffer.from(cookie.split('customer_session=')[1].split('.')[0], 'base64url').toString(),
      );
      expect(payload.pending).toBe(true);
    });

    it('consulta se o e-mail já tem conta ANTES do /signup', async () => {
      routeFetch({ signup: novoUsuario() });
      await cadastrarNoCheckout();

      const urls = urlsChamadas();
      expect(urls[0]).toContain(LOOKUP_FRAGMENT);
      expect(urls[1]).toContain('/auth/v1/signup');
      expect(JSON.parse(global.fetch.mock.calls[0][1].body)).toEqual({ p_email: 'a@b.com' });
    });

    it('também aceita a resposta embrulhada em { user } (versões antigas do GoTrue)', async () => {
      routeFetch({ signup: { user: novoUsuario() } });
      const res = await cadastrarNoCheckout();
      expect(res.body.user).toMatchObject({ uid: 'u1', pending: true });
    });

    it('e-mail que já tem conta (usuário "ofuscado", sem identities) não ganha sessão', async () => {
      routeFetch({
        signup: { id: 'fake', email: 'a@b.com', identities: [] },
        contaExistente: 'uuid-da-conta',
      });
      const res = await cadastrarNoCheckout();
      expect(res.body).toMatchObject({ verificationRequired: true });
      expect(res.setHeader).not.toHaveBeenCalledWith('Set-Cookie', expect.any(String));
    });

    // G4: para conta que existe SEM confirmar, o GoTrue devolve o usuário real,
    // com identities. Antes, isso abria a sessão da vítima para quem digitou o
    // e-mail dela no checkout com qualquer senha.
    it('conta já existente e não confirmada (usuário real com identities) não ganha sessão', async () => {
      routeFetch({ signup: novoUsuario(), contaExistente: 'u1' });
      const res = await cadastrarNoCheckout();

      expect(res.body).toMatchObject({ success: true, verificationRequired: true });
      expect(res.body.user).toBeUndefined();
      expect(res.setHeader).not.toHaveBeenCalledWith('Set-Cookie', expect.any(String));
    });

    it('usuário com created_at antigo não ganha sessão, mesmo sem conta na busca', async () => {
      // Busca sem resultado (perfil fora de sincronia, por exemplo), mas o
      // /signup devolveu uma conta criada há dias: é conta que já existia.
      const antigo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
      routeFetch({ signup: novoUsuario({ created_at: antigo }) });
      const res = await cadastrarNoCheckout();

      expect(res.body).toMatchObject({ verificationRequired: true });
      expect(res.setHeader).not.toHaveBeenCalledWith('Set-Cookie', expect.any(String));
    });

    it('usuário sem created_at também não ganha sessão (falha fechada)', async () => {
      routeFetch({ signup: novoUsuario({ created_at: undefined }) });
      const res = await cadastrarNoCheckout();
      expect(res.body).toMatchObject({ verificationRequired: true });
    });

    it('usuário devolvido com outro e-mail não ganha sessão', async () => {
      routeFetch({ signup: novoUsuario({ email: 'outra@b.com' }) });
      const res = await cadastrarNoCheckout('a@b.com');
      expect(res.body).toMatchObject({ verificationRequired: true });
    });

    it('falha na busca de conta: não abre sessão, mas o cadastro segue', async () => {
      routeFetch({ signup: novoUsuario(), buscaFalha: true });
      const res = await cadastrarNoCheckout();

      expect(res.statusCode).toBe(200);
      expect(res.body).toMatchObject({ success: true, verificationRequired: true });
      expect(urlsChamadas().some((u) => u.includes('/auth/v1/signup'))).toBe(true);
      expect(res.setHeader).not.toHaveBeenCalledWith('Set-Cookie', expect.any(String));
    });

    it('fora do checkout, continua pedindo a confirmação por e-mail (sem consultar conta)', async () => {
      routeFetch({ signup: novoUsuario() });
      const res = createMockRes();
      await customerRegister({ body: { name: 'Ana', email: 'a@b.com', password: SENHA } }, res);

      expect(res.body).toMatchObject({ success: true, verificationRequired: true });
      expect(global.fetch).toHaveBeenCalledTimes(1);
      expect(urlsChamadas()[0]).toContain('/auth/v1/signup');
    });
  });

  describe('customerLogin — mensagem genérica de credencial', () => {
    it('credencial inválida retorna 401 com mensagem genérica (sem revelar qual campo)', async () => {
      global.fetch.mockResolvedValue(
        makeFetchResponse({
          ok: false,
          status: 400,
          json: { error_code: 'invalid_credentials', msg: 'Invalid login credentials' },
        }),
      );

      const req = { body: { email: 'user@test.com', password: 'senhaErrada' } };
      const res = createMockRes();
      await customerLogin(req, res);

      expect(res.statusCode).toBe(401);
      expect(res.body.success).toBe(false);
      // Regra A2: o cliente ramifica por CODE, nunca pelo texto em português.
      expect(res.body.error.code).toBe('CREDENTIALS_INVALID');
      expect(res.body.error.message).toBe('E-mail ou senha incorretos.');
      expect(res.body.error.message).not.toMatch(/não encontrad|inexistente|not found|no user/i);
    });

    it('e-mail inexistente produz a MESMA mensagem que senha errada (anti-enumeração)', async () => {
      global.fetch.mockResolvedValue(
        makeFetchResponse({
          ok: false,
          status: 400,
          json: { error_code: 'invalid_credentials', msg: 'Invalid login credentials' },
        }),
      );

      const res = createMockRes();
      await customerLogin({ body: { email: 'naoexiste@test.com', password: 'qualquer' } }, res);
      expect(res.body.error.message).toBe('E-mail ou senha incorretos.');
    });

    it('email_not_confirmed é o ÚNICO caso com dica específica (só ocorre com senha correta)', async () => {
      global.fetch.mockResolvedValue(
        makeFetchResponse({
          ok: false,
          status: 400,
          json: { error_code: 'email_not_confirmed', msg: 'Email not confirmed' },
        }),
      );

      const res = createMockRes();
      await customerLogin({ body: { email: 'user@test.com', password: 'Password1!' } }, res);
      expect(res.statusCode).toBe(401);
      expect(res.body.error.message).toMatch(/não confirmado/i);
    });

    it('sem e-mail/senha retorna 401 sem chamar o Supabase', async () => {
      const res = createMockRes();
      await customerLogin({ body: { email: '', password: '' } }, res);
      expect(res.statusCode).toBe(401);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(res.body.error.message).toMatch(/Informe e-mail e senha/i);
      expect(global.fetch).not.toHaveBeenCalled();
    });
  });

  describe('customerGoogleStart — validação de redirect (open redirect)', () => {
    // sanitizeRelativeRedirect não é exportado; validamos através do redirect
    // final montado no callback do OAuth (param `redirect`).
    async function sanitizedRedirectFor(redirect) {
      const res = createMockRes();
      const req = { query: redirect === undefined ? {} : { redirect }, headers: {} };
      await customerGoogleStart(req, res);
      const location = res.headers['Location'];
      const authorize = new URL(location);
      const callback = new URL(authorize.searchParams.get('redirect_to'));
      return { location, redirect: callback.searchParams.get('redirect') };
    }

    it('emite um 302 para o endpoint authorize do Supabase com provider=google', async () => {
      const { location } = await sanitizedRedirectFor('/checkout');
      const res = createMockRes();
      await customerGoogleStart({ query: { redirect: '/checkout' }, headers: {} }, res);
      expect(res.statusCode).toBe(302);
      expect(location).toContain('/auth/v1/authorize');
      expect(new URL(location).searchParams.get('provider')).toBe('google');
    });

    it.each([
      ['//evil.com', 'protocol-relative'],
      ['http://evil.com/x', 'URL absoluta http'],
      ['https://evil.com', 'URL absoluta https'],
      ['javascript:alert(1)', 'esquema javascript'],
      ['ftp://host/x', 'outro esquema'],
    ])('ignora destino externo (%s) e cai no fallback /downloads', async (input) => {
      const { redirect } = await sanitizedRedirectFor(input);
      expect(redirect).toBe('/downloads');
    });

    it('usa o fallback /downloads (Meus produtos) quando nenhum redirect é informado', async () => {
      const { redirect } = await sanitizedRedirectFor(undefined);
      expect(redirect).toBe('/downloads');
    });

    it.each([
      ['/checkout/step-2', '/checkout/step-2'],
      ['/downloads?ref=1', '/downloads?ref=1'],
      ['  /perfil  ', '/perfil'],
    ])('preserva caminho relativo same-site (%s)', async (input, expected) => {
      const { redirect } = await sanitizedRedirectFor(input);
      expect(redirect).toBe(expected);
    });
  });
});
