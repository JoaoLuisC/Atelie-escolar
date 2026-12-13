// ════════════════════════════════════════════════════════════════════
// Dia e mês no horário de Brasília — espelho de `lib/timezone.js` (M28).
//
// ── POR QUE É UMA CÓPIA, E NÃO UM IMPORT ────────────────────────────
// O original é CommonJS e roda em Node (ADR 0001); importá-lo aqui arrastaria
// o módulo para o bundle do browser. Mesma solução de `src/utils/abc.js`: a
// duplicação é guardada por `src/utils/__tests__/timezone-parity.test.js`, que
// compara as duas implementações e falha se divergirem.
//
// Importa porque as duas alimentam a MESMA tela: o "Faturamento do mês" vem do
// servidor (handlers/admin/dashboard.js) e o "vs mês anterior" ao lado dele é
// calculado aqui (derive.js). Fusos diferentes nos dois comparavam meses
// diferentes no mesmo card.
// ════════════════════════════════════════════════════════════════════

export const STORE_TIME_ZONE = 'America/Sao_Paulo';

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

function toValidDate(value) {
  if (value == null || value === '') return null;
  const dt = value instanceof Date ? value : new Date(value);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

/** Ano, mês (1–12), dia, hora, minuto e segundo no horário de Brasília. */
export function zonedParts(value) {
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
export function zonedDayKey(value) {
  const parts = zonedParts(value);
  return parts ? `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}` : null;
}

/** `YYYY-MM` do mês em Brasília, ou `null`. */
export function zonedMonthKey(value) {
  const parts = zonedParts(value);
  return parts ? `${parts.year}-${pad2(parts.month)}` : null;
}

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

/** Instante (UTC) em que o relógio de Brasília marca a data/hora dada. */
export function zonedTimeToDate(year, month, day = 1, hour = 0, minute = 0, second = 0) {
  const asUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  const firstGuess = asUtc - offsetMs(asUtc);
  return new Date(asUtc - offsetMs(firstGuess));
}

/** 00:00 do dia 1 do mês de Brasília que contém `value`, deslocado em `monthOffset` meses. */
export function startOfZonedMonth(value = new Date(), monthOffset = 0) {
  const parts = zonedParts(value);
  if (!parts) return null;
  return zonedTimeToDate(parts.year, parts.month + monthOffset, 1);
}

/** 00:00 do dia de Brasília que contém `value`, deslocado em `dayOffset` dias. */
export function startOfZonedDay(value = new Date(), dayOffset = 0) {
  const parts = zonedParts(value);
  if (!parts) return null;
  return zonedTimeToDate(parts.year, parts.month, parts.day + dayOffset);
}

/** `YYYY-MM-DD` + `days` dias (aritmética de calendário, sem fuso). */
export function addDaysToKey(dayKey, days) {
  const [year, month, day] = String(dayKey).split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** `YYYY-MM` + `months` meses (aritmética de calendário, sem fuso). */
export function addMonthsToKey(monthKey, months) {
  const [year, month] = String(monthKey).split('-').map(Number);
  const dt = new Date(Date.UTC(year, month - 1 + months, 1));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}`;
}

/** Meses de calendário de `fromKey` até `toKey` (`YYYY-MM`). */
export function monthsBetweenKeys(fromKey, toKey) {
  const [fromYear, fromMonth] = String(fromKey).split('-').map(Number);
  const [toYear, toMonth] = String(toKey).split('-').map(Number);
  return (toYear - fromYear) * 12 + (toMonth - fromMonth);
}
