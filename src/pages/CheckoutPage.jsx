import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { GoogleLogo } from '../components/GoogleLogo';
import { CartPriceNotice } from '../components/CartDrawer';
import { CouponField } from '../components/CouponField';
import { SEO } from '../components/SEO';
import { Shell } from '../components/Shell';
import { StatusStepper } from '../components/StatusStepper';
import { useAuth } from '../hooks/useAuth';
import { useCart } from '../hooks/useCart';
import { useToast } from '../hooks/useToast';
import { captureAbandonedCart, createPayment, verifyPayment } from '../services/checkout';
import { formatPrice } from '../utils/currency';
import { cartSignatureOf } from '../utils/cart-storage';
import { buildCartPayload, getAttributionPayload, trackEvent } from '../utils/analytics';
import { getSessionId } from '../utils/attribution';
import { readLastOrder, rememberLastOrder } from '../utils/last-order';
import { ROUTES } from '../constants/routes';
import { ERROR_CODES } from '../constants/error-codes';
import { isStrongPassword } from '../constants/password-policy';

// Debounce da captura de carrinho abandonado ao digitar o e-mail.
const ABANDONED_CART_DEBOUNCE_MS = 1500;
// Polling de confirmação do pagamento: 150 tentativas, 4s entre o FIM de uma
// consulta e o início da próxima (≈ 10 minutos ou um pouco mais).
const PAYMENT_POLL_INTERVAL_MS = 4000;
const PAYMENT_POLL_MAX_ATTEMPTS = 150;
// Backoff ao receber 429. Num IP compartilhado — escola, lan house, CGNAT de
// operadora móvel, que é o cenário típico do público deste catálogo — o
// servidor pode legitimamente pedir uma pausa. A resposta certa é DESACELERAR,
// nunca desistir: o cliente já pagou e esta tela é o único lugar onde ele
// acompanha a confirmação. Piso de 15s para não reentrar no limite no tique
// seguinte (loop de 429); teto de 5min para a espera continuar sendo espera.
const PAYMENT_POLL_BACKOFF_MIN_MS = 15000;
const PAYMENT_POLL_BACKOFF_MAX_MS = 300000;

/**
 * Quanto esperar depois de um 429.
 *
 * Prioriza `retryAfterSeconds` do envelope do projeto e só então o header
 * Retry-After — e não o contrário — porque o header NÃO atravessa CORS sem
 * `Access-Control-Expose-Headers` (em dev o front fala com localhost:3000, que
 * é outra origem). O corpo sempre chega. O header aceita segundos ou data HTTP
 * (RFC 9110 permite as duas formas).
 */
function readRetryAfterMs(response, data, { minMs, maxMs }) {
  const fromBody = Number(data?.retryAfterSeconds);
  let seconds = Number.isFinite(fromBody) && fromBody > 0 ? fromBody : 0;

  if (!seconds) {
    const header = response?.headers?.get?.('Retry-After');
    const asNumber = Number(header);
    if (Number.isFinite(asNumber) && asNumber > 0) {
      seconds = asNumber;
    } else if (header) {
      const asDate = Date.parse(header);
      if (Number.isFinite(asDate)) seconds = (asDate - Date.now()) / 1000;
    }
  }

  // Clamp nos dois lados: sem piso, um Retry-After curto (ou ausente) reentra
  // no limite imediatamente; sem teto, um valor absurdo — ou o relógio do
  // cliente adiantado, no caso da forma de data — congelaria a tela.
  return Math.min(Math.max(seconds * 1000, minMs), maxMs);
}

/**
 * Volta do Mercado Pago pelas `back_urls` (lib/mercadopago-config.js):
 * `?status=failure|pending&order=…`. O MP também acrescenta os próprios
 * parâmetros (`collection_status`, `external_reference`), usados como reserva.
 * Antes a página ignorava a query e a volta de um pagamento recusado era
 * idêntica a um checkout novo, sem aviso nenhum (LOJA-38).
 */
function readPaymentReturn(search) {
  const params = new URLSearchParams(search);
  const raw = String(params.get('status') || params.get('collection_status') || '')
    .trim()
    .toLowerCase();
  let status = '';
  if (['failure', 'rejected', 'cancelled', 'null'].includes(raw)) status = 'failure';
  else if (['pending', 'in_process'].includes(raw)) status = 'pending';
  const orderId = String(params.get('order') || params.get('external_reference') || '').trim();
  return { status, orderId };
}

export function CheckoutPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { customerSession, loginCustomerGoogle, registerCustomer, setCustomerSession } = useAuth();
  const {
    cart,
    total,
    removeFromCart,
    clearCart,
    applyQuote,
    revalidateCart,
    priceNotice,
    dismissPriceNotice,
  } = useCart();
  // Logado, o pedido é da conta: o e-mail vem da sessão e não é editável
  // (LOJA-40). O backend faz o mesmo com o cookie — isto só alinha a tela.
  const accountEmail = String(customerSession?.email || '').trim();
  const paymentReturn = useMemo(() => readPaymentReturn(location.search), [location.search]);
  const { pushToast } = useToast();
  const [status, setStatus] = useState('');
  // Tom do status para diferenciar erro (vermelho) de sucesso/info.
  const [statusTone, setStatusTone] = useState('info');
  const [processing, setProcessing] = useState(false);
  const [pendingOrderId, setPendingOrderId] = useState('');
  const [pendingOrderEmail, setPendingOrderEmail] = useState('');
  const [appliedCoupon, setAppliedCoupon] = useState(null);
  const [googleLoading, setGoogleLoading] = useState(false);
  // URL da cobrança gerada — mantida em estado para renderizar SEMPRE um
  // link visível "Abrir pagamento" (fallback quando o popup é bloqueado no
  // iOS/Safari e o window.open não abre).
  const [paymentUrl, setPaymentUrl] = useState('');
  // Uma tentativa foi recusada, mas a preferência continua aberta no Mercado
  // Pago: a cliente pode pagar com outro cartão ou Pix na mesma aba (M32).
  const [paymentFailed, setPaymentFailed] = useState(false);
  // A sessão provisória do checkout venceu (M34): a tela volta a oferecer login.
  const [sessionExpired, setSessionExpired] = useState(false);
  // Cada envio ganha um número (B17). Resposta de uma tentativa que não é mais
  // a atual — a tela saiu, ou outro envio começou — é descartada, e nunca
  // reabre o Mercado Pago.
  const attemptRef = useRef(0);
  const createControllerRef = useRef(null);
  const {
    formState: { errors },
    handleSubmit,
    register,
    setValue,
    watch,
  } = useForm({
    defaultValues: {
      email: customerSession?.email || '',
      name: customerSession?.name || '',
    },
    mode: 'onSubmit',
  });

  const watchedEmail = watch('email');

  // Captura de e-mail para carrinho abandonado: debounce 1.5s; só
  // dispara se email é válido e cart tem itens. Falha silenciosamente.
  useEffect(() => {
    if (!cart.length) return undefined;
    const email = (watchedEmail || '').trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return undefined;

    const timeoutId = setTimeout(() => {
      // Regra C2: a chamada mora em `src/services/checkout.js`, que já engole
      // a falha — captura de marketing não pode quebrar o checkout.
      captureAbandonedCart({
        email,
        sessionId: getSessionId(),
        items: cart.map((item) => ({
          productId: String(item.id),
          name: item.name,
          price: Number(item.price || 0),
          quantity: Number(item.quantity || 1),
        })),
        attribution: getAttributionPayload(),
      });
    }, ABANDONED_CART_DEBOUNCE_MS);

    return () => clearTimeout(timeoutId);
  }, [watchedEmail, cart]);

  useEffect(() => {
    if (customerSession?.email) {
      setValue('email', customerSession.email, { shouldValidate: true });
    }
    if (customerSession?.name) {
      setValue('name', customerSession.name, { shouldValidate: true });
    }
  }, [customerSession, setValue]);

  // O desconto do cupom só vale para o carrinho EXATO sobre o qual o servidor o
  // calculou: mesmos itens, quantidades E preços. Mudou qualquer um (item
  // removido, preço revalidado), o cupom sai — para o valor exibido não
  // divergir do que será cobrado em create-payment (CROSS-03/CROSS-06).
  // Derivado, e não só limpo por efeito, para nunca haver um render com o
  // desconto velho na tela.
  const cartSignature = useMemo(() => cartSignatureOf(cart), [cart]);
  const activeCoupon =
    appliedCoupon && appliedCoupon.cartSignature === cartSignature ? appliedCoupon : null;
  useEffect(() => {
    if (appliedCoupon && appliedCoupon.cartSignature !== cartSignature) {
      setAppliedCoupon(null);
    }
  }, [appliedCoupon, cartSignature]);

  // Confere preço e disponibilidade no servidor ao abrir o checkout (CROSS-03):
  // o carrinho guarda o preço do "Adicionar", e o painel pode tê-lo mudado.
  useEffect(() => {
    revalidateCart?.();
    // Uma vez por montagem; o submit revalida de novo antes de cobrar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A prévia do cupom devolve os preços do servidor que usou. Se divergem do
  // carrinho, o carrinho é atualizado ANTES de o cupom valer — e o cupom fica
  // amarrado ao carrinho já atualizado.
  function handleCouponApplied(coupon) {
    const synced = applyQuote && coupon.items?.length ? applyQuote(coupon.items).cart : cart;
    setAppliedCoupon({ ...coupon, cartSignature: cartSignatureOf(synced) });
  }

  useEffect(() => {
    if (!cart.length) return;
    trackEvent('begin_checkout', buildCartPayload(cart, total));
    // Disparar uma vez por mount com carrinho preenchido — guarda mais
    // fiel ao significado do evento canônico do GA4.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!pendingOrderId) return undefined;

    // Uma consulta por vez (B18): o próximo tique só é agendado DEPOIS de a
    // consulta atual responder. Com o antigo `setInterval` de 4s e um `await`
    // dentro, uma rede lenta (3G, cold start) empilhava consultas, e duas
    // aprovações próximas duplicavam o toast e a navegação. O AbortController
    // cancela a consulta em voo ao sair da tela ou trocar de pedido.
    const controller = new AbortController();
    const { signal } = controller;
    let timer = null;
    let attempts = 0;
    // Piso do backoff, que sobe a cada 429 consecutivo e volta ao mínimo na
    // primeira resposta boa.
    let backoffFloorMs = PAYMENT_POLL_BACKOFF_MIN_MS;
    // A recusa já foi anunciada? O aviso (e o toast) sai uma vez, não a cada 4s.
    let failureShown = false;
    const maxAttempts = PAYMENT_POLL_MAX_ATTEMPTS;

    const schedule = (delayMs) => {
      if (!signal.aborted) timer = setTimeout(poll, delayMs);
    };

    async function poll() {
      timer = null;
      if (signal.aborted) return;
      attempts += 1;

      if (attempts > maxAttempts) {
        setProcessing(false);
        setPendingOrderId('');
        setPendingOrderEmail('');
        setPaymentUrl('');
        setPaymentFailed(false);
        setStatusTone('info');
        setStatus(
          'Demorou mais do que esperávamos para confirmar. Você pode acompanhar a qualquer momento em Meus produtos — ninguém perde o pedido.',
        );
        return;
      }

      let nextDelayMs = PAYMENT_POLL_INTERVAL_MS;
      try {
        // A `response` vem junto do corpo de propósito: este laço precisa
        // distinguir 429 — que é o servidor pedindo ritmo, não falha — para
        // aplicar backoff sem limpar o pedido pendente.
        const { response, data: verifyData } = await verifyPayment({
          orderId: pendingOrderId,
          email: pendingOrderEmail,
          signal,
        });
        if (signal.aborted) return;

        // 429 NÃO é erro nem resposta final: é o servidor pedindo ritmo. Nada
        // de limpar pendingOrderId nem de mostrar falha — o pedido segue vivo
        // e o pagamento pode ser aprovado na próxima consulta. A espera do
        // backoff não gasta tentativa: estica o relógio do polling em vez de
        // encerrar a espera.
        if (response?.status === 429) {
          nextDelayMs = readRetryAfterMs(response, verifyData, {
            minMs: backoffFloorMs,
            maxMs: PAYMENT_POLL_BACKOFF_MAX_MS,
          });
          backoffFloorMs = Math.min(backoffFloorMs * 2, PAYMENT_POLL_BACKOFF_MAX_MS);
          if (!failureShown) {
            setStatusTone('info');
            setStatus(
              'Muita gente confirmando pagamento agora. Continuamos verificando o seu — só um pouco mais devagar. Pode deixar esta tela aberta.',
            );
          }
        } else {
          // Resposta boa: desfaz a escada do backoff.
          backoffFloorMs = PAYMENT_POLL_BACKOFF_MIN_MS;
          const paymentStatus = verifyData?.order?.paymentStatus;

          if (paymentStatus === 'approved') {
            // Aborta já: nenhuma resposta atrasada repete toast ou navegação.
            controller.abort();
            clearCart();
            setProcessing(false);
            setPendingOrderId('');
            setPendingOrderEmail('');
            setPaymentUrl('');
            setPaymentFailed(false);
            setStatusTone('success');
            pushToast('Pagamento aprovado.', 'success');
            setStatus('Tudo certo! Pagamento aprovado. Levando você para a área de downloads…');
            navigate(`${ROUTES.downloads}?order=${encodeURIComponent(pendingOrderId)}&success=1`);
            return;
          }

          // Recusa NÃO é final no Checkout Pro (M32): a cliente pode tentar
          // outro cartão ou Pix na mesma aba do Mercado Pago, e o pedido ainda
          // ser aprovado (o webhook aceita rejected → approved). O polling e o
          // link continuam; a saída é o botão "Começar novo pedido".
          if (paymentStatus === 'rejected' || paymentStatus === 'cancelled') {
            if (!failureShown) {
              failureShown = true;
              setPaymentFailed(true);
              setStatusTone('error');
              setStatus(
                'O pagamento não foi aprovado. Tente outro cartão ou Pix na aba do Mercado Pago — confirmamos aqui.',
              );
              pushToast('Pagamento não aprovado. Dá para tentar de novo.', 'warning');
            }
          } else if (failureShown) {
            // Nova tentativa em análise depois da recusa: volta a esperar.
            failureShown = false;
            setPaymentFailed(false);
            setStatusTone('info');
            setStatus(
              'Aguardando confirmação do pagamento. Vamos te avisar aqui assim que aprovar.',
            );
          }
        }
      } catch (pollError) {
        if (signal.aborted) return;
        if (import.meta.env.DEV) {
          console.warn('[checkout] verify-payment falhou, tentando novamente:', pollError.message);
        }
      }

      schedule(nextDelayMs);
    }

    schedule(PAYMENT_POLL_INTERVAL_MS);

    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [pendingOrderId, pendingOrderEmail, clearCart, navigate, pushToast]);

  // Saiu da tela no meio da criação do pagamento (B17): a resposta atrasada
  // é descartada e não abre o Mercado Pago por cima de outra página.
  useEffect(
    () => () => {
      attemptRef.current += 1;
      createControllerRef.current?.abort();
    },
    [],
  );

  // Pelo tom, e não pelo texto: a mensagem de recusa ("não foi aprovado")
  // também contém "aprovado" e acendia o passo "Liberado" (M32).
  const statusStep = useMemo(() => {
    if (statusTone === 'success') return 2;
    if (pendingOrderId) return 1;
    return 0;
  }, [pendingOrderId, statusTone]);

  const stepperDescription = useMemo(() => {
    if (paymentFailed) {
      return 'O Mercado Pago recusou a tentativa. Você pode pagar de novo na mesma cobrança, pelo botão "Abrir pagamento".';
    }

    if (processing) {
      return 'Estamos preparando seu pagamento. Se a cobrança não abrir sozinha, use o botão "Abrir pagamento".';
    }

    if (status.includes('Aguardando')) {
      return 'Acompanhando a confirmação do pagamento em tempo real. Se a cobrança não abriu, use o botão "Abrir pagamento".';
    }

    if (statusTone === 'success') {
      return 'Pagamento confirmado. Os próximos passos já estão liberados.';
    }

    return 'Preencha seus dados e avance para o pagamento.';
  }, [paymentFailed, processing, status, statusTone]);

  async function onSubmit(formData) {
    const name = formData.name.trim();
    const email = accountEmail || formData.email.trim();

    if (!cart.length) {
      setStatusTone('error');
      setStatus('Seu carrinho está vazio. Volte ao catálogo para escolher seus materiais.');
      return;
    }

    const attempt = attemptRef.current + 1;
    attemptRef.current = attempt;
    const isCurrentAttempt = () => attemptRef.current === attempt;

    setProcessing(true);
    setSessionExpired(false);
    setPaymentFailed(false);
    setStatusTone('info');
    setPaymentUrl('');
    setStatus('Estamos preparando seu pagamento…');

    // Última conferência de preço antes de cobrar (CROSS-03). Se algo mudou, a
    // cobrança NÃO sai: a pessoa vê o total novo e confirma de novo. Sem rede
    // (`ok: false`) segue — quem cobra é o servidor, com o preço de lá.
    const checked = revalidateCart
      ? await revalidateCart()
      : { ok: false, cart, changed: [], removed: [] };
    if (!isCurrentAttempt()) return;
    if (checked.ok && (checked.changed.length > 0 || checked.removed.length > 0)) {
      setProcessing(false);
      setStatusTone('error');
      setStatus(
        checked.cart.length === 0
          ? 'Os itens do seu carrinho não estão mais disponíveis.'
          : 'O carrinho foi atualizado com os preços de agora. Confira o novo total e clique em "Ir para pagamento" de novo.',
      );
      return;
    }
    const itemsToCharge = checked.ok ? checked.cart : cart;
    // Dono do pedido lembrado no navegador (M37): a conta logada ou a recém-criada.
    let buyerUid = String(customerSession?.uid || '');
    const controller = new AbortController();

    try {
      if (!customerSession?.email) {
        const registration = await registerCustomer({
          name,
          email,
          password: formData.password,
          source: 'checkout',
        });
        if (!isCurrentAttempt()) return;
        setValue('password', '');
        if (registration?.verificationRequired) {
          setProcessing(false);
          setStatusTone('info');
          setStatus(
            'Conta criada. Confirme seu e-mail e entre na conta para continuar o pagamento.',
          );
          return;
        }
        if (!registration?.user?.email) {
          throw new Error('Não foi possível iniciar sua sessão. Entre na conta para continuar.');
        }
        buyerUid = String(registration.user.uid || '');
      }
      const payload = {
        items: itemsToCharge.map((item) => ({ productId: item.id, quantity: item.quantity || 1 })),
        customer: { name, email },
        attribution: getAttributionPayload(),
        couponCode: activeCoupon?.code || null,
        // O formulário só chega aqui com a caixa marcada (required no register).
        acceptedDownloadTerms: formData.acceptedDownloadTerms === true,
      };

      // O serviço já valida o envelope e a presença da URL de pagamento — sem
      // isso, `undefined` viajava até o `window.open` e o navegador abria uma
      // aba em branco, sem nenhum erro na tela.
      createControllerRef.current = controller;
      const { orderId: novoPedido, paymentUrl: nextPaymentUrl } = await createPayment(payload, {
        signal: controller.signal,
      });
      // A tela saiu (ou outro envio começou) enquanto o pedido era criado:
      // nada de abrir o Mercado Pago nem de assumir este pedido (B17).
      if (!isCurrentAttempt()) return;

      // Só o código, e amarrado à conta (M37): o e-mail do pedido é o da conta
      // (a sessão o traz de volta em /downloads), e outra pessoa no mesmo
      // navegador não herda o pedido.
      rememberLastOrder(novoPedido, buyerUid);

      // Guarda a URL para o botão de fallback e tenta abrir o popup. Em iOS/
      // Safari o popup pode ser bloqueado — por isso o link fica sempre visível.
      setPaymentUrl(nextPaymentUrl);
      window.open(nextPaymentUrl, '_blank', 'noopener,noreferrer');
      pushToast('Pagamento gerado. Estamos aguardando a confirmação.', 'info');
      setStatusTone('info');
      setStatus(
        'Aguardando confirmação do pagamento. Use o botão "Abrir pagamento" caso a cobrança não tenha aberto — vamos te avisar aqui assim que aprovar.',
      );
      setPendingOrderEmail(email);
      setPendingOrderId(novoPedido);
    } catch (submitError) {
      // Tentativa abandonada (tela fechada, outro envio): ninguém espera resposta.
      if (!isCurrentAttempt() || submitError?.name === 'AbortError') return;
      setProcessing(false);
      setStatusTone('error');

      // A sessão provisória do checkout (1h) venceu, ou a conta sumiu (M34).
      // Sem isto a tela seguia em "Comprando como…", sem senha, Google nem
      // "Já tenho conta", e cada clique repetia o mesmo 401.
      if (submitError?.code === ERROR_CODES.CUSTOMER_SESSION_INVALID) {
        setCustomerSession?.(null);
        setSessionExpired(true);
        setStatus(
          'Sua sessão expirou. Entre na conta para continuar. Se ainda não confirmou o e-mail, use o link que enviamos antes de entrar.',
        );
        pushToast('Sua sessão expirou. Entre de novo para pagar.', 'warning');
        return;
      }

      const message = submitError.message || 'Erro ao processar checkout.';
      setStatus(message);
      pushToast(message, 'error');
    } finally {
      if (createControllerRef.current === controller) createControllerRef.current = null;
    }
  }

  // text-base (16px) no mobile evita o zoom automático do iOS ao focar o input;
  // sm:text-sm mantém o visual compacto no desktop.
  const inputClass =
    'w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-base sm:text-sm transition focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-100 disabled:bg-slate-50 disabled:text-slate-500';
  const errorInputClass = 'border-rose-300 focus:border-rose-500 focus:ring-rose-100';

  // Cancela a espera de confirmação: zera o pedido pendente e reabilita o form
  // para o cliente revisar os dados e tentar novamente sem perder o carrinho.
  // Só aparece DEPOIS de o pedido existir (B17): cancelar no meio da criação
  // deixava o pedido e a reserva de cupom órfãos, e a resposta atrasada ainda
  // reabria o Mercado Pago.
  function cancelProcessing() {
    attemptRef.current += 1;
    setProcessing(false);
    setPendingOrderId('');
    setPendingOrderEmail('');
    setPaymentUrl('');
    setPaymentFailed(false);
    setStatusTone('info');
    setStatus('Você pode revisar seus dados e tentar de novo. Seu carrinho continua salvo.');
  }

  const discount = activeCoupon?.discount || 0;
  const displayTotal = Math.max(0, total - discount);
  // Pedido da volta do MP: só o desta conta (M37) — num computador
  // compartilhado, o pedido lembrado pode ser de outra pessoa.
  const returnOrderId =
    paymentReturn.orderId || (paymentReturn.status ? readLastOrder(customerSession?.uid) : '');

  async function onGoogleSignIn() {
    setGoogleLoading(true);
    try {
      await loginCustomerGoogle('/checkout');
      // O fluxo OAuth redireciona; o estado de loading fica até a navegação
    } catch (err) {
      setGoogleLoading(false);
      pushToast(err?.message || 'Não foi possível entrar com Google.', 'error');
    }
  }

  return (
    <Shell>
      <SEO
        title="Finalizar compra"
        description="Conclua sua compra com pagamento seguro e download imediato dos materiais educativos."
        pathname="/checkout"
        noindex
      />
      <section className="mx-auto max-w-6xl px-4 py-5 sm:py-8 lg:px-6">
        <div className="grid gap-4 sm:gap-6 lg:grid-cols-[1fr_1.2fr]">
          {/* RESUMO */}
          <article className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
            <header className="mb-4 flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-bold uppercase tracking-widest text-brand-600">
                  Resumo do Pedido
                </p>
                <h3 className="font-heading text-lg font-bold text-slate-900">Seu Carrinho</h3>
              </div>
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 ring-1 ring-emerald-200">
                <i className="bi bi-shield-check" /> Seguro
              </span>
            </header>

            <CartPriceNotice notice={priceNotice} onDismiss={dismissPriceNotice} className="mb-3" />

            {cart.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50/60 px-4 py-6 text-center text-sm text-slate-500">
                <p>Seu carrinho está vazio.</p>
                <Link
                  to={ROUTES.produtos}
                  className="mt-3 inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-brand-600 px-5 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-brand-700"
                >
                  <i className="bi bi-bag" aria-hidden="true" /> Ver produtos
                </Link>
              </div>
            ) : (
              <ul className="flex flex-col gap-2">
                {cart.map((item) => (
                  <li
                    key={item.id}
                    className="flex items-center gap-3 rounded-xl bg-slate-50 px-3 py-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <strong className="line-clamp-2 text-sm text-slate-800">{item.name}</strong>
                      <span className="text-xs font-semibold text-brand-700">
                        {formatPrice(item.price)}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeFromCart(item.id)}
                      aria-label={`Remover ${item.name}`}
                      className="inline-flex min-h-[40px] shrink-0 items-center rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-rose-50 hover:text-rose-700"
                    >
                      Remover
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <div className="mt-5">
              <CouponField
                cart={cart.map((item) => ({ ...item, categoryId: item.categoryId || null }))}
                applied={activeCoupon}
                onApply={handleCouponApplied}
                onClear={() => setAppliedCoupon(null)}
                disabled={processing}
              />
            </div>

            <div className="mt-4 rounded-xl bg-gradient-to-br from-brand-50 to-white p-4 ring-1 ring-brand-100">
              {discount > 0 ? (
                <>
                  <div className="mb-1 flex items-baseline justify-between text-sm text-slate-500">
                    <span>Subtotal</span>
                    <span>{formatPrice(total)}</span>
                  </div>
                  <div className="mb-2 flex items-baseline justify-between text-sm text-emerald-700">
                    <span>Desconto</span>
                    <span>−{formatPrice(discount)}</span>
                  </div>
                </>
              ) : null}
              <div className="flex items-baseline justify-between">
                <span className="text-sm font-semibold text-slate-600">Total</span>
                <strong className="font-display text-2xl font-bold text-brand-700">
                  {formatPrice(displayTotal)}
                </strong>
              </div>
            </div>

            <p className="mt-3 text-xs text-slate-500">
              Após a aprovação, seus arquivos ficam disponíveis automaticamente na área de
              downloads.
            </p>
          </article>

          {/* PAGAMENTO */}
          <article className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
            <header>
              <p className="text-xs font-bold uppercase tracking-widest text-brand-600">
                Finalização segura
              </p>
              <h3 className="font-heading text-lg font-bold text-slate-900">
                Dados para pagamento
              </h3>
            </header>

            {paymentReturn.status === 'failure' && !processing ? (
              <div
                role="alert"
                className="rounded-xl bg-rose-50 px-3 py-2.5 text-sm text-rose-800 ring-1 ring-rose-200"
              >
                <strong className="block font-bold">
                  <i className="bi bi-x-octagon mr-1.5" aria-hidden="true" />O pagamento não foi
                  concluído
                </strong>
                O Mercado Pago não aprovou o pagamento
                {returnOrderId ? ` do pedido #${returnOrderId}` : ''}. Seu carrinho continua salvo —
                revise os dados e tente de novo, se quiser com outro meio de pagamento.
              </div>
            ) : null}

            {paymentReturn.status === 'pending' && !processing ? (
              <div
                role="status"
                className="rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-800 ring-1 ring-amber-200"
              >
                <strong className="block font-bold">
                  <i className="bi bi-hourglass-split mr-1.5" aria-hidden="true" />
                  Pagamento em análise
                </strong>
                O pagamento{returnOrderId ? ` do pedido #${returnOrderId}` : ''} ainda não foi
                confirmado (boleto ou Pix podem levar um tempo). Não precisa pagar de novo: assim
                que aprovar, os arquivos ficam liberados em Meus produtos.
                {returnOrderId ? (
                  <Link
                    to={`${ROUTES.downloads}?order=${encodeURIComponent(returnOrderId)}`}
                    className="mt-2 flex min-h-[44px] w-fit items-center gap-1.5 rounded-lg bg-amber-600 px-4 py-1.5 text-sm font-semibold text-white transition hover:bg-amber-700"
                  >
                    Acompanhar pedido <i className="bi bi-arrow-right" aria-hidden="true" />
                  </Link>
                ) : null}
              </div>
            ) : null}

            <StatusStepper
              activeStep={statusStep}
              description={stepperDescription}
              steps={[
                { label: 'Processando', description: 'Geração e abertura da cobrança.' },
                { label: 'Confirmando', description: 'Aguardando confirmação do pagamento.' },
                { label: 'Liberado', description: 'Acesso imediato aos arquivos.' },
              ]}
            />

            {customerSession?.email ? (
              <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
                Comprando como <strong className="text-slate-800">{customerSession.email}</strong>
              </p>
            ) : (
              <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
                <p className="mb-2 text-xs text-slate-600">
                  Entre com Google ou crie sua conta com e-mail e senha abaixo. Sua conta permite
                  acessar os produtos após a compra.
                </p>
                <div className="flex flex-col gap-1 sm:flex-row sm:gap-2">
                  <button
                    type="button"
                    onClick={onGoogleSignIn}
                    disabled={googleLoading || processing}
                    className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-100 disabled:opacity-60"
                  >
                    <GoogleLogo />
                    {googleLoading ? 'Abrindo Google…' : 'Continuar com o Google'}
                  </button>
                  <Link
                    to={`${ROUTES.login}?mode=login&redirect=${ROUTES.checkout}`}
                    className="inline-flex min-h-[44px] items-center justify-center rounded-lg px-3 py-2 text-sm font-semibold text-brand-700 transition hover:underline"
                  >
                    Já tenho conta
                  </Link>
                </div>
              </div>
            )}

            <form onSubmit={handleSubmit(onSubmit)} noValidate className="flex flex-col gap-3">
              <div>
                <label
                  htmlFor="checkout-name"
                  className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500"
                >
                  Nome completo
                </label>
                <input
                  id="checkout-name"
                  type="text"
                  autoComplete="name"
                  autoCapitalize="words"
                  enterKeyHint="next"
                  placeholder="Seu nome"
                  disabled={processing}
                  aria-invalid={Boolean(errors.name)}
                  aria-describedby={errors.name ? 'checkout-name-error' : undefined}
                  className={`${inputClass} ${errors.name ? errorInputClass : ''}`}
                  {...register('name', {
                    required: 'Informe o nome completo para continuar.',
                    minLength: { value: 3, message: 'Informe pelo menos 3 caracteres no nome.' },
                  })}
                />
                {errors.name ? (
                  <p id="checkout-name-error" role="alert" className="mt-1 text-xs text-rose-700">
                    {errors.name.message}
                  </p>
                ) : null}
              </div>

              <div>
                <label
                  htmlFor="checkout-email"
                  className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500"
                >
                  E-mail
                </label>
                <input
                  id="checkout-email"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="next"
                  placeholder="seu@email.com"
                  disabled={processing}
                  readOnly={Boolean(accountEmail)}
                  aria-invalid={Boolean(errors.email)}
                  aria-describedby={
                    [
                      errors.email ? 'checkout-email-error' : '',
                      accountEmail ? 'checkout-email-help' : '',
                    ]
                      .filter(Boolean)
                      .join(' ') || undefined
                  }
                  className={`${inputClass} ${accountEmail ? 'bg-slate-50 text-slate-600' : ''} ${errors.email ? errorInputClass : ''}`}
                  {...register('email', {
                    required: 'Informe um e-mail válido para receber a confirmação.',
                    pattern: {
                      value: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
                      message: 'Digite um e-mail válido.',
                    },
                  })}
                />
                {accountEmail ? (
                  <p id="checkout-email-help" className="mt-1 text-xs text-slate-500">
                    O pedido fica na sua conta. Para comprar com outro e-mail, saia da conta.
                  </p>
                ) : null}
                {errors.email ? (
                  <p id="checkout-email-error" role="alert" className="mt-1 text-xs text-rose-700">
                    {errors.email.message}
                  </p>
                ) : null}
              </div>

              {!customerSession?.email ? (
                <div>
                  <label
                    htmlFor="checkout-password"
                    className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500"
                  >
                    Crie uma senha
                  </label>
                  <input
                    id="checkout-password"
                    type="password"
                    autoComplete="new-password"
                    disabled={processing}
                    aria-invalid={Boolean(errors.password)}
                    aria-describedby="checkout-password-help"
                    className={`${inputClass} ${errors.password ? errorInputClass : ''}`}
                    {...register('password', {
                      required: 'Crie uma senha para sua conta.',
                      validate: (value) =>
                        isStrongPassword(value) ||
                        'Use ao menos 8 caracteres, com maiúscula, minúscula, número e caractere especial (! @ # $ % & * e outros; acento não conta).',
                    })}
                  />
                  <p id="checkout-password-help" className="mt-1 text-xs text-slate-500">
                    Use ao menos 8 caracteres, com letra maiúscula, minúscula, número e caractere
                    especial (! @ # $ % & * e outros; acento não conta).
                  </p>
                  {errors.password ? (
                    <p role="alert" className="mt-1 text-xs text-rose-700">
                      {errors.password.message}
                    </p>
                  ) : null}
                </div>
              ) : null}

              {/* Caixa de ciência (Termos, seção 7): sem ela o servidor recusa o pedido. */}
              <div>
                <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-700">
                  <input
                    type="checkbox"
                    disabled={processing}
                    aria-invalid={Boolean(errors.acceptedDownloadTerms)}
                    aria-describedby={
                      errors.acceptedDownloadTerms ? 'checkout-terms-error' : undefined
                    }
                    className="mt-0.5 h-5 w-5 shrink-0 rounded border-slate-300 accent-brand-600 focus:ring-brand-500"
                    {...register('acceptedDownloadTerms', {
                      required:
                        'Confirme que leu como funcionam o download e a devolução antes de pagar.',
                    })}
                  />
                  <span>
                    Entendo que o download é liberado imediatamente e que, depois de baixar, a
                    devolução vale para arquivo com defeito ou diferente do anunciado.{' '}
                    <Link
                      to={{ pathname: ROUTES.termos, hash: '#devolucao' }}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-semibold text-brand-700 underline"
                    >
                      Ver a regra completa
                      <span className="sr-only"> (abre em nova aba)</span>
                    </Link>
                  </span>
                </label>
                {errors.acceptedDownloadTerms ? (
                  <p id="checkout-terms-error" role="alert" className="mt-1 text-xs text-rose-700">
                    {errors.acceptedDownloadTerms.message}
                  </p>
                ) : null}
              </div>

              <div className="mt-2 rounded-2xl bg-gradient-to-br from-brand-50 to-slate-50 p-3 sm:p-4">
                <button
                  type="submit"
                  disabled={processing || !cart.length}
                  className="inline-flex min-h-[52px] w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-br from-brand-600 to-brand-800 px-5 py-3 text-base font-semibold text-white shadow-brand transition hover:scale-[1.01] disabled:cursor-not-allowed disabled:from-slate-300 disabled:to-slate-400 disabled:shadow-none"
                >
                  {processing ? (
                    <>
                      <i className="bi bi-arrow-clockwise animate-spin" /> Processando…
                    </>
                  ) : (
                    <>
                      Ir para pagamento <i className="bi bi-arrow-right" />
                    </>
                  )}
                </button>

                {paymentUrl ? (
                  <a
                    href={paymentUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-2 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-brand-300 bg-white px-5 py-2.5 text-sm font-semibold text-brand-700 transition hover:bg-brand-50"
                  >
                    <i className="bi bi-box-arrow-up-right" aria-hidden="true" /> Abrir pagamento
                  </a>
                ) : null}

                {pendingOrderId ? (
                  <button
                    type="button"
                    onClick={cancelProcessing}
                    className="mt-2 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-600 transition hover:bg-slate-50"
                  >
                    {paymentFailed ? (
                      <>
                        <i className="bi bi-arrow-repeat" aria-hidden="true" /> Começar novo pedido
                      </>
                    ) : (
                      <>
                        <i className="bi bi-x-circle" aria-hidden="true" /> Cancelar e tentar de
                        novo
                      </>
                    )}
                  </button>
                ) : null}

                <div
                  aria-label="Selos de confiança"
                  className="mt-3 flex flex-wrap justify-center gap-x-3 gap-y-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500"
                >
                  <span className="inline-flex items-center gap-1">
                    <i className="bi bi-shield-lock-fill text-emerald-600" /> Compra segura
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <i className="bi bi-credit-card-2-front-fill text-brand-600" /> Pagamento
                    verificado
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <i className="bi bi-stars text-amber-500" /> Download garantido
                  </span>
                </div>
              </div>
            </form>

            {status ? (
              <output
                role={statusTone === 'error' ? 'alert' : undefined}
                className={`rounded-lg px-3 py-2 text-xs ${
                  statusTone === 'error'
                    ? 'bg-rose-50 text-rose-700 ring-1 ring-rose-200'
                    : statusTone === 'success'
                      ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
                      : 'bg-slate-50 text-slate-600'
                }`}
              >
                {status}
                {sessionExpired && !customerSession?.email ? (
                  <Link
                    to={`${ROUTES.login}?mode=login&redirect=${ROUTES.checkout}`}
                    className="mt-2 flex min-h-[44px] w-fit items-center gap-1.5 rounded-lg bg-brand-600 px-4 py-1.5 text-sm font-semibold text-white transition hover:bg-brand-700"
                  >
                    Entrar na conta <i className="bi bi-arrow-right" aria-hidden="true" />
                  </Link>
                ) : null}
              </output>
            ) : null}
          </article>
        </div>
      </section>
    </Shell>
  );
}
