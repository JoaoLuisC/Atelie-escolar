const {
  getSupabaseConfig,
  serviceRoleHelpers: { listTableRows },
} = require('./supabase');
const { forEachWithConcurrency } = require('./concurrency');
const { createLogger } = require('./logger');

const log = createLogger('customer-segmentation');

/**
 * Classificação de clientes em tags para email marketing.
 *
 * Princípio (REGRAS §1, §2):
 * - Segmentação > personalização nominal
 * - Histórico de compra prediz receita; engajamento prediz engajamento
 *
 * Tags:
 * - cliente_ativo      → comprou nos últimos 90 dias
 * - cliente_recorrente → 2+ pedidos aprovados
 * - cliente_vip        → 5+ pedidos OU LTV > VIP_THRESHOLD (default R$ 300)
 * - inativo_30d        → último pedido entre 30-89 dias
 * - inativo_90d        → último pedido entre 90-179 dias (alvo de reativação)
 * - inativo_180d       → 180+ dias sem compra (NÃO enviar marketing, regra D7)
 * - categoria:<slug>   → uma tag por categoria já comprada
 */

const VIP_THRESHOLD = Number(process.env.VIP_LTV_THRESHOLD || 300);
const DAY_MS = 24 * 60 * 60 * 1000;

function daysSince(timestamp) {
  if (!timestamp) return Infinity;
  return Math.floor((Date.now() - new Date(timestamp).getTime()) / DAY_MS);
}

/**
 * Carrega pedidos aprovados + itens + produtos para um email específico.
 * Versão otimizada para uso em loops de cron (carrega só o que importa).
 */
async function loadCustomerHistory(email) {
  if (!getSupabaseConfig()) return { orders: [], itemsByOrder: new Map(), products: new Map() };

  const normalizedEmail = String(email || '').toLowerCase();

  const orders = await listTableRows('orders', {
    select: 'id,total_amount,payment_status,created_at,completed_at',
    filters: [
      { column: 'customer_email', value: normalizedEmail },
      { column: 'payment_status', value: 'approved' },
    ],
    orderBy: 'completed_at',
    ascending: false,
    limit: 500,
  });

  if (orders.length === 0) return { orders: [], itemsByOrder: new Map(), products: new Map() };

  const orderIds = orders.map((o) => String(o.id));
  const items = await listTableRows('order_items', {
    select: 'order_id,product_id,product_name,quantity,unit_price',
    filters: [{ column: 'order_id', operator: 'in', value: `(${orderIds.join(',')})` }],
    limit: 5000,
  });

  const productIds = [...new Set(items.map((i) => String(i.product_id)).filter(Boolean))];
  const products = productIds.length
    ? await listTableRows('products', {
        select: 'id,slug,category_id,name',
        filters: [{ column: 'id', operator: 'in', value: `(${productIds.join(',')})` }],
      })
    : [];

  const itemsByOrder = new Map();
  for (const item of items) {
    const key = String(item.order_id);
    if (!itemsByOrder.has(key)) itemsByOrder.set(key, []);
    itemsByOrder.get(key).push(item);
  }
  const productMap = new Map(products.map((p) => [String(p.id), p]));

  return { orders, itemsByOrder, products: productMap };
}

/**
 * Computa tags para um cliente baseado no histórico.
 * Recebe `categories` opcional (Map id→slug) para evitar query extra.
 */
function computeCustomerTags(history, categoryMap) {
  const tags = new Set();
  const orderCount = history.orders.length;
  if (orderCount === 0) return [];

  // LTV
  const ltv = history.orders.reduce((sum, o) => sum + Number(o.total_amount || 0), 0);

  // Recência
  const lastOrder = history.orders[0]; // já ordenado desc
  const daysFromLast = daysSince(lastOrder.completed_at || lastOrder.created_at);

  if (daysFromLast <= 90) tags.add('cliente_ativo');
  if (daysFromLast > 30 && daysFromLast < 90) tags.add('inativo_30d');
  if (daysFromLast >= 90 && daysFromLast < 180) tags.add('inativo_90d');
  if (daysFromLast >= 180) tags.add('inativo_180d');

  // Frequência
  if (orderCount >= 2) tags.add('cliente_recorrente');
  if (orderCount >= 5 || ltv > VIP_THRESHOLD) tags.add('cliente_vip');

  // Categorias compradas
  if (categoryMap) {
    for (const items of history.itemsByOrder.values()) {
      for (const item of items) {
        const product = history.products.get(String(item.product_id));
        if (!product?.category_id) continue;
        const slug = categoryMap.get(String(product.category_id));
        if (slug) tags.add(`categoria:${slug}`);
      }
    }
  }

  return [...tags];
}

// ── HISTÓRICO EM LOTE (achado B31, revisão 12/12) ───────────────────
// O relatório chamava `loadCustomerHistory` para cada inscrito, todos ao
// mesmo tempo: 3 consultas por pessoa, 1000 inscritos = ~1800 chamadas e
// 1000 sockets abertos (o teto da Lambda é 1024 descritores), e uma falha
// derrubava o relatório inteiro. Agora as consultas vão em lotes com
// `in.(...)`, no máximo SEGMENT_CONCURRENCY lotes por vez, e um lote que
// falha marca só os seus inscritos como não calculados.
const EMAIL_CHUNK = 50;
const ID_CHUNK = 100;
const SEGMENT_CONCURRENCY = 4;

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

// Valor entre aspas para `in.(...)` do PostgREST: e-mail pode ter caracteres
// que o filtro sem aspas leria como separador.
function quoteForIn(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** Busca `select` de `table` onde `column` está em `values`, em lotes. */
async function listInChunks(table, { select, column, values, size, extraFilters = [] }) {
  const rows = [];
  await forEachWithConcurrency(chunk(values, size), SEGMENT_CONCURRENCY, async (lote) => {
    const found = await listTableRows(table, {
      select,
      filters: [{ column, operator: 'in', value: `(${lote.join(',')})` }, ...extraFilters],
    });
    rows.push(...found);
  });
  return rows;
}

/**
 * Histórico de vários e-mails com poucas consultas.
 *
 * @returns {Promise<{ histories: Map<string, object>, failed: Set<string> }>}
 *   `failed` = e-mails cujo lote de pedidos não carregou.
 */
async function loadCustomerHistories(emails) {
  const normalized = [
    ...new Set(emails.map((email) => String(email || '').toLowerCase()).filter(Boolean)),
  ];
  const histories = new Map();
  const failed = new Set();
  const empty = () => ({ orders: [], itemsByOrder: new Map(), products: new Map() });
  for (const email of normalized) histories.set(email, empty());
  if (!normalized.length) return { histories, failed };

  const orders = [];
  await forEachWithConcurrency(
    chunk(normalized, EMAIL_CHUNK),
    SEGMENT_CONCURRENCY,
    async (lote) => {
      try {
        const found = await listTableRows('orders', {
          select: 'id,customer_email,total_amount,payment_status,created_at,completed_at',
          filters: [
            {
              column: 'customer_email',
              operator: 'in',
              value: `(${lote.map(quoteForIn).join(',')})`,
            },
            { column: 'payment_status', value: 'approved' },
          ],
          orderBy: 'completed_at',
          ascending: false,
        });
        orders.push(...found);
      } catch (error) {
        log.warn('lote_de_pedidos_falhou', { reason: error?.message || String(error) });
        for (const email of lote) failed.add(email);
      }
    },
  );

  // Mesma ordem de `loadCustomerHistory` (completed_at desc): o primeiro
  // pedido de cada histórico é o mais recente.
  orders.sort(
    (a, b) =>
      new Date(b.completed_at || b.created_at || 0) - new Date(a.completed_at || a.created_at || 0),
  );
  for (const order of orders) {
    const history = histories.get(String(order.customer_email || '').toLowerCase());
    if (history) history.orders.push(order);
  }
  if (!orders.length) return { histories, failed };

  // Itens e produtos: se falharem, os e-mails com pedido ficam sem as tags de
  // categoria — então contam como não calculados.
  try {
    const items = await listInChunks('order_items', {
      select: 'order_id,product_id,product_name,quantity,unit_price',
      column: 'order_id',
      values: orders.map((order) => String(order.id)),
      size: ID_CHUNK,
    });
    const productIds = [...new Set(items.map((i) => String(i.product_id || '')).filter(Boolean))];
    const products = productIds.length
      ? await listInChunks('products', {
          select: 'id,slug,category_id,name',
          column: 'id',
          values: productIds,
          size: ID_CHUNK,
        })
      : [];
    const productMap = new Map(products.map((p) => [String(p.id), p]));
    const emailByOrder = new Map(
      orders.map((order) => [String(order.id), String(order.customer_email || '').toLowerCase()]),
    );
    for (const item of items) {
      const history = histories.get(emailByOrder.get(String(item.order_id)));
      if (!history) continue;
      const key = String(item.order_id);
      if (!history.itemsByOrder.has(key)) history.itemsByOrder.set(key, []);
      history.itemsByOrder.get(key).push(item);
    }
    for (const history of histories.values()) history.products = productMap;
  } catch (error) {
    log.warn('itens_ou_produtos_falharam', { reason: error?.message || String(error) });
    for (const [email, history] of histories) {
      if (history.orders.length) failed.add(email);
    }
  }

  return { histories, failed };
}

/**
 * Versão "tudo de uma vez" para o admin: retorna lista de subscribers
 * com tags atualizadas e contagem por tag.
 *
 * `incomplete: true` (com `failedCount`) quando algum lote falhou: os
 * inscritos afetados saem com `computed: false` e ficam fora das contagens,
 * em vez de derrubar o relatório inteiro.
 */
async function buildSegmentationReport() {
  if (!getSupabaseConfig()) {
    return { subscribers: [], byTag: {}, incomplete: false, failedCount: 0 };
  }

  const [subscribers, categories] = await Promise.all([
    listTableRows('email_subscribers', {
      select: 'id,email,confirmed,unsubscribed_at,tags,tags_updated_at,created_at',
      orderBy: 'created_at',
      ascending: false,
      limit: 5000,
    }),
    listTableRows('categories', {
      select: 'id,slug',
      filters: [{ column: 'active', value: true }],
    }),
  ]);

  const categoryMap = new Map(categories.map((c) => [String(c.id), c.slug]));

  const isEligible = (sub) => sub.confirmed && !sub.unsubscribed_at;
  const { histories, failed } = await loadCustomerHistories(
    subscribers.filter(isEligible).map((sub) => sub.email),
  );

  const enriched = subscribers.map((sub) => {
    if (!isEligible(sub)) return { ...sub, tags: [], computed: false };
    const email = String(sub.email || '').toLowerCase();
    if (failed.has(email)) return { ...sub, tags: [], computed: false, failed: true };
    const history = histories.get(email) || { orders: [], itemsByOrder: new Map() };
    const tags = computeCustomerTags(history, categoryMap);
    return { ...sub, tags, computed: true };
  });

  const byTag = {};
  for (const sub of enriched) {
    if (sub.unsubscribed_at) continue;
    for (const tag of sub.tags || []) {
      byTag[tag] = (byTag[tag] || 0) + 1;
    }
  }

  const failedCount = enriched.filter((sub) => sub.failed).length;
  return { subscribers: enriched, byTag, incomplete: failedCount > 0, failedCount };
}

module.exports = {
  VIP_THRESHOLD,
  buildSegmentationReport,
  computeCustomerTags,
  daysSince,
  loadCustomerHistories,
  loadCustomerHistory,
};
