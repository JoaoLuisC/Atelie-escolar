import { lazy, Suspense, useEffect } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { ProtectedRoute } from './components/ProtectedRoute';
import { ScrollToTop } from './components/ScrollToTop';
import { ROUTES } from './constants/routes';
import { useAuth } from './hooks/useAuth';

const HomePage = lazy(() => import('./pages/HomePage').then((m) => ({ default: m.HomePage })));
const ProductsPage = lazy(() =>
  import('./pages/ProductsPage').then((m) => ({ default: m.ProductsPage })),
);
const ProductDetailsPage = lazy(() =>
  import('./pages/ProductDetailsPage').then((m) => ({ default: m.ProductDetailsPage })),
);
const CheckoutPage = lazy(() =>
  import('./pages/CheckoutPage').then((m) => ({ default: m.CheckoutPage })),
);
const CustomerAuthPage = lazy(() =>
  import('./pages/CustomerAuthPage').then((m) => ({ default: m.CustomerAuthPage })),
);
const ResetPasswordPage = lazy(() =>
  import('./pages/ResetPasswordPage').then((m) => ({ default: m.ResetPasswordPage })),
);
const DownloadsPage = lazy(() =>
  import('./pages/DownloadsPage').then((m) => ({ default: m.DownloadsPage })),
);
const NotFoundPage = lazy(() =>
  import('./pages/NotFoundPage').then((m) => ({ default: m.NotFoundPage })),
);
const PrivacyPage = lazy(() =>
  import('./pages/LegalPages').then((m) => ({ default: m.PrivacyPage })),
);
const TermsPage = lazy(() => import('./pages/LegalPages').then((m) => ({ default: m.TermsPage })));
const ConfirmSubscriptionPage = lazy(() =>
  import('./pages/SubscriptionPages').then((m) => ({ default: m.ConfirmSubscriptionPage })),
);
const UnsubscribePage = lazy(() =>
  import('./pages/SubscriptionPages').then((m) => ({ default: m.UnsubscribePage })),
);
const AdminLoginPage = lazy(() =>
  import('./pages/AdminLoginPage').then((m) => ({ default: m.AdminLoginPage })),
);
const AdminPage = lazy(() => import('./pages/AdminPage').then((m) => ({ default: m.AdminPage })));
const TeachersPage = lazy(() =>
  import('./pages/TeachersPage').then((m) => ({ default: m.TeachersPage })),
);

/**
 * /professores: a dona da loja administra a loja inteira (o mesmo painel, na
 * versão "store"); os demais professores ficam com a área simples.
 */
function TeacherHome() {
  const { adminStoreOwner } = useAuth();
  return adminStoreOwner ? <AdminPage variant="store" /> : <TeachersPage />;
}

function RouteFallback() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center text-sm text-slate-500">
      <i className="bi bi-arrow-clockwise mr-2 animate-spin" />
      Carregando…
    </div>
  );
}

// As três páginas da loja por onde quase toda visita passa. Depois que a
// primeira tela está pronta e o navegador fica ocioso, os arquivos delas já são
// baixados: o clique seguinte abre a página sem esperar o download.
function preloadStorePages() {
  import('./pages/HomePage');
  import('./pages/ProductsPage');
  import('./pages/ProductDetailsPage');
}

function usePreloadStorePages() {
  useEffect(() => {
    // Quem pediu economia de dados não recebe download adiantado.
    if (globalThis.navigator?.connection?.saveData) return undefined;
    if (typeof globalThis.requestIdleCallback === 'function') {
      const id = globalThis.requestIdleCallback(preloadStorePages, { timeout: 4000 });
      return () => globalThis.cancelIdleCallback?.(id);
    }
    const timer = globalThis.setTimeout(preloadStorePages, 2500);
    return () => globalThis.clearTimeout(timer);
  }, []);
}

export default function App() {
  usePreloadStorePages();
  return (
    <>
      {/* LOJA-08/09: topo na troca de rota e rolagem até #âncora. */}
      <ScrollToTop />
      <Suspense fallback={<RouteFallback />}>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/produtos" element={<ProductsPage />} />
          <Route path="/produtos/:slug" element={<ProductDetailsPage />} />
          <Route path="/checkout" element={<CheckoutPage />} />
          <Route path="/login" element={<CustomerAuthPage />} />
          <Route path="/conta" element={<CustomerAuthPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />
          <Route path="/downloads" element={<DownloadsPage />} />
          <Route path="/privacidade" element={<PrivacyPage />} />
          <Route path="/termos" element={<TermsPage />} />
          <Route path="/confirmar-inscricao" element={<ConfirmSubscriptionPage />} />
          <Route path="/desinscrever" element={<UnsubscribePage />} />
          <Route
            path={ROUTES.admin}
            element={
              <ProtectedRoute fallback={<AdminLoginPage />} allowedRoles={['admin', 'master']}>
                <AdminPage variant="platform" />
              </ProtectedRoute>
            }
          />
          <Route
            path={ROUTES.professores}
            element={
              <ProtectedRoute fallback={<AdminLoginPage />} allowedRoles={['seller']}>
                <TeacherHome />
              </ProtectedRoute>
            }
          />
          <Route path="/admin/usuarios" element={<Navigate to={ROUTES.admin} replace />} />
          {/* A visão da plataforma virou a aba "Professores e clientes" do /admin. */}
          <Route path="/admin/plataforma" element={<Navigate to={ROUTES.admin} replace />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </Suspense>
    </>
  );
}
