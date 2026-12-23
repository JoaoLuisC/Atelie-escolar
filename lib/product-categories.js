const {
  serviceRoleHelpers: { deleteFromTable, insertIntoTable, listTableRows },
} = require('./supabase');
const { createLogger } = require('./logger');

const log = createLogger('product-categories');

// ════════════════════════════════════════════════════════════════════
// Produto em VÁRIAS categorias + formatos do produto.
//
// Migration 20261223000000_product_categories_and_formats.sql:
//   • `product_categories` liga produto e categoria (muitos para muitos);
//   • `products.category_id` continua sendo a categoria PRINCIPAL;
//   • `products.formats` guarda os formatos mostrados no card.
//
// As categorias de um produto são a principal MAIS as linhas da tabela de
// ligação. Por isso produto sem linha lá (cadastrado pela área do professor,
// ou antes da migration) continua na categoria de sempre.
//
// LEITURA TOLERANTE: se a tabela ou a coluna ainda não existem (ambiente local
// apontando para um banco sem a migration), as leituras devolvem vazio e a
// loja funciona como antes — uma categoria por produto, formatos padrão.
// ════════════════════════════════════════════════════════════════════

const PRODUCT_FORMATS = Object.freeze(['pdf', 'imprimivel', 'canva']);
const DEFAULT_PRODUCT_FORMATS = Object.freeze(['pdf', 'imprimivel']);

/** Só os formatos conhecidos, sem repetição, na ordem padrão. */
function normalizeFormats(value) {
  if (!Array.isArray(value)) return [...DEFAULT_PRODUCT_FORMATS];
  const asked = new Set(
    value.map((item) =>
      String(item || '')
        .trim()
        .toLowerCase(),
    ),
  );
  return PRODUCT_FORMATS.filter((format) => asked.has(format));
}

function inList(ids) {
  return `(${ids.map(String).join(',')})`;
}

async function tolerant(label, query) {
  try {
    return await query();
  } catch (error) {
    log.warn(`${label}_unavailable`, { reason: error?.message || String(error) });
    return [];
  }
}

/**
 * Categorias extras e formatos dos produtos.
 *
 * @param {string[]|null} productIds  recorta a consulta; `null` = todos.
 * @param {{ formats?: boolean }} [options]  `formats: false` pula a leitura dos
 *   formatos (quem só precisa das categorias, como cupom e painel).
 * @returns {Promise<{ categoryIdsByProduct: Map<string, string[]>, formatsByProduct: Map<string, string[]> }>}
 */
async function loadProductExtras(productIds = null, { formats = true } = {}) {
  const ids = Array.isArray(productIds) ? productIds.map(String).filter(Boolean) : null;
  const categoryIdsByProduct = new Map();
  const formatsByProduct = new Map();
  if (ids && ids.length === 0) return { categoryIdsByProduct, formatsByProduct };

  const [links, formatRows] = await Promise.all([
    tolerant('product_categories', () =>
      listTableRows('product_categories', {
        select: 'product_id,category_id',
        filters: ids ? [{ column: 'product_id', operator: 'in', value: inList(ids) }] : [],
        orderBy: 'created_at',
        ascending: true,
      }),
    ),
    tolerant('product_formats', () =>
      formats === false
        ? []
        : listTableRows('products', {
            select: 'id,formats',
            filters: ids ? [{ column: 'id', operator: 'in', value: inList(ids) }] : [],
          }),
    ),
  ]);

  for (const link of links) {
    const key = String(link.product_id);
    const list = categoryIdsByProduct.get(key) || [];
    list.push(String(link.category_id));
    categoryIdsByProduct.set(key, list);
  }
  for (const row of formatRows) {
    formatsByProduct.set(String(row.id), normalizeFormats(row.formats));
  }
  return { categoryIdsByProduct, formatsByProduct };
}

/**
 * Todas as categorias de um produto: a principal primeiro, depois as extras,
 * sem repetição.
 */
function categoryIdsOf(row, categoryIdsByProduct) {
  const primary = row?.category_id ? String(row.category_id) : null;
  const extras = categoryIdsByProduct?.get(String(row?.id)) || [];
  return [...new Set([primary, ...extras].filter(Boolean))];
}

/** Formatos de um produto; sem registro, o padrão (PDF + Imprimível). */
function formatsOf(row, formatsByProduct) {
  return formatsByProduct?.get(String(row?.id)) || [...DEFAULT_PRODUCT_FORMATS];
}

/** Regrava as categorias de um produto (apaga as linhas e insere as novas). */
async function replaceProductCategories(productId, categoryIds) {
  const id = String(productId);
  const unique = [...new Set((categoryIds || []).map(String).filter(Boolean))];
  await deleteFromTable('product_categories', { product_id: `eq.${id}` });
  if (unique.length > 0) {
    await insertIntoTable(
      'product_categories',
      unique.map((categoryId) => ({ product_id: id, category_id: categoryId })),
    );
  }
}

module.exports = {
  DEFAULT_PRODUCT_FORMATS,
  PRODUCT_FORMATS,
  categoryIdsOf,
  formatsOf,
  loadProductExtras,
  normalizeFormats,
  replaceProductCategories,
};
