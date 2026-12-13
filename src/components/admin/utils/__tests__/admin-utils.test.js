import { createRequire } from 'node:module';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { categoryLabel, ORPHAN_CATEGORY_LABEL } from '../category-label';
import {
  deriveComparisonDelta,
  deriveDailyRevenue,
  deriveFaturamentoSeries,
  deriveMonthlyComparison,
  deriveMonthSparkline,
  deriveTicketMedio,
  MAX_HOME_SECTIONS,
  parseHomeSectionsSetting,
} from '../derive';
import { friendlyAdminError, NETWORK_ERROR_MESSAGE } from '../errors';

const requireCjs = createRequire(import.meta.url);

describe('categoryLabel (ADM-04/ADM-35)', () => {
  it('nome em formato UUID não é exibido como nome', () => {
    expect(categoryLabel('d8f53f51-0074-41c5-b825-888237692d36')).toBe(ORPHAN_CATEGORY_LABEL);
  });

  it('nome normal passa; vazio vira o fallback', () => {
    expect(categoryLabel('Festa Junina')).toBe('Festa Junina');
    expect(categoryLabel('')).toBe('Sem categoria');
  });
});

describe('friendlyAdminError (ADM-50)', () => {
  it('"Failed to fetch" vira mensagem em português', () => {
    expect(friendlyAdminError(new TypeError('Failed to fetch'))).toBe(NETWORK_ERROR_MESSAGE);
  });

  it('mensagem da API passa intacta; sem mensagem, o fallback', () => {
    expect(friendlyAdminError(new Error('Categoria já existe.'))).toBe('Categoria já existe.');
    expect(friendlyAdminError(null, 'Erro X.')).toBe('Erro X.');
  });
});

describe('derive · barras e rótulos (ADM-15/ADM-20)', () => {
  it('mês sem venda fica sem barra; seis meses zerados viram lista vazia', () => {
    expect(deriveFaturamentoSeries([])).toEqual([]);

    const agora = new Date();
    const serie = deriveFaturamentoSeries([{ totalAmount: 100, completedAt: agora.toISOString() }]);
    expect(serie).toHaveLength(6);
    expect(serie.at(-1).pct).toBe(100);
    expect(serie.slice(0, 5).every((mes) => mes.pct === 0)).toBe(true);
  });

  it('nome do mês só com a 1ª letra maiúscula ("Setembro de 2026")', () => {
    const [anterior] = deriveMonthlyComparison([]);
    expect(anterior.label).toMatch(/^[A-ZÀ-Ú][a-zà-ú]+ de \d{4}$/);
  });
});

describe('derive · variação a partir de zero (ACH-08 de 05/10)', () => {
  const setembroZerado = { label: 'set', gross: 0, qty: 0, avg: 0 };
  const outubro = { label: 'out', gross: 12.9, qty: 1, avg: 12.9 };

  it('mês anterior zerado é "novo", não "+100%"', () => {
    expect(deriveComparisonDelta([setembroZerado, outubro])).toEqual({ pct: 0, trend: 'new' });
    expect(deriveTicketMedio([setembroZerado, outubro])).toMatchObject({ pct: 0, trend: 'new' });
  });

  it('com base diferente de zero, o percentual continua calculado', () => {
    const agosto = { label: 'ago', gross: 10, qty: 1, avg: 10 };
    expect(deriveComparisonDelta([agosto, outubro])).toMatchObject({ trend: 'up' });
    expect(deriveComparisonDelta([agosto, outubro]).pct).toBeCloseTo(29, 0);
  });
});

describe('derive · dia e mês de Brasília (M28)', () => {
  // 30/11 às 22:00 em Brasília = 01/12 01:00 UTC. O navegador fica em UTC no
  // teste para o `toISOString()`/`getMonth()` antigos não acertarem por acaso.
  const AGORA = new Date('2026-12-01T01:00:00.000Z');
  const vendas = [
    { totalAmount: 30, completedAt: '2026-11-30T13:00:00.000Z' },
    { totalAmount: 20, completedAt: '2026-12-01T00:30:00.000Z' }, // 30/11 21:30
    { totalAmount: 5, completedAt: '2026-10-31T23:00:00.000Z' }, // 31/10 20:00
  ];

  afterEach(() => vi.unstubAllEnvs());

  it('a venda das 21:30 de 30/11 é de 30/11 — barra do dia e sparkline', () => {
    vi.stubEnv('TZ', 'UTC');
    const dias = deriveDailyRevenue(vendas, 7, AGORA);
    expect(dias.at(-1)).toMatchObject({ label: '30/11', value: 50 });

    expect(deriveMonthSparkline(vendas, 14, AGORA).at(-1)).toBe(50);
  });

  it('...e de novembro — card do mês e série de seis meses', () => {
    vi.stubEnv('TZ', 'UTC');
    const [outubro, novembro] = deriveMonthlyComparison(vendas, AGORA);
    expect(novembro).toMatchObject({ label: 'Novembro de 2026', gross: 50, qty: 2 });
    expect(outubro).toMatchObject({ label: 'Outubro de 2026', gross: 5 });

    const serie = deriveFaturamentoSeries(vendas, 6, AGORA);
    expect(serie.at(-1)).toMatchObject({ value: 50 });
    expect(serie.at(-1).label).toMatch(/^nov/);
  });
});

describe('vitrine · lista salva é a escolha da dona (B8)', () => {
  const categorias = [
    { id: 'c1', name: 'Natal' },
    { id: 'c2', name: 'Páscoa' },
  ];

  it('lista vazia salva continua vazia — não volta o padrão', () => {
    expect(parseHomeSectionsSetting({ sections: [] }, categorias)).toEqual([]);
  });

  it('vitrine nunca salva mostra o padrão para começar', () => {
    for (const nuncaSalva of [null, undefined, {}]) {
      const sections = parseHomeSectionsSetting(nuncaSalva, categorias);
      expect(sections.map((section) => section.type)).toEqual([
        'category',
        'category',
        'best_sellers',
        'new_arrivals',
      ]);
    }
  });

  it('o teto de faixas do editor é o mesmo do servidor', () => {
    const { MAX_HOME_SECTIONS: doServidor } = requireCjs('../../../../../lib/store-content.js');
    expect(MAX_HOME_SECTIONS).toBe(doServidor);
  });
});
