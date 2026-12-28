import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { SEO } from '../components/SEO';
import { Shell } from '../components/Shell';
import { SkeletonDownloadList } from '../components/Skeleton';
import { AccountNameForm } from '../components/AccountNameForm';
import { PurchasedProductsList, countAvailableProducts } from '../components/PurchasedProductsList';
import { REFUND_STATUS_LABELS, RefundSection } from '../components/RefundSection';
import { useRefundRequests } from '../hooks/useRefundRequests';
import { StatusStepper } from '../components/StatusStepper';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';
import { buildDownloadUrl, fetchMyOrders, fetchOrderStatus } from '../services/downloads';
import { errorMessageOf } from '../utils/api';
import { formatPrice } from '../utils/currency';
import { formatDate } from '../utils/date';
import { trackPurchaseOnce } from '../utils/analytics';
import { forgetLastOrderIf, forgetLastOrderOfOthers, readLastOrder } from '../utils/last-order';
import { CartContext } from '../providers/CartProvider';
import { ROUTES } from '../constants/routes';
import { ERROR_CODES } from '../constants/error-codes';

// Mesma forma mínima do checkout. Sem isto, um `?email=abc` ia ao servidor e
// voltava "email é obrigatório" — falso, e em minúsculas (LOJA-43).
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PENDING_POLL_INTERVAL_MS = 10000;

/** A resposta é do pedido aberto? (B16: resposta atrasada de outro pedido.) */
function isSameOrder(responseOrder, orderId) {
  const code = responseOrder?.orderId;
  return !code || String(code) === String(orderId);
}

/**
 * Pedido aprovado na tela: o que vale para os dois caminhos (carga e polling).
 *  • esquece o pedido lembrado no navegador (M37);
 *  • tira do carrinho o que já foi comprado (M33) — a aprovação pode chegar
 *    fora do checkout (Pix/boleto pagos depois, aba fechada), e o carrinho
 *    ficava com os mesmos itens para serem pagos de novo;
 *  • manda o `purchase` só quando é a volta da compra (M39) — F5, link do
 *    e-mail ou pedido antigo do histórico não são compra nova.
 */
function settleApprovedOrder(approvedOrder, { orderId, track, removePurchasedItems, pushToast }) {
  forgetLastOrderIf(orderId);

  if (track) {
    trackPurchaseOnce(approvedOrder?.orderId || orderId, {
      currency: 'BRL',
      value: Number(approvedOrder?.totalAmount || 0),
      items: (approvedOrder?.items || []).map((item) => ({
        item_id: String(item.id),
        item_name: item.title,
        price: Number(item.price || 0),
        quantity: Number(item.quantity || 1),
      })),
    });
  }

  const productIds = [
    ...(approvedOrder?.items || []).map((item) => item.id),
    ...(approvedOrder?.downloadTokens || []).map((item) => item.productId),
  ].filter((id) => id !== undefined && id !== null && id !== '');
  const removed = removePurchasedItems?.(productIds) || 0;
  if (removed > 0) {
    pushToast('Tiramos do carrinho o que você já comprou.', 'info');
  }
}

function usePendingOrderPolling({
  orderId,
  orderEmail,
  paymentStatus,
  setOrder,
  setStatus,
  setPollingStatus,
  pushToast,
  removePurchasedItems,
}) {
  useEffect(() => {
    if (!orderId || !orderEmail || paymentStatus !== 'pending') {
      setPollingStatus('');
      return undefined;
    }

    // Uma consulta por vez, e a que estiver em voo é cancelada ao trocar de
    // pedido ou sair da tela (B16): antes, a resposta "approved" do pedido A
    // podia chegar depois de abrir o B e a tela mostrava o B com os arquivos do A.
    const controller = new AbortController();
    const { signal } = controller;
    let timer = null;
    let attempts = 0;
    const maxAttempts = 12;

    setPollingStatus('Estamos verificando o pagamento sem você precisar fazer nada.');

    async function poll() {
      timer = null;
      if (signal.aborted) return;
      attempts += 1;

      if (attempts > maxAttempts) {
        setPollingStatus(
          'Pausamos a verificação automática. Clique em Atualizar quando quiser tentar de novo.',
        );
        return;
      }

      try {
        // Regra C2: a chamada mora em `src/services/downloads.js`.
        const { response, data } = await fetchOrderStatus({ orderId, email: orderEmail, signal });
        if (signal.aborted) return;

        if (response.ok && data.success && isSameOrder(data.order, orderId)) {
          const nextStatus = data?.order?.paymentStatus;

          if (nextStatus === 'approved') {
            setPollingStatus('Pagamento aprovado. Liberando seus arquivos…');
            setOrder(data.order);
            setStatus('Tudo certo. Seus arquivos estão liberados abaixo.');
            pushToast('Pagamento aprovado. Downloads liberados.', 'success');
            // Aprovação vista ao vivo nesta tela: é a compra acontecendo.
            settleApprovedOrder(data.order, {
              orderId,
              track: true,
              removePurchasedItems,
              pushToast,
            });
            return;
          }

          if (nextStatus === 'rejected' || nextStatus === 'cancelled') {
            forgetLastOrderIf(orderId);
            setPollingStatus('Recebemos o status final do pagamento.');
            setOrder(data.order);
            setStatus(
              'Não conseguimos confirmar este pagamento. Tente novamente em alguns minutos ou nos chame pelo e-mail.',
            );
            return;
          }
        }
      } catch (pollError) {
        if (signal.aborted) return;
        if (import.meta.env.DEV) {
          console.warn('[downloads] reconsulta falhou:', pollError.message);
        }
      }

      timer = setTimeout(poll, PENDING_POLL_INTERVAL_MS);
    }

    timer = setTimeout(poll, PENDING_POLL_INTERVAL_MS);

    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [
    orderId,
    orderEmail,
    paymentStatus,
    pushToast,
    removePurchasedItems,
    setOrder,
    setPollingStatus,
    setStatus,
  ]);
}

// Situação do pedido em português, como a cliente lê no histórico.
const PAYMENT_STATUS_LABELS = {
  approved: 'Aprovado',
  completed: 'Concluído',
  pending: 'Aguardando pagamento',
  in_process: 'Em análise',
  rejected: 'Recusado',
  cancelled: 'Cancelado',
  failed: 'Não concluído',
  refunded: 'Estornado',
  charged_back: 'Estornado',
};

const PAYMENT_STATUS_STYLES = {
  approved: 'bg-emerald-100 text-emerald-800',
  completed: 'bg-emerald-100 text-emerald-800',
  pending: 'bg-amber-100 text-amber-800',
  in_process: 'bg-amber-100 text-amber-800',
  refunded: 'bg-slate-200 text-slate-700',
  charged_back: 'bg-slate-200 text-slate-700',
};

function paymentStatusLabel(status) {
  return PAYMENT_STATUS_LABELS[String(status || '').toLowerCase()] || status || '—';
}

export function DownloadsPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const { pushToast } = useToast();
  const { customerSession } = useAuth();
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState('');
  const [order, setOrder] = useState(null);
  const [orders, setOrders] = useState([]);
  const [emailStatus, setEmailStatus] = useState('');
  const [searchingByEmail, setSearchingByEmail] = useState(false);
  const [orderError, setOrderError] = useState('');
  const [pollingStatus, setPollingStatus] = useState('');
  // E-mail digitado aqui para consultar um pedido sem login (LOJA-42). Fica em
  // estado, e não na URL, pelo mesmo motivo do POST do achado M6.
  const [typedEmail, setTypedEmail] = useState('');
  const [manualEmail, setManualEmail] = useState('');
  const [activeTab, setActiveTab] = useState(() =>
    new URLSearchParams(location.search).has('order') ? 'history' : 'products',
  );
  const refunds = useRefundRequests(Boolean(customerSession?.email));
  // Sem CartProvider (testes de tela isolada), a limpeza do carrinho só não acontece.
  const removePurchasedItems = useContext(CartContext)?.removePurchasedItems;
  // Requisição de carga do pedido em voo: o "Atualizar" e a troca de pedido
  // cancelam a anterior (B16).
  const loadControllerRef = useRef(null);

  const params = new URLSearchParams(location.search);
  const customerUid = String(customerSession?.uid || '');
  // Pedido lembrado pelo checkout, só se for DESTA conta (M37). Fixo por
  // conta: esquecê-lo ao ver o pedido aprovado não pode fechar a tela aberta.
  const rememberedOrderId = useMemo(() => readLastOrder(customerUid), [customerUid]);
  const orderId = params.get('order') || rememberedOrderId || '';
  // Volta da compra (M39): o checkout navega com `success=1`; a aba do Mercado
  // Pago volta pela `back_url` com os parâmetros dele. Só nesses casos o
  // pedido aprovado conta como compra para o analytics.
  const isPurchaseReturn =
    params.get('success') === '1' ||
    params.has('payment_id') ||
    params.has('collection_id') ||
    params.has('collection_status');
  // O e-mail é o segundo fator que autoriza a consulta do pedido, mas nunca
  // pode morar na URL: parâmetros aparecem no histórico, nos logs de acesso e
  // são lidos por scripts de analytics. O checkout exige conta, então vem da
  // sessão; links recebidos por e-mail sem login pedem a informação nesta tela.
  const orderEmail = (manualEmail || customerSession?.email || '').trim().toLowerCase();
  const orderEmailIsValid = EMAIL_RE.test(orderEmail);
  const hasSuccessFlag = params.get('success') === '1';
  const isLoggedIn = Boolean(customerSession?.email);

  const loadOrder = useCallback(
    async (signal) => {
      if (!orderId) {
        // Logado, o histórico está logo abaixo — mandar "entrar na conta" era
        // falso (LOJA-41). Deslogado, o convite para entrar já tem caixa
        // própria; repeti-lo aqui só duplicava a frase.
        setStatus(isLoggedIn ? 'Escolha um pedido no seu histórico abaixo.' : '');
        setOrder(null);
        setOrderError('');
        setLoading(false);
        return;
      }
      if (!orderEmail) {
        setStatus('Para consultar este pedido, informe abaixo o e-mail usado na compra.');
        setOrder(null);
        setOrderError('');
        setLoading(false);
        return;
      }
      if (!orderEmailIsValid) {
        setStatus('O e-mail informado não é válido. Confira e informe de novo abaixo.');
        setOrder(null);
        setOrderError('');
        setLoading(false);
        return;
      }

      setLoading(true);
      setStatus('Carregando as informações do seu pedido…');

      try {
        // POST com o e-mail no CORPO (achado M6) — a query string vazava PII por
        // access log/histórico/Referer.
        //
        // Já foi `fetch` cru: `apiRequest` criava o próprio AbortController e
        // SOBRESCREVIA o `signal` do chamador, o que desligaria o cancelamento
        // em troca de pedido/desmontagem. A causa foi corrigida na origem
        // (regra C1) — os dois sinais agora se COMPÕEM, então este caminho tem
        // timeout de 15s sem abrir mão do cancelamento.
        const { response, data } = await fetchOrderStatus({ orderId, email: orderEmail, signal });
        // Requisição substituída por outra (troca de pedido) ou desmontagem:
        // descarta o resultado para não sobrescrever o estado atual.
        if (signal?.aborted) return;

        if (!response.ok || !data.success) {
          // Pedido que não existe (ou não é deste e-mail): não fica lembrado
          // para ser consultado de novo a cada visita (M37).
          if (response.status === 404 || data?.error?.code === ERROR_CODES.ORDER_NOT_FOUND) {
            forgetLastOrderIf(orderId);
          }
          throw new Error(errorMessageOf(data) || 'Não foi possível verificar o pedido agora.');
        }
        // Resposta de outro pedido não vira "este pedido" (B16).
        if (!isSameOrder(data.order, orderId)) return;

        setOrder(data.order || null);
        setOrderError('');

        if (data.order?.paymentStatus === 'approved') {
          setStatus('Tudo certo. Seus arquivos estão liberados abaixo.');
          settleApprovedOrder(data.order, {
            orderId,
            track: isPurchaseReturn,
            removePurchasedItems,
            pushToast,
          });
        } else if (data.order?.paymentStatus === 'pending') {
          setStatus(
            'Estamos confirmando seu pagamento. Vamos liberar os arquivos assim que aprovar — sem necessidade de recarregar.',
          );
        } else {
          if (data.order?.paymentStatus) forgetLastOrderIf(orderId);
          setStatus(
            'Não conseguimos confirmar este pagamento. Tente novamente em alguns minutos ou nos chame pelo e-mail.',
          );
        }
      } catch (error) {
        if (error?.name === 'AbortError' || signal?.aborted) return;
        const message = error.message || 'Erro ao carregar downloads.';
        setStatus(message);
        setOrderError(message);
        pushToast(message, 'error');
        setOrder(null);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [
      orderId,
      orderEmail,
      orderEmailIsValid,
      isLoggedIn,
      isPurchaseReturn,
      pushToast,
      removePurchasedItems,
    ],
  );

  // Uma carga do pedido por vez (B16): a nova — troca de pedido ou o botão
  // "Atualizar" — cancela a que estiver em voo, e a resposta antiga não
  // sobrescreve o pedido aberto.
  function startLoadOrder() {
    loadControllerRef.current?.abort();
    const controller = new AbortController();
    loadControllerRef.current = controller;
    return controller;
  }

  useEffect(() => {
    loadControllerRef.current?.abort();
    const controller = new AbortController();
    loadControllerRef.current = controller;
    loadOrder(controller.signal);
    return () => loadControllerRef.current?.abort();
  }, [loadOrder]);

  // Troca de conta no mesmo navegador: o pedido lembrado da outra pessoa sai (M37).
  useEffect(() => {
    forgetLastOrderOfOthers(customerUid);
  }, [customerUid]);

  usePendingOrderPolling({
    orderId,
    orderEmail: orderEmailIsValid ? orderEmail : '',
    paymentStatus: order?.paymentStatus,
    setOrder,
    setStatus,
    setPollingStatus,
    pushToast,
    removePurchasedItems,
  });

  // Histórico de pedidos: SÓ os do cliente logado. O backend deriva o e-mail da
  // sessão (cookie HttpOnly) — não passamos e-mail arbitrário. `credentials`
  // envia o cookie de sessão. Em `apiRequest` (regra C1) desde que ele passou a
  // compor o `signal` do chamador com o do timeout.
  const loadMyOrders = useCallback(
    async (signal) => {
      if (!customerSession?.email) return;
      setSearchingByEmail(true);
      setEmailStatus('Carregando seus pedidos...');

      try {
        // Sessão expirada NÃO é exceção: é um estado da tela, com texto
        // próprio e caminho de volta para o login. O serviço faz essa
        // distinção.
        const { orders: meusPedidos, sessionExpired } = await fetchMyOrders({ signal });

        if (signal?.aborted) return;

        if (sessionExpired) {
          setOrders([]);
          setEmailStatus('Sua sessão expirou. Faça login novamente para ver seus pedidos.');
          return;
        }

        setOrders(meusPedidos);
        const produtos = countAvailableProducts(meusPedidos);
        setEmailStatus(
          produtos === 0
            ? 'Nenhum produto liberado ainda. Quando um pedido for aprovado, os arquivos aparecem aqui.'
            : `${produtos} ${produtos === 1 ? 'produto disponível' : 'produtos disponíveis'} para baixar.`,
        );
      } catch (error) {
        if (error?.name === 'AbortError' || signal?.aborted) return;
        setOrders([]);
        setEmailStatus(error.message || 'Erro ao buscar pedidos.');
      } finally {
        if (!signal?.aborted) setSearchingByEmail(false);
      }
    },
    [customerSession?.email],
  );

  useEffect(() => {
    if (!customerSession?.email) {
      setOrders([]);
      return undefined;
    }
    const controller = new AbortController();
    loadMyOrders(controller.signal);
    return () => controller.abort();
  }, [customerSession?.email, loadMyOrders]);

  function openOrder(orderCode, internalOrderId) {
    const id = orderCode || internalOrderId;
    if (!id) return;
    setActiveTab('history');
    navigate(`/downloads?order=${encodeURIComponent(id)}`);
  }

  function submitManualEmail(event) {
    event.preventDefault();
    const email = typedEmail.trim().toLowerCase();
    if (!EMAIL_RE.test(email)) {
      setStatus('Digite um e-mail válido, como seu@email.com.');
      return;
    }
    setManualEmail(email);
  }

  // Pede o e-mail quando há pedido e o e-mail que temos não serve (ausente ou
  // inválido). Também depois de o servidor não achar o par pedido+e-mail.
  const needsEmail = Boolean(orderId) && (!orderEmailIsValid || Boolean(orderError));

  // O pedido aberto, na lista da conta (a devolução só existe para pedido da conta).
  const openedEntry = orders.find(
    (entry) => String(entry.orderId || entry.internalOrderId) === String(orderId),
  );
  let statusStep = 0;
  if (order?.paymentStatus === 'approved') {
    statusStep = 2;
  } else if (order?.paymentStatus === 'pending' || pollingStatus) {
    statusStep = 1;
  }

  return (
    <Shell>
      <SEO
        title="Meus produtos"
        description="Acesse os arquivos dos seus pedidos aprovados a qualquer momento."
        pathname="/downloads"
        noindex
      />
      <section className="mx-auto max-w-4xl px-4 py-5 sm:py-8 lg:px-6">
        <header className="mb-4 sm:mb-6">
          <p className="text-xs font-bold uppercase tracking-widest text-brand-600">Pós-compra</p>
          {/* Mesmo nome do link do cabeçalho (LOJA-49). */}
          <h1 className="font-display text-2xl font-extrabold text-slate-900 sm:text-4xl">
            Meus produtos
          </h1>
          <p className="mt-2 text-sm text-slate-600">
            Seu histórico e seus arquivos em um só lugar.
          </p>
        </header>

        {customerSession?.email ? (
          <nav
            aria-label="Área do cliente"
            className="no-scrollbar -mx-4 mb-4 flex gap-2 overflow-x-auto px-4 py-1 sm:mx-0 sm:mb-5 sm:flex-wrap sm:px-0 sm:py-0"
          >
            <button
              type="button"
              aria-pressed={activeTab === 'products'}
              onClick={() => setActiveTab('products')}
              className={`min-h-[44px] shrink-0 whitespace-nowrap rounded-lg px-4 py-2 text-sm font-semibold ${activeTab === 'products' ? 'bg-brand-600 text-white' : 'bg-white text-slate-700 ring-1 ring-slate-200'}`}
            >
              Produtos
            </button>
            <button
              type="button"
              aria-pressed={activeTab === 'history'}
              onClick={() => setActiveTab('history')}
              className={`min-h-[44px] shrink-0 whitespace-nowrap rounded-lg px-4 py-2 text-sm font-semibold ${activeTab === 'history' ? 'bg-brand-600 text-white' : 'bg-white text-slate-700 ring-1 ring-slate-200'}`}
            >
              Histórico de pedidos
            </button>
            <button
              type="button"
              aria-pressed={activeTab === 'account'}
              onClick={() => setActiveTab('account')}
              className={`min-h-[44px] shrink-0 whitespace-nowrap rounded-lg px-4 py-2 text-sm font-semibold ${activeTab === 'account' ? 'bg-brand-600 text-white' : 'bg-white text-slate-700 ring-1 ring-slate-200'}`}
            >
              Minha conta
            </button>
          </nav>
        ) : null}

        {customerSession?.email && activeTab === 'account' ? (
          <article className="mb-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
            <h2 className="font-heading text-lg font-bold text-slate-900">Editar minha conta</h2>
            <AccountNameForm className="mt-1 max-w-md" submitLabel="Salvar alterações">
              <Link
                to={ROUTES.conta}
                className="inline-flex min-h-[44px] items-center text-sm font-semibold text-brand-700 hover:underline"
              >
                Privacidade e exclusão da conta
              </Link>
            </AccountNameForm>
          </article>
        ) : null}

        {customerSession?.email && activeTab === 'products' ? (
          <PurchasedProductsList
            orders={orders}
            loading={searchingByEmail}
            statusText={emailStatus}
            onRefresh={() => loadMyOrders()}
          />
        ) : null}

        {hasSuccessFlag ? (
          <article className="mb-4 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800 shadow-sm">
            <strong className="block font-bold">Pagamento confirmado.</strong>
            Seu pedido foi recebido. Se o status estiver aprovado, os botões de download aparecem
            abaixo.
          </article>
        ) : null}

        {(!customerSession?.email || activeTab === 'history') && (
          <article className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
            <div className="mb-4 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="font-heading text-lg font-bold text-slate-900">
                  {orderId ? `Pedido #${orderId}` : 'Nenhum pedido selecionado'}
                </h3>
                {status ? <p className="text-sm text-slate-500">{status}</p> : null}
              </div>
              {/* Sem pedido não há o que atualizar nem progresso a mostrar
                (LOJA-48): o stepper marcava "Processando" sem pedido nenhum. */}
              {orderId ? (
                <button
                  type="button"
                  onClick={() => loadOrder(startLoadOrder().signal)}
                  disabled={loading}
                  className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-60"
                >
                  <i className="bi bi-arrow-clockwise" aria-hidden="true" />
                  {loading ? 'Atualizando…' : 'Atualizar'}
                </button>
              ) : null}
            </div>

            {needsEmail ? (
              <form
                onSubmit={submitManualEmail}
                noValidate
                className="mb-4 flex flex-col gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:flex-row sm:items-end"
              >
                <div className="min-w-0 flex-1">
                  <label
                    htmlFor="downloads-order-email"
                    className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500"
                  >
                    E-mail usado na compra
                  </label>
                  <input
                    id="downloads-order-email"
                    type="email"
                    autoComplete="email"
                    inputMode="email"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    value={typedEmail}
                    onChange={(event) => setTypedEmail(event.target.value)}
                    placeholder="seu@email.com"
                    maxLength={254}
                    className="min-h-[44px] w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-base focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-100 sm:text-sm"
                  />
                </div>
                <button
                  type="submit"
                  className="min-h-[44px] rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700"
                >
                  Consultar pedido
                </button>
              </form>
            ) : null}

            {orderId ? (
              <StatusStepper
                activeStep={statusStep}
                // O `status` já aparece logo acima; repeti-lo aqui duplicava a
                // frase (LOJA-48). O stepper fica com o andamento da verificação.
                description={
                  pollingStatus ||
                  'Acompanhe a liberação em tempo real. Pode fechar a aba e voltar quando quiser.'
                }
                steps={[
                  { label: 'Processando', description: 'Validando a cobrança.' },
                  { label: 'Confirmando', description: 'Organizando os links.' },
                  { label: 'Liberado', description: 'Acesso pronto.' },
                ]}
              />
            ) : null}

            {customerSession?.email ? (
              <div className="mt-5">
                {searchingByEmail ? (
                  <p className="text-xs text-slate-500">Carregando seus pedidos…</p>
                ) : null}
                {!searchingByEmail && orders.length === 0 ? (
                  <p className="text-sm text-slate-500">Você ainda não fez nenhum pedido.</p>
                ) : null}
              </div>
            ) : (
              <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-4">
                <p className="text-sm text-slate-700">
                  Para ver o histórico dos seus pedidos e baixar os arquivos, entre na sua conta.
                </p>
                <Link
                  to={`${ROUTES.login}?redirect=${ROUTES.downloads}`}
                  className="mt-3 inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-brand-600 px-5 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-brand-700"
                >
                  <i className="bi bi-box-arrow-in-right" aria-hidden="true" /> Entrar
                </Link>
              </div>
            )}

            {orderError ? (
              <div className="mt-5 rounded-xl border border-rose-200 bg-rose-50 p-4">
                <strong className="block text-sm font-bold text-rose-800">
                  Falha ao carregar pedido
                </strong>
                <p className="mt-1 text-xs text-rose-700/80">{orderError}</p>
              </div>
            ) : null}

            {/* Estado de espera: pedido encontrado mas ainda não aprovado.
              Combinamos um aviso suave com skeletons que ancoram o usuário
              no layout que vai aparecer assim que o pagamento confirmar. */}
            {order && order.paymentStatus === 'pending' ? (
              <div className="mt-5 space-y-3">
                <p className="rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-800 ring-1 ring-amber-200">
                  <i className="bi bi-hourglass-split mr-1.5" aria-hidden="true" />
                  Pagamento ainda em análise. Você não precisa fazer nada — assim que confirmar,
                  seus arquivos aparecem aqui.
                </p>
                <SkeletonDownloadList count={Math.max(1, (order.items || []).length || 2)} />
              </div>
            ) : null}

            {order && order.paymentStatus !== 'approved' && order.paymentStatus !== 'pending' ? (
              <p className="mt-5 rounded-xl bg-rose-50 px-3 py-2.5 text-sm text-rose-800 ring-1 ring-rose-200">
                <i className="bi bi-x-octagon mr-1.5" aria-hidden="true" />
                Este pedido não foi aprovado. Se já tentou pagar e o valor foi cobrado, nos chame
                por e-mail que verificamos.
              </p>
            ) : null}

            {/* Carga inicial com orderId conhecido: skeleton enquanto o backend responde. */}
            {loading && orderId && !order ? (
              <div className="mt-5 space-y-2">
                <h4 className="mb-2 text-sm font-bold uppercase tracking-wide text-slate-600">
                  Arquivos disponíveis
                </h4>
                <SkeletonDownloadList count={2} />
              </div>
            ) : null}

            {orders.length > 0 ? (
              <div className="mt-5">
                <h4 className="mb-2 text-sm font-bold uppercase tracking-wide text-slate-600">
                  Histórico de pedidos
                </h4>
                <ul className="flex flex-col gap-2">
                  {orders.map((entry) => {
                    const code = entry.orderId || entry.internalOrderId;
                    const refund = refunds.requestFor(entry.internalOrderId);
                    const isOpen = String(code) === String(orderId);
                    const itemCount = (entry.items || []).length;
                    const paymentStatus = entry.paymentStatus || entry.status;
                    return (
                      <li key={`${entry.orderId}-${entry.internalOrderId || ''}`}>
                        {/* A linha inteira abre o pedido: um alvo só, sem botões soltos. */}
                        <button
                          type="button"
                          aria-label={`Abrir pedido ${code}`}
                          aria-current={isOpen ? 'true' : undefined}
                          onClick={() => openOrder(entry.orderId, entry.internalOrderId)}
                          className={`grid min-h-[56px] w-full grid-cols-[1fr_auto] items-center gap-x-2 gap-y-1.5 rounded-xl px-3 py-3 text-left transition sm:flex sm:gap-3 ${
                            isOpen
                              ? 'bg-brand-50 ring-1 ring-brand-200'
                              : 'bg-slate-50 hover:bg-slate-100'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <strong className="block text-sm text-slate-900">Pedido #{code}</strong>
                            <span className="block text-xs text-slate-500">
                              {entry.createdAt ? `${formatDate(entry.createdAt)} · ` : ''}
                              {itemCount} {itemCount === 1 ? 'item' : 'itens'} ·{' '}
                              {formatPrice(entry.totalAmount)}
                            </span>
                            {refund ? (
                              <span className="mt-1 block text-xs font-semibold text-violet-700">
                                Devolução {REFUND_STATUS_LABELS[refund.status] || refund.status}
                              </span>
                            ) : null}
                          </div>
                          <span
                            className={`col-start-1 row-start-2 shrink-0 justify-self-start rounded-full px-2.5 py-1 text-[11px] font-bold ${
                              PAYMENT_STATUS_STYLES[String(paymentStatus || '').toLowerCase()] ||
                              'bg-rose-100 text-rose-800'
                            }`}
                          >
                            {paymentStatusLabel(paymentStatus)}
                          </span>
                          <i
                            className="bi bi-chevron-right col-start-2 row-span-2 row-start-1 shrink-0 text-slate-400"
                            aria-hidden="true"
                          />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            {/* Devolução: dentro do pedido aberto, não na lista. */}
            {openedEntry && customerSession?.email && order?.paymentStatus === 'approved' ? (
              <RefundSection
                orderCode={openedEntry.orderId}
                internalOrderId={openedEntry.internalOrderId}
                refunds={refunds}
              />
            ) : null}

            {order?.paymentStatus === 'approved' ? (
              <div className="mt-5">
                <h4 className="mb-2 text-sm font-bold uppercase tracking-wide text-slate-600">
                  Arquivos disponíveis
                </h4>
                {(order.downloadTokens || []).length === 0 ? (
                  <div className="space-y-3">
                    <p className="rounded-xl bg-sky-50 px-3 py-2.5 text-sm text-sky-800 ring-1 ring-sky-200">
                      <i className="bi bi-arrow-clockwise mr-1.5" aria-hidden="true" />
                      Tudo certo com o pagamento — estamos preparando os arquivos. Em alguns
                      segundos clique em Atualizar.
                    </p>
                    <SkeletonDownloadList count={Math.max(1, (order.items || []).length || 1)} />
                  </div>
                ) : (
                  <>
                    <ul className="flex flex-col gap-2">
                      {(order.downloadTokens || []).map((item) => (
                        <li
                          key={item.token}
                          className="flex flex-col gap-2.5 rounded-xl bg-gradient-to-br from-brand-50 to-white p-3 ring-1 ring-brand-100 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="min-w-0">
                            <strong className="block text-sm text-slate-800">
                              {item.productName || `Produto ${item.productId}`}
                            </strong>
                            <p className="text-xs text-slate-500">
                              Token vinculado ao pedido aprovado.
                            </p>
                          </div>
                          {/* `available === false` = o servidor não reemitiu o link
                            (a reemissão falhou). Um "Baixar" aqui daria 401. */}
                          {item.available === false ? (
                            <span className="text-xs font-semibold text-slate-500">
                              Limite de downloads atingido — fale conosco
                            </span>
                          ) : (
                            <a
                              href={buildDownloadUrl(item.token)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex min-h-[48px] shrink-0 items-center justify-center gap-2 rounded-lg bg-brand-600 px-5 py-2 text-base font-semibold text-white shadow-sm transition hover:bg-brand-700 active:bg-brand-800 sm:min-h-[40px] sm:text-sm"
                            >
                              <i className="bi bi-download" aria-hidden="true" /> Baixar
                            </a>
                          )}
                        </li>
                      ))}
                    </ul>
                    <p className="mt-2 text-xs text-slate-500">
                      Seu acesso é vitalício: os links não vencem. Cada link é de uso único; se um
                      download não abrir ou o link já tiver sido usado, clique em{' '}
                      <strong>Atualizar</strong> acima para gerar novos links — ou nos chame por
                      e-mail.
                    </p>
                  </>
                )}
              </div>
            ) : null}

            <div className="mt-6 flex flex-wrap gap-2">
              <Link
                to={ROUTES.produtos}
                className="inline-flex min-h-[44px] items-center rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
              >
                Voltar para produtos
              </Link>
              <Link
                to={ROUTES.checkout}
                className="inline-flex min-h-[44px] items-center rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
              >
                Ir para checkout
              </Link>
            </div>
          </article>
        )}
      </section>
    </Shell>
  );
}
