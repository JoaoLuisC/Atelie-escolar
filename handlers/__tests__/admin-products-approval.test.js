import { createRequire } from 'node:module';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ════════════════════════════════════════════════════════════════════
// /admin/products × material de professora (M25/B6, revisão de 12/12/2026).
//
// 1. APROVAÇÃO. O material da professora nasce fora da loja
//    (handlers/teacher/products.js) e quem o publica é o admin. Ativar pelo
//    painel grava `approved_at`; é ela que libera a professora a pausar e
//    reativar sozinha depois.
// 2. PASTA. A dona da loja (sessão `seller`) só aponta o produto para arquivo
//    da pasta dela — o mesmo prefixo que o envio grava (upload-url.js).
//
// Handler de produção inteiro, com só o PostgREST trocado por um duplo em
// memória (mesmo desenho de admin-products-category.test.js).
// ════════════════════════════════════════════════════════════════════

const requireCjs = createRequire(import.meta.url);
const productsHandler = requireCjs('../admin/products.js');
const { setSessionCookie } = requireCjs('../../lib/admin-session.js');

const APP_ORIGIN = 'https://loja.test';
const PRODUTO_ID = '55392863-def7-49b9-a803-abb4f29b5854';
const DONA_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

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

function request(method, body, identity = { email: 'admin@loja.test' }) {
  const carrier = { setHeader: (_k, v) => (carrier.value = v) };
  setSessionCookie(carrier, identity);
  return {
    method,
    headers: { cookie: String(carrier.value).split(';')[0], origin: APP_ORIGIN },
    query: {},
    body,
  };
}

const DONA = { email: 'dona@loja.test', role: 'seller', userId: DONA_ID, storeOwner: true };

/** PostgREST em memória: GET filtra por `col=eq.valor`, POST insere, PATCH atualiza. */
function installFakeDb(tables) {
  let seq = 0;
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

    let data = [];
    if (method === 'GET') {
      data = rows.filter(matches);
    } else if (method === 'POST') {
      const payload = JSON.parse(options.body);
      const novas = (Array.isArray(payload) ? payload : [payload]).map((row) => ({
        id: row.id ?? `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
        ...row,
      }));
      rows.push(...novas);
      data = novas;
    } else if (method === 'PATCH') {
      const payload = JSON.parse(options.body);
      data = rows.filter(matches).map((row) => Object.assign(row, payload));
    }

    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => data,
      text: async () => JSON.stringify(data),
    };
  });
  return tables;
}

function materialPendente(extra = {}) {
  return {
    id: PRODUTO_ID,
    name: 'Kit da professora',
    description: '',
    price: 9.9,
    image_url: '',
    images: [],
    videos: [],
    download_url: 'product_files/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/1765500000000-abc123-kit.pdf',
    seller_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    active: false,
    approved_at: null,
    ...extra,
  };
}

let ambienteOriginal;

beforeEach(() => {
  ambienteOriginal = { ...process.env };
  process.env.ADMIN_SESSION_SECRET = 'segredo-fixo-para-testes';
  process.env.APP_URL = APP_ORIGIN;
  process.env.APP_ENV = 'test';
  process.env.NODE_ENV = 'test';
  process.env.SUPABASE_URL = 'https://stub.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'anon';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service';
});

afterEach(() => {
  process.env = ambienteOriginal;
  vi.restoreAllMocks();
});

describe('/admin/products · aprovação do material de professora (B6)', () => {
  it('PATCH active=true do admin publica e grava approved_at', async () => {
    const db = installFakeDb({ products: [materialPendente()] });

    const res = createRes();
    await productsHandler(request('PATCH', { id: PRODUTO_ID, active: true }), res);

    expect(res.statusCode).toBe(200);
    expect(db.products[0].active).toBe(true);
    expect(db.products[0].approved_at).toEqual(expect.any(String));
  });

  it('PATCH active=false (pausar) não mexe na aprovação', async () => {
    const db = installFakeDb({ products: [materialPendente({ active: true })] });

    const res = createRes();
    await productsHandler(request('PATCH', { id: PRODUTO_ID, active: false }), res);

    expect(res.statusCode).toBe(200);
    expect(db.products[0].active).toBe(false);
    expect(db.products[0].approved_at).toBeNull();
  });

  it('ativar pelo wizard (PUT) também aprova', async () => {
    const db = installFakeDb({ products: [materialPendente()] });

    const res = createRes();
    await productsHandler(request('PUT', { id: PRODUTO_ID, active: true }), res);

    expect(res.statusCode).toBe(200);
    expect(db.products[0].approved_at).toEqual(expect.any(String));
  });

  it('produto criado já ativo pelo admin nasce aprovado', async () => {
    const db = installFakeDb({ categories: [] });

    const res = createRes();
    await productsHandler(request('POST', { name: 'Kit', price: 5, active: true }), res);

    expect(res.statusCode).toBe(201);
    expect(db.products[0].approved_at).toEqual(expect.any(String));
  });
});

describe('/admin/products · arquivo na pasta da dona da loja (M25)', () => {
  it('a dona não cria produto apontando para arquivo fora da pasta dela', async () => {
    const db = installFakeDb({ categories: [] });

    const res = createRes();
    await productsHandler(
      request(
        'POST',
        { name: 'Kit', price: 5, downloadUrl: 'product_files/kit-de-outra.pdf' },
        DONA,
      ),
      res,
    );

    expect(res.statusCode).toBe(400);
    expect(db.products || []).toHaveLength(0);
  });

  it('a dona cria produto com arquivo da pasta dela', async () => {
    const db = installFakeDb({ categories: [] });

    const res = createRes();
    await productsHandler(
      request(
        'POST',
        {
          name: 'Kit',
          price: 5,
          downloadUrl: `product_files/${DONA_ID}/1765500000000-abc123-kit.pdf`,
        },
        DONA,
      ),
      res,
    );

    expect(res.statusCode).toBe(201);
    expect(db.products[0].seller_id).toBe(DONA_ID);
  });

  it('editar produto antigo dela sem trocar o arquivo continua funcionando', async () => {
    const db = installFakeDb({
      products: [
        materialPendente({
          seller_id: DONA_ID,
          active: true,
          download_url: 'product_files/arquivo-antigo.pdf',
        }),
      ],
    });

    const res = createRes();
    await productsHandler(request('PUT', { id: PRODUTO_ID, price: 12 }, DONA), res);

    expect(res.statusCode).toBe(200);
    expect(db.products[0].price).toBe(12);
  });

  it('trocar o arquivo por um fora da pasta dela é 400', async () => {
    const db = installFakeDb({
      products: [materialPendente({ seller_id: DONA_ID, active: true })],
    });

    const res = createRes();
    await productsHandler(
      request('PUT', { id: PRODUTO_ID, downloadUrl: 'product_files/kit-de-outra.pdf' }, DONA),
      res,
    );

    expect(res.statusCode).toBe(400);
    expect(db.products[0].download_url).not.toBe('product_files/kit-de-outra.pdf');
  });
});
