const nodemailer = require('nodemailer');
const {
  getSupabaseConfig,
  serviceRoleHelpers: { getTableRow, insertIntoTable, updateTable },
} = require('./supabase');
const { createLogger } = require('./logger');
const { checkSuppression, isAnonymizedEmail } = require('./email-suppression');

const log = createLogger('email-sender');

/**
 * Wrapper único para enviar email transacional/marketing.
 *
 * - Reusa SMTP do Resend (já configurado em SMTP_HOST/USER/PASS).
 * - Toda chamada passa por idempotência via `email_sent_log`:
 *   (email, kind, entity_id) é única — se já existe `sent`, pula.
 * - Falha silenciosa: nunca lança exceção para o caller. Loga em
 *   `email_sent_log.status = 'failed'` com a mensagem.
 * - Footer com link de unsubscribe é auto-appendado em emails de
 *   marketing (regra D2 — link obrigatório). Transacionais (confirmação
 *   de pedido) **não** levam unsubscribe — é comunicação operacional.
 */

const MARKETING_KINDS = new Set([
  'post_purchase_d3',
  'post_purchase_d15',
  'post_purchase_d45',
  'abandoned_cart_1h',
  'abandoned_cart_24h',
  'reactivation_90d',
  'newsletter_sazonal',
]);

const TRANSACTIONAL_KINDS = new Set([
  'order_confirmation',
  'opt_in_confirmation',
  'unsubscribe_success',
  'account_deletion_confirmation',
  // 2º fator do login admin: sem rodapé de descadastro (não é marketing).
  'admin_login_code',
]);

function isSmtpConfigured() {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

// ════════════════════════════════════════════════════════════════════
// TRANSPORTER ÚNICO POR INSTÂNCIA, COM POOL — §2.2 do doc de otimização.
//
// Antes, `buildTransporter()` era chamado DENTRO de `sendEmail`: cada e-mail
// pagava TCP + handshake TLS + AUTH do zero. Somado aos 3 round-trips ao
// Supabase por mensagem (findExistingSentLog, recordSentLog('queued'),
// updateSentLogStatus('sent')), isso colocava `handlers/cron-email-jobs.js` contra
// o `maxDuration: 60` do vercel.json — e o cron roda de hora em hora. Passando
// do teto a função é morta no meio; a idempotência por (email, kind,
// entity_id) faz a próxima hora retomar, mas a FILA NUNCA ESVAZIA se a taxa de
// entrada superar a de saída. Falha por crescimento, em silêncio, exatamente
// quando a newsletter começa a dar certo.
//
// ── ISTO NÃO VIOLA A REGRA E2 ───────────────────────────────────────
// E2 ("nada de estado em memória dentro de função serverless") existe para
// estado DE DECISÃO — cache de dados, contador de rate limit — cujo acerto
// entre instâncias é acidental e cuja perda produz resposta errada. Um pool de
// conexões é RECURSO DE I/O local à instância: se a instância morre, o pool
// morre junto e nada fica inconsistente. Nenhuma decisão do produto depende
// dele existir.
//
// ⚠️ `maxConnections` começa em 3 e é configurável por env. Estourar o limite
// de conexões simultâneas do provedor troca "lento" por "bloqueado", que é
// pior — confirme o limite do Resend antes de subir.
// ════════════════════════════════════════════════════════════════════
let cachedTransporter = null;

function getTransporter() {
  if (cachedTransporter) return cachedTransporter;

  cachedTransporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT) || 587,
    secure: Number(process.env.SMTP_PORT) === 465,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
    pool: true,
    // Tetos curtos: o envio roda dentro do webhook/verify-payment, e um SMTP
    // lento não pode segurar a função até o maxDuration (60 s).
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    maxConnections: Number(process.env.SMTP_MAX_CONNECTIONS) || 3,
    maxMessages: 100,
  });

  return cachedTransporter;
}

/** Só para teste: força a próxima chamada a criar um transporter novo. */
function resetTransporter() {
  if (cachedTransporter && typeof cachedTransporter.close === 'function') {
    cachedTransporter.close();
  }
  cachedTransporter = null;
}

function getAppUrl() {
  return String(process.env.APP_URL || 'http://localhost:3000').replace(/\/+$/, '');
}

/**
 * Remetente do envelope, ou `null` quando não há endereço utilizável.
 *
 * Achado M44: o fallback era `"Ateliê da Escola" <SMTP_USER>`. Com o Resend,
 * SMTP_USER é o literal `resend`, então um deploy sem SMTP_FROM mandava tudo
 * com remetente `<resend>`, e o provedor recusava: confirmação de pedido,
 * newsletter e código de login do painel. Agora só vale um endereço com `@`:
 * SMTP_FROM primeiro e SMTP_USER apenas como reserva, se ele próprio for um
 * e-mail. Sem nenhum dos dois, `sendEmail` não tenta enviar e diz por quê.
 * (`scripts/check-env.js` exige SMTP_FROM em produção.)
 */
function getFromAddress() {
  const from = String(process.env.SMTP_FROM || '').trim();
  if (from.includes('@')) return from;
  const user = String(process.env.SMTP_USER || '').trim();
  if (user.includes('@')) return `"Ateliê da Escola" <${user}>`;
  return null;
}

function htmlToPlainText(html) {
  return (
    String(html || '')
      .replaceAll(/<style[\s\S]*?<\/style>/gi, ' ')
      // O link vira "texto (url)": em texto puro é a única forma de o cliente
      // chegar ao download, ao login ou ao descadastro.
      .replaceAll(/<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href, label) => {
        const text = label.replaceAll(/<[^>]+>/g, '').trim();
        return text && text !== href ? `${text} (${href})` : href;
      })
      .replaceAll(/<br\s*\/?\s*>/gi, '\n')
      .replaceAll(/<\/p>|<\/div>|<\/li>|<\/h\d>/gi, '\n')
      .replaceAll(/<[^>]+>/g, ' ')
      .replaceAll('&nbsp;', ' ')
      .replaceAll('&amp;', '&')
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll(/[^\S\r\n]+/g, ' ')
      .replaceAll(/\n\s*\n\s*\n+/g, '\n\n')
      .trim()
  );
}

/**
 * Adiciona footer com link de unsubscribe em emails de marketing.
 * O token vem do subscriber; emails que não têm subscriber (ex: alguém
 * que comprou sem se inscrever na newsletter) recebem um fallback
 * para a página `/desinscrever` que pede o email novamente.
 */
function buildMarketingFooter({ unsubscribeToken } = {}) {
  const appUrl = getAppUrl();
  const unsubscribeUrl = unsubscribeToken
    ? `${appUrl}/desinscrever?token=${encodeURIComponent(unsubscribeToken)}`
    : `${appUrl}/desinscrever`; // a página pede o e-mail: nada de endereço na URL

  return `
    <div style="border-top:1px solid #e2e8f0;margin-top:32px;padding-top:20px;text-align:center;font-size:12px;color:#94a3b8;">
      <p style="margin:0 0 8px;">
        Você recebe este email porque se cadastrou no Ateliê da Escola.
      </p>
      <p style="margin:0;">
        <a href="${unsubscribeUrl}" style="color:#94a3b8;text-decoration:underline;">
          Cancelar inscrição
        </a>
        &nbsp;·&nbsp;
        <a href="${appUrl}/privacidade" style="color:#94a3b8;text-decoration:underline;">
          Política de privacidade
        </a>
      </p>
      <p style="margin:8px 0 0;">
        Ateliê da Escola — Profa. Marciar Cardoso
      </p>
    </div>`;
}

function isRecent(isoDate, maxAgeSeconds) {
  const t = Date.parse(String(isoDate || ''));
  return Number.isFinite(t) && Date.now() - t < maxAgeSeconds * 1000;
}

async function findExistingSentLog(email, kind, entityId) {
  if (!getSupabaseConfig()) return null;
  try {
    return await getTableRow('email_sent_log', {
      select: 'id,status,created_at',
      filters: [
        { column: 'email', value: String(email || '').toLowerCase() },
        { column: 'kind', value: kind },
        ...(entityId
          ? [{ column: 'entity_id', value: String(entityId) }]
          : [{ column: 'entity_id', operator: 'is', value: 'null' }]),
      ],
    });
  } catch {
    return null;
  }
}

async function recordSentLog({ email, kind, entityId, status, error }) {
  if (!getSupabaseConfig()) return null;
  try {
    return await insertIntoTable('email_sent_log', {
      email: String(email || '').toLowerCase(),
      kind,
      entity_id: entityId ? String(entityId) : null,
      status,
      error: error || null,
      sent_at: status === 'sent' ? new Date().toISOString() : null,
    });
  } catch {
    return null;
  }
}

async function updateSentLogStatus(logId, status, error) {
  if (!logId || !getSupabaseConfig()) return;
  try {
    await updateTable(
      'email_sent_log',
      { id: `eq.${logId}` },
      {
        status,
        error: error || null,
        sent_at: status === 'sent' ? new Date().toISOString() : null,
      },
    );
  } catch {
    /* swallow */
  }
}

/**
 * Envia um email idempotente.
 *
 * @param {object} params
 * @param {string} params.to - destinatário
 * @param {string} params.subject
 * @param {string} params.html
 * @param {string} params.kind - tipo do envio (chave da idempotência)
 * @param {string|number} [params.entityId] - id do pedido/carrinho/subscriber
 * @param {string} [params.unsubscribeToken] - obrigatório se kind é marketing
 * @returns {Promise<{ sent: boolean, skipped?: boolean, reason?: string }>}
 */
async function sendEmail({ to, subject, html, kind, entityId = null, unsubscribeToken = null }) {
  const email = String(to || '')
    .trim()
    .toLowerCase();
  if (!email || !subject || !html || !kind) {
    return { sent: false, reason: 'invalid_payload' };
  }

  // Endereço anonimizado pela exclusão de conta (achado M19): não é de
  // ninguém. Enviar era bounce garantido e, com o SMTP recusando, `failed`
  // repetido a cada rodada do cron.
  if (isAnonymizedEmail(email)) {
    return { sent: false, skipped: true, reason: 'anonymized_recipient' };
  }

  // Lista de supressão (achado G5): vale para tudo que não é transacional
  // (marketing e kinds desconhecidos, que também recebem o rodapé). Falha
  // fechada: sem conseguir consultar, não envia.
  if (!TRANSACTIONAL_KINDS.has(kind)) {
    const suppression = await checkSuppression(email);
    if (!suppression.ok) {
      return { sent: false, skipped: true, reason: 'suppression_lookup_failed' };
    }
    if (suppression.suppressed) {
      return { sent: false, skipped: true, reason: 'suppressed' };
    }
  }

  // Idempotência: já enviado com sucesso? pula. Em `queued` há menos de 15
  // min, outra rodada está no meio do envio (cron sobreposto): pula também.
  const existing = await findExistingSentLog(email, kind, entityId);
  if (existing && existing.status === 'sent') {
    return { sent: false, skipped: true, reason: 'already_sent' };
  }
  if (existing && existing.status === 'queued' && isRecent(existing.created_at, 15 * 60)) {
    return { sent: false, skipped: true, reason: 'in_progress' };
  }

  // SMTP não configurado em dev: log + pula
  if (!isSmtpConfigured()) {
    await recordSentLog({ email, kind, entityId, status: 'skipped', error: 'smtp_not_configured' });
    if (process.env.NODE_ENV !== 'production') {
      log.info('envio_pulado_sem_smtp', { kind, email });
    }
    return { sent: false, reason: 'smtp_not_configured' };
  }

  const from = getFromAddress();
  if (!from) {
    // Configuração quebrada, não falha de envio: o provedor recusaria todas.
    log.error('remetente_invalido', { kind });
    await recordSentLog({ email, kind, entityId, status: 'skipped', error: 'smtp_from_invalid' });
    return { sent: false, reason: 'smtp_from_invalid' };
  }

  // Insere log com status 'queued' antes do envio
  const insertedLog = !existing
    ? await recordSentLog({ email, kind, entityId, status: 'queued' })
    : null;
  // Sem linha nossa (o índice único recusou: outra rodada inseriu antes, ou o
  // INSERT falhou) não se envia — o cron tenta de novo na próxima hora.
  if (!existing && getSupabaseConfig() && !insertedLog?.[0]?.id) {
    return { sent: false, skipped: true, reason: 'in_progress' };
  }
  const logId = insertedLog?.[0]?.id || existing?.id;

  // Auto-append footer de marketing (regra D2)
  let finalHtml = html;
  if (MARKETING_KINDS.has(kind)) {
    finalHtml = `${html}${buildMarketingFooter({ unsubscribeToken })}`;
  } else if (!TRANSACTIONAL_KINDS.has(kind)) {
    // kind desconhecido — adiciona footer por segurança
    finalHtml = `${html}${buildMarketingFooter({ unsubscribeToken })}`;
  }

  try {
    const transporter = getTransporter();
    await transporter.sendMail({
      from,
      to: email,
      subject,
      text: htmlToPlainText(finalHtml),
      html: finalHtml,
      headers: unsubscribeToken
        ? {
            // RFC 8058 — One-Click Unsubscribe para Gmail/Outlook
            // O POST automático do provedor precisa cair na API: na rota
            // /desinscrever ele recebia o index.html da SPA e não descadastrava.
            'List-Unsubscribe': `<${getAppUrl()}/api/unsubscribe?token=${encodeURIComponent(unsubscribeToken)}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          }
        : undefined,
    });

    await updateSentLogStatus(logId, 'sent');
    return { sent: true };
  } catch (error) {
    log.error('envio_falhou', { kind, email, reason: error.message });
    await updateSentLogStatus(logId, 'failed', error.message);
    return { sent: false, reason: 'smtp_error', error: error.message };
  }
}

module.exports = {
  MARKETING_KINDS,
  TRANSACTIONAL_KINDS,
  buildMarketingFooter,
  getAppUrl,
  getFromAddress,
  getTransporter,
  isSmtpConfigured,
  htmlToPlainText,
  resetTransporter,
  sendEmail,
};
