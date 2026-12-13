// ════════════════════════════════════════════════════════════════════
// LISTA DE SUPRESSÃO PERMANENTE DE MARKETING — achado G5 (revisão 12/12).
//
// ── O QUE ESTAVA ERRADO ─────────────────────────────────────────────
// A saída da lista só existia na própria linha de `email_subscribers`
// (`unsubscribed_at`). A purga mensal apaga essa linha 90 dias depois do
// descadastro, e aí o cron de e-mails tratava a pessoa como contato novo:
// recriava o registro e voltava a mandar D+3/D+15/D+45, reativação e lembrete
// de carrinho. Quem pediu para sair voltava a receber marketing três meses
// depois.
//
// ── O QUE ISTO GUARDA ───────────────────────────────────────────────
// Só o SHA-256 do e-mail normalizado (trim + minúsculas), em
// `email_suppressions` (migration 20261213030000). Não guarda o endereço: o
// hash basta para responder "este endereço pediu para sair?" e cumpre a
// oposição do titular (LGPD art. 18, §2º) sem manter o dado em claro depois
// da purga. A migration grava o mesmo hash por trigger quando
// `unsubscribed_at` é preenchido, e a purga mantém o hash.
//
// ── QUEM CONSULTA ───────────────────────────────────────────────────
// `lib/email-sender.js` antes de QUALQUER envio que não seja transacional, e
// os portões de `handlers/cron-email-jobs.js` (para não recriar o contato de
// quem saiu). Falha de leitura = não envia (falha fechada).
//
// ── QUEM TIRA DA LISTA ──────────────────────────────────────────────
// Só `handlers/confirm-subscription.js`, quando a pessoa clica no link de um
// NOVO double opt-in. É a prova de posse do endereço e de vontade de voltar.
// ════════════════════════════════════════════════════════════════════

const crypto = require('node:crypto');
const {
  getSupabaseConfig,
  serviceRoleHelpers: { deleteFromTable, getTableRow, upsertIntoTable },
} = require('./supabase');
const { createLogger } = require('./logger');

const log = createLogger('email-suppression');

// Domínio que `handlers/me-delete-account.js` usa para anonimizar o e-mail de
// quem excluiu a conta (`deleted-<hash>@anonimizado.local`). Não é endereço de
// ninguém: mandar e-mail para ele é bounce garantido (achado M19).
const ANONYMIZED_EMAIL_DOMAIN = 'anonimizado.local';

function normalizeEmail(email) {
  return String(email || '')
    .trim()
    .toLowerCase();
}

/** SHA-256 (hex) do e-mail normalizado. Vazio para e-mail vazio. */
function hashEmail(email) {
  const normalized = normalizeEmail(email);
  if (!normalized) return '';
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}

function isAnonymizedEmail(email) {
  return normalizeEmail(email).endsWith(`@${ANONYMIZED_EMAIL_DOMAIN}`);
}

/**
 * O endereço está na lista de supressão?
 *
 * @returns {Promise<{ ok: boolean, suppressed: boolean }>} `ok: false` quando
 *   não deu para consultar — quem chama trata como bloqueio.
 */
async function checkSuppression(email) {
  const emailHash = hashEmail(email);
  if (!emailHash) return { ok: true, suppressed: false };
  if (!getSupabaseConfig()) return { ok: false, suppressed: false };

  try {
    const row = await getTableRow('email_suppressions', {
      select: 'email_hash',
      filters: [{ column: 'email_hash', value: emailHash }],
    });
    return { ok: true, suppressed: Boolean(row) };
  } catch (error) {
    log.warn('consulta_falhou', { reason: error?.message || String(error) });
    return { ok: false, suppressed: false };
  }
}

/**
 * Grava o hash na lista. Idempotente (o hash é a chave). Nunca lança: o
 * trigger do banco grava o mesmo hash quando `unsubscribed_at` é preenchido,
 * então isto é a segunda garantia, não a única.
 */
async function suppressEmail(email, reason = 'unsubscribed') {
  const emailHash = hashEmail(email);
  if (!emailHash || !getSupabaseConfig()) return false;

  try {
    await upsertIntoTable(
      'email_suppressions',
      { email_hash: emailHash, reason: String(reason || 'unsubscribed').slice(0, 32) },
      'email_hash',
      { resolution: 'ignore-duplicates' },
    );
    return true;
  } catch (error) {
    log.warn('gravacao_falhou', { reason: error?.message || String(error) });
    return false;
  }
}

/**
 * Tira o endereço da lista. LANÇA em caso de falha: quem chama (a confirmação
 * de um novo double opt-in) precisa saber que não tirou, para não responder
 * "inscrição confirmada" a quem continuaria sem receber nada.
 */
async function liftSuppression(email) {
  const emailHash = hashEmail(email);
  if (!emailHash) return;
  await deleteFromTable('email_suppressions', { email_hash: `eq.${emailHash}` });
}

module.exports = {
  ANONYMIZED_EMAIL_DOMAIN,
  checkSuppression,
  hashEmail,
  isAnonymizedEmail,
  liftSuppression,
  normalizeEmail,
  suppressEmail,
};
