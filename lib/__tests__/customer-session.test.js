import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  setCustomerSessionCookie,
  clearCustomerSessionCookie,
  getCustomerSessionFromRequest,
  renewCustomerSessionCookie,
} from '../customer-session.js';

// createCustomerSessionToken/verifyCustomerSessionToken não são exportados;
// o round-trip é validado via setCustomerSessionCookie -> (cookie) ->
// getCustomerSessionFromRequest, o caminho real usado pelas rotas.

const COOKIE_NAME = 'customer_session';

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

function issueSession(user) {
  const res = createMockRes();
  setCustomerSessionCookie(res, user);
  const header = res.headers['Set-Cookie'];
  const { name, value } = parseSetCookie(header);
  return { header, name, value, req: reqWithCookie(name, value) };
}

describe('customer-session', () => {
  let original;

  beforeEach(() => {
    original = {
      APP_ENV: process.env.APP_ENV,
      NODE_ENV: process.env.NODE_ENV,
      CUSTOMER_SESSION_SECRET: process.env.CUSTOMER_SESSION_SECRET,
    };
    process.env.CUSTOMER_SESSION_SECRET = 'fixed-customer-secret-for-tests';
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

  describe('round-trip de sessão', () => {
    it('recupera o usuário da sessão preservando campos (role em lowercase)', () => {
      const { req } = issueSession({
        uid: 'user-123',
        email: 'Foo@Bar.com',
        name: 'Foo Bar',
        role: 'Customer',
      });

      const user = getCustomerSessionFromRequest(req);
      expect(user).toEqual({
        uid: 'user-123',
        email: 'Foo@Bar.com',
        name: 'Foo Bar',
        role: 'customer',
      });
    });

    it('usa o cookie customer_session', () => {
      const { name } = issueSession({ uid: 'u', email: 'a@b.com' });
      expect(name).toBe(COOKIE_NAME);
    });
  });

  describe('rejeição de tokens inválidos', () => {
    it('retorna null quando não há cookie', () => {
      expect(getCustomerSessionFromRequest({ headers: {} })).toBeNull();
    });

    it('retorna null para valor sem separador de assinatura', () => {
      const req = reqWithCookie(COOKIE_NAME, 'lixo-sem-ponto');
      expect(getCustomerSessionFromRequest(req)).toBeNull();
    });

    it('retorna null para assinatura adulterada', () => {
      const { name, value } = issueSession({ uid: 'u', email: 'a@b.com' });
      const flipped = value.slice(0, -1) + (value.endsWith('A') ? 'B' : 'A');
      expect(getCustomerSessionFromRequest(reqWithCookie(name, flipped))).toBeNull();
    });

    it('retorna null para payload adulterado', () => {
      const { name, value } = issueSession({ uid: 'u', email: 'a@b.com' });
      const [payload, sig] = value.split('.');
      const tampered = 'Z' + payload.slice(1);
      expect(getCustomerSessionFromRequest(reqWithCookie(name, `${tampered}.${sig}`))).toBeNull();
    });

    it('retorna null quando o segredo muda após a emissão (binding do segredo)', () => {
      const { name, value } = issueSession({ uid: 'u', email: 'a@b.com' });
      process.env.CUSTOMER_SESSION_SECRET = 'outro-segredo';
      expect(getCustomerSessionFromRequest(reqWithCookie(name, value))).toBeNull();
    });

    it('retorna null para token expirado (exp no passado)', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2020-01-01T00:00:00Z'));
      const { name, value } = issueSession({ uid: 'u', email: 'a@b.com' });

      // TTL de 8h; avança 24h.
      vi.setSystemTime(new Date('2020-01-02T00:00:00Z'));
      expect(getCustomerSessionFromRequest(reqWithCookie(name, value))).toBeNull();
    });
  });

  // M8 da revisão de 12/12: o me-profile reemitia a sessão com exp novo, e a
  // sessão provisória de 1h continuava válida depois de 10 renovações.
  describe('renovação sem estender a validade', () => {
    function renew(req, changes) {
      const res = createMockRes();
      const renewed = renewCustomerSessionCookie(req, res, changes);
      if (!renewed) return { renewed, req: null, header: null };
      const header = res.headers['Set-Cookie'];
      const { name, value } = parseSetCookie(header);
      return { renewed, header, req: reqWithCookie(name, value) };
    }

    it('troca o nome e mantém o fim da sessão provisória (Max-Age só o que falta)', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-13T10:00:00Z'));
      const { req } = issueSession({ uid: 'u', email: 'a@b.com', name: 'Ana', pending: true });

      vi.setSystemTime(new Date('2026-12-13T10:40:00Z'));
      const renewed = renew(req, { name: 'Ana Lima' });
      expect(renewed.renewed).toBe(true);
      expect(renewed.header).toContain('Max-Age=1200');
      const user = getCustomerSessionFromRequest(renewed.req);
      expect(user).toMatchObject({ name: 'Ana Lima', pending: true });
      expect(user.pendingSince).toBe('2026-12-13T10:00:00.000Z');

      // 1h depois do cadastro a sessão acaba, renovada ou não.
      vi.setSystemTime(new Date('2026-12-13T11:00:01Z'));
      expect(getCustomerSessionFromRequest(renewed.req)).toBeNull();
    });

    it('10 renovações seguidas não passam da 1h da sessão provisória', () => {
      vi.useFakeTimers();
      let now = new Date('2026-12-13T10:00:00Z').getTime();
      vi.setSystemTime(now);
      let { req } = issueSession({ uid: 'u', email: 'a@b.com', pending: true });

      for (let i = 0; i < 10; i += 1) {
        now += 50 * 60 * 1000;
        vi.setSystemTime(now);
        const next = renew(req, { name: `Nome ${i}` });
        if (!next.renewed) {
          req = null;
          break;
        }
        req = next.req;
      }

      expect(req === null || getCustomerSessionFromRequest(req) === null).toBe(true);
    });

    it('um token assinado com exp estendido continua limitado pelo auth_time', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-13T10:00:00Z'));
      const { name, value } = issueSession({ uid: 'u', email: 'a@b.com', pending: true });
      const [payloadEncoded] = value.split('.');
      const payload = JSON.parse(Buffer.from(payloadEncoded, 'base64url').toString('utf8'));
      expect(typeof payload.auth_time).toBe('number');

      // Mesmo que alguém consiga reemitir com exp longe (bug futuro), o teto
      // absoluto conta do auth_time.
      vi.setSystemTime(new Date('2026-12-13T11:30:00Z'));
      expect(getCustomerSessionFromRequest(reqWithCookie(name, value))).toBeNull();
    });

    it('sem sessão válida não grava cookie nenhum', () => {
      const res = createMockRes();
      expect(renewCustomerSessionCookie({ headers: {} }, res, { name: 'X' })).toBe(false);
      expect(res.setHeader).not.toHaveBeenCalled();
    });
  });

  // M10: um cookie alheio com `%` solto fazia decodeURIComponent lançar.
  it('cookie alheio malformado não derruba a leitura da sessão', () => {
    const { name, value } = issueSession({ uid: 'u', email: 'a@b.com' });
    const req = { headers: { cookie: `promo=50%; ${name}=${value}; outro=%E0%A4%A` } };
    expect(getCustomerSessionFromRequest(req)).toMatchObject({ uid: 'u' });
  });

  describe('flags do cookie (Set-Cookie)', () => {
    it('em produção inclui HttpOnly, SameSite=Strict, Path=/, Secure e Max-Age', () => {
      process.env.APP_ENV = 'production';
      process.env.NODE_ENV = 'production';
      const res = createMockRes();
      setCustomerSessionCookie(res, { uid: 'u', email: 'a@b.com' });
      const header = res.headers['Set-Cookie'];

      expect(header).toContain(`${COOKIE_NAME}=`);
      expect(header).toContain('Path=/');
      expect(header).toContain('HttpOnly');
      expect(header).toContain('SameSite=Strict');
      expect(header).toContain('Secure');
      expect(header).toMatch(/Max-Age=\d+/);
    });

    it('em desenvolvimento omite Secure', () => {
      process.env.APP_ENV = 'development';
      process.env.NODE_ENV = 'development';
      const res = createMockRes();
      setCustomerSessionCookie(res, { uid: 'u', email: 'a@b.com' });
      const header = res.headers['Set-Cookie'];

      expect(header).toContain('HttpOnly');
      expect(header).toContain('SameSite=Strict');
      expect(header).not.toContain('Secure');
    });

    it('clearCustomerSessionCookie zera valor e Max-Age', () => {
      const res = createMockRes();
      clearCustomerSessionCookie(res);
      const header = res.headers['Set-Cookie'];
      const { value } = parseSetCookie(header);
      expect(value).toBe('');
      expect(header).toContain('Max-Age=0');
      expect(header).toContain('HttpOnly');
    });
  });
});
