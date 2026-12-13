// ════════════════════════════════════════════════════════════════════
// SEM IMPORT ESTÁTICO DO SDK — §1.1 do doc de otimização.
//
// O `import { createClient } from '@supabase/supabase-js'` que ficava aqui
// prendia 48 KB gzipped (186 KB descomprimidos, que ainda precisam ser
// parseados e executados) ao chunk de ENTRADA, por uma cadeia estática:
//
//   main.jsx → AuthProvider → services/customer-auth → services/supabase-browser
//
// O `dist/index.html` ainda o declarava como `modulepreload`, ou seja, ele
// competia em prioridade de rede com o que a tela precisa para pintar. E o uso
// real do cliente, varrido em todo o `src/`, é SÓ `supabase.auth.*`: zero
// `.from()`, zero `.storage`, zero `.channel()`, zero `.functions`. Mesmo
// assim o chunk carregava realtime-js + phoenix (websockets), storage-js
// (que arrasta o iceberg-js, um cliente do Apache Iceberg REST Catalog),
// postgrest-js e functions-js — para quem só quer ver um banner na home.
//
// `fetchCustomerSession()`, a única chamada do boot do AuthProvider, usa
// `apiRequest` e não o SDK. Nenhuma visita precisa dele antes de alguém clicar
// em "Entrar com Google" ou abrir um link de recuperação de senha.
//
// As duas funções de URL abaixo NÃO mudaram: só usam `URL` e
// `constants/routes`, são minúsculas, e continuam síncronas.
// ════════════════════════════════════════════════════════════════════
import { CUSTOMER_RESET_PASSWORD_PATH, ROUTES, sanitizeRedirectPath } from '../constants/routes';

let clientPromise = null;

function getSupabaseBrowserConfig() {
  const url = String(import.meta.env.VITE_SUPABASE_URL || '').trim();
  const anonKey = String(import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();

  if (!url || !anonKey) {
    return null;
  }

  return { url, anonKey };
}

// ════════════════════════════════════════════════════════════════════
// G3 (revisão de 12/12/2026) — a sessão do Supabase NÃO pode sobrar no
// navegador.
//
// O app não usa a sessão do Supabase para nada depois do login: a sessão de
// verdade é o cookie HttpOnly do BFF. Os tokens do Supabase só existem entre a
// volta do Google (ou o link de recuperação) e a troca pelo cookie. Mesmo
// assim eles ficavam no `localStorage` sem prazo, e os fluxos seguintes
// usavam QUALQUER sessão guardada: no computador da escola, a próxima pessoa
// que clicasse em "Entrar com Google" e cancelasse entrava na conta da
// anterior. Três camadas fecham isso:
//
//   1. `storage: sessionStorage` — o token morre quando a aba fecha. O login
//      com Google sai para o Google e VOLTA NA MESMA ABA, e o sessionStorage
//      sobrevive a essa ida e volta, então o `code_verifier` do PKCE continua
//      lá. O link de recuperação usa `token_hash` + `verifyOtp`, que não
//      depende do verifier, então abrir o e-mail em outra aba também funciona.
//      O único caso que deixa de funcionar é o link de recuperação ANTIGO, no
//      formato `?code=`, aberto em outra aba — o template próprio
//      (supabase/templates/recovery.html) não o emite mais.
//   2. `detectSessionInUrl: false` — o SDK não troca o `code` sozinho na
//      carga da página. Quem troca é o fluxo que o espera
//      (`exchangeCodeForSession`), e só a sessão devolvida POR ESSA TROCA vale.
//      Com a troca automática, uma falha (código vencido, verifier perdido,
//      `?error=` do Google) deixava a sessão ANTIGA no lugar, e o
//      `getSession()` a entregava como se fosse a nova.
//   3. `clearSupabaseBrowserSession` em todo ponto de saída: depois da troca
//      pelo cookie, depois de redefinir a senha e no logout do painel.
// ════════════════════════════════════════════════════════════════════

const SIGN_OUT_TIMEOUT_MS = 4000;

/** sessionStorage quando o navegador deixa usar; senão o padrão do SDK. */
function getAuthStorage() {
  try {
    const storage = globalThis.sessionStorage;
    if (!storage) return null;
    const probe = '__atelie_auth_probe__';
    storage.setItem(probe, '1');
    storage.removeItem(probe);
    return storage;
  } catch {
    return null;
  }
}

/** Mesma chave que o supabase-js usa por padrão: `sb-<ref>-auth-token`. */
function getAuthStorageKey() {
  const config = getSupabaseBrowserConfig();
  if (!config) return '';
  try {
    return `sb-${new URL(config.url).hostname.split('.')[0]}-auth-token`;
  } catch {
    return '';
  }
}

function removeAuthKeys(storage, storageKey) {
  if (!storage || !storageKey) return;
  for (const key of [storageKey, `${storageKey}-code-verifier`, `${storageKey}-user`]) {
    try {
      storage.removeItem(key);
    } catch {
      /* storage bloqueado: nada a apagar */
    }
  }
}

/**
 * Tokens que a versão anterior deixou no `localStorage` (antes de o cliente
 * passar a usar o sessionStorage). O SDK não lê mais de lá, mas o refresh
 * token continuaria valendo para quem o copiasse. Síncrona e sem baixar o SDK:
 * roda no boot do AuthProvider.
 */
export function purgeLegacySupabaseStorage() {
  if (!getAuthStorage()) return;
  removeAuthKeys(globalThis.localStorage, getAuthStorageKey());
}

/**
 * Tira a sessão do Supabase deste navegador.
 *
 * `signOut({ scope: 'local' })` revoga o refresh token no servidor e apaga a
 * cópia local — mas, se a rede falhar, o SDK devolve o erro e MANTÉM os
 * tokens guardados. Por isso as chaves são apagadas de qualquer jeito depois.
 * Sem cliente carregado, não baixa o SDK só para isto: apagar as chaves basta.
 *
 * @param {object|null} [client] cliente já resolvido (evita reabrir a promessa)
 */
export async function clearSupabaseBrowserSession(client) {
  let supabase = client;
  if (supabase === undefined) {
    supabase = clientPromise ? await clientPromise.catch(() => null) : null;
  }
  if (supabase?.auth?.signOut) {
    // O fetch do SDK não tem timeout: numa rede ruim a revogação podia segurar
    // a limpeza local (e a tela) indefinidamente.
    let timer = null;
    const giveUp = new Promise((resolve) => {
      timer = setTimeout(resolve, SIGN_OUT_TIMEOUT_MS);
    });
    try {
      await Promise.race([supabase.auth.signOut({ scope: 'local' }), giveUp]);
    } catch {
      /* segue para a limpeza local */
    } finally {
      clearTimeout(timer);
    }
  }
  const storageKey = supabase?.auth?.storageKey || getAuthStorageKey();
  removeAuthKeys(globalThis.sessionStorage, storageKey);
  removeAuthKeys(globalThis.localStorage, storageKey);
}

/**
 * O que a volta de um fluxo de auth trouxe na URL: o `code` do PKCE e o
 * `error` do provedor (na query ou no fragmento). `error` vazio = sem erro.
 */
export function readAuthRedirectParams(href = globalThis.window?.location?.href) {
  if (!href) return { code: '', error: '' };
  const url = new URL(href);
  const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
  const pick = (key) => url.searchParams.get(key) || hash.get(key) || '';
  const error =
    pick('error') || pick('error_code') || (pick('error_description') ? 'unspecified_error' : '');
  return { code: url.searchParams.get('code') || '', error };
}

/**
 * Cliente do Supabase para o navegador. ASSÍNCRONA: o SDK só é baixado
 * quando alguém realmente entra num fluxo de auth.
 *
 * ⚠️ Memoiza a PROMESSA, não só o cliente. Duas chamadas concorrentes — o
 * efeito do `ResetPasswordPage` e um clique em "Entrar com Google", por
 * exemplo — não podem baixar o chunk duas vezes nem, pior, criar DOIS
 * clientes com `code_verifier` de PKCE gravado em estados separados.
 *
 * @returns {Promise<import('@supabase/supabase-js').SupabaseClient|null>}
 *          `null` quando as variáveis do Supabase não estão configuradas.
 */
export async function getSupabaseBrowserClient() {
  const config = getSupabaseBrowserConfig();
  if (!config) {
    return null;
  }

  if (!clientPromise) {
    // Ver o bloco G3 acima: sessionStorage e troca do `code` só explícita.
    const storage = getAuthStorage();
    clientPromise = import('@supabase/supabase-js').then(({ createClient }) =>
      createClient(config.url, config.anonKey, {
        auth: {
          autoRefreshToken: true,
          persistSession: true,
          detectSessionInUrl: false,
          flowType: 'pkce',
          ...(storage ? { storage } : {}),
        },
      }),
    );
  }

  return clientPromise;
}

export function buildPasswordResetRedirectUrl(postResetRedirect = '/checkout') {
  if (!globalThis.window) {
    throw new Error('Recuperacao de senha disponivel apenas no navegador.');
  }

  const safeRedirect = ['/downloads', ROUTES.admin].includes(postResetRedirect)
    ? postResetRedirect
    : '/checkout';
  const url = new URL(CUSTOMER_RESET_PASSWORD_PATH, globalThis.window.location.origin);
  url.searchParams.set('redirect', safeRedirect);

  return url.toString();
}

/**
 * `?oauth=` da volta do Google para o login de professor(a), em `/admin`.
 * Distinto do `google` do cliente: os dois fluxos usam o mesmo OAuth do
 * Supabase, e é este marcador que decide qual sessão a volta abre.
 */
export const STAFF_OAUTH_MARKER = 'staff';

export function buildStaffOAuthRedirectUrl() {
  if (!globalThis.window) {
    throw new Error('Login com Google disponivel apenas no navegador.');
  }
  const url = new URL(ROUTES.admin, globalThis.window.location.origin);
  url.searchParams.set('oauth', STAFF_OAUTH_MARKER);
  return url.toString();
}

export function buildOAuthRedirectUrl(postLoginRedirect = '/checkout') {
  if (!globalThis.window) {
    throw new Error('Login com Google disponivel apenas no navegador.');
  }

  // Defesa em profundidade: o parâmetro atravessa o Google e volta em /login,
  // que é quem chama navigate(). Sanitizar aqui também impede que um destino
  // absoluto sobreviva à ida e volta do OAuth.
  const safeRedirect = sanitizeRedirectPath(postLoginRedirect);
  const url = new URL('/login', globalThis.window.location.origin);
  url.searchParams.set('oauth', 'google');
  url.searchParams.set('redirect', safeRedirect);
  return url.toString();
}
