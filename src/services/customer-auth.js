import { apiError, apiRequest } from '../utils/api';
import { CUSTOMER_RESET_PASSWORD_PATH } from '../constants/routes';
import {
  buildOAuthRedirectUrl,
  clearSupabaseBrowserSession,
  getSupabaseBrowserClient,
  readAuthRedirectParams,
  STAFF_OAUTH_MARKER,
} from './supabase-browser';

const INVALID_CREDENTIALS_MESSAGE = 'Credenciais inválidas.';

function normalizeUser(user = {}) {
  const uid = String(user.uid || user.id || '').trim();
  const email = String(user.email || '').trim();
  const name = String(user.name || '').trim();
  const role = String(user.role || '')
    .trim()
    .toLowerCase();

  if (!uid || !email) {
    return null;
  }

  return { uid, email, name, role };
}

function ensureAuthSuccess(response, data, fallbackMessage = INVALID_CREDENTIALS_MESSAGE) {
  if (!response.ok || data?.success !== true) {
    throw apiError(data, fallbackMessage);
  }
}

export async function loginCustomerWithEmail(email, password) {
  const { response, data } = await apiRequest('/auth/customer/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ email, password }),
  });

  ensureAuthSuccess(response, data, INVALID_CREDENTIALS_MESSAGE);

  const user = normalizeUser(data.user);
  if (!user) {
    throw new Error(INVALID_CREDENTIALS_MESSAGE);
  }

  return user;
}

// `source: 'checkout'` = conta criada no meio da compra; o servidor a confirma e
// já abre a sessão (ver confirmCheckoutAccount em lib/customer-auth-handlers.js).
export async function registerCustomerWithEmail(name, email, password, { source } = {}) {
  const { response, data } = await apiRequest('/auth/customer/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ name, email, password, ...(source ? { source } : {}) }),
  });

  ensureAuthSuccess(response, data, 'Não foi possível criar a conta.');

  if (data.verificationRequired) {
    return {
      verificationRequired: true,
      user: null,
    };
  }

  return {
    verificationRequired: false,
    user: normalizeUser(data.user),
  };
}

/**
 * Inicia o fluxo Google OAuth.
 * Usa o Supabase JS Client direto (PKCE) para evitar bugs do fluxo
 * implícito legado. O cliente guarda o `code_verifier` no sessionStorage da
 * aba; na volta para `/login?oauth=google&code=...`, quem troca o `code` pela
 * sessão é `consumeCustomerSessionFromAuthCallback`.
 */
export async function loginCustomerWithGoogle(postLoginRedirect = '/checkout') {
  const supabase = await getSupabaseBrowserClient();
  if (!supabase) {
    throw new Error('Configuração do Supabase ausente no frontend.');
  }

  const { error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: buildOAuthRedirectUrl(postLoginRedirect),
      // Sempre mostra a escolha de conta do Google. Sem isto, quem já está
      // logado numa conta Google entrava direto com ela, sem ver a tela — e
      // sem chance de escolher outra conta.
      queryParams: { prompt: 'select_account' },
    },
  });

  if (error) {
    throw new Error(error.message || 'Falha ao iniciar login com Google.');
  }
}

const GOOGLE_LOGIN_FAILED_MESSAGE = 'Não foi possível entrar com Google. Tente de novo.';

/**
 * A URL atual é a volta do Google do CLIENTE? Síncrona: o AuthProvider a usa
 * para mostrar "Concluindo login…" desde o primeiro render.
 */
export function isCustomerOAuthCallback(href = globalThis.window?.location?.href) {
  if (!href) return false;
  const url = new URL(href);
  // Links de recuperação pertencem à página de redefinição, não ao Google.
  if (url.pathname === CUSTOMER_RESET_PASSWORD_PATH) return false;
  // Volta do Google do professor(a): quem conclui é o AdminLoginPage, com a
  // sessão de staff. Sem esta saída, o `code` na URL viraria também uma
  // sessão de CLIENTE para a mesma conta.
  if (url.searchParams.get('oauth') === STAFF_OAUTH_MARKER) return false;
  return (
    url.searchParams.get('oauth') === 'google' ||
    url.searchParams.has('code') ||
    url.hash.includes('access_token=')
  );
}

/**
 * Detecta retorno do callback OAuth do Google e sincroniza com o
 * backend (cria cookie HttpOnly de sessão do cliente).
 * Roda no mount do AuthProvider.
 *
 * Só vale a sessão que ESTA carga trocou pelo `code` da URL (G3): com
 * `?error=` (ela cancelou no Google) ou sem `code`, nada é trocado — antes, o
 * `getSession()` entregava a sessão que tivesse sobrado no navegador, e o BFF
 * abria a conta de outra pessoa. Falha que a tela precisa explicar (troca do
 * `code` recusada, 429 do BFF) LANÇA (M38); o erro do Google na URL não, porque
 * a tela de login já o mostra (`readOAuthError`).
 *
 * @returns {Promise<object|null>} o usuário, ou `null` quando não houve login
 */
export async function consumeCustomerSessionFromAuthCallback() {
  if (!globalThis.window) return null;
  if (!isCustomerOAuthCallback(globalThis.window.location.href)) return null;

  const { code, error: urlError } = readAuthRedirectParams(globalThis.window.location.href);
  const supabase = await getSupabaseBrowserClient();

  try {
    if (!supabase || urlError || !code) return null;

    const { data: exchanged, error: exchangeError } =
      await supabase.auth.exchangeCodeForSession(code);
    const accessToken = exchanged?.session?.access_token;
    if (exchangeError || !accessToken) {
      throw new Error(GOOGLE_LOGIN_FAILED_MESSAGE);
    }

    const { response, data } = await apiRequest('/auth/customer/google/callback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ accessToken }),
    });

    if (!response.ok || data?.success !== true) {
      throw apiError(data, GOOGLE_LOGIN_FAILED_MESSAGE);
    }

    return normalizeUser(data.user);
  } finally {
    cleanOAuthParamsFromUrl();
    // A sessão vive no cookie HttpOnly emitido pelo backend. Os tokens do
    // Supabase saem do navegador em QUALQUER desfecho — sucesso, erro do BFF,
    // troca recusada ou cancelamento no Google (G3).
    await clearSupabaseBrowserSession(supabase);
  }
}

function cleanOAuthParamsFromUrl() {
  if (!globalThis.window) return;
  const url = new URL(globalThis.window.location.href);
  url.searchParams.delete('oauth');
  url.searchParams.delete('code');
  url.searchParams.delete('state');
  url.hash = '';
  globalThis.window.history.replaceState({}, document.title, url.toString());
}

export async function fetchCustomerSession() {
  const { response, data } = await apiRequest('/auth/customer/session', {
    method: 'GET',
    credentials: 'include',
    // Dados da conta: nunca do cache de disco do navegador (B3).
    cache: 'no-store',
  });

  if (!response.ok || data?.success !== true || data?.authenticated !== true) {
    return null;
  }

  return normalizeUser(data.user);
}

export async function updateCustomerProfile(name) {
  const { response, data } = await apiRequest('/me-profile', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ name }),
  });
  if (!response.ok || data?.success !== true) {
    throw apiError(data, 'Não foi possível salvar seu perfil.');
  }
  return normalizeUser(data.user);
}

/**
 * LGPD (art. 18, V) — baixa os próprios dados. O par do direito de exclusão:
 * a pessoa podia apagar o que a loja guarda sobre ela e não podia VER.
 *
 * Devolve o objeto cru do backend; quem transforma em arquivo é a página,
 * porque só ela sabe o nome que o download deve ter.
 */
export async function exportMyData() {
  const { response, data } = await apiRequest('/me-export-data', {
    method: 'GET',
    credentials: 'include',
  });

  if (!response.ok || data?.success !== true) {
    throw apiError(data, 'Não foi possível exportar seus dados.');
  }

  // `success` é envelope do transporte, não dado do titular: ia parar dentro
  // do arquivo baixado (LOJA-51).
  const { success: _envelope, ...dados } = data;
  return dados;
}

/**
 * LGPD (§3.8) — passo 1: pede a exclusão da conta. O backend envia um
 * e-mail com link de confirmação. Requer sessão de cliente ativa.
 */
export async function requestAccountDeletion() {
  const { response, data } = await apiRequest('/me-delete-account', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({}),
  });

  if (!response.ok || data?.success !== true) {
    throw apiError(data, 'Não foi possível solicitar a exclusão da conta.');
  }

  return data;
}

/**
 * LGPD (§3.8) — passo 2: confirma a exclusão usando o token do e-mail.
 * O token é a autorização; não exige sessão.
 */
export async function confirmAccountDeletion(token) {
  const { response, data } = await apiRequest('/me-delete-account', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ token }),
  });

  if (!response.ok || data?.success !== true) {
    throw apiError(data, 'Não foi possível concluir a exclusão da conta.');
  }

  return data;
}

export async function logoutCustomerSession() {
  // Limpa o que tiver sobrado da sessão do Supabase no navegador (G3). Nunca
  // joga, e não baixa o SDK só para isto quando ele nem foi carregado.
  await clearSupabaseBrowserSession();
  // Limpa cookie HttpOnly do backend. A sessão de verdade é ESTE cookie: se o
  // servidor não confirmou, a pessoa continua logada, e a tela não pode dizer
  // "Sessão encerrada." (LOJA-39). Falha de rede já chega aqui como exceção;
  // resposta de erro também precisa virar uma, para o AuthProvider manter o
  // estado coerente com o servidor.
  const { response, data } = await apiRequest('/auth/customer/logout', {
    method: 'POST',
    credentials: 'include',
  });
  if (!response.ok || data?.success === false) {
    throw apiError(data, 'Não foi possível sair da conta. Tente novamente.');
  }
}
