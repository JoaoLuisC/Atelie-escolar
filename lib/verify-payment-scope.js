// ════════════════════════════════════════════════════════════════════
// Qual pedido o /api/verify-payment vai consultar — lido EXATAMENTE como o
// handler lê (B28 da revisão de 12/12).
//
// O limitador (lib/rate-limit.js, escopo 'orderCode') tinha leitura própria:
// juntava corpo e query em qualquer método, aceitava um campo `order` que o
// handler ignora e só aparava espaços. O handler (handlers/verify-payment.js)
// lê SÓ o corpo no POST e SÓ a query no GET, e normaliza com `cleanText`
// (controle vira espaço, espaços colapsam). Resultado: dava para contar um
// pedido no limitador e consultar outro no handler — por exemplo, um GET com
// corpo — ou ganhar balde novo a cada variação de caractere de controle.
//
// Este arquivo replica `readVerifyPayload` + a escolha de campo e a
// normalização do `verifyPaymentSchema`. Por enquanto só o limitador usa; o
// handler pode passar a usar o mesmo helper para as duas leituras nunca mais
// se separarem.
// ════════════════════════════════════════════════════════════════════

const { cleanText } = require('../validation/common.schemas');

/** Mesmo teto de `orderIdentifier` em validation/payment.schemas.js. */
const MAX_ORDER_ID_LENGTH = 128;

/** Espelho de readVerifyPayload() de handlers/verify-payment.js. */
function readVerifyPayload(req) {
  const source = String(req?.method || '').toUpperCase() === 'POST' ? req?.body : req?.query;
  return source && typeof source === 'object' ? source : {};
}

/**
 * O orderId que o handler vai consultar, já normalizado, ou '' quando ausente.
 * Valor acima do teto também vira '': o handler recusa com 400, então não há
 * pedido a contar (cai na sub-chave fixa do limitador).
 */
function readVerifyPaymentOrderId(req) {
  const raw = readVerifyPayload(req);
  const value = cleanText(raw.orderId ?? raw.order_code ?? raw.orderCode);
  if (!value || value.length > MAX_ORDER_ID_LENGTH) return '';
  return value;
}

module.exports = { readVerifyPaymentOrderId };
