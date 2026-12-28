const crypto = require('node:crypto');
const { getPaymentInfo, inspectWebhookSignature } = require('../lib/mercadopago-config');
const {
  getSupabaseConfig,
  serviceRoleHelpers: { getTableRow, insertIntoTable, listTableRows, updateTable },
} = require('../lib/supabase');
const { recordEvent } = require('../lib/analytics-events');
const { recordSecurityEvent, extractClientIp } = require('../lib/security-logger');
const {
  OPEN_PAYMENT_STATUS_FILTER,
  recordDuplicatePayment,
  recoverApprovalEffects,
  runFirstApprovalEffects,
} = require('../lib/order-approval');
// Reconciliação de valor (P0-1) — porta ÚNICA, compartilhada com
// handlers/verify-payment.js. O porquê de não ser código local está em
// lib/payment-integrity.js: as duas cópias que existiam aqui e lá divergiram e
// a proteção passou a valer o que valia a mais frouxa (regressão R3).
const { checkPaymentIntegrity } = require('../lib/payment-integrity');
const { ERROR_CODES, fail, methodNotAllowed, ok } = require('../lib/http');
const { createLogger } = require('../lib/logger');

const log = createLogger('webhook');

// `payment_id` precisa vir no select (M1 da revisão de 12/12/2026): sem ele a
// guarda "o estorno é de OUTRO pagamento" nunca disparava, e o estorno de uma
// cobrança duplicada revogava o pedido válido. O banco falso dos testes passou
// a respeitar o select, para este tipo de esquecimento quebrar teste.
async function loadOrder(orderId) {
  return getTableRow('orders', {
    select:
      'id,order_code,customer_name,customer_email,status,payment_status,payment_id,total_amount,created_at,completed_at,first_approval_processed_at',
    filters: [{ column: 'order_code', value: orderId }],
  });
}

/**
 * Notificação no formato IPN (o legado do Mercado Pago): `topic` + `id`, sem
 * `type` e sem assinatura. A preferência pede só Webhooks
 * (`?source_news=webhooks`), mas um IPN que ainda chegue não é ataque — antes
 * virava `webhook_invalid_signature` (com alerta) a cada venda e escondia os
 * ataques de verdade (B35). Responder 200 sem fazer nada é seguro: o IPN não
 * aprova nada aqui, e o pagamento chega pela notificação assinada.
 */
function isLegacyIpn(req) {
  const topic = req.query?.topic ?? req.body?.topic;
  return Boolean(topic) && !req.body?.type && !req.headers?.['x-signature'];
}

async function loadOrderItems(orderInternalId) {
  return listTableRows('order_items', {
    select: 'order_id,product_id,product_name,unit_price,quantity',
    filters: [{ column: 'order_id', value: orderInternalId }],
    orderBy: 'id',
    ascending: true,
  });
}

async function loadExistingTokens(orderInternalId) {
  return listTableRows('download_tokens', {
    select: 'order_id,product_id,product_name,token',
    filters: [{ column: 'order_id', value: orderInternalId }],
    orderBy: 'created_at',
    ascending: true,
  });
}

async function createDownloadTokens(order, items) {
  // Deduplica por product_id: download_tokens tem UNIQUE(order_id, product_id)
  // (migration phase5_payment_hardening), então um pedido com o mesmo produto em
  // duas linhas fazia o INSERT em lote violar a constraint. Como o 409 é tratado
  // como "outro processo venceu a corrida", o pedido pago terminava SEM nenhum
  // token. Um token por produto é o modelo correto: ele autoriza o arquivo, não
  // a unidade comprada.
  const uniqueItems = [
    ...new Map(
      items.filter((item) => item?.product_id).map((item) => [String(item.product_id), item]),
    ).values(),
  ];

  if (uniqueItems.length) {
    const payload = uniqueItems.map((item) => ({
      token: crypto.randomBytes(32).toString('hex'),
      order_id: order.id,
      product_id: item.product_id,
      product_name: item.product_name,
      used: false,
      // Sem prazo: o link vale até ser usado (acesso vitalício à compra).
      expires_at: null,
      created_at: new Date().toISOString(),
    }));

    try {
      // INSERT em lote (uma única statement, atômica) em vez de N INSERTs.
      await insertIntoTable('download_tokens', payload);
    } catch (err) {
      // 409 / 23505 = corrida: outro webhook (ou o polling do verify-payment) já
      // criou os tokens deste pedido. Como este handler só chega aqui quando NÃO
      // havia nenhum token, e o lote é tudo-ou-nada, o processo vencedor cobre
      // todos os itens — tratamos a colisão como sucesso e recarregamos abaixo.
      if (err?.statusCode !== 409 && err?.details?.code !== '23505') {
        throw err;
      }
    }
  }

  // Recarrega o conjunto canônico: cobre a corrida em que outro processo inseriu
  // os tokens "vencedores" — devolvemos sempre os tokens efetivamente persistidos.
  const rows = await loadExistingTokens(order.id);
  return rows.map((token) => ({
    productId: String(token.product_id),
    productName: token.product_name,
    token: token.token,
  }));
}

module.exports = async function webhookHandler(req, res) {
  if (req.method !== 'POST') {
    return methodNotAllowed(res, ['POST', 'OPTIONS']);
  }

  try {
    if (!getSupabaseConfig()) {
      return fail(res, {
        status: 500,
        code: ERROR_CODES.INTERNAL_ERROR,
        message: 'Supabase não configurado',
      });
    }

    // `inspectWebhookSignature` agora também impõe uma janela de frescor sobre
    // o `ts` assinado (ver lib/mercadopago-config.js). O motivo entra como
    // property do evento em vez de virar um evento novo: o alerta continua
    // sendo "webhook rejeitado", mas dá para separar varredura da internet
    // (`hash_mismatch`/`missing_headers`) de replay de uma notificação real
    // (`stale_timestamp`), que é o único motivo que exige assinatura válida.
    if (isLegacyIpn(req)) {
      return ok(res, { message: 'IPN notification ignored; waiting for the signed webhook' });
    }

    const signature = inspectWebhookSignature(req);
    if (!signature.valid) {
      await recordSecurityEvent({
        eventName: 'webhook_invalid_signature',
        severity: 'warn',
        ip: extractClientIp(req),
        userAgent: req.headers['user-agent'],
        requestId: req.headers['x-request-id'],
        properties: {
          reason: signature.reason,
          has_signature_header: Boolean(req.headers['x-signature']),
          payment_id: String(req.body?.data?.id || ''),
          // Só fazem sentido no caso de idade; nulos nos demais.
          age_seconds: signature.ageSeconds,
          tolerance_seconds:
            signature.reason === 'stale_timestamp' ? signature.toleranceSeconds : null,
        },
      });
      // Mesmo 401 genérico de antes: a resposta não revela ao emissor QUAL das
      // checagens falhou (um atacante não deve descobrir pelo status que a
      // assinatura estava certa e só o horário estava velho).
      return fail(res, {
        status: 401,
        code: ERROR_CODES.UNAUTHORIZED,
        message: 'Invalid signature',
      });
    }

    const { type, data } = req.body;
    if (type !== 'payment') {
      return ok(res, { message: 'Event type not handled' });
    }

    const paymentId = data.id;
    const payment = await getPaymentInfo(paymentId);
    const orderId = payment.external_reference;

    if (!orderId) {
      return fail(res, {
        status: 400,
        code: ERROR_CODES.VALIDATION_FAILED,
        message: 'Invalid payment data',
      });
    }

    const order = await loadOrder(orderId);
    if (!order) {
      return fail(res, { status: 404, code: ERROR_CODES.NOT_FOUND, message: 'Order not found' });
    }

    if (payment.status === 'approved') {
      // GATE DE DINHEIRO — roda ANTES de qualquer escrita: antes do UPDATE que
      // marca o pedido como pago e antes de qualquer download_token existir.
      // Se a reconciliação falhar, o pedido fica exatamente como estava
      // (pending), o cliente não recebe nada e o caso vira evento de segurança
      // para investigação manual.
      const integrity = checkPaymentIntegrity(payment, order);
      if (!integrity.ok) {
        await recordSecurityEvent({
          eventName: 'payment_amount_mismatch',
          severity: 'error',
          ip: extractClientIp(req),
          userAgent: req.headers['user-agent'],
          requestId: req.headers['x-request-id'],
          properties: {
            // `source` existe nas DUAS portas com a mesma chave: sem ele aqui,
            // um filtro por `properties.source` no painel devolveria só as
            // tentativas que entraram pelo polling e daria a impressão de que
            // o webhook nunca recusou nada.
            source: 'webhook',
            reason: integrity.reason,
            // order_code e valores NÃO são PII (o e-mail do cliente, sim — por
            // isso não entra aqui). Sem eles o evento é inútil para investigar.
            order_code: order.order_code,
            payment_id: String(payment.id ?? ''),
            currency_id: integrity.currency || null,
            transaction_amount: Number.isFinite(integrity.paid) ? integrity.paid : null,
            order_total_amount: Number.isFinite(integrity.due) ? integrity.due : null,
            live_mode: payment.live_mode === undefined ? null : Boolean(payment.live_mode),
          },
        });

        // 200, deliberadamente. O Mercado Pago reentrega qualquer resposta que
        // não seja 2xx, por horas. Divergência de valor é condição PERMANENTE
        // (o pagamento não vai mudar de valor na próxima tentativa), então
        // devolver 4xx/5xx só multiplicaria a mesma notificação, e com ela o
        // getPaymentInfo e o evento de segurança — transformando um alerta
        // legítimo em enxurrada que esconde o resto do log. O 200 aqui é
        // "recebi e decidi", não "aprovei": o corpo diz explicitamente que não
        // houve aprovação, e o registro com severity 'error' é o canal que
        // acorda alguém (SECURITY_ALERT_WEBHOOK_URL). Fica o trade-off
        // consciente: se um dia o bug for NOSSO (total_amount errado), o MP não
        // vai reinsistir — a recuperação é manual, guiada pelo evento.
        return ok(res, { message: 'Payment did not reconcile with the order; not approved' });
      }

      // Transição idempotente e ATÔMICA: só a primeira notificação que muda o
      // pedido de um estado em aberto para approved "vence". Reentregas e
      // webhooks concorrentes veem 0 linhas afetadas, sem sobrescrever
      // completed_at nem re-emitir eventos. Pedido estornado ou com chargeback
      // é final (M3): um pagamento aprovado depois NÃO o reaprova.
      const transitioned = await updateTable(
        'orders',
        { id: `eq.${order.id}`, payment_status: OPEN_PAYMENT_STATUS_FILTER },
        {
          payment_status: 'approved',
          payment_id: payment.id,
          status: 'completed',
          completed_at: new Date().toISOString(),
        },
      );
      const isFirstApproval = Array.isArray(transitioned) && transitioned.length > 0;

      // Quem não venceu relê o pedido: a linha carregada lá em cima pode ser de
      // antes da aprovação concorrente.
      const current = isFirstApproval ? null : (await loadOrder(orderId)) || order;

      if (
        !isFirstApproval &&
        current.payment_id &&
        String(current.payment_id) !== String(payment.id)
      ) {
        // Outro pagamento já tinha quitado (ou estornado) este pedido: este é
        // uma cobrança DUPLICADA (M2). Alerta para a loja estornar no MP.
        await recordDuplicatePayment({
          req,
          order: current,
          paymentIds: [current.payment_id, payment.id],
          source: 'webhook',
        });
      }

      if (!isFirstApproval && current.payment_status !== 'approved') {
        // Estornado ou com chargeback: não há o que emitir.
        return ok(res, { message: 'Order is no longer open; payment not applied' });
      }

      // Emissão dos tokens continua idempotente: só cria quando ainda não há
      // nenhum. `order_items` passou a ser carregado apenas nesse caso — numa
      // reentrega do MP não há o que criar, e a consulta era trabalho jogado
      // fora que o replay conseguia forçar de graça.
      const existingTokens = await loadExistingTokens(order.id);
      if (!existingTokens.length) {
        const orderItems = await loadOrderItems(order.id);
        await createDownloadTokens(order, orderItems);
      }

      // Conta, e-mail, carrinho e `payment_approved` (lib/order-approval.js):
      // na primeira aprovação, ou de novo se quem aprovou caiu antes de
      // terminá-los (M5).
      if (isFirstApproval) {
        await runFirstApprovalEffects({
          order,
          paymentId: payment.id,
          paymentMethod: payment.payment_method_id,
          source: 'webhook',
        });
      } else {
        await recoverApprovalEffects({ order: current, source: 'webhook' });
      }

      // A resposta NÃO devolve mais os downloadTokens (achado P1-5).
      // O corpo do webhook não tem destinatário autenticado: quem consegue
      // emitir a requisição lê a resposta. Ecoar os tokens fazia deste endpoint
      // um leitor de credenciais de download sem sessão nenhuma — bastava
      // repetir uma notificação capturada para reler os tokens do pedido a
      // qualquer momento. A janela de frescor reduziu a janela do replay, mas o
      // conserto de verdade é não colocar segredo em resposta que qualquer um
      // provoca. Os dois consumidores legítimos continuam servidos por
      // endpoints autenticados: handlers/verify-payment.js (order_code + e-mail
      // conferidos em tempo constante) e handlers/customer-orders.js (sessão do
      // cliente). Nada no frontend lia este campo — DownloadsPage.jsx consome
      // `order.downloadTokens` daqueles dois, não do webhook.
      return ok(res, { message: 'Webhook processed successfully' });
    }

    // ── Estorno / chargeback: o pagamento JÁ aprovado foi devolvido ─────────
    // Antes caía no "processado" sem fazer nada: o pedido seguia `approved`, os
    // links continuavam valendo até expirar e o verify-payment ainda reemitia
    // link novo (ele reemite para pedido aprovado). Agora o pedido sai de
    // `approved` — transição atômica, só a partir de `approved` — e os tokens
    // vivos são queimados. Sem pedido aprovado (já estornado, ou nunca pago),
    // não há o que revogar. Estorno PARCIAL não chega aqui: o MP mantém o
    // pagamento `approved` (status_detail `partially_refunded`).
    if (payment.status === 'refunded' || payment.status === 'charged_back') {
      // Quem pagou duas vezes a mesma preferência e teve a cobrança DUPLICADA
      // estornada não pode perder a compra válida: só o pagamento que aprovou
      // o pedido revoga. (Pedido antigo sem payment_id gravado segue o fluxo.)
      if (order.payment_id && String(order.payment_id) !== String(payment.id)) {
        log.warn('estorno_de_outro_pagamento', {
          order_id: order.id,
          payment_id: payment.id,
          order_payment_id: order.payment_id,
        });
        return ok(res, { message: 'Refund is for another payment; order kept' });
      }
      // A mesma guarda, ATÔMICA no UPDATE: entre a leitura acima e esta escrita
      // outro pagamento pode ter aprovado o pedido.
      const revoked = await updateTable(
        'orders',
        {
          id: `eq.${order.id}`,
          payment_status: 'eq.approved',
          or: `(payment_id.is.null,payment_id.eq.${payment.id})`,
        },
        { payment_status: payment.status, status: 'refunded' },
      );

      if (!Array.isArray(revoked) || revoked.length === 0) {
        return ok(res, { message: 'Order not approved; nothing to revoke' });
      }

      await updateTable(
        'download_tokens',
        { order_id: `eq.${order.id}` },
        { used: true, expires_at: new Date().toISOString() },
      );

      await recordEvent({
        eventName: 'payment_refunded',
        orderId: order.id,
        properties: {
          order_code: order.order_code,
          value: Number(order.total_amount || 0),
          currency: 'BRL',
          payment_id: payment.id,
          status: payment.status,
        },
        source: 'webhook',
      });

      return ok(res, { message: 'Refund processed; downloads revoked' });
    }

    if (payment.status === 'rejected' || payment.status === 'cancelled') {
      // Guarda de idempotência espelhando a do ramo 'approved': sem ela, uma
      // notificação atrasada de rejeição/cancelamento (o MP reentrega por
      // horas) rebaixava para 'failed' um pedido JÁ APROVADO — mantendo os
      // download_tokens válidos e deixando o pedido pago invisível para o
      // cliente e para o painel. Era `neq.approved`, que também pegava pedido
      // estornado (M3): o boleto abandonado que vencia depois do reembolso
      // virava o pedido para "Não concluído" e devolvia o uso do cupom.
      const demoted = await updateTable(
        'orders',
        { id: `eq.${order.id}`, payment_status: OPEN_PAYMENT_STATUS_FILTER },
        {
          payment_status: payment.status,
          payment_id: payment.id,
          status: 'failed',
        },
      );

      if (!Array.isArray(demoted) || demoted.length === 0) {
        return ok(res, { message: 'Order already settled; ignoring stale notification' });
      }

      await recordEvent({
        eventName: payment.status === 'cancelled' ? 'payment_cancelled' : 'payment_rejected',
        orderId: order.id,
        properties: {
          order_code: order.order_code,
          value: Number(order.total_amount || 0),
          currency: 'BRL',
          payment_id: payment.id,
          status_detail: payment.status_detail || null,
        },
        source: 'webhook',
      });
    }

    return ok(res, { message: 'Webhook processed successfully' });
  } catch (error) {
    log.error('handler_failed', { reason: error?.message || String(error) });
    return fail(res, {
      status: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      message: 'Webhook processing failed',
    });
  }
};
