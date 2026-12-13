// ════════════════════════════════════════════════════════════════════
// DIA E MÊS NO HORÁRIO DE BRASÍLIA (America/Sao_Paulo) — M28 da revisão
// de 12/12/2026.
//
// Os relatórios agrupavam por `toISOString().slice(0, 10)` e por
// `getUTCMonth()`, ou seja, em UTC — e o servidor da Vercel roda em UTC. Uma
// venda às 22:00 de 30/11 caía em 01/12: o "Faturamento do mês" de 30/11 à
// noite mostrava só o que entrou depois das 21:00, e a compra de 31/01 às
// 22:00 ia para a coorte de fevereiro. Numa máquina no horário de Brasília
// nada disso aparecia, por isso passou.
//
// Este módulo é o lugar ÚNICO dessa regra nos handlers. O painel (browser) usa
// o espelho `src/utils/timezone.js` — CommonJS não entra no bundle (ADR 0001),
// a mesma restrição de `src/utils/abc.js` — e
// `src/utils/__tests__/timezone-parity.test.js` falha se os dois divergirem.
//
// O fuso vem do `Intl` (e não de um "−3h" fixo) para continuar certo se o
// horário de verão voltar.
// ════════════════════════════════════════════════════════════════════

const STORE_TIME_ZONE = 'America/Sao_Paulo';

const partsFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: STORE_TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

const pad2 = (value) => String(value).padStart(2, '0');

/** `Date` válido, ou `null` (ausente, vazio ou ilegível). */
function toValidDate(value) {
  if (value == null || value === '') return null;
  const dt = value instanceof Date ? value : new Date(value);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

/** Ano, mês (1–12), dia, hora, minuto e segundo no horário de Brasília. */
function zonedParts(value) {
  const dt = toValidDate(value);
  if (!dt) return null;
  const parts = {};
  for (const { type, value: text } of partsFormatter.formatToParts(dt)) {
    if (type !== 'literal') parts[type] = Number(text);
  }
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour % 24,
    minute: parts.minute,
    second: parts.second,
  };
}

/** `YYYY-MM-DD` do dia em Brasília, ou `null`. */
function zonedDayKey(value) {
  const parts = zonedParts(value);
  return parts ? `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}` : null;
}

/** `YYYY-MM` do mês em Brasília, ou `null`. */
function zonedMonthKey(value) {
  const parts = zonedParts(value);
  return parts ? `${parts.year}-${pad2(parts.month)}` : null;
}

/** Diferença (ms) entre o relógio de Brasília e o UTC naquele instante. */
function offsetMs(instantMs) {
  const parts = zonedParts(new Date(instantMs));
  const wallClock = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  return wallClock - Math.floor(instantMs / 1000) * 1000;
}

/**
 * Instante (UTC) em que o relógio de Brasília marca a data/hora dada. Mês e
 * dia fora da faixa "transbordam" como em `Date.UTC` (mês 0 = dezembro do ano
 * anterior), o que permite somar e subtrair meses e dias direto.
 */
function zonedTimeToDate(year, month, day = 1, hour = 0, minute = 0, second = 0) {
  const asUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  const firstGuess = asUtc - offsetMs(asUtc);
  return new Date(asUtc - offsetMs(firstGuess));
}

/** 00:00 do dia 1 do mês de Brasília que contém `value`, deslocado em `monthOffset` meses. */
function startOfZonedMonth(value = new Date(), monthOffset = 0) {
  const parts = zonedParts(value);
  if (!parts) return null;
  return zonedTimeToDate(parts.year, parts.month + monthOffset, 1);
}

/** 00:00 do dia de Brasília que contém `value`, deslocado em `dayOffset` dias. */
function startOfZonedDay(value = new Date(), dayOffset = 0) {
  const parts = zonedParts(value);
  if (!parts) return null;
  return zonedTimeToDate(parts.year, parts.month, parts.day + dayOffset);
}

/** `YYYY-MM-DD` + `days` dias (aritmética de calendário, sem fuso). */
function addDaysToKey(dayKey, days) {
  const [year, month, day] = String(dayKey).split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** `YYYY-MM` + `months` meses (aritmética de calendário, sem fuso). */
function addMonthsToKey(monthKey, months) {
  const [year, month] = String(monthKey).split('-').map(Number);
  const dt = new Date(Date.UTC(year, month - 1 + months, 1));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}`;
}

/** Meses de calendário de `fromKey` até `toKey` (`YYYY-MM`). */
function monthsBetweenKeys(fromKey, toKey) {
  const [fromYear, fromMonth] = String(fromKey).split('-').map(Number);
  const [toYear, toMonth] = String(toKey).split('-').map(Number);
  return (toYear - fromYear) * 12 + (toMonth - fromMonth);
}

module.exports = {
  STORE_TIME_ZONE,
  addDaysToKey,
  addMonthsToKey,
  monthsBetweenKeys,
  startOfZonedDay,
  startOfZonedMonth,
  zonedDayKey,
  zonedMonthKey,
  zonedParts,
  zonedTimeToDate,
};
