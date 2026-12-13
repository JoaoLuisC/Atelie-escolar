import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ════════════════════════════════════════════════════════════════════
// §1.1 — o SDK saiu do caminho crítico e virou `import()` dinâmico.
//
// O que este teste protege NÃO é o tamanho do bundle (isso se mede no `dist`,
// com os `grep` documentados no vite.config.js). É a propriedade de
// CORRETUDE que o import dinâmico introduziu: a memoização precisa ser da
// PROMESSA, não do cliente. Memoizando só o cliente, duas chamadas
// concorrentes — o efeito do ResetPasswordPage e um clique em "Entrar com
// Google" — entrariam as duas no `import()` e criariam DOIS clientes, cada um
// com seu `code_verifier` de PKCE. O login com Google então falharia depois do
// redirect, e só em produção.
// ════════════════════════════════════════════════════════════════════

const createClient = vi.fn(() => ({ auth: { id: Math.random() } }));

vi.mock('@supabase/supabase-js', () => ({
  get createClient() {
    return createClient;
  },
}));

async function loadModule() {
  vi.resetModules();
  return import('../supabase-browser.js');
}

describe('getSupabaseBrowserClient (§1.1)', () => {
  beforeEach(() => {
    createClient.mockClear();
    vi.stubEnv('VITE_SUPABASE_URL', 'https://projeto.supabase.co');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-key-de-teste');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('cria UM cliente só sob chamadas concorrentes (PKCE state único)', async () => {
    const { getSupabaseBrowserClient } = await loadModule();

    const [a, b, c] = await Promise.all([
      getSupabaseBrowserClient(),
      getSupabaseBrowserClient(),
      getSupabaseBrowserClient(),
    ]);

    expect(createClient).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
    expect(b).toBe(c);
  });

  it('reaproveita o mesmo cliente em chamadas sequenciais', async () => {
    const { getSupabaseBrowserClient } = await loadModule();

    const primeiro = await getSupabaseBrowserClient();
    const segundo = await getSupabaseBrowserClient();

    expect(createClient).toHaveBeenCalledTimes(1);
    expect(primeiro).toBe(segundo);
  });

  it('PKCE, sessão no sessionStorage e troca do code só explícita (G3)', async () => {
    const { getSupabaseBrowserClient } = await loadModule();
    await getSupabaseBrowserClient();

    expect(createClient).toHaveBeenCalledWith('https://projeto.supabase.co', 'anon-key-de-teste', {
      auth: {
        autoRefreshToken: true,
        persistSession: true,
        // Com a troca automática, uma falha deixava a sessão ANTIGA no lugar.
        detectSessionInUrl: false,
        flowType: 'pkce',
        // Morre com a aba: o próximo no computador da escola não herda nada.
        storage: globalThis.sessionStorage,
      },
    });
  });

  it('devolve null sem configuração, sem baixar o SDK', async () => {
    vi.stubEnv('VITE_SUPABASE_URL', '');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', '');
    const { getSupabaseBrowserClient } = await loadModule();

    await expect(getSupabaseBrowserClient()).resolves.toBeNull();
    expect(createClient).not.toHaveBeenCalled();
  });
});

describe('limpeza da sessão do Supabase (G3)', () => {
  const KEY = 'sb-projeto-auth-token';

  beforeEach(() => {
    createClient.mockClear();
    vi.stubEnv('VITE_SUPABASE_URL', 'https://projeto.supabase.co');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-key-de-teste');
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function guardarSessao(storage) {
    storage.setItem(KEY, '{"access_token":"a","refresh_token":"r"}');
    storage.setItem(`${KEY}-code-verifier`, 'verifier');
    storage.setItem(`${KEY}-user`, '{"id":"u"}');
  }

  it('faz signOut local e apaga os tokens dos dois storages', async () => {
    const { clearSupabaseBrowserSession } = await loadModule();
    guardarSessao(sessionStorage);
    guardarSessao(localStorage);
    const signOut = vi.fn(async () => ({ error: null }));

    await clearSupabaseBrowserSession({ auth: { signOut, storageKey: KEY } });

    expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
    for (const storage of [sessionStorage, localStorage]) {
      expect(storage.getItem(KEY)).toBeNull();
      expect(storage.getItem(`${KEY}-code-verifier`)).toBeNull();
      expect(storage.getItem(`${KEY}-user`)).toBeNull();
    }
  });

  it('apaga os tokens mesmo quando o signOut falha (o SDK os manteria)', async () => {
    const { clearSupabaseBrowserSession } = await loadModule();
    guardarSessao(sessionStorage);
    const signOut = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });

    await clearSupabaseBrowserSession({ auth: { signOut, storageKey: KEY } });

    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('sem cliente carregado, não baixa o SDK: só apaga as chaves', async () => {
    const { clearSupabaseBrowserSession } = await loadModule();
    guardarSessao(sessionStorage);

    await clearSupabaseBrowserSession();

    expect(createClient).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('purgeLegacySupabaseStorage tira do localStorage os tokens da versão anterior', async () => {
    const { purgeLegacySupabaseStorage } = await loadModule();
    guardarSessao(localStorage);
    localStorage.setItem('cart', '[]');

    purgeLegacySupabaseStorage();

    expect(localStorage.getItem(KEY)).toBeNull();
    expect(localStorage.getItem(`${KEY}-code-verifier`)).toBeNull();
    expect(localStorage.getItem('cart')).toBe('[]');
  });

  it('readAuthRedirectParams lê o code e o erro do provedor (query ou fragmento)', async () => {
    const { readAuthRedirectParams } = await loadModule();

    expect(readAuthRedirectParams('https://loja.test/login?oauth=google&code=abc')).toEqual({
      code: 'abc',
      error: '',
    });
    expect(
      readAuthRedirectParams('https://loja.test/login?oauth=google&error=access_denied'),
    ).toEqual({ code: '', error: 'access_denied' });
    expect(
      readAuthRedirectParams('https://loja.test/reset#error_code=otp_expired&error=x').error,
    ).toBe('x');
    expect(readAuthRedirectParams('https://loja.test/login#error_description=falhou').error).toBe(
      'unspecified_error',
    );
  });
});

describe('funções de URL continuam síncronas (§1.1)', () => {
  it('não dependem do SDK', async () => {
    const { buildOAuthRedirectUrl, buildPasswordResetRedirectUrl } = await loadModule();

    // Chamadas SÍNCRONAS de propósito: se um dia virarem async, o SDK volta
    // ao caminho crítico por elas.
    expect(buildOAuthRedirectUrl('/downloads')).toContain('oauth=google');
    expect(buildPasswordResetRedirectUrl('/downloads')).toContain('redirect=%2Fdownloads');
    expect(createClient).not.toHaveBeenCalled();
  });
});
