import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createMockRes,
  createSupabaseStore,
  installModuleMock,
  installSupabaseMock,
  loadHandler,
  resetModuleRegistry,
} from './money-path-harness.js';

// ════════════════════════════════════════════════════════════════════
// B7 (revisão de 12/12/2026): a receita da área da professora somava o preço
// de tabela (`total_price`) e ignorava o desconto do cupom. Agora soma
// `charged_total`, o valor cobrado com o desconto rateado; pedido gravado
// antes da coluna cai no `total_price`.
// ════════════════════════════════════════════════════════════════════

const SELLER = 'prof-1';

function arrange({ items, orders }) {
  const store = createSupabaseStore({
    products: [
      {
        id: 'p1',
        seller_id: SELLER,
        name: 'Kit',
        description: '',
        price: 100,
        category_id: null,
        active: true,
        created_at: '2026-12-01T10:00:00.000Z',
      },
    ],
    categories: [],
    order_items: items,
    orders,
  });
  installSupabaseMock(store);
  installModuleMock('../../lib/admin-session', {
    ensureRoleSession: () => true,
    getStaffSession: () => ({ userId: SELLER, role: 'seller' }),
  });
  return { store, handler: loadHandler('../teacher/dashboard.js') };
}

beforeEach(() => resetModuleRegistry());
afterEach(() => {
  vi.restoreAllMocks();
  resetModuleRegistry();
});

describe('painel da professora — receita (B7)', () => {
  it('soma o valor cobrado, com o desconto do cupom; pedido antigo usa o preço de tabela', async () => {
    const { handler } = arrange({
      items: [
        // Com cupom de 20%: cobrado 80.
        { order_id: 1, product_id: 'p1', total_price: 100, charged_total: 80, quantity: 1 },
        // Anterior à coluna: sem charged_total.
        { order_id: 2, product_id: 'p1', total_price: 100, quantity: 1 },
        // Pedido não pago não conta.
        { order_id: 3, product_id: 'p1', total_price: 100, charged_total: 100, quantity: 1 },
      ],
      orders: [
        { id: 1, payment_status: 'approved' },
        { id: 2, payment_status: 'approved' },
        { id: 3, payment_status: 'pending' },
      ],
    });
    const res = createMockRes();

    await handler({ method: 'GET', headers: {}, query: {} }, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.products[0]).toMatchObject({ sales: 2, revenue: 180 });
    expect(res.body.summary.revenue).toBe(180);
  });
});
