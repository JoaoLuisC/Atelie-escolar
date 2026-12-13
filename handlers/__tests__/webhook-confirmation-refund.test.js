import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildSignedWebhookHeaders,
  createMockRes,
  createSupabaseStore,
  installMercadoPagoSdkMock,
  installModuleMock,
  installSecurityLoggerMock,
  installSupabaseMock,
  loadHandler,
  resetModuleRegistry,
} from './money-path-harness.js';

// ════════════════════════════════════════════════════════════════════
// Webhook — os dois comportamentos que faltavam (confirmação do pedido e estorno):
//
//   • na PRIMEIRA aprovação sai o e-mail de confirmação do pedido (antes não
//     saía nada); reentrega não manda de novo;
//   • estorno/chargeback de pedido aprovado tira o pedido de `approved` e
//     queima os links de download (antes seguiam valendo até expirar).
// ════════════════════════════════════════════════════════════════════

const WEBHOOK_SECRET = 'segredo-de-webhook-fixo-para-teste';
const ORDER_CODE = 'ORD-0001';
const ORDER_ID = 10;
const ORDER_TOTAL = 200;

function baseOrder(overrides = {}) {
  return {
    id: ORDER_ID,
    order_code: ORDER_CODE,
    customer_name: 'Cliente Teste',
    customer_email: 'dono@real.com',
    status: 'pending',
    payment_status: 'pending',
    total_amount: ORDER_TOTAL,
    payment_id: null,
    created_at: '2026-08-12T10:00:00.000Z',
    completed_at: null,
    ...overrides,
  };
}

function payment(overrides = {}) {
  return {
    id: 'MP-1',
    status: 'approved',
    external_reference: ORDER_CODE,
    transaction_amount: ORDER_TOTAL,
    currency_id: 'BRL',
    live_mode: true,
    payment_method_id: 'pix',
    ...overrides,
  };
}

function token(overrides = {}) {
  return {
    order_id: ORDER_ID,
    product_id: 'p1',
    product_name: 'Kit de Atividades',
    token: 'token-vivo',
    used: false,
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    created_at: '2026-08-12T10:05:00.000Z',
    ...overrides,
  };
}

function arrange({ mpPayment = payment(), order = baseOrder(), tokens = [], provision } = {}) {
  const store = createSupabaseStore({
    orders: [order],
    order_items: [
      {
        id: 1,
        order_id: ORDER_ID,
        product_id: 'p1',
        product_name: 'Kit de Atividades',
        unit_price: 200,
        quantity: 1,
      },
    ],
    download_tokens: tokens,
  });
  installSupabaseMock(store);
  const security = installSecurityLoggerMock();

  const recordEvent = vi.fn(async () => {});
  installModuleMock('../../lib/analytics-events', { recordEvent });

  const ensureCustomerAccountFromCheckout = vi.fn(async () => provision || { created: false });
  installModuleMock('../../lib/customer-account-provisioning', {
    ensureCustomerAccountFromCheckout,
  });

  const sendOrderConfirmation = vi.fn(async () => ({ sent: true }));
  installModuleMock('../../lib/order-confirmation', { sendOrderConfirmation });

  const markCartsRecovered = vi.fn(async () => ({ marked: true }));
  installModuleMock('../../lib/cart-recovery', { markCartsRecovered });

  installMercadoPagoSdkMock({ payment: mpPayment });

  return {
    store,
    security,
    recordEvent,
    ensureCustomerAccountFromCheckout,
    sendOrderConfirmation,
    markCartsRecovered,
    handler: loadHandler('../webhook.js'),
  };
}

function webhookRequest(requestId = 'req-1') {
  return {
    method: 'POST',
    headers: {
      'user-agent': 'MercadoPago WebHook v1.0 payment',
      ...buildSignedWebhookHeaders({ paymentId: 'MP-1', requestId, secret: WEBHOOK_SECRET }),
    },
    body: { type: 'payment', data: { id: 'MP-1' } },
  };
}

const originalEnv = {};

beforeEach(() => {
  for (const key of [
    'APP_ENV',
    'NODE_ENV',
    'VERCEL_ENV',
    'WEBHOOK_SECRET',
    'MERCADOPAGO_ACCESS_TOKEN',
  ]) {
    originalEnv[key] = process.env[key];
  }
  process.env.APP_ENV = 'test';
  process.env.NODE_ENV = 'test';
  delete process.env.VERCEL_ENV;
  process.env.WEBHOOK_SECRET = WEBHOOK_SECRET;
  process.env.MERCADOPAGO_ACCESS_TOKEN = 'TEST-access-token';
  resetModuleRegistry();
});

afterEach(() => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetModuleRegistry();
  vi.restoreAllMocks();
});

describe('confirmação do pedido por e-mail', () => {
  it('sai na primeira aprovação, avisando quando a conta acabou de ser criada', async () => {
    const { handler, sendOrderConfirmation } = arrange({ provision: { created: true } });

    await handler(webhookRequest(), createMockRes());

    expect(sendOrderConfirmation).toHaveBeenCalledTimes(1);
    const [{ order, isNewAccount }] = sendOrderConfirmation.mock.calls[0];
    expect(order.order_code).toBe(ORDER_CODE);
    expect(order.customer_email).toBe('dono@real.com');
    expect(isNewAccount).toBe(true);
  });

  it('na primeira aprovação o carrinho do e-mail vira recuperado (sem lembrete depois)', async () => {
    const { handler, markCartsRecovered } = arrange();

    await handler(webhookRequest('req-1'), createMockRes());
    await handler(webhookRequest('req-2'), createMockRes());

    expect(markCartsRecovered).toHaveBeenCalledTimes(1);
    expect(markCartsRecovered).toHaveBeenCalledWith('dono@real.com');
  });

  it('reentrega da notificação aprovada não manda o e-mail de novo', async () => {
    const { handler, sendOrderConfirmation } = arrange();

    await handler(webhookRequest('req-1'), createMockRes());
    await handler(webhookRequest('req-2'), createMockRes());

    expect(sendOrderConfirmation).toHaveBeenCalledTimes(1);
  });

  it('pagamento que não reconcilia com o pedido não confirma nada', async () => {
    const { handler, sendOrderConfirmation } = arrange({
      mpPayment: payment({ transaction_amount: 1 }),
    });

    await handler(webhookRequest(), createMockRes());

    expect(sendOrderConfirmation).not.toHaveBeenCalled();
  });
});

describe('estorno e chargeback', () => {
  it.each(['refunded', 'charged_back'])(
    '%s de pedido aprovado: pedido sai de approved e os links são queimados',
    async (status) => {
      const { handler, store, recordEvent } = arrange({
        mpPayment: payment({ status }),
        order: baseOrder({ status: 'completed', payment_status: 'approved', payment_id: 'MP-1' }),
        tokens: [token()],
      });
      const res = createMockRes();

      await handler(webhookRequest(), res);

      expect(res.statusCode).toBe(200);
      const pedido = store.rows('orders')[0];
      expect(pedido.payment_status).toBe(status);
      expect(pedido.status).toBe('refunded');

      const [link] = store.rows('download_tokens');
      expect(link.used).toBe(true);
      expect(new Date(link.expires_at).getTime()).toBeLessThanOrEqual(Date.now());

      expect(recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({ eventName: 'payment_refunded' }),
      );
    },
  );

  it('estorno de pedido que não estava aprovado não mexe em nada', async () => {
    const { handler, store, recordEvent } = arrange({
      mpPayment: payment({ status: 'refunded' }),
      order: baseOrder({ payment_status: 'pending' }),
      tokens: [token()],
    });

    await handler(webhookRequest(), createMockRes());

    expect(store.rows('orders')[0].payment_status).toBe('pending');
    expect(store.rows('download_tokens')[0].used).toBe(false);
    expect(recordEvent).not.toHaveBeenCalled();
  });

  it('reentrega do estorno é idempotente', async () => {
    const { handler, recordEvent } = arrange({
      mpPayment: payment({ status: 'refunded' }),
      order: baseOrder({ status: 'completed', payment_status: 'approved' }),
      tokens: [token()],
    });

    await handler(webhookRequest('req-1'), createMockRes());
    await handler(webhookRequest('req-2'), createMockRes());

    expect(recordEvent).toHaveBeenCalledTimes(1);
  });

  it('estorno da cobrança DUPLICADA não revoga o pedido pago pelo outro pagamento (M1)', async () => {
    // O pedido foi aprovado pelo MP-1; a loja estornou o MP-2 (a cliente pagou
    // duas vezes). Sem `payment_id` no select do pedido, a guarda nunca via o
    // valor e o pedido válido perdia os links. O banco falso agora respeita o
    // select: tirar `payment_id` de loadOrder quebra este teste.
    const { handler, store, recordEvent } = arrange({
      mpPayment: payment({ id: 'MP-2', status: 'refunded' }),
      order: baseOrder({ status: 'completed', payment_status: 'approved', payment_id: 'MP-1' }),
      tokens: [token()],
    });
    const res = createMockRes();

    await handler(webhookRequest(), res);

    expect(res.statusCode).toBe(200);
    expect(res.body.message).toMatch(/another payment/i);
    const pedido = store.rows('orders')[0];
    expect(pedido.payment_status).toBe('approved');
    expect(pedido.status).toBe('completed');
    expect(store.rows('download_tokens')[0].used).toBe(false);
    expect(recordEvent).not.toHaveBeenCalled();
  });

  it('o UPDATE do estorno também exige que o pagamento seja o do pedido (M1)', async () => {
    const { handler, store } = arrange({
      mpPayment: payment({ status: 'refunded' }),
      order: baseOrder({ status: 'completed', payment_status: 'approved', payment_id: 'MP-1' }),
      tokens: [token()],
    });

    await handler(webhookRequest(), createMockRes());

    // A guarda de cima lê o pedido ANTES; entre a leitura e a escrita outro
    // pagamento pode ter aprovado. O filtro atômico fecha essa janela.
    const [, filtros] = store.callsFor(store.spies.updateTable, 'orders')[0];
    expect(filtros).toMatchObject({
      payment_status: 'eq.approved',
      or: '(payment_id.is.null,payment_id.eq.MP-1)',
    });
    expect(store.rows('orders')[0].payment_status).toBe('refunded');
  });
});

describe('efeitos da aprovação que ficaram pela metade (M5)', () => {
  const haTresMinutos = () => new Date(Date.now() - 3 * 60_000).toISOString();

  it('reentrega refaz conta, e-mail e evento quando quem aprovou caiu antes de terminar', async () => {
    // Pedido aprovado há 3 min, com token, mas SEM a marca de efeitos: a
    // requisição que aprovou morreu (504) antes do e-mail.
    const { handler, store, recordEvent, sendOrderConfirmation } = arrange({
      order: baseOrder({
        status: 'completed',
        payment_status: 'approved',
        payment_id: 'MP-1',
        completed_at: haTresMinutos(),
      }),
      tokens: [token()],
    });

    await handler(webhookRequest('req-1'), createMockRes());
    await handler(webhookRequest('req-2'), createMockRes());

    expect(sendOrderConfirmation).toHaveBeenCalledTimes(1);
    expect(recordEvent).toHaveBeenCalledTimes(1);
    expect(recordEvent.mock.calls[0][0].eventName).toBe('payment_approved');
    expect(store.rows('orders')[0].first_approval_processed_at).toEqual(expect.any(String));
  });

  it('não refaz enquanto a requisição que aprovou ainda pode estar rodando', async () => {
    const { handler, sendOrderConfirmation } = arrange({
      order: baseOrder({
        status: 'completed',
        payment_status: 'approved',
        payment_id: 'MP-1',
        completed_at: new Date().toISOString(),
      }),
      tokens: [token()],
    });

    await handler(webhookRequest(), createMockRes());

    expect(sendOrderConfirmation).not.toHaveBeenCalled();
  });

  it('não refaz quando a marca já existe', async () => {
    const { handler, sendOrderConfirmation, recordEvent } = arrange({
      order: baseOrder({
        status: 'completed',
        payment_status: 'approved',
        payment_id: 'MP-1',
        completed_at: haTresMinutos(),
        first_approval_processed_at: haTresMinutos(),
      }),
      tokens: [token()],
    });

    await handler(webhookRequest(), createMockRes());

    expect(sendOrderConfirmation).not.toHaveBeenCalled();
    expect(recordEvent).not.toHaveBeenCalled();
  });

  it('a primeira aprovação grava a marca no fim', async () => {
    const { handler, store } = arrange();

    await handler(webhookRequest(), createMockRes());

    expect(store.rows('orders')[0].first_approval_processed_at).toEqual(expect.any(String));
  });
});

describe('notificação IPN legada (B35)', () => {
  it('responde 200 sem registrar ataque nem consultar o pagamento', async () => {
    const { handler, store, security } = arrange();
    const res = createMockRes();

    await handler(
      {
        method: 'POST',
        headers: { 'user-agent': 'MercadoPago Feed v2.0 payment' },
        query: { topic: 'payment', id: 'MP-1' },
        body: {},
      },
      res,
    );

    expect(res.statusCode).toBe(200);
    expect(security.recordSecurityEvent).not.toHaveBeenCalled();
    expect(store.rows('orders')[0].payment_status).toBe('pending');
  });

  it('sem assinatura e sem `topic` continua sendo 401 com evento', async () => {
    const { handler, security } = arrange();
    const res = createMockRes();

    await handler(
      {
        method: 'POST',
        headers: { 'user-agent': 'curl' },
        body: { type: 'payment', data: { id: 'MP-1' } },
      },
      res,
    );

    expect(res.statusCode).toBe(401);
    expect(security.recordSecurityEvent.mock.calls[0][0].eventName).toBe(
      'webhook_invalid_signature',
    );
  });

  it('`topic` com `type` (formato webhook) sem assinatura NÃO é tratado como IPN', async () => {
    const { handler, security } = arrange();
    const res = createMockRes();

    await handler(
      {
        method: 'POST',
        headers: {},
        query: { topic: 'payment' },
        body: { type: 'payment', data: { id: 'MP-1' } },
      },
      res,
    );

    expect(res.statusCode).toBe(401);
    expect(security.recordSecurityEvent).toHaveBeenCalled();
  });
});
