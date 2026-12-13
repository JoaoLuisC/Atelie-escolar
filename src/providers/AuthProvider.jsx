import { createContext, useEffect, useMemo, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import {
  completeStaffGoogleLogin,
  getAdminSession,
  loginAdmin,
  logoutAdmin,
  startStaffGoogleLogin,
} from '../services/admin-auth';
import {
  fetchCustomerSession,
  consumeCustomerSessionFromAuthCallback,
  isCustomerOAuthCallback,
  loginCustomerWithEmail,
  loginCustomerWithGoogle,
  logoutCustomerSession,
  registerCustomerWithEmail,
  updateCustomerProfile,
} from '../services/customer-auth';
import { purgeLegacySupabaseStorage } from '../services/supabase-browser';
import { forgetLastOrder } from '../utils/last-order';

export const AuthContext = createContext(null);

/** Falha da volta do Google em português, para a tela de login (M38). */
function googleCallbackErrorMessage(error) {
  // `fetch` sem rede rejeita com TypeError e texto do navegador, em inglês.
  if (!error?.message || error?.name === 'TypeError') {
    return 'Não foi possível entrar com Google: sem conexão com a loja. Tente de novo.';
  }
  return error.message;
}

export function AuthProvider({ children }) {
  const [adminAuthenticated, setAdminAuthenticated] = useState(false);
  const [adminRole, setAdminRole] = useState('');
  // Professor(a) dona da loja: abre o painel da loja em /professores.
  const [adminStoreOwner, setAdminStoreOwner] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [customerSession, setCustomerSession] = useState(null);
  // Volta do Google do cliente (M38): "Concluindo login…" desde o primeiro
  // render, e o erro em estado para a tela mostrar — antes a falha sumia num
  // `catch {}` vazio e o /login aparecia igual, sem aviso nenhum.
  const [customerOAuthPending, setCustomerOAuthPending] = useState(() => isCustomerOAuthCallback());
  const [customerOAuthError, setCustomerOAuthError] = useState('');
  // Garante que o consumo do callback OAuth rode uma única vez (evita
  // dupla execução em React StrictMode, que dispararia o POST 2x).
  const oauthCallbackConsumedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    // Tokens do Supabase que a versão anterior deixou no localStorage (G3).
    purgeLegacySupabaseStorage();

    async function bootstrap() {
      try {
        // Paraleliza as duas consultas de sessão para cortar 1 RTT no boot.
        const [data, customer] = await Promise.all([getAdminSession(), fetchCustomerSession()]);
        if (!cancelled) {
          setAdminAuthenticated(data.authenticated === true);
          setAdminRole(data.role || '');
          setAdminStoreOwner(data.storeOwner === true);
          // Atualização FUNCIONAL, e não `setCustomerSession(customer)` direto:
          // este efeito corre em paralelo com o do callback OAuth, e os dois
          // escrevem no mesmo estado. Na volta do Google, `fetchCustomerSession`
          // sai ANTES de o callback trocar o token pelo cookie, então devolve
          // `null` — e uma escrita incondicional apagaria a sessão que o
          // callback acabou de estabelecer, deixando o usuário deslogado até o
          // próximo F5. Na prática o POST do callback costuma ser mais lento e
          // chegar por último, o que escondia a corrida; a ordem nunca foi
          // garantida. `atual ?? customer` só preenche o que ainda está vazio.
          setCustomerSession((atual) => atual ?? customer);
        }
      } catch {
        if (!cancelled) {
          setAdminAuthenticated(false);
          setAdminRole('');
          setAdminStoreOwner(false);
          setCustomerSession(null);
        }
      } finally {
        if (!cancelled) {
          setAuthReady(true);
        }
      }
    }

    bootstrap();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (oauthCallbackConsumedRef.current) {
      return undefined;
    }
    oauthCallbackConsumedRef.current = true;

    // Sem flag `cancelled`: o ref acima já impede a segunda execução, e no
    // StrictMode a "desmontagem" simulada entre as duas descartava o resultado
    // da única troca feita — a volta do Google ficava sem sessão e, agora,
    // presa em "Concluindo login…". O AuthProvider não desmonta de verdade.
    async function hydrateFromOAuthCallback() {
      try {
        const callbackSession = await consumeCustomerSessionFromAuthCallback();
        if (callbackSession?.email) {
          setCustomerSession(callbackSession);
        }
      } catch (error) {
        setCustomerOAuthError(googleCallbackErrorMessage(error));
      } finally {
        setCustomerOAuthPending(false);
      }
    }

    hydrateFromOAuthCallback();
  }, []);

  const value = useMemo(
    () => ({
      authReady,
      adminAuthenticated,
      adminRole,
      adminStoreOwner,
      async loginAdmin(credentials) {
        const data = await loginAdmin(credentials);
        // Só autentica de fato quando NÃO há segundo fator pendente. Quando
        // há 2FA, devolvemos o `data` para o AdminLoginPage tratar o desafio
        // (requiresSecondFactor / challengeToken / methods) sem marcar sessão.
        if (!data?.requiresSecondFactor) {
          setAdminAuthenticated(true);
          setAdminRole(String(data?.user?.role || '').toLowerCase());
          setAdminStoreOwner(data?.user?.storeOwner === true);
        }
        return data;
      },
      async loginAdminGoogle() {
        await startStaffGoogleLogin();
      },
      // Volta do Google do professor(a). `null` quando a URL não é essa volta.
      async completeAdminGoogle() {
        const data = await completeStaffGoogleLogin();
        if (data?.success) {
          setAdminAuthenticated(true);
          setAdminRole(String(data.user?.role || '').toLowerCase());
          setAdminStoreOwner(data.user?.storeOwner === true);
        }
        return data;
      },
      async logoutAdmin() {
        try {
          await logoutAdmin();
        } catch (error) {
          // A resposta pode ter se perdido DEPOIS de o servidor apagar o cookie
          // (ADM-06). Antes de dizer "a sessão continua aberta", pergunta ao
          // servidor: se ela já acabou, o logout valeu e o painel deve fechar.
          const session = await getAdminSession().catch(() => null);
          if (session && session.authenticated === false) {
            setAdminAuthenticated(false);
            setAdminRole('');
            setAdminStoreOwner(false);
            return;
          }
          error.sessionStillActive = true;
          throw error;
        }
        setAdminAuthenticated(false);
        setAdminRole('');
        setAdminStoreOwner(false);
      },
      setAdminAuthenticated,
      customerSession,
      customerOAuthPending,
      customerOAuthError,
      async loginCustomer({ email, password }) {
        const session = await loginCustomerWithEmail(email, password);
        setCustomerSession(session);
        return session;
      },
      async loginCustomerGoogle(redirectPath = '/checkout') {
        await loginCustomerWithGoogle(redirectPath);
      },
      async registerCustomer({ name, email, password, source }) {
        const result = await registerCustomerWithEmail(name, email, password, { source });
        if (result.verificationRequired) {
          return result;
        }

        setCustomerSession(result.user || null);
        return result;
      },
      // Só zera a sessão local DEPOIS de o servidor confirmar, e propaga a
      // falha (LOJA-39): com a rede caída o cookie continua valendo, e limpar
      // aqui deixaria a tela "deslogada" com a conta ainda aberta. Quem chama
      // precisa `await` + tratar o erro antes de anunciar "Sessão encerrada.".
      async logoutCustomer() {
        try {
          await logoutCustomerSession();
        } catch (error) {
          // `fetch` sem rede rejeita com TypeError ("Failed to fetch"): texto
          // do navegador, em inglês — e quem chama vai mostrá-lo num toast.
          if (error?.name === 'TypeError') {
            throw new Error(
              'Não foi possível sair da conta: sem conexão com o servidor. Tente novamente.',
            );
          }
          throw error;
        }
        setCustomerSession(null);
        // O pedido lembrado era desta conta: não fica para quem usar o
        // navegador depois (M37).
        forgetLastOrder();
      },
      async updateCustomerName(name) {
        const session = await updateCustomerProfile(name);
        setCustomerSession(session);
        return session;
      },
      setCustomerSession(session) {
        const email = String(session?.email || '').trim();
        if (!email) {
          setCustomerSession(null);
          return;
        }

        const name = String(session?.name || '').trim();
        const uid = String(session?.uid || '').trim();
        const role = String(session?.role || '')
          .trim()
          .toLowerCase();
        setCustomerSession({ email, name, uid, role });
      },
    }),
    [
      authReady,
      adminAuthenticated,
      adminRole,
      adminStoreOwner,
      customerSession,
      customerOAuthPending,
      customerOAuthError,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

AuthProvider.propTypes = {
  children: PropTypes.node.isRequired,
};
