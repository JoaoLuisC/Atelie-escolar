import { createRequire } from 'node:module';

import { describe, expect, it } from 'vitest';

// lib/funnel-metrics.js — os cálculos do funil compartilhados pela aba Funil e
// pelo Estudo de vendas.

const {
  FUNNEL_STEPS,
  bucketBySessionAndEvent,
  buildFunnel,
  buildAttribution,
  buildDailyPurchases,
} = createRequire(import.meta.url)('../funnel-metrics.js');

describe('compras por dia (M28)', () => {
  it('agrupa pelo dia de Brasília — a compra das 22:00 fica no mesmo dia', () => {
    expect(
      buildDailyPurchases([
        { payment_status: 'approved', completed_at: '2026-11-30T13:00:00.000Z' },
        // 30/11 às 22:00 em Brasília; em UTC já é 01/12.
        { payment_status: 'approved', completed_at: '2026-12-01T01:00:00.000Z' },
        { payment_status: 'approved', created_at: '2026-12-01T03:00:00.000Z' },
        { payment_status: 'pending', completed_at: '2026-11-30T13:00:00.000Z' },
      ]),
    ).toEqual([
      { date: '2026-11-30', count: 2 },
      { date: '2026-12-01', count: 1 },
    ]);
  });
});

describe('funil', () => {
  it('conta sessões distintas por etapa e a conversão da anterior', () => {
    const sessions = bucketBySessionAndEvent([
      { event_name: 'view_catalog', session_id: 'a' },
      { event_name: 'view_catalog', session_id: 'a' },
      { event_name: 'view_catalog', session_id: 'b' },
      { event_name: 'view_item', session_id: 'a' },
      { event_name: 'view_item', session_id: '' },
    ]);

    const funil = buildFunnel(sessions, 1);

    expect(funil.map((s) => s.key)).toEqual(FUNNEL_STEPS.map((s) => s.key));
    expect(funil.map((s) => s.count)).toEqual([2, 1, 0, 0, 1]);
    expect(funil[1].conversionFromPrevious).toBe(0.5);
    expect(funil[3].conversionFromPrevious).toBe(0);
  });

  it('atribuição soma só pedidos aprovados, por origem', () => {
    const { items, totalRevenue, totalApproved } = buildAttribution([
      {
        payment_status: 'approved',
        total_amount: 30,
        attribution_data: { utm_source: 'Instagram' },
      },
      { payment_status: 'approved', total_amount: 10, attribution_data: {} },
      { payment_status: 'pending', total_amount: 99, attribution_data: { utm_source: 'tiktok' } },
    ]);

    expect(totalApproved).toBe(2);
    expect(totalRevenue).toBe(40);
    expect(items.map((i) => [i.source, i.revenue])).toEqual([
      ['instagram', 30],
      ['direct', 10],
    ]);
  });
});
