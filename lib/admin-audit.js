const crypto = require('node:crypto');
const {
  getSupabaseConfig,
  serviceRoleHelpers: { insertIntoTable },
} = require('./supabase');
const { extractClientIp, recordSecurityEvent } = require('./security-logger');
const { getAdminIdentity } = require('./admin-session');
const { createLogger } = require('./logger');

const log = createLogger('admin-audit');

// ════════════════════════════════════════════════════════════════════
// Audit log do painel admin (regra I1). Best-effort: NUNCA lança — uma
// falha de auditoria não pode derrubar a operação que a disparou.
// Tabela: public.admin_audit_log (migration phase4_admin_audit_log).
// ════════════════════════════════════════════════════════════════════

// Campos sensíveis que não vão pro audit em texto puro.
const REDACT_KEYS = new Set([
  'password',
  'factorCode',
  'challengeToken',
  'token',
  'accessToken',
  'secret',
]);

// ── MINIMIZAÇÃO DE DADOS PESSOAIS (achado M21, revisão 12/12) ────────
// A trilha gravava o corpo da requisição como veio. Um cupom de "Pessoas
// específicas" levava a lista de e-mails para a trilha a cada salvamento, e
// arrays passavam intactos. A trilha precisa dizer O QUE mudou, não guardar
// cópia dos dados pessoais:
//   • lista de e-mails → quantidade + impressão digital (muda quando a lista
//     muda, sem revelar quem está nela);
//   • texto livre escrito para a cliente → só o tamanho;
//   • qualquer outro valor com forma de e-mail, em qualquer nível → hash curto
//     (dá para correlacionar numa investigação sem guardar o endereço);
//   • telefone e CPF → redigidos.
// A migration 20261213030003 aplica as mesmas regras ao que já foi gravado e
// limita a retenção a 18 meses.
const EMAIL_LIST_KEYS = new Set(['eligibleEmails', 'eligible_emails']);
const FREE_TEXT_KEYS = new Set(['response', 'admin_response', 'adminResponse']);
const PII_REDACT_KEYS = new Set(['phone', 'telefone', 'cpf', 'customer_phone', 'customer_cpf']);
const MAX_DEPTH = 6;

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

/** Hash curto de um e-mail, no mesmo formato que a migration usa no SQL. */
function hashForAudit(email) {
  return `sha256:${sha256Hex(String(email).trim().toLowerCase()).slice(0, 16)}`;
}

// Sem regex de propósito: o valor vem do corpo da requisição, e as regex de
// e-mail do projeto são quadráticas em entrada longa (achado M14).
function looksLikeEmail(value) {
  if (typeof value !== 'string' || value.length > 254) return false;
  const at = value.indexOf('@');
  if (at <= 0 || at !== value.lastIndexOf('@')) return false;
  const dot = value.indexOf('.', at);
  return dot > at + 1 && dot < value.length - 1 && !/\s/.test(value);
}

function emailListSummary(list) {
  const normalized = list.map((item) => String(item).trim().toLowerCase()).sort();
  return {
    quantidade: normalized.length,
    impressao: normalized.length ? sha256Hex(normalized.join(',')).slice(0, 16) : null,
  };
}

function sanitize(value, depth = 0) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return looksLikeEmail(value) ? hashForAudit(value) : value;
  if (typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return '[truncated]';
  if (Array.isArray(value)) return value.map((item) => sanitize(item, depth + 1));

  const out = {};
  for (const [key, val] of Object.entries(value)) {
    if (REDACT_KEYS.has(key) || PII_REDACT_KEYS.has(key)) {
      out[key] = '[redacted]';
    } else if (EMAIL_LIST_KEYS.has(key) && Array.isArray(val)) {
      out[key] = emailListSummary(val);
    } else if (FREE_TEXT_KEYS.has(key) && typeof val === 'string') {
      out[key] = { tamanho: val.length };
    } else {
      out[key] = sanitize(val, depth + 1);
    }
  }
  return out;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Antes/depois só dos campos que a operação escreveu E que mudaram (achado
 * B4). Um PUT parcial registra o valor anterior de cada campo alterado — e
 * só deles, o que também mantém a trilha pequena.
 */
function diffForAudit(before, after) {
  if (!isPlainObject(before) || !isPlainObject(after)) return { before, after };
  const changedBefore = {};
  const changedAfter = {};
  for (const key of Object.keys(after)) {
    if (JSON.stringify(before[key] ?? null) === JSON.stringify(after[key] ?? null)) continue;
    changedBefore[key] = before[key] ?? null;
    changedAfter[key] = after[key] ?? null;
  }
  return { before: changedBefore, after: changedAfter };
}

/**
 * Registra uma ação de escrita do admin.
 *
 * @param {object} params
 * @param {object} [params.req]        request (para extrair IP)
 * @param {string} params.action       create | update | patch | delete
 * @param {string} params.targetType   product | category | coupon | order | user | setting
 * @param {string|number} [params.targetId]
 * @param {object} [params.before]     estado anterior (quando disponível)
 * @param {object} [params.after]      estado novo / payload enviado
 */
async function logAdminAction({
  req,
  action,
  targetType,
  targetId = null,
  before = null,
  after = null,
} = {}) {
  if (!action || !targetType) return;
  if (!getSupabaseConfig()) return;

  try {
    await insertIntoTable('admin_audit_log', {
      // Identidade individual do admin (e-mail) extraída da sessão;
      // 'admin' genérico só para tokens antigos sem identidade.
      admin_id: (req && getAdminIdentity(req)) || 'admin',
      action: String(action).slice(0, 32),
      target_type: String(targetType).slice(0, 32),
      target_id: targetId != null && targetId !== '' ? String(targetId).slice(0, 128) : null,
      before: before ? sanitize(before) : null,
      after: after ? sanitize(after) : null,
      ip: req ? extractClientIp(req) : null,
    });
  } catch (err) {
    log.warn('insert_falhou', { reason: err.message });
    // Falha de auditoria não pode passar silenciosa: emite evento de
    // segurança (stdout estruturado + alerta externo) para detecção.
    await recordSecurityEvent({
      eventName: 'admin_audit_write_failed',
      severity: 'error',
      ip: req ? extractClientIp(req) : null,
      userAgent: req?.headers?.['user-agent'],
      properties: {
        action: String(action).slice(0, 32),
        targetType: String(targetType).slice(0, 32),
        error: String(err?.message || '').slice(0, 200),
      },
    }).catch(() => {});
  }
}

module.exports = { diffForAudit, hashForAudit, logAdminAction, sanitizeForAudit: sanitize };
