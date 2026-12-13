/**
 * Export CSV minimalista (regra I4 — Export CSV em qualquer relatório).
 *
 * Sem dependência externa. Lida com:
 * - separador `;`: é o que o Excel em português espera. Com `,` a linha
 *   inteira caía na coluna A e nada somava (M42 da revisão de 12/12/2026) —
 *   os números já saem com vírgula decimal (formatCsvNumber).
 * - escape de aspas duplas e do separador (RFC 4180)
 * - neutralização de fórmula: texto que começa com `=`, `+`, `-`, `@`, tab ou
 *   `\r` ganha um `'` na frente. Nome de produto de professora como
 *   `=HIPERLINK(...)` virava fórmula ao abrir a planilha.
 * - BOM UTF-8 para Excel abrir com acento correto
 * - download via Blob no browser
 */

const SEPARATOR = ';';

// Número puro ("-12,50", "+3", "1234.5") continua número: neutralizar o
// negativo faria a coluna parar de somar.
const PURE_NUMBER = /^[-+]?\d+([.,]\d+)?$/;
const FORMULA_START = /^[=+\-@\t\r]/;

function escapeCell(value) {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (FORMULA_START.test(str) && !PURE_NUMBER.test(str)) str = `'${str}`;
  if (/["\n\r;]/.test(str)) {
    return `"${str.replaceAll('"', '""')}"`;
  }
  return str;
}

/**
 * @param {Array<{key, label}>} columns
 * @param {Array<object>} rows
 * @returns {string}
 */
export function buildCsv(columns, rows) {
  const header = columns.map((c) => escapeCell(c.label || c.key)).join(SEPARATOR);
  const body = (rows || [])
    .map((row) =>
      columns
        .map((c) => {
          const value = typeof c.format === 'function' ? c.format(row[c.key], row) : row[c.key];
          return escapeCell(value);
        })
        .join(SEPARATOR),
    )
    .join('\n');
  return `${header}\n${body}`;
}

/**
 * Dispara download de CSV no browser. Adiciona BOM (U+FEFF) para Excel
 * abrir com codificação UTF-8 corretamente — sem isso, acentos quebram.
 */
export function downloadCsv({ columns, rows, filename = 'export.csv' }) {
  const csv = buildCsv(columns, rows);
  const blob = new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = globalThis.document?.createElement('a');
  if (!link) return;
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  globalThis.document.body?.appendChild(link);
  link.click();
  globalThis.document.body?.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
