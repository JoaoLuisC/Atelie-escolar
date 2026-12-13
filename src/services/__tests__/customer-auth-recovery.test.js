import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { consumeCustomerSessionFromAuthCallback } from '../customer-auth';
import { CUSTOMER_RESET_PASSWORD_PATH } from '../../constants/routes';

// Cliente do Supabase de mentira: `getSession` devolve a sessão que SOBROU no
// navegador (outra pessoa, dias antes) — nunca pode ser a usada pela volta.
const auth = {
  getSession: vi.fn(async () => ({ data: { session: { access_token: 'sessao-velha' } } })),
  exchangeCodeForSession: vi.fn(async () => ({
    data: { session: { access_token: 'tok-novo' } },
    error: null,
  })),
  signOut: vi.fn(async () => ({ error: null })),
};

vi.mock('../supabase-browser', async (importOriginal) => ({
  ...(await importOriginal()),
  getSupabaseBrowserClient: async () => ({ auth }),
}));

function respostaJson(body, { ok = true, status = 200 } = {}) {
  return { ok, status, json: async () => body };
}

describe('retorno de recuperação', () => {
  afterEach(() => window.history.replaceState({}, '', '/'));

  it('não consome o código de recuperação como login do Google', async () => {
    window.history.replaceState({}, '', `${CUSTOMER_RESET_PASSWORD_PATH}?code=codigo`);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await expect(consumeCustomerSessionFromAuthCallback()).resolves.toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(auth.exchangeCodeForSession).not.toHaveBeenCalled();
    expect(window.location.search).toBe('?code=codigo');
    fetchSpy.mockRestore();
  });
});

describe('volta do Google do cliente (G3/M38)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    globalThis.fetch = vi.fn(async () =>
      respostaJson({ success: true, user: { uid: 'u1', email: 'ana@escola.com', name: 'Ana' } }),
    );
  });

  afterEach(() => window.history.replaceState({}, '', '/'));

  it('troca o code DESTA carga, abre a sessão e limpa os tokens', async () => {
    window.history.replaceState({}, '', '/login?oauth=google&code=abc&redirect=%2Fcheckout');

    const user = await consumeCustomerSessionFromAuthCallback();

    expect(user).toEqual({ uid: 'u1', email: 'ana@escola.com', name: 'Ana', role: '' });
    expect(auth.exchangeCodeForSession).toHaveBeenCalledWith('abc');
    expect(auth.getSession).not.toHaveBeenCalled();
    const [, init] = globalThis.fetch.mock.calls[0];
    expect(JSON.parse(init.body)).toEqual({ accessToken: 'tok-novo' });
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(window.location.search).toBe('?redirect=%2Fcheckout');
  });

  it('cancelou no Google (?error=): não troca, não chama o BFF e não usa a sessão que sobrou', async () => {
    window.history.replaceState({}, '', '/login?oauth=google&error=access_denied');

    await expect(consumeCustomerSessionFromAuthCallback()).resolves.toBeNull();

    expect(auth.exchangeCodeForSession).not.toHaveBeenCalled();
    expect(auth.getSession).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('troca recusada (verifier perdido, code vencido): lança e limpa, sem chamar o BFF', async () => {
    window.history.replaceState({}, '', '/login?oauth=google&code=vencido');
    auth.exchangeCodeForSession.mockResolvedValueOnce({
      data: { session: null },
      error: { message: 'invalid flow state' },
    });

    await expect(consumeCustomerSessionFromAuthCallback()).rejects.toThrow(
      'Não foi possível entrar com Google',
    );
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('BFF recusou (429): a mensagem chega à tela e o signOut roda mesmo assim', async () => {
    window.history.replaceState({}, '', '/login?oauth=google&code=abc');
    globalThis.fetch = vi.fn(async () =>
      respostaJson(
        { success: false, error: { code: 'RATE_LIMITED', message: 'Muitas tentativas.' } },
        { ok: false, status: 429 },
      ),
    );

    await expect(consumeCustomerSessionFromAuthCallback()).rejects.toMatchObject({
      message: 'Muitas tentativas.',
      code: 'RATE_LIMITED',
    });
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(window.location.search).toBe('');
  });
});
