// ════════════════════════════════════════════════════════════════════
// APROVAÇÃO DO PEDIDO — o que as duas portas (handlers/webhook.js e
// handlers/verify-payment.js) precisam fazer IGUAL. Mesmo motivo de
// lib/payment-integrity.js: duas cópias que precisam concordar divergem na
// próxima edição.
//
// 1. QUAIS ESTADOS AINDA PODEM MUDAR (M3 da revisão de 12/12/2026)
//    `neq.approved` também pegava `refunded` e `charged_back`: um "cancelado"
//    atrasado de outro pagamento rebaixava o pedido estornado para "falhou", e
//    um pagamento duplicado aprovava de novo um pedido estornado. Agora só sai
//    do lugar o pedido ainda em aberto — os mesmos três estados que o cron de
//    cupom trata como "não pago".
//
// 2. EFEITOS DA PRIMEIRA APROVAÇÃO (M5)
//    Conta da cliente, e-mail de confirmação, carrinho recuperado e o evento
//    `payment_approved`. Rodavam só na requisição que fez a transição; se ela
//    caísse no meio (504), ninguém os refazia. Agora terminam com a marca
//    `orders.first_approval_processed_at`, e quem encontra um pedido aprovado
//    SEM a marca (e aprovado há mais tempo que qualquer requisição dura) refaz
//    os efeitos. Todos são idempotentes ou inofensivos se repetidos: o e-mail
//    tem dedup em `email_sent_log`, a conta é procurada antes de ser criada e o
//    carrinho só é marcado uma vez.
//
// 3. PAGAMENTO DUPLICADO (M2)
//    Segundo pagamento aprovado no mesmo pedido passava em silêncio. Vira
//    evento de segurança com severidade de erro, que aciona o alerta. Nada é
//    estornado automaticamente: a loja confere e estorna pelo painel do MP.
// ════════════════════════════════════════════════════════════════════

const {
  serviceRoleHelpers: { updateTable },
} = require('./supabase');
const { ensureCustomerAccountFromCheckout } = require('./customer-account-provisioning');
const { sendOrderConfirmation } = require('./order-confirmation');
const { markCartsRecovered } = require('./cart-recovery');
const { recordEvent } = require('./analytics-events');
const { recordSecurityEvent, extractClientIp } = require('./security-logger');
const { createLogger } = require('./logger');

const log = createLogger('order-approval');

/** Estados de `orders.payment_status` que ainda podem virar outro. */
const OPEN_PAYMENT_STATUSES = Object.freeze(['pending', 'rejected', 'cancelled']);

/** O mesmo, no formato de filtro do PostgREST. */
const OPEN_PAYMENT_STATUS_FILTER = `in.(${OPEN_PAYMENT_STATUSES.join(',')})`;

/**
 * Depois disto sem a marca, a requisição que aprovou com certeza já acabou: a
 * função da Vercel morre em 60 s (vercel.json, `maxDuration`). Esperar evita
 * que um segundo processo repita os efeitos enquanto o primeiro ainda roda.
 */
const APPROVAL_EFFECTS_RECOVERY_MS = 2 * 60 * 1000;

async function runEffects({ order, paymentId, paymentMethod, items, source }) {
  let provision = null;
  try {
    provision = await ensureCustomerAccountFromCheckout({
      email: order.customer_email,
      name: order.customer_name,
    });
  } catch (provisionErr) {
    log.error('falha_ao_provisionar_conta_de_cliente', { reason: provisionErr.message });
  }

  // Confirmação do pedido — best-effort, nunca lança.
  await sendOrderConfirmation({
    order,
    ...(items ? { items } : {}),
    isNewAccount: provision?.created === true,
  });
  // O carrinho virou pedido: o cron não manda mais o lembrete.
  await markCartsRecovered(order.customer_email);

  await recordEvent({
    eventName: 'payment_approved',
    orderId: order.id,
    properties: {
      order_code: order.order_code,
      value: Number(order.total_amount || 0),
      currency: 'BRL',
      payment_id: paymentId ?? null,
      payment_method: paymentMethod || null,
    },
    source,
  });
}

async function markEffectsDone(orderId) {
  try {
    await updateTable(
      'orders',
      { id: `eq.${orderId}`, first_approval_processed_at: 'is.null' },
      { first_approval_processed_at: new Date().toISOString() },
    );
  } catch (err) {
    // Sem a marca, um próximo webhook/verify refaz os efeitos idempotentes —
    // o pior caso é um evento `payment_approved` repetido.
    log.error('falha_ao_marcar_efeitos_da_aprovacao', { reason: err?.message || String(err) });
  }
}

/**
 * Efeitos da primeira aprovação, para QUEM FEZ a transição. A marca é gravada
 * no fim: se esta requisição cair no meio, `recoverApprovalEffects` refaz.
 */
async function runFirstApprovalEffects({ order, paymentId, paymentMethod, items, source }) {
  await runEffects({ order, paymentId, paymentMethod, items, source });
  await markEffectsDone(order.id);
}

/**
 * Para quem NÃO fez a transição: refaz os efeitos se o pedido está aprovado,
 * sem a marca, e a aprovação é mais velha que qualquer requisição viva.
 *
 * A marca é tomada ANTES dos efeitos, num UPDATE condicional: dois processos
 * que chegam juntos não repetem o e-mail nem o evento — só um recebe a linha.
 *
 * @param {object} order linha de `orders` lida AGORA (com payment_status,
 *   payment_id, completed_at e first_approval_processed_at)
 * @returns {Promise<boolean>} true se os efeitos foram refeitos aqui
 */
async function recoverApprovalEffects({ order, items, source, now = Date.now() }) {
  if (!order || order.payment_status !== 'approved' || order.first_approval_processed_at) {
    return false;
  }
  // Sem `completed_at` legível não dá para saber se a outra requisição ainda
  // roda: na dúvida, não repete e-mail nem convite. Toda aprovação feita pelo
  // código grava `completed_at`; os pedidos antigos receberam a marca na
  // migration 20261213010100.
  const approvedAt = Date.parse(order.completed_at || '');
  if (!Number.isFinite(approvedAt) || now - approvedAt < APPROVAL_EFFECTS_RECOVERY_MS) {
    return false;
  }

  const claimed = await updateTable(
    'orders',
    { id: `eq.${order.id}`, payment_status: 'eq.approved', first_approval_processed_at: 'is.null' },
    { first_approval_processed_at: new Date(now).toISOString() },
  );
  if (!Array.isArray(claimed) || claimed.length === 0) return false;

  log.warn('efeitos_da_aprovacao_refeitos', { order_id: order.id, source });
  await runEffects({ order, paymentId: order.payment_id, items, source });
  return true;
}

/**
 * Segundo pagamento aprovado para o mesmo pedido. Severidade `error`: é o que
 * aciona o alerta externo (SECURITY_ALERT_WEBHOOK_URL). Sem PII — o código do
 * pedido e os ids de pagamento bastam para a loja achar e estornar no MP.
 */
async function recordDuplicatePayment({ req, order, paymentIds, source }) {
  await recordSecurityEvent({
    eventName: 'duplicate_payment_approved',
    severity: 'error',
    ip: extractClientIp(req),
    userAgent: req?.headers?.['user-agent'],
    requestId: req?.headers?.['x-request-id'],
    properties: {
      source,
      order_code: order.order_code,
      order_payment_status: order.payment_status || null,
      payment_ids: paymentIds.map((id) => String(id ?? '')),
    },
  });
}

module.exports = {
  APPROVAL_EFFECTS_RECOVERY_MS,
  OPEN_PAYMENT_STATUSES,
  OPEN_PAYMENT_STATUS_FILTER,
  recordDuplicatePayment,
  recoverApprovalEffects,
  runFirstApprovalEffects,
};
