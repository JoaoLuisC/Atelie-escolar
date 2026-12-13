import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createMockRes,
  createSupabaseStore,
  installMercadoPagoSdkMock,
  installModuleMock,
  installRateLimitPassthrough,
  installSecurityLoggerMock,
  installSupabaseMock,
  loadHandler,
  resetModuleRegistry,
} from './money-path-harness.js';

// ════════════════════════════════════════════════════════════════════
// verify-payment — itens da revisão de 12/12/2026:
//   • B3: a resposta (e-mail, nome, tokens) não pode ir para cache;
//   • M2: dois pagamentos aprovados que reconciliam = cobrança duplicada, vira
//     alerta (sem estorno automático);
//   • M3: pedido estornado não volta a aprovado pelo polling;
//   • M5: pedido aprovado por outra porta que caiu no meio ganha os tokens e,
//     depois da janela de segurança, os efeitos da aprovação.
// ════════════════════════════════════════════════════════════════════

const ORDER_CODE = 'ORD-0001';
const ORDER_ID = 10;
const ORDER_TOTAL = 200;
const OWNER_EMAIL = 'dono@real.com';

function pedido(overrides = {}) {
  return {
    id: ORDER_ID,
    order_code: ORDER_CODE,
    customer_name: 'Cliente Teste',
    customer_email: OWNER_EMAIL,
    status: 'pending',
    payment_status: 'pending',
    total_amount: ORDER_TOTAL,
    payment_id: null,
    created_at: '2026-08-12T10:00:00.000Z',
    completed_at: null,
    ...overrides,
  };
}

function pagamento(overrides = {}) {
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

function arrange({ order = pedido(), tokens = [], searchResults = [] } = {}) {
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
  installRateLimitPassthrough();

  const recordEvent = vi.fn(async () => {});
  installModuleMock('../../lib/analytics-events', { recordEvent });
  const ensureCustomerAccountFromCheckout = vi.fn(async () => ({ created: false }));
  installModuleMock('../../lib/customer-account-provisioning', {
    ensureCustomerAccountFromCheckout,
  });
  const sendOrderConfirmation = vi.fn(async () => ({ sent: true }));
  installModuleMock('../../lib/order-confirmation', { sendOrderConfirmation });
  installModuleMock('../../lib/cart-recovery', { markCartsRecovered: vi.fn(async () => ({})) });

  installModuleMock('../../lib/mercadopago-config', {
    initializeMercadoPago: vi.fn(() => ({ cliente: 'falso' })),
    getPaymentInfo: vi.fn(async () => null),
    validateWebhookSignature: vi.fn(() => true),
    inspectWebhookSignature: vi.fn(() => ({ valid: true, reason: null })),
  });
  installMercadoPagoSdkMock({ searchResults });

  return {
    store,
    security,
    recordEvent,
    sendOrderConfirmation,
    ensureCustomerAccountFromCheckout,
    handler: loadHandler('../verify-payment.js'),
  };
}

function verifyRequest({ email = OWNER_EMAIL } = {}) {
  return {
    method: 'POST',
    headers: { 'user-agent': 'jsdom' },
    body: { orderId: ORDER_CODE, email },
    query: {},
  };
}

function eventos(security, nome) {
  return security.recordSecurityEvent.mock.calls
    .map(([event]) => event)
    .filter((event) => event.eventName === nome);
}

const ambienteOriginal = {};

beforeEach(() => {
  for (const key of ['APP_ENV', 'NODE_ENV', 'MERCADOPAGO_ACCESS_TOKEN']) {
    ambienteOriginal[key] = process.env[key];
  }
  process.env.APP_ENV = 'test';
  process.env.NODE_ENV = 'test';
  process.env.MERCADOPAGO_ACCESS_TOKEN = 'TEST-access-token';
  resetModuleRegistry();
});

afterEach(() => {
  for (const [key, value] of Object.entries(ambienteOriginal)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetModuleRegistry();
  vi.restoreAllMocks();
});

describe('cache da resposta (B3)', () => {
  it('resposta com tokens sai com Cache-Control no-store', async () => {
    const { handler } = arrange({ searchResults: [pagamento()] });
    const res = createMockRes();

    await handler(verifyRequest(), res);

    expect(res.body.order.downloadTokens).toHaveLength(1);
    expect(res.headers['Cache-Control']).toMatch(/no-store/);
  });

  it('a resposta de erro também não vai para cache', async () => {
    const { handler } = arrange();
    const res = createMockRes();

    await handler(verifyRequest({ email: 'outra@pessoa.com' }), res);

    expect(res.statusCode).toBe(404);
    expect(res.headers['Cache-Control']).toMatch(/no-store/);
  });
});

describe('pagamento duplicado (M2)', () => {
  it('dois pagamentos aprovados que reconciliam viram alerta de erro, e o pedido aprova uma vez', async () => {
    const { handler, store, security } = arrange({
      searchResults: [pagamento({ id: 'MP-2' }), pagamento({ id: 'MP-1' })],
    });

    await handler(verifyRequest(), createMockRes());

    expect(store.rows('orders')[0].payment_status).toBe('approved');
    const [alerta] = eventos(security, 'duplicate_payment_approved');
    expect(alerta).toMatchObject({ severity: 'error' });
    expect(alerta.properties).toMatchObject({
      source: 'verify-payment',
      order_code: ORDER_CODE,
      payment_ids: ['MP-2', 'MP-1'],
    });
    // Sem PII no alerta.
    expect(JSON.stringify(alerta)).not.toContain(OWNER_EMAIL);
  });

  it('um pagamento só não gera alerta', async () => {
    const { handler, security } = arrange({ searchResults: [pagamento()] });

    await handler(verifyRequest(), createMockRes());

    expect(eventos(security, 'duplicate_payment_approved')).toHaveLength(0);
  });

  it('o forjado de R$ 0,01 não conta como duplicado (não reconcilia)', async () => {
    const { handler, security } = arrange({
      searchResults: [pagamento({ id: 'MP-FORJADO', transaction_amount: 0.01 }), pagamento()],
    });

    await handler(verifyRequest(), createMockRes());

    expect(eventos(security, 'duplicate_payment_approved')).toHaveLength(0);
  });
});

describe('pedido estornado (M3)', () => {
  it.each(['refunded', 'charged_back'])(
    'pedido %s não volta a aprovado por um pagamento aprovado na busca',
    async (status) => {
      const { handler, store } = arrange({
        order: pedido({
          payment_status: status,
          status: 'refunded',
          payment_id: 'MP-1',
          completed_at: '2026-08-12T11:00:00.000Z',
        }),
        searchResults: [pagamento({ id: 'MP-2' })],
      });
      const res = createMockRes();

      await handler(verifyRequest(), res);

      const [linha] = store.rows('orders');
      expect(linha.payment_status).toBe(status);
      expect(linha.payment_id).toBe('MP-1');
      expect(store.rows('download_tokens')).toHaveLength(0);
      expect(res.body.order.paymentStatus).toBe(status);
    },
  );
});

describe('aprovação que ficou pela metade (M5)', () => {
  const haTresMinutos = () => new Date(Date.now() - 3 * 60_000).toISOString();

  it('pedido aprovado SEM tokens (a outra porta caiu) ganha os tokens', async () => {
    const { handler, store } = arrange({
      order: pedido({
        payment_status: 'approved',
        status: 'completed',
        payment_id: 'MP-1',
        completed_at: new Date().toISOString(),
      }),
    });
    const res = createMockRes();

    await handler(verifyRequest(), res);

    expect(store.rows('download_tokens')).toHaveLength(1);
    expect(res.body.order.downloadTokens).toHaveLength(1);
    expect(res.body.order.downloadTokens[0].available).toBe(true);
  });

  it('aprovação velha sem a marca refaz e-mail, conta e evento uma vez só', async () => {
    const {
      handler,
      store,
      sendOrderConfirmation,
      ensureCustomerAccountFromCheckout,
      recordEvent,
    } = arrange({
      order: pedido({
        payment_status: 'approved',
        status: 'completed',
        payment_id: 'MP-1',
        completed_at: haTresMinutos(),
      }),
    });

    await handler(verifyRequest(), createMockRes());
    await handler(verifyRequest(), createMockRes());

    expect(sendOrderConfirmation).toHaveBeenCalledTimes(1);
    expect(ensureCustomerAccountFromCheckout).toHaveBeenCalledTimes(1);
    expect(recordEvent).toHaveBeenCalledTimes(1);
    expect(recordEvent.mock.calls[0][0]).toMatchObject({
      eventName: 'payment_approved',
      source: 'verify-payment',
    });
    expect(store.rows('orders')[0].first_approval_processed_at).toEqual(expect.any(String));
  });

  it('aprovação recente sem a marca NÃO repete (a outra requisição pode estar rodando)', async () => {
    const { handler, sendOrderConfirmation } = arrange({
      order: pedido({
        payment_status: 'approved',
        status: 'completed',
        payment_id: 'MP-1',
        completed_at: new Date().toISOString(),
      }),
    });

    await handler(verifyRequest(), createMockRes());

    expect(sendOrderConfirmation).not.toHaveBeenCalled();
  });

  it('primeira aprovação pelo polling roda os efeitos e grava a marca', async () => {
    const { handler, store, sendOrderConfirmation, recordEvent } = arrange({
      searchResults: [pagamento()],
    });

    await handler(verifyRequest(), createMockRes());
    await handler(verifyRequest(), createMockRes());

    expect(sendOrderConfirmation).toHaveBeenCalledTimes(1);
    expect(recordEvent).toHaveBeenCalledTimes(1);
    expect(store.rows('orders')[0].first_approval_processed_at).toEqual(expect.any(String));
  });
});
