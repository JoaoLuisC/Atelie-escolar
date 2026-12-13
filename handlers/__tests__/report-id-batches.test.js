import { createRequire } from 'node:module';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ════════════════════════════════════════════════════════════════════
// M27 (e G8) — relatórios que filtram por uma lista de ids.
//
// Curva ABC de produtos, Estudo de vendas e o painel da professora montavam
// UM `in.(...)` com todos os ids. Com ~1000 pedidos a URL passava de 30 KB e o
// gateway respondia 414: a aba mostrava erro justamente quando a loja vendia
// mais. E a busca sem `limit` parava nas 1000 linhas do PostgREST.
//
// O duplo abaixo faz as duas coisas que o de verdade faz: recusa URL longa
// (8 KB, o limite comum de gateway) e devolve no máximo 1000 linhas.
// ════════════════════════════════════════════════════════════════════

const requireCjs = createRequire(import.meta.url);
const { setSessionCookie } = requireCjs('../../lib/admin-session.js');

const APP_ORIGIN = 'https://loja.test';
const MAX_ROWS = 1000;
const MAX_URL = 8 * 1024;
const DONA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PRODUTO = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CATEGORIA = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const VENDAS = 1200;

function createRes() {
  const res = {
    statusCode: 0,
    body: undefined,
    setHeader: vi.fn(() => res),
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

function reqComo(identity, query = {}) {
  const carrier = { setHeader: (_k, v) => (carrier.value = v) };
  setSessionCookie(carrier, identity);
  return {
    method: 'GET',
    headers: { cookie: String(carrier.value).split(';')[0], origin: APP_ORIGIN },
    query,
  };
}

function casa(row, coluna, spec) {
  const separador = spec.indexOf('.');
  const operador = spec.slice(0, separador);
  const valor = spec.slice(separador + 1);
  const atual = String(row[coluna] ?? '');
  if (operador === 'eq') return atual === valor;
  if (operador === 'in') return valor.slice(1, -1).split(',').includes(atual);
  if (operador === 'gte') return atual >= valor;
  if (operador === 'lt') return atual < valor;
  throw new Error(`operador não suportado: ${operador}`);
}

function postgrest(rowsByTable) {
  globalThis.fetch = vi.fn(async (url) => {
    const texto = String(url);
    if (texto.length > MAX_URL) {
      return {
        ok: false,
        status: 414,
        headers: { get: () => 'text/plain' },
        text: async () => 'URI Too Long',
      };
    }
    const parsed = new URL(texto);
    const tabela = parsed.pathname.split('/rest/v1/')[1];
    let linhas = rowsByTable[tabela] || [];
    for (const [coluna, spec] of parsed.searchParams.entries()) {
      if (['select', 'order', 'limit', 'offset'].includes(coluna)) continue;
      linhas = linhas.filter((row) => casa(row, coluna, spec));
    }
    const offset = Number(parsed.searchParams.get('offset') || 0);
    const limite = Math.min(Number(parsed.searchParams.get('limit') || Infinity), MAX_ROWS);
    const corpo = linhas.slice(offset, offset + limite);
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => corpo,
      text: async () => JSON.stringify(corpo),
    };
  });
}

/** VENDAS pedidos aprovados de ontem, um item cada, do mesmo produto. */
function lojaComMuitasVendas() {
  const ontem = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const orders = Array.from({ length: VENDAS }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    payment_status: 'approved',
    total_amount: 10,
    discount_amount: 0,
    customer_email: `cliente${i}@x.com`,
    attribution_data: {},
    created_at: ontem,
    completed_at: ontem,
  }));
  postgrest({
    orders,
    order_items: orders.map((order) => ({
      order_id: order.id,
      product_id: PRODUTO,
      product_name: 'Painel Natal',
      unit_price: 10,
      quantity: 1,
      total_price: 10,
    })),
    products: [
      {
        id: PRODUTO,
        name: 'Painel Natal',
        seller_id: DONA,
        category_id: CATEGORIA,
        active: true,
        price: 10,
      },
    ],
    categories: [{ id: CATEGORIA, name: 'Natal', slug: 'natal' }],
  });
}

/** Nenhuma URL com mais de 100 ids num `in.(...)`. */
function maiorLoteDeIds() {
  let maior = 0;
  for (const [url] of globalThis.fetch.mock.calls) {
    for (const valor of new URL(String(url)).searchParams.values()) {
      if (valor.startsWith('in.(')) maior = Math.max(maior, valor.split(',').length);
    }
  }
  return maior;
}

beforeEach(() => {
  vi.stubEnv('ADMIN_SESSION_SECRET', 'segredo-fixo-para-testes');
  vi.stubEnv('APP_URL', APP_ORIGIN);
  vi.stubEnv('APP_ENV', 'test');
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('SUPABASE_URL', 'https://stub.supabase.co');
  vi.stubEnv('SUPABASE_ANON_KEY', 'anon');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service');
  lojaComMuitasVendas();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe(`M27 · ${VENDAS} vendas não derrubam os relatórios`, () => {
  it('Curva ABC de produtos: conta as vendas todas, sem URL gigante', async () => {
    const handler = requireCjs('../admin/abc-products.js');
    const res = createRes();
    await handler(reqComo({ email: 'admin@loja.test' }, { period: 'month' }), res);

    expect(res.statusCode).toBe(200);
    expect(res.body.totalRevenue).toBe(VENDAS * 10);
    expect(res.body.items[0]).toMatchObject({ name: 'Painel Natal', qty: VENDAS });
    expect(maiorLoteDeIds()).toBeLessThanOrEqual(100);
  });

  it('painel da professora: as vendas além da milésima também contam', async () => {
    const handler = requireCjs('../teacher/dashboard.js');
    const res = createRes();
    await handler(reqComo({ email: 'prof@loja.test', role: 'seller', userId: DONA }), res);

    expect(res.statusCode).toBe(200);
    expect(res.body.summary.sales).toBe(VENDAS);
    expect(maiorLoteDeIds()).toBeLessThanOrEqual(100);
  });

  it('Estudo de vendas: os itens de todos os pedidos aprovados entram na curva', async () => {
    const { buildSalesStudyData } = requireCjs('../../lib/sales-study.js');
    const dados = await buildSalesStudyData({ days: 30 });

    expect(dados.periodoAtual.pedidosAprovados).toBe(VENDAS);
    expect(dados.periodoAtual.curvaAbc.produtos[0]).toMatchObject({ unidades: VENDAS });
    expect(maiorLoteDeIds()).toBeLessThanOrEqual(100);
  });
});
