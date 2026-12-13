import { afterEach, describe, expect, it, vi } from 'vitest';

// ════════════════════════════════════════════════════════════════════
// Volta do Google: cliente × professor(a).
//
// Os dois logins usam o mesmo OAuth do Supabase e voltam com `?code=` na URL.
// O AuthProvider tenta concluir o login do CLIENTE em toda montagem que vê um
// `code`; sem a saída pelo marcador `oauth=staff`, a professora que entrou com
// Google em /admin ganharia também uma sessão de cliente — e o `code` de uso
// único seria gasto pelo fluxo errado.
// ════════════════════════════════════════════════════════════════════

// Sessão que SOBROU no navegador (outra pessoa, dias antes): nunca pode ser a
// usada pela volta do Google (G3).
const getSession = vi.fn(async () => ({ data: { session: { access_token: 'sessao-velha' } } }));
const exchangeCodeForSession = vi.fn(async () => ({
  data: { session: { access_token: 'tok' } },
  error: null,
}));
const signOut = vi.fn(async () => ({}));
const apiRequest = vi.fn(async () => ({
  response: { ok: true },
  data: { success: true, user: { role: 'seller', email: 'prof@escola.com' } },
}));

vi.mock('../supabase-browser', async (importOriginal) => ({
  ...(await importOriginal()),
  getSupabaseBrowserClient: async () => ({
    auth: { getSession, exchangeCodeForSession, signOut },
  }),
}));
vi.mock('../../utils/api', () => ({
  apiRequest: (...args) => apiRequest(...args),
  apiError: (data, fallback) => new Error(data?.error?.message || fallback),
}));

function visit(path) {
  globalThis.window.history.replaceState({}, '', path);
}

afterEach(() => {
  vi.clearAllMocks();
  visit('/');
});

describe('volta do Google do professor(a)', () => {
  it('o fluxo do cliente ignora `oauth=staff` e não gasta o code', async () => {
    visit('/admin?oauth=staff&code=abc');
    const { consumeCustomerSessionFromAuthCallback } = await import('../customer-auth.js');

    expect(await consumeCustomerSessionFromAuthCallback()).toBeNull();
    expect(getSession).not.toHaveBeenCalled();
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('o fluxo de staff troca o token pela sessão e limpa a URL', async () => {
    visit('/admin?oauth=staff&code=abc');
    const { completeStaffGoogleLogin } = await import('../admin-auth.js');

    const data = await completeStaffGoogleLogin();

    expect(data.user.role).toBe('seller');
    expect(exchangeCodeForSession).toHaveBeenCalledWith('abc');
    expect(apiRequest).toHaveBeenCalledWith(
      '/admin/login-google',
      expect.objectContaining({ body: JSON.stringify({ accessToken: 'tok' }) }),
    );
    expect(globalThis.window.location.search).toBe('');
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('cancelou no Google (?error=): não troca nada nem usa a sessão que sobrou (G3)', async () => {
    visit('/admin?oauth=staff&error=access_denied&error_description=cancelado');
    const { completeStaffGoogleLogin } = await import('../admin-auth.js');

    await expect(completeStaffGoogleLogin()).rejects.toThrow('cancelado');
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
    expect(getSession).not.toHaveBeenCalled();
    expect(apiRequest).not.toHaveBeenCalled();
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(globalThis.window.location.search).toBe('');
  });

  it('troca do code falhou: não cai na sessão que sobrou (G3)', async () => {
    visit('/admin?oauth=staff&code=vencido');
    exchangeCodeForSession.mockResolvedValueOnce({
      data: { session: null },
      error: { message: 'invalid flow state' },
    });
    const { completeStaffGoogleLogin } = await import('../admin-auth.js');

    await expect(completeStaffGoogleLogin()).rejects.toThrow('Tente de novo');
    expect(getSession).not.toHaveBeenCalled();
    expect(apiRequest).not.toHaveBeenCalled();
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('logout do painel também tira a sessão do Supabase do navegador, mesmo com erro (G3)', async () => {
    vi.stubEnv('VITE_SUPABASE_URL', 'https://projeto.supabase.co');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon');
    sessionStorage.setItem('sb-projeto-auth-token', '{"refresh_token":"r"}');
    localStorage.setItem('sb-projeto-auth-token', '{"refresh_token":"r"}');
    apiRequest.mockResolvedValueOnce({
      response: { ok: false },
      data: { success: false, error: { message: 'Falhou.' } },
    });
    const { logoutAdmin } = await import('../admin-auth.js');

    await expect(logoutAdmin()).rejects.toThrow('Falhou.');

    expect(sessionStorage.getItem('sb-projeto-auth-token')).toBeNull();
    expect(localStorage.getItem('sb-projeto-auth-token')).toBeNull();
    vi.unstubAllEnvs();
  });

  it('fora da volta do Google, o fluxo de staff não faz nada', async () => {
    visit('/admin');
    const { completeStaffGoogleLogin } = await import('../admin-auth.js');

    expect(await completeStaffGoogleLogin()).toBeNull();
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('conta que não é de professor(a): a mensagem do servidor chega à tela', async () => {
    visit('/admin?oauth=staff&code=abc');
    apiRequest.mockResolvedValueOnce({
      response: { ok: false },
      data: { success: false, error: { message: 'Esta conta Google não está cadastrada' } },
    });
    const { completeStaffGoogleLogin } = await import('../admin-auth.js');

    await expect(completeStaffGoogleLogin()).rejects.toThrow('não está cadastrada');
    expect(signOut).toHaveBeenCalled();
  });
});
