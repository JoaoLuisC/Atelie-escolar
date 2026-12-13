import { createRequire } from 'node:module';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ════════════════════════════════════════════════════════════════════
// M28 — relatórios por mês de Brasília, com o servidor em UTC (Vercel).
//
// KPIs e coorte usavam `getUTCMonth()`. A compra de 31/01 às 22:00 (Brasília)
// é 01/02 01:00 em UTC: ia para a coorte de fevereiro e para a receita de
// fevereiro. Numa máquina no horário de Brasília o erro não aparecia, por isso
// o TZ do processo é forçado para UTC aqui.
// ════════════════════════════════════════════════════════════════════

const requireCjs = createRequire(import.meta.url);
const cohortHandler = requireCjs('../admin/cohort.js');
const kpisHandler = requireCjs('../admin/kpis.js');
const { setSessionCookie } = requireCjs('../../lib/admin-session.js');

const APP_ORIGIN = 'https://loja.test';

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

function reqAdmin(query = {}) {
  const carrier = { setHeader: (_k, v) => (carrier.value = v) };
  setSessionCookie(carrier, { email: 'admin@loja.test' });
  return {
    method: 'GET',
    headers: { cookie: String(carrier.value).split(';')[0], origin: APP_ORIGIN },
    query,
  };
}

function stubOrders(orders) {
  globalThis.fetch = vi.fn(async (url) => {
    const tabela = new URL(String(url)).pathname.split('/rest/v1/')[1];
    const corpo = tabela === 'orders' ? orders : [];
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => corpo,
    };
  });
}

beforeEach(() => {
  vi.stubEnv('TZ', 'UTC');
  vi.stubEnv('ADMIN_SESSION_SECRET', 'segredo-fixo-para-testes');
  vi.stubEnv('APP_URL', APP_ORIGIN);
  vi.stubEnv('APP_ENV', 'test');
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('SUPABASE_URL', 'https://stub.supabase.co');
  vi.stubEnv('SUPABASE_ANON_KEY', 'anon');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service');
  vi.useFakeTimers({ toFake: ['Date'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('M28 · coorte e KPIs no mês de Brasília', () => {
  it('a 1ª compra de 31/01 às 22:00 é da coorte de janeiro', async () => {
    vi.setSystemTime(new Date('2026-03-15T12:00:00.000Z'));
    stubOrders([
      {
        id: 'o1',
        customer_email: 'ana@x.com',
        total_amount: 10,
        completed_at: '2026-02-01T01:00:00.000Z', // 31/01 22:00
      },
      {
        id: 'o2',
        customer_email: 'ana@x.com',
        total_amount: 10,
        completed_at: '2026-02-10T12:00:00.000Z',
      },
    ]);

    const res = createRes();
    await cohortHandler(reqAdmin({ months: '6' }), res);

    expect(res.statusCode).toBe(200);
    expect(res.body.cohorts.map((cohort) => cohort.cohortMonth)).toEqual(['2026-01']);
    // Comprou em janeiro e voltou em fevereiro: retenção no mês 1.
    expect(res.body.cohorts[0].retention[1]).toMatchObject({ monthKey: '2026-02', activeCount: 1 });
  });

  it('"receita do mês" de 30/11 às 22:00 ainda inclui a manhã de 30/11', async () => {
    vi.setSystemTime(new Date('2026-12-01T01:00:00.000Z')); // 30/11 22:00
    stubOrders([
      {
        id: 'o1',
        customer_email: 'ana@x.com',
        total_amount: 40,
        completed_at: '2026-11-30T13:00:00.000Z',
      },
      {
        id: 'o2',
        customer_email: 'bia@x.com',
        total_amount: 10,
        completed_at: '2026-12-01T00:30:00.000Z', // 30/11 21:30
      },
      {
        id: 'o3',
        customer_email: 'caio@x.com',
        total_amount: 7,
        completed_at: '2026-10-31T23:30:00.000Z', // 31/10 20:30
      },
    ]);

    const res = createRes();
    await kpisHandler(reqAdmin(), res);

    expect(res.statusCode).toBe(200);
    expect(res.body.kpis.revenueMTD).toBe(50);
    expect(res.body.kpis.revenuePrev).toBe(7);
  });
});
