import { createRequire } from 'node:module';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ════════════════════════════════════════════════════════════════════
// §2.1 e G8 (12/12/2026) — truncamento silencioso no /admin/dashboard.
//
// O handler varria 7 tabelas SEM `limit`, e o §2.1 pôs um teto explícito em
// cada uma. Faltava a outra metade, que este teste antes escondia: o duplo do
// PostgREST devolvia a tabela inteira, qualquer que fosse o `limit`. O de
// verdade devolve no máximo `max_rows` (1000) por requisição, SEM ERRO — então
// `limit: 20000` voltava 1000 linhas, o faturamento contava mil pedidos e o
// `truncated` nunca acendia.
//
// O duplo abaixo se comporta como o PostgREST: aplica filtro, ordem, `offset`
// e `limit`, e corta em 1000. Com ele, o teste trava as duas metades: o teto
// existe, a paginação chega até ele, e encostar nele vira sinal na resposta.
// ════════════════════════════════════════════════════════════════════

const requireCjs = createRequire(import.meta.url);
const dashboardHandler = requireCjs('../admin/dashboard.js');
const { setSessionCookie } = requireCjs('../../lib/admin-session.js');

const APP_ORIGIN = 'https://loja.test';
const MAX_ROWS = 1000;
const DONA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OUTRA = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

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

function reqComo(identity) {
  const carrier = { setHeader: (_k, v) => (carrier.value = v) };
  setSessionCookie(carrier, identity);
  return {
    method: 'GET',
    headers: { cookie: String(carrier.value).split(';')[0], origin: APP_ORIGIN },
    query: {},
  };
}

const reqAdmin = () => reqComo({ email: 'admin@loja.test' });
const reqDona = () =>
  reqComo({ email: 'dona@loja.test', role: 'seller', userId: DONA, storeOwner: true });

function casa(row, column, spec) {
  const separator = spec.indexOf('.');
  const operator = spec.slice(0, separator);
  const value = spec.slice(separator + 1);
  if (operator === 'eq') return String(row[column]) === value;
  if (operator === 'in') return value.slice(1, -1).split(',').includes(String(row[column]));
  if (operator === 'is' && value === 'null') return row[column] == null;
  throw new Error(`duplo do PostgREST: operador não suportado "${operator}"`);
}

/** PostgREST em memória: filtro, ordem, offset, limit e o teto de `max_rows`. */
function stubPostgrest(rowsByTable) {
  globalThis.fetch = vi.fn(async (url) => {
    const parsed = new URL(String(url));
    const tabela = parsed.pathname.split('/rest/v1/')[1];
    let linhas = [...(rowsByTable[tabela] || [])];

    for (const [coluna, spec] of parsed.searchParams.entries()) {
      if (['select', 'order', 'limit', 'offset'].includes(coluna)) continue;
      linhas = linhas.filter((row) => casa(row, coluna, spec));
    }
    const ordem = parsed.searchParams.get('order');
    if (ordem) {
      const chaves = ordem.split(',').map((parte) => parte.split('.'));
      linhas.sort((a, b) => {
        for (const [coluna, direcao] of chaves) {
          const x = String(a[coluna] ?? '');
          const y = String(b[coluna] ?? '');
          if (x !== y) return (x < y ? -1 : 1) * (direcao === 'desc' ? -1 : 1);
        }
        return 0;
      });
    }
    const offset = Number(parsed.searchParams.get('offset') || 0);
    const pedido = parsed.searchParams.has('limit')
      ? Number(parsed.searchParams.get('limit'))
      : Infinity;
    const corpo = linhas.slice(offset, offset + Math.min(pedido, MAX_ROWS));

    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => corpo,
      text: async () => JSON.stringify(corpo),
    };
  });
}

function pedidos(n, extra = {}) {
  return Array.from({ length: n }, (_, i) => ({
    id: `o-${String(i).padStart(6, '0')}`,
    total_amount: 1,
    payment_status: 'approved',
    created_at: `2026-11-${String((i % 28) + 1).padStart(2, '0')}T12:00:00.000Z`,
    ...extra,
  }));
}

/** Chamadas feitas a uma tabela, como URL. */
function chamadasDe(tabela) {
  return globalThis.fetch.mock.calls
    .map(([url]) => new URL(String(url)))
    .filter((url) => url.pathname.endsWith(`/rest/v1/${tabela}`));
}

// `vi.stubEnv` mexe no process.env de verdade. Trocar o objeto inteiro
// (`process.env = {...}`) faria o Node parar de reagir a `TZ`, e o teste de
// fuso abaixo passaria por acaso numa máquina que já está em Brasília.
beforeEach(() => {
  vi.stubEnv('ADMIN_SESSION_SECRET', 'segredo-fixo-para-testes');
  vi.stubEnv('APP_URL', APP_ORIGIN);
  vi.stubEnv('APP_ENV', 'test');
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('SUPABASE_URL', 'https://stub.supabase.co');
  vi.stubEnv('SUPABASE_ANON_KEY', 'anon');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('/admin/dashboard · teto explícito, paginação e truncamento visível (§2.1/G8)', () => {
  it('TODA consulta leva limit explícito, e nenhuma pede mais que uma página', async () => {
    stubPostgrest({});
    const res = createRes();
    await dashboardHandler(reqAdmin(), res);

    expect(res.statusCode).toBe(200);
    for (const tabela of Object.keys(dashboardHandler.LIMITS)) {
      const chamadas = chamadasDe(tabela);
      expect(chamadas.length, `${tabela} não foi consultada`).toBeGreaterThan(0);
      for (const url of chamadas) {
        const limite = Number(url.searchParams.get('limit'));
        expect(limite, `${tabela} sem limit`).toBeGreaterThan(0);
        // Pedir 20000 de uma vez é pedir 1000: o PostgREST corta sem erro.
        expect(limite).toBeLessThanOrEqual(Math.min(MAX_ROWS, dashboardHandler.LIMITS[tabela]));
      }
    }
  });

  it('paginada, a ordem desempata pelo id — senão uma linha repete e outra some', async () => {
    stubPostgrest({});
    await dashboardHandler(reqAdmin(), createRes());

    const [primeira] = chamadasDe('orders');
    expect(primeira.searchParams.get('order')).toBe('created_at.desc,id.desc');
  });

  it('G8: 1500 pedidos aprovados contam os 1500 — antes o resumo parava em 1000', async () => {
    stubPostgrest({ orders: pedidos(1500) });
    const res = createRes();
    await dashboardHandler(reqAdmin(), res);

    expect(res.body.orders).toHaveLength(1500);
    expect(res.body.summary.totalOrders).toBe(1500);
    expect(res.body.summary.revenueTotal).toBe(1500);
    expect(new Set(res.body.orders.map((order) => order.id)).size).toBe(1500);
    // Duas páginas cheias não são teto: o aviso fica apagado.
    expect(res.body.truncated).toEqual([]);
  });

  it('caso normal: `truncated` volta vazio', async () => {
    stubPostgrest({ orders: [{ id: '1', total_amount: 10, payment_status: 'approved' }] });
    const res = createRes();
    await dashboardHandler(reqAdmin(), res);

    expect(res.body.truncated).toEqual([]);
  });

  it('encostou no teto de verdade: a tabela aparece em `truncated`', async () => {
    // O sinal precisa chegar à TELA. Um `log.warn` sozinho não serve: quem olha
    // o número do faturamento é a dona da loja, e ela não lê log da Vercel.
    const limiteDeOrders = dashboardHandler.LIMITS.orders;
    stubPostgrest({ orders: pedidos(limiteDeOrders + 5) });

    const res = createRes();
    await dashboardHandler(reqAdmin(), res);

    expect(res.body.orders).toHaveLength(limiteDeOrders);
    expect(res.body.truncated).toContain('orders');
  });

  it('declara a política de cache de relatório administrativo (regra E4)', async () => {
    // Era `private, max-age=3600`. A validação de 2026-10-01 mostrou o custo:
    // depois de salvar, a lista continuava velha (ADM-24), e depois do LOGOUT
    // o painel seguia exibindo este payload — com e-mails de clientes — a
    // partir do cache do navegador (ADM-01/CROSS-13). Dado de admin não fica
    // guardado em lugar nenhum.
    stubPostgrest({});
    const res = createRes();
    await dashboardHandler(reqAdmin(), res);

    expect(res.headers['cache-control']).toMatch(/no-store/);
    expect(res.headers['cache-control']).not.toMatch(/max-age=[1-9]/);
  });

  it('valores de dinheiro do resumo saem com 2 casas (ADM-17)', async () => {
    stubPostgrest({
      orders: [
        { id: '1', total_amount: 0.1, payment_status: 'approved' },
        { id: '2', total_amount: 0.2, payment_status: 'approved' },
      ],
    });
    const res = createRes();
    await dashboardHandler(reqAdmin(), res);

    expect(res.body.summary.revenueTotal).toBe(0.3);
  });
});

describe('/admin/dashboard · o que a tela precisa para não mentir', () => {
  it('B21: o pedido traz cupom e desconto — o modal mostra a linha de desconto', async () => {
    stubPostgrest({
      orders: [
        {
          id: 'o1',
          total_amount: 11.61,
          coupon_code: 'DEZ',
          discount_amount: 1.29,
          payment_status: 'approved',
        },
      ],
    });
    const res = createRes();
    await dashboardHandler(reqAdmin(), res);

    expect(chamadasDe('orders')[0].searchParams.get('select')).toMatch(
      /coupon_code.*discount_amount/,
    );
    expect(res.body.orders[0]).toMatchObject({ couponCode: 'DEZ', discountAmount: 1.29 });
  });

  it('B25/M26: a dona recebe a contagem GLOBAL da categoria e o aviso de produto sem dona', async () => {
    const CATEGORIA = 'c0c0c0c0-0000-4000-8000-000000000001';
    stubPostgrest({
      categories: [{ id: CATEGORIA, name: 'Natal' }],
      products: [
        { id: 'p1', seller_id: DONA, category_id: CATEGORIA },
        { id: 'p2', seller_id: OUTRA, category_id: CATEGORIA },
        { id: 'p3', seller_id: null, category_id: CATEGORIA },
        { id: 'p4', seller_id: null, category_id: null },
      ],
    });
    const res = createRes();
    await dashboardHandler(reqDona(), res);

    expect(res.statusCode).toBe(200);
    // A lista é só a dela...
    expect(res.body.products.map((product) => product.id)).toEqual(['p1']);
    // ...mas excluir a categoria deixa os TRÊS "Sem categoria".
    expect(res.body.categories[0].productCount).toBe(3);
    expect(res.body.summary.unownedProducts).toBe(2);
  });

  it('M28: "Faturamento do mês" usa o mês de Brasília — 30/11 às 22:00 ainda é novembro', async () => {
    // 01/12 01:00 UTC = 30/11 22:00 em Brasília. Na Vercel (UTC) o mês já
    // tinha virado, e só entrava o que foi vendido depois das 21:00.
    vi.stubEnv('TZ', 'UTC');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-01T01:00:00.000Z'));
    stubPostgrest({
      orders: [
        {
          id: 'manha',
          total_amount: 40,
          payment_status: 'approved',
          completed_at: '2026-11-30T13:00:00.000Z',
        },
        {
          id: 'noite',
          total_amount: 10,
          payment_status: 'approved',
          completed_at: '2026-12-01T00:30:00.000Z',
        },
        {
          id: 'outubro',
          total_amount: 99,
          payment_status: 'approved',
          completed_at: '2026-10-31T12:00:00.000Z',
        },
      ],
    });
    const res = createRes();
    await dashboardHandler(reqAdmin(), res);

    expect(res.body.summary.revenueMonth).toBe(50);
  });
});
