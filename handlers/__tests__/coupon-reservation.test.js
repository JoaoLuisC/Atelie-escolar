import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createMockRes,
  createSupabaseStore,
  expectApiError,
  installModuleMock,
  installPartialMock,
  installRateLimitPassthrough,
  installSecurityLoggerMock,
  installSupabaseMock,
  loadHandler,
  resetModuleRegistry,
} from './money-path-harness.js';

// ════════════════════════════════════════════════════════════════════
// Reserva de cupom no checkout — revisão de 12/12/2026.
//
//   • G1: a RECUSA da RPC (null) virava "reservado", porque `Number(null)` é 0
//     e 0 é finito. O limite por cliente rodava só na prévia.
//   • G1/M4: "primeira compra" sem `max_uses_per_customer` não tinha teto.
//   • B1: o público "lista de e-mails" aceitava a sessão provisória do
//     checkout, cujo e-mail ninguém confirmou.
//   • B15: produto de preço 0 ia para o Mercado Pago.
// ════════════════════════════════════════════════════════════════════

const UID = '0f0e0d0c-0b0a-4909-8807-060504030201';
const EMAIL = 'ana@escola.com';
const P1 = '11111111-2222-3333-4444-555555555555';

function productRow(overrides = {}) {
  return {
    id: P1,
    name: 'Kit de Atividades',
    description: '',
    price: 20,
    download_url: 'product_files/x.pdf',
    active: true,
    category_id: 'cat-1',
    ...overrides,
  };
}

function couponRow(overrides = {}) {
  return {
    id: 7,
    code: 'BEMVINDA',
    discount_type: 'percent',
    discount_value: 10,
    active: true,
    used_count: 0,
    max_uses: null,
    max_uses_per_customer: null,
    valid_from: null,
    valid_until: null,
    applies_to: null,
    min_order_amount: null,
    audience: 'all',
    eligible_emails: null,
    purchases_required: null,
    ...overrides,
  };
}

/**
 * @param {object} [options]
 * @param {object} [options.session] sessão de cliente (padrão: conta normal)
 * @param {object|null} [options.authUser] o que `auth.admin.getUserById` devolve
 */
function arrange({
  products = [productRow()],
  coupons = [couponRow()],
  usage = [],
  orders = [],
  session = { uid: UID, email: EMAIL, name: 'Ana', role: 'customer' },
  authUser = { id: UID, email: EMAIL, email_confirmed_at: '2026-12-01T10:00:00.000Z' },
} = {}) {
  const store = createSupabaseStore({
    products,
    coupons,
    orders,
    order_items: [],
    coupon_customer_usage: usage,
  });
  installSupabaseMock(store);
  installSecurityLoggerMock();
  installRateLimitPassthrough();
  installPartialMock('../../lib/customer-session', {
    getCustomerSessionFromRequest: vi.fn(() => session),
  });
  const getUserById = vi.fn(async () => ({ data: { user: authUser }, error: null }));
  installPartialMock('../../services/supabase-auth', {
    getAdminClient: () => ({ auth: { admin: { getUserById } } }),
  });
  const createPaymentPreference = vi.fn(async () => ({
    id: 'pref-1',
    init_point: 'https://mp/pagar',
  }));
  installPartialMock('../../lib/mercadopago-config', { createPaymentPreference });

  return {
    store,
    getUserById,
    createPaymentPreference,
    handler: loadHandler('../create-payment.js'),
  };
}

function checkout(couponCode = 'BEMVINDA') {
  return {
    method: 'POST',
    headers: {},
    query: {},
    body: {
      items: [{ productId: P1, quantity: 1 }],
      customer: { name: 'Ana', email: EMAIL },
      acceptedDownloadTerms: true,
      ...(couponCode ? { couponCode } : {}),
    },
  };
}

function rpcCalls(store, name) {
  return store.spies.supabaseRequest.mock.calls.filter(([path]) => path === `rpc/${name}`);
}

const originalEnv = {};

beforeEach(() => {
  for (const key of ['MERCADOPAGO_ACCESS_TOKEN', 'APP_URL']) originalEnv[key] = process.env[key];
  process.env.MERCADOPAGO_ACCESS_TOKEN = 'TEST-token';
  process.env.APP_URL = 'https://loja.teste';
  resetModuleRegistry();
});

afterEach(() => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  vi.restoreAllMocks();
  resetModuleRegistry();
});

describe('a resposta da RPC só é reserva quando é um inteiro positivo (G1)', () => {
  it.each([
    ['null', null],
    ['[null]', [null]],
    ['texto vazio', ''],
    ['zero', 0],
    ['número em texto', '3'],
    ['fração', 1.5],
  ])('%s: 422, sem desconto e sem pedido', async (_nome, resposta) => {
    const { store, handler, createPaymentPreference } = arrange();
    store.spies.supabaseRequest.mockImplementation(async (path) => {
      if (path === 'rpc/increment_coupon_usage') return resposta;
      throw new Error(`RPC inesperada: ${path}`);
    });
    const res = createMockRes();

    await handler(checkout(), res);

    expectApiError(res, { status: 422, code: 'COUPON_EXHAUSTED' });
    expect(store.rows('orders')).toHaveLength(0);
    expect(createPaymentPreference).not.toHaveBeenCalled();
  });

  it('o novo used_count (também embrulhado em array) é reserva', async () => {
    const { store, handler } = arrange();
    store.spies.supabaseRequest.mockImplementation(async () => [4]);
    const res = createMockRes();

    await handler(checkout(), res);

    expect(res.statusCode).toBe(200);
    const [order] = store.rows('orders');
    expect(order.coupon_code).toBe('BEMVINDA');
    expect(Number(order.discount_amount)).toBe(2);
  });
});

describe('limite por cliente no checkout (G1)', () => {
  it('quem já usou o limite recebe 422 ANTES de reservar', async () => {
    const { store, handler } = arrange({
      coupons: [couponRow({ max_uses_per_customer: 1, used_count: 1 })],
      usage: [{ coupon_id: 7, customer_key: `user:${UID}`, used_count: 1 }],
    });
    const res = createMockRes();

    await handler(checkout(), res);

    expectApiError(res, {
      status: 422,
      code: 'COUPON_EXHAUSTED',
      message: 'Você já atingiu o limite de uso deste cupom.',
    });
    expect(rpcCalls(store, 'increment_coupon_usage')).toHaveLength(0);
    expect(store.rows('orders')).toHaveLength(0);
  });

  it('"primeira compra" sem teto gravado vale como 1 uso por cliente (G1, M4)', async () => {
    // Cupom criado pela API sem `max_uses_per_customer`: só o wizard forçava 1.
    const { store, handler } = arrange({
      coupons: [couponRow({ audience: 'new_customers', max_uses_per_customer: null })],
    });

    const primeira = createMockRes();
    await handler(checkout(), primeira);
    expect(primeira.statusCode).toBe(200);
    expect(store.rows('coupon_customer_usage')).toEqual([
      expect.objectContaining({ customer_key: `user:${UID}`, used_count: 1 }),
    ]);

    // Segundo pedido com o primeiro ainda pendente (reserva viva).
    const segunda = createMockRes();
    await handler(checkout(), segunda);
    expectApiError(segunda, { status: 422, code: 'COUPON_EXHAUSTED' });
    expect(store.rows('orders')).toHaveLength(1);
    expect(store.rows('coupons')[0].used_count).toBe(1);
  });
});

describe('cupom de lista de e-mails exige e-mail confirmado (B1)', () => {
  const cupomDaLista = couponRow({ audience: 'emails', eligible_emails: ['Ana@Escola.com'] });

  it('sessão provisória do checkout (e-mail não confirmado) não usa', async () => {
    const { store, handler, getUserById } = arrange({
      coupons: [cupomDaLista],
      session: { uid: UID, email: EMAIL, name: 'Ana', role: 'customer', pending: true },
    });
    const res = createMockRes();

    await handler(checkout(), res);

    expectApiError(res, {
      status: 422,
      code: 'COUPON_NOT_ELIGIBLE',
      message: /Confirme seu e-mail/,
    });
    expect(getUserById).not.toHaveBeenCalled();
    expect(rpcCalls(store, 'increment_coupon_usage')).toHaveLength(0);
  });

  it('conta com e-mail ainda não confirmado no Auth não usa', async () => {
    const { handler } = arrange({
      coupons: [cupomDaLista],
      authUser: { id: UID, email: EMAIL, email_confirmed_at: null },
    });
    const res = createMockRes();

    await handler(checkout(), res);

    expectApiError(res, {
      status: 422,
      code: 'COUPON_NOT_ELIGIBLE',
      message: /Confirme seu e-mail/,
    });
  });

  it('e-mail do Auth diferente do da sessão não usa', async () => {
    const { handler } = arrange({
      coupons: [cupomDaLista],
      authUser: { id: UID, email: 'outra@escola.com', email_confirmed_at: '2026-12-01T10:00:00Z' },
    });
    const res = createMockRes();

    await handler(checkout(), res);

    expect(res.statusCode).toBe(422);
  });

  it('conta normal com e-mail confirmado e na lista usa', async () => {
    const { store, handler, getUserById } = arrange({ coupons: [cupomDaLista] });
    const res = createMockRes();

    await handler(checkout(), res);

    expect(res.statusCode).toBe(200);
    expect(getUserById).toHaveBeenCalledWith(UID);
    expect(store.rows('orders')[0].coupon_code).toBe('BEMVINDA');
  });

  it('e-mail fora da lista continua recusado sem consultar o Auth', async () => {
    const { handler, getUserById } = arrange({
      coupons: [couponRow({ audience: 'emails', eligible_emails: ['outra@escola.com'] })],
    });
    const res = createMockRes();

    await handler(checkout(), res);

    expectApiError(res, {
      status: 422,
      code: 'COUPON_NOT_ELIGIBLE',
      message: /não está disponível/,
    });
    expect(getUserById).not.toHaveBeenCalled();
  });
});

describe('"já comprou" na sessão provisória (B1)', () => {
  it('o histórico de OUTRA conta com o mesmo e-mail não libera o cupom', async () => {
    const { handler } = arrange({
      coupons: [couponRow({ audience: 'returning_customers' })],
      session: { uid: UID, email: EMAIL, name: 'Ana', role: 'customer', pending: true },
      orders: [
        {
          id: 'antigo',
          customer_id: '99999999-9999-4999-8999-999999999999',
          customer_email: 'Ana@Escola.com',
          payment_status: 'approved',
        },
      ],
    });
    const res = createMockRes();

    await handler(checkout(), res);

    expectApiError(res, { status: 422, code: 'COUPON_NOT_ELIGIBLE', message: /já comprou/ });
  });
});

describe('produto sem preço não vai para o Mercado Pago (B15)', () => {
  it.each([0, 0.004, null])('preço %s: 400 e nenhum pedido', async (price) => {
    const { store, handler, createPaymentPreference } = arrange({
      products: [productRow({ price })],
    });
    const res = createMockRes();

    await handler(checkout(null), res);

    expectApiError(res, { status: 400, code: 'VALIDATION_FAILED', message: /não está disponível/ });
    expect(store.rows('orders')).toHaveLength(0);
    expect(createPaymentPreference).not.toHaveBeenCalled();
  });
});

describe('código de cupom longo (B14)', () => {
  it('é recusado, não cortado para valer o cupom do prefixo', async () => {
    const prefixo = 'A'.repeat(40);
    const { store, handler } = arrange({ coupons: [couponRow({ code: prefixo })] });
    const res = createMockRes();

    await handler(checkout(`${prefixo}XYZ`), res);

    expect(res.statusCode).toBe(400);
    expect(store.rows('orders')).toHaveLength(0);
  });
});

describe('conferência do e-mail confirmado (B1)', () => {
  it('sem cliente admin, o público de e-mails falha fechado', async () => {
    resetModuleRegistry();
    installModuleMock('../../services/supabase-auth', { getAdminClient: () => null });
    installSupabaseMock(createSupabaseStore());
    const { validateCouponAudience } = loadHandler('../../lib/coupons.js');

    const result = await validateCouponAudience(
      couponRow({ audience: 'emails', eligible_emails: [EMAIL] }),
      { uid: UID, email: EMAIL },
    );

    expect(result.ok).toBe(false);
  });
});
