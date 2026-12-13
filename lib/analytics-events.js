const { createLogger } = require('./logger');

const log = createLogger('analytics-events');

const { getSupabaseConfig, supabaseRequest } = require('./supabase');

const CLIENT_ALLOWED_EVENTS = new Set([
  'view_item',
  'add_to_cart',
  'remove_from_cart',
  'view_cart',
  'view_catalog',
  'begin_checkout',
  'client_error',
]);

const SERVER_ALLOWED_EVENTS = new Set([
  'checkout_initiated',
  'payment_approved',
  'payment_rejected',
  'payment_cancelled',
  'payment_refunded',
  'webhook_received',
]);

const PII_KEYS = new Set(['email', 'customer_email', 'cpf', 'phone', 'password']);

function isClientEventAllowed(eventName) {
  return CLIENT_ALLOWED_EVENTS.has(eventName);
}

function isServerEventAllowed(eventName) {
  return SERVER_ALLOWED_EVENTS.has(eventName);
}

const MAX_PROP_DEPTH = 4;
const MAX_PROP_KEYS = 50;

// ── TETOS DE TAMANHO (achado G2, revisão 12/12) ─────────────────────
// Os limites acima são por NÍVEL (profundidade, chaves por nível, 500
// caracteres por string). Nada limitava o TOTAL nem o tamanho das CHAVES:
// um POST anônimo em /api/track-event gravava ~1 MB por evento, e um laço de
// um só IP enchia os 500 MB do plano Free em minutos — banco somente-leitura,
// sem pedidos, sem webhook, sem login.
//
// Um evento legítimo do funil (carrinho com até ~25 itens, erro de cliente com
// stack recortado) cabe em 4 KB. Carrinho maior perde só a lista `items`
// (fica `items_count`): o funil conta eventos, não lê os itens, e assim o
// passo não some. Se ainda passar de 4 KB, o evento é DESCARTADO inteiro:
// recortar no meio gravaria um JSON que não descreve nada. O banco tem um
// CHECK de 8 KB em `properties` (migration 20261213030001) como trava final,
// para o caso de alguém gravar sem passar por aqui.
const MAX_KEY_LENGTH = 64;
const MAX_PROPERTIES_BYTES = 4 * 1024;

// Considera PII qualquer chave que contenha um dos termos sensíveis (cobre
// variantes como userEmail, customerCpf, phoneNumber etc.), em QUALQUER nível.
function isPiiKey(key) {
  const k = String(key).toLowerCase();
  if (PII_KEYS.has(k)) return true;
  return ['email', 'cpf', 'phone', 'telefone', 'password', 'senha'].some((term) =>
    k.includes(term),
  );
}

function sanitizeValue(value, depth) {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'function') return undefined;
  if (typeof value === 'string') return value.slice(0, 500);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    if (depth >= MAX_PROP_DEPTH) return undefined;
    return value
      .slice(0, MAX_PROP_KEYS)
      .map((item) => sanitizeValue(item, depth + 1))
      .filter((v) => v !== undefined);
  }
  if (typeof value === 'object') {
    if (depth >= MAX_PROP_DEPTH) return undefined;
    return sanitizeObject(value, depth + 1);
  }
  return undefined;
}

function sanitizeObject(input, depth) {
  const out = {};
  let count = 0;
  for (const [key, value] of Object.entries(input)) {
    if (count >= MAX_PROP_KEYS) break;
    if (isPiiKey(key)) continue; // remove PII em qualquer nível
    const sanitized = sanitizeValue(value, depth);
    if (sanitized !== undefined) {
      out[String(key).slice(0, MAX_KEY_LENGTH)] = sanitized;
      count += 1;
    }
  }
  return out;
}

function sanitizeProperties(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  return sanitizeObject(input, 0);
}

/** Tamanho, em bytes UTF-8, do JSON que iria para a coluna `properties`. */
function propertiesSize(properties) {
  return Buffer.byteLength(JSON.stringify(properties ?? {}), 'utf8');
}

/**
 * Encaixa o evento no teto de tamanho: primeiro troca a lista `items` pela
 * contagem; se nem assim couber, devolve null (evento descartado).
 */
function fitPropertiesSize(sanitized) {
  if (propertiesSize(sanitized) <= MAX_PROPERTIES_BYTES) return sanitized;
  if (Array.isArray(sanitized.items)) {
    const { items, ...rest } = sanitized;
    const slim = { ...rest, items_count: items.length, items_omitted: true };
    if (propertiesSize(slim) <= MAX_PROPERTIES_BYTES) return slim;
  }
  return null;
}

function sanitizeSessionId(value) {
  return String(value || '').slice(0, 64);
}

// ════════════════════════════════════════════════════════════════════
// O PARÂMETRO `customerEmail` FOI REMOVIDO — não reintroduza.
//
// A tabela tem uma coluna `customer_email`, e dois handlers a preenchiam
// (create-payment e webhook). NINGUÉM a lia: o único leitor de
// `analytics_events` é handlers/admin/funnel.js, que seleciona
// `event_name, session_id, created_at`. Era PII retida sem consumidor —
// exatamente o que o princípio da minimização proíbe.
//
// Pior, ela sobrevivia à exclusão de conta: `orders.customer_email` é
// anonimizado no fluxo do art. 18, e a cópia aqui ficava até a purga de 180
// dias levá-la. O e-mail de quem pediu para ser esquecido continuava
// gravado, num lugar que ninguém lembrava de olhar.
//
// O vínculo evento↔pessoa continua existindo por `orderId`, que aponta para
// `orders` — a tabela que É anonimizada. Nada de análise se perde; some só
// a segunda cópia, que era a que não tinha dono.
// ════════════════════════════════════════════════════════════════════
async function recordEvent({
  eventName,
  sessionId = '',
  orderId = null,
  productId = null,
  properties = {},
  source = 'web',
}) {
  if (!getSupabaseConfig()) return null;
  try {
    const sanitized = fitPropertiesSize(sanitizeProperties(properties));
    if (!sanitized) {
      log.warn('evento_descartado_tamanho', { eventName });
      return false;
    }
    const payload = {
      event_name: eventName,
      session_id: sanitizeSessionId(sessionId),
      order_id: orderId || null,
      product_id: productId || null,
      properties: sanitized,
      source: String(source || 'web').slice(0, 32),
    };
    // `return=minimal`: ninguém lê a linha de volta, e o `representation`
    // padrão de insertIntoTable devolvia o evento inteiro a cada insert
    // (egress pago, e no ataque do G2 era 1 MB por requisição).
    await supabaseRequest('analytics_events', {
      method: 'POST',
      useServiceRole: true,
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify(payload),
    });
    return true;
  } catch (error) {
    log.warn('falha_ao_gravar_evento', { eventName, reason: error.message });
    return false;
  }
}

module.exports = {
  CLIENT_ALLOWED_EVENTS,
  MAX_PROPERTIES_BYTES,
  SERVER_ALLOWED_EVENTS,
  isClientEventAllowed,
  isServerEventAllowed,
  recordEvent,
  sanitizeProperties,
};
