import { createRequire } from 'node:module';

import { describe, expect, it } from 'vitest';

import * as front from '../timezone';

const requireCjs = createRequire(import.meta.url);
const back = requireCjs('../../../lib/timezone.js');

// ════════════════════════════════════════════════════════════════════
// DIA/MÊS DE BRASÍLIA — o mesmo helper em dois lugares (M28).
//
// lib/timezone.js (handlers) e src/utils/timezone.js (painel) existem em
// dobro só por restrição de bundle (ADR 0001), como a curva ABC. Os gráficos
// do painel e os relatórios do servidor aparecem lado a lado: se um agrupar
// em Brasília e o outro em UTC, o mesmo dia mostra dois totais. Este teste
// falha se as cópias divergirem, e trava a regra nas bordas que a revisão
// apontou (21:00–23:59 de Brasília, virada de mês e de ano).
// ════════════════════════════════════════════════════════════════════

const INSTANTES = [
  '2026-11-30T13:00:00.000Z',
  '2026-11-30T23:59:59.000Z',
  '2026-12-01T00:30:00.000Z', // 30/11 21:30 em Brasília
  '2026-12-01T02:59:59.000Z', // 30/11 23:59:59
  '2026-12-01T03:00:00.000Z', // 01/12 00:00
  '2027-01-01T02:00:00.000Z', // 31/12 23:00 — ainda é o ano anterior
  '2026-02-01T01:00:00.000Z', // 31/01 22:00 — coorte de janeiro, não fevereiro
  '2024-02-29T12:00:00.000Z',
  // Com horário de verão (2018/2019), o deslocamento era −2h.
  '2018-11-04T02:30:00.000Z',
  '2018-11-04T03:30:00.000Z',
  '2019-02-17T01:30:00.000Z',
  '2019-02-17T02:30:00.000Z',
];

const FUNCOES_DE_INSTANTE = ['zonedDayKey', 'zonedMonthKey', 'zonedParts'];

describe('lib/timezone.js ≡ src/utils/timezone.js', () => {
  it('exportam o mesmo conjunto de funções', () => {
    expect(Object.keys(front).sort()).toEqual(Object.keys(back).sort());
  });

  it.each(INSTANTES)('%s: mesmos dia, mês e partes', (instante) => {
    for (const nome of FUNCOES_DE_INSTANTE) {
      expect(front[nome](instante), nome).toEqual(back[nome](instante));
    }
    for (const deslocamento of [-13, -1, 0, 1, 6]) {
      expect(front.startOfZonedMonth(instante, deslocamento)).toEqual(
        back.startOfZonedMonth(instante, deslocamento),
      );
      expect(front.startOfZonedDay(instante, deslocamento)).toEqual(
        back.startOfZonedDay(instante, deslocamento),
      );
    }
  });

  it('mesma aritmética de chaves', () => {
    for (const [chave, n] of [
      ['2026-01-31', 1],
      ['2026-03-01', -1],
      ['2026-12-31', 1],
    ]) {
      expect(front.addDaysToKey(chave, n)).toBe(back.addDaysToKey(chave, n));
    }
    for (const [chave, n] of [
      ['2026-01', -1],
      ['2026-12', 1],
      ['2026-06', -18],
    ]) {
      expect(front.addMonthsToKey(chave, n)).toBe(back.addMonthsToKey(chave, n));
    }
    expect(front.monthsBetweenKeys('2025-11', '2026-02')).toBe(
      back.monthsBetweenKeys('2025-11', '2026-02'),
    );
  });
});

describe('a regra em si (servidor em UTC, loja em Brasília)', () => {
  const { startOfZonedMonth, zonedDayKey, zonedMonthKey } = back;

  it('22:00 de 30/11 em Brasília ainda é 30/11 e novembro', () => {
    expect(zonedDayKey('2026-12-01T01:00:00.000Z')).toBe('2026-11-30');
    expect(zonedMonthKey('2026-12-01T01:00:00.000Z')).toBe('2026-11');
    expect(zonedDayKey('2026-12-01T03:00:00.000Z')).toBe('2026-12-01');
  });

  it('31/01 às 22:00 é janeiro (coorte e "mês passado")', () => {
    expect(zonedMonthKey('2026-02-01T01:00:00.000Z')).toBe('2026-01');
  });

  it('o mês começa à meia-noite de Brasília (03:00 UTC)', () => {
    expect(startOfZonedMonth('2026-12-01T01:00:00.000Z').toISOString()).toBe(
      '2026-11-01T03:00:00.000Z',
    );
    expect(startOfZonedMonth('2026-12-15T12:00:00.000Z', -1).toISOString()).toBe(
      '2026-11-01T03:00:00.000Z',
    );
    expect(startOfZonedMonth('2026-01-15T12:00:00.000Z', -1).toISOString()).toBe(
      '2025-12-01T03:00:00.000Z',
    );
  });

  it('em horário de verão, a meia-noite era 02:00 UTC', () => {
    expect(startOfZonedMonth('2018-12-10T12:00:00.000Z').toISOString()).toBe(
      '2018-12-01T02:00:00.000Z',
    );
  });

  it('data ausente ou ilegível vira null, não "Invalid Date"', () => {
    expect(zonedDayKey(null)).toBeNull();
    expect(zonedDayKey('')).toBeNull();
    expect(zonedMonthKey('ontem')).toBeNull();
  });
});
