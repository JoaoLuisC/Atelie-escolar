import { createRequire } from 'node:module';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ════════════════════════════════════════════════════════════════════
// /admin/coupons — revisão de 12/12/2026.
//
//   • B13: o pedido acha o cupom pelo id (`orders.coupon_id`). Renomear um
//     cupom já usado, ou apagá-lo, fazia a devolução da reserva não achar o
//     cupom. Agora o código é imutável depois do primeiro pedido e o cupom
//     usado é desativado, não apagado.
//   • M4: "primeira compra" sempre grava 1 uso por cliente, mesmo pela API.
//
// O handler de produção inteiro roda (factory, sessão, auditoria); só o
// PostgREST é trocado por um duplo em memória.
// ════════════════════════════════════════════════════════════════════

const requireCjs = createRequire(import.meta.url);
const { setSessionCookie } = requireCjs('../../lib/admin-session.js');

const APP_ORIGIN = 'https://loja.test';

function createRes() {
  const res = {
    statusCode: 0,
    body: undefined,
    headers: {},
    setHeader: vi.fn((k, v) => {
      res.headers[String(k).toLowerCase()] = v;
      return res;
    }),
    status: vi.fn((code) => {
      res.statusCode = code;
      return res;
    }),
    json: vi.fn((payload) => {
      res.body = payload;
      return res;
    }),
    end: vi.fn(() => res),
  };
  return res;
}

function reqAdmin(method, { body, query = {} } = {}) {
  const carrier = { setHeader: (_k, v) => (carrier.value = v) };
  setSessionCookie(carrier, { email: 'dona@loja.test' });
  return {
    method,
    headers: { cookie: String(carrier.value).split(';')[0], origin: APP_ORIGIN },
    query,
    body,
  };
}

/**
 * PostgREST em memória: filtros `col=eq.valor`, GET/POST/PATCH/DELETE.
 * `deleteError` simula a FK RESTRICT de `orders.coupon_id` no DELETE.
 */
function installFakeDb(tables, { deleteError = null } = {}) {
  let seq = 100;
  globalThis.fetch = vi.fn(async (url, options = {}) => {
    const parsed = new URL(String(url));
    const table = parsed.pathname.split('/rest/v1/')[1];
    const rows = (tables[table] ||= []);
    const filters = [...parsed.searchParams.entries()].filter(
      ([key, value]) =>
        !['select', 'order', 'limit', 'offset'].includes(key) && value.startsWith('eq.'),
    );
    const matches = (row) => filters.every(([key, value]) => String(row[key]) === value.slice(3));
    const method = options.method || 'GET';

    const respond = (status, data) => ({
      ok: status < 400,
      status,
      headers: { get: () => 'application/json' },
      json: async () => data,
      text: async () => JSON.stringify(data),
    });

    if (method === 'GET') {
      let data = rows.filter(matches);
      const limit = Number(parsed.searchParams.get('limit'));
      if (limit) data = data.slice(0, limit);
      return respond(200, data);
    }
    if (method === 'POST') {
      const payload = JSON.parse(options.body);
      const novas = (Array.isArray(payload) ? payload : [payload]).map((row) => ({
        id: row.id ?? ++seq,
        ...row,
      }));
      rows.push(...novas);
      return respond(201, novas);
    }
    if (method === 'PATCH') {
      const payload = JSON.parse(options.body);
      return respond(
        200,
        rows.filter(matches).map((row) => Object.assign(row, payload)),
      );
    }
    if (method === 'DELETE') {
      if (deleteError && table === 'coupons') return respond(409, deleteError);
      const removed = rows.filter(matches);
      tables[table] = rows.filter((row) => !matches(row));
      return respond(200, removed);
    }
    return respond(405, {});
  });
  return tables;
}

function cupom(overrides = {}) {
  return {
    id: 7,
    code: 'BEMVINDA',
    discount_type: 'percent',
    discount_value: 10,
    valid_from: null,
    valid_until: null,
    max_uses: null,
    max_uses_per_customer: null,
    used_count: 0,
    min_order_amount: null,
    applies_to: {},
    audience: 'all',
    eligible_emails: [],
    purchases_required: null,
    active: true,
    created_at: '2026-12-01T10:00:00.000Z',
    ...overrides,
  };
}

let ambienteOriginal;
let handler;

beforeEach(() => {
  ambienteOriginal = { ...process.env };
  process.env.ADMIN_SESSION_SECRET = 'segredo-fixo-para-testes';
  process.env.APP_URL = APP_ORIGIN;
  process.env.APP_ENV = 'test';
  process.env.NODE_ENV = 'test';
  process.env.SUPABASE_URL = 'https://stub.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'anon';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service';
  handler = requireCjs('../admin/coupons.js');
});

afterEach(() => {
  process.env = ambienteOriginal;
  vi.restoreAllMocks();
});

describe('/admin/coupons · código imutável depois do uso (B13)', () => {
  it('renomear cupom usado por pedido (coupon_id) é 409 e não grava', async () => {
    const db = installFakeDb({
      coupons: [cupom()],
      orders: [{ id: 'o1', coupon_id: 7, coupon_code: 'BEMVINDA' }],
    });
    const res = createRes();

    await handler(reqAdmin('PUT', { body: { id: '7', code: 'NOVO10' } }), res);

    expect(res.statusCode).toBe(409);
    expect(res.body.error.message).toMatch(/já foi usado em pedidos/);
    expect(db.coupons[0].code).toBe('BEMVINDA');
  });

  it('pedido antigo, só com o código gravado, também trava o código', async () => {
    const db = installFakeDb({
      coupons: [cupom()],
      orders: [{ id: 'o1', coupon_id: null, coupon_code: 'BEMVINDA' }],
    });
    const res = createRes();

    await handler(reqAdmin('PUT', { body: { id: '7', code: 'NOVO10' } }), res);

    expect(res.statusCode).toBe(409);
    expect(db.coupons[0].code).toBe('BEMVINDA');
  });

  it('cupom nunca usado pode trocar de código', async () => {
    const db = installFakeDb({ coupons: [cupom()], orders: [] });
    const res = createRes();

    await handler(reqAdmin('PUT', { body: { id: '7', code: 'NOVO10' } }), res);

    expect(res.statusCode).toBe(200);
    expect(db.coupons[0].code).toBe('NOVO10');
  });

  it('editar outro campo de cupom usado continua valendo', async () => {
    const db = installFakeDb({
      coupons: [cupom()],
      orders: [{ id: 'o1', coupon_id: 7, coupon_code: 'BEMVINDA' }],
    });
    const res = createRes();

    await handler(reqAdmin('PUT', { body: { id: '7', discountValue: 15 } }), res);

    expect(res.statusCode).toBe(200);
    expect(db.coupons[0].discount_value).toBe(15);
  });
});

describe('/admin/coupons · excluir cupom usado desativa (B13)', () => {
  it('cupom com pedido vira inativo e continua no banco', async () => {
    const db = installFakeDb({
      coupons: [cupom()],
      orders: [{ id: 'o1', coupon_id: 7, coupon_code: 'BEMVINDA' }],
    });
    const res = createRes();

    await handler(reqAdmin('DELETE', { query: { id: '7' } }), res);

    expect(res.statusCode).toBe(200);
    expect(res.body.deactivated).toBe(true);
    expect(db.coupons).toHaveLength(1);
    expect(db.coupons[0].active).toBe(false);
  });

  it('cupom sem pedido é apagado', async () => {
    const db = installFakeDb({ coupons: [cupom()], orders: [] });
    const res = createRes();

    await handler(reqAdmin('DELETE', { query: { id: '7' } }), res);

    expect(res.statusCode).toBe(200);
    expect(res.body.deactivated).toBeUndefined();
    expect(db.coupons).toHaveLength(0);
  });

  it('FK violada no DELETE (pedido entrou no meio) também desativa', async () => {
    const db = installFakeDb(
      { coupons: [cupom()], orders: [] },
      {
        deleteError: {
          code: '23503',
          message: 'update or delete on table "coupons" violates foreign key constraint',
        },
      },
    );
    const res = createRes();

    await handler(reqAdmin('DELETE', { query: { id: '7' } }), res);

    expect(res.statusCode).toBe(200);
    expect(res.body.deactivated).toBe(true);
    expect(db.coupons[0].active).toBe(false);
  });
});

describe('/admin/coupons · primeira compra é 1 uso por cliente (M4)', () => {
  it('POST sem limite por cliente grava 1', async () => {
    const db = installFakeDb({ coupons: [] });
    const res = createRes();

    await handler(
      reqAdmin('POST', {
        body: { code: 'PRIMEIRA', discountValue: 10, audience: 'new_customers' },
      }),
      res,
    );

    expect(res.statusCode).toBe(201);
    expect(db.coupons[0].max_uses_per_customer).toBe(1);
  });

  it('POST com limite maior também vira 1', async () => {
    const db = installFakeDb({ coupons: [] });
    const res = createRes();

    await handler(
      reqAdmin('POST', {
        body: {
          code: 'PRIMEIRA',
          discountValue: 10,
          audience: 'new_customers',
          maxUsesPerCustomer: 5,
        },
      }),
      res,
    );

    expect(db.coupons[0].max_uses_per_customer).toBe(1);
  });

  it('outros públicos mantêm o limite escolhido (ou nenhum)', async () => {
    const db = installFakeDb({ coupons: [] });

    await handler(
      reqAdmin('POST', { body: { code: 'TODOS', discountValue: 10, maxUsesPerCustomer: 3 } }),
      createRes(),
    );
    await handler(reqAdmin('POST', { body: { code: 'LIVRE', discountValue: 10 } }), createRes());

    expect(db.coupons.map((row) => row.max_uses_per_customer)).toEqual([3, null]);
  });
});

describe('/admin/coupons · datas invertidas (B22)', () => {
  it('início depois do fim é 400', async () => {
    const db = installFakeDb({ coupons: [] });
    const res = createRes();

    await handler(
      reqAdmin('POST', {
        body: {
          code: 'INVERTIDO',
          discountValue: 10,
          validFrom: '2099-12-20T03:00:00.000Z',
          validUntil: '2099-12-10T02:59:59.999Z',
        },
      }),
      res,
    );

    expect(res.statusCode).toBe(400);
    expect(res.body.error.message).toMatch(/data de início/);
    expect(db.coupons).toHaveLength(0);
  });
});
