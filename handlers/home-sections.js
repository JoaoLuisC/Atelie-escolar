const {
  getSupabaseConfig,
  serviceRoleHelpers: { getTableRow, listTableRows },
} = require('../lib/supabase');
const { loadSoldCountByProduct } = require('../lib/sales-counts');
const { enforceRateLimit, RATE_LIMITS } = require('../lib/rate-limit');
const { ERROR_CODES, fail, guardMethod, ok } = require('../lib/http');
const { createLogger } = require('../lib/logger');
const {
  CATALOG_CACHE_CONTROL,
  categoryQueryValue,
  isPresentableCategoryName,
} = require('../lib/public-catalog');

const { categoryIdsOf, loadProductExtras } = require('../lib/product-categories');

const log = createLogger('home-sections');

function safeJsonParse(value, fallback) {
  if (value === null || value === undefined) {
    return fallback;
  }

  if (typeof value === 'object') {
    return value;
  }

  try {
    return JSON.parse(String(value));
  } catch {
    return fallback;
  }
}

function clampLimit(value, fallback = 8) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(4, Math.min(20, Math.round(parsed)));
}

function normalizeLabel(value, fallback) {
  const text = String(value || '').trim();
  return text || fallback;
}

function buildDefaultSections(categories) {
  const topCategories = categories
    .filter((category) => category.active !== false)
    .sort((a, b) =>
      String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR', { sensitivity: 'base' }),
    )
    .slice(0, 3)
    .map((category) => ({
      type: 'category',
      categoryId: String(category.id),
      title: category.name,
      limit: 8,
      enabled: true,
    }));

  return [
    ...topCategories,
    { type: 'best_sellers', title: 'Mais vendidos', limit: 8, enabled: true },
    { type: 'new_arrivals', title: 'Novidades', limit: 8, enabled: true },
  ];
}

function normalizeSections(rawSetting, categories) {
  // O padrão é para a loja que NUNCA salvou a vitrine. Lista salva — inclusive
  // vazia — é a escolha da dona: antes, remover todas as faixas e salvar
  // trazia de volta 3 categorias + Mais vendidos + Novidades (B8).
  if (!Array.isArray(rawSetting?.sections)) return buildDefaultSections(categories);
  const categoryById = new Map(categories.map((category) => [String(category.id), category]));
  const sections = rawSetting.sections;

  return sections
    .map((section) => {
      const type = String(section?.type || '').trim();
      const enabled = section?.enabled !== false;
      const limit = clampLimit(section?.limit, 8);

      if (type === 'category') {
        const categoryId = String(section?.categoryId || '').trim();
        const category = categoryById.get(categoryId);
        if (!category) {
          return null;
        }

        return {
          type,
          categoryId,
          title: normalizeLabel(section?.title, category.name),
          limit,
          enabled,
        };
      }

      if (type === 'best_sellers') {
        return {
          type,
          title: normalizeLabel(section?.title, 'Mais vendidos'),
          limit,
          enabled,
        };
      }

      if (type === 'new_arrivals') {
        return {
          type,
          title: normalizeLabel(section?.title, 'Novidades'),
          limit,
          enabled,
        };
      }

      return null;
    })
    .filter(Boolean)
    .filter((section) => section.enabled !== false);
}

module.exports = async function homeSectionsHandler(req, res) {
  if (guardMethod(req, res, ['GET'])) return;

  // Regra E1 — ver RATE_LIMITS.catalog.
  const gate = await enforceRateLimit(req, res, RATE_LIMITS.catalog);
  if (gate.blocked) return;

  try {
    if (!getSupabaseConfig()) {
      return fail(res, {
        status: 500,
        code: ERROR_CODES.INTERNAL_ERROR,
        message: 'Supabase nao configurado',
      });
    }

    // Achado M7: a vitrine da home é pública e anônima, e até aqui baixava
    // `orders` e `order_items` INTEIRAS (sem `limit`, sem janela) a cada hit
    // não-cacheado só para ordenar a seção "Mais vendidos".
    // loadSoldCountByProduct agrega no Postgres e tem teto explícito no
    // fallback — ver lib/sales-counts.js.
    const [settingRow, categoriesRows, productsRows, soldCountByProduct, extras] =
      await Promise.all([
        getTableRow('settings', {
          select: 'setting_value',
          filters: [{ column: 'setting_key', value: 'homeSections' }],
        }),
        listTableRows('categories', {
          select: 'id,name,slug,active',
          filters: [{ column: 'active', value: true }],
          orderBy: 'name',
          ascending: true,
        }),
        listTableRows('products', {
          select: 'id,slug,name,price,image_url,category_id,active,created_at',
          filters: [{ column: 'active', value: true }],
          orderBy: 'created_at',
          ascending: false,
        }),
        loadSoldCountByProduct(),
        loadProductExtras(null, { formats: false }),
      ]);

    // LOJA-02: categoria com nome vazio ou com cara de UUID não vira faixa nem
    // rótulo público. Filtrar AQUI faz `normalizeSections` descartar a seção
    // que apontava para ela, do mesmo jeito que já descartava categoria inativa.
    const publicCategories = categoriesRows.filter((category) =>
      isPresentableCategoryName(category.name),
    );

    const settings = safeJsonParse(settingRow?.setting_value, {});
    const sections = normalizeSections(settings, publicCategories);

    const categoryById = new Map(
      publicCategories.map((category) => [String(category.id), category]),
    );

    const normalizedProducts = productsRows.map((product) => {
      const category = categoryById.get(String(product.category_id));
      return {
        id: String(product.id),
        slug: product.slug || String(product.id),
        name: product.name,
        price: Number(product.price || 0),
        image: product.image_url || '',
        categoryId: product.category_id ? String(product.category_id) : null,
        // Todas as categorias do produto: a faixa de categoria mostra quem
        // está nela, como principal ou não.
        categoryIds: categoryIdsOf(product, extras.categoryIdsByProduct),
        category: category?.name || 'Sem categoria',
        createdAt: product.created_at,
      };
    });
    // A quantidade vendida só ORDENA a faixa "Mais vendidos" e fica aqui: a
    // resposta é pública, e o número exato por produto deixava estimar o
    // faturamento de cada material (B36).
    const soldOf = (product) => soldCountByProduct.get(product.id) || 0;

    const responseSections = sections
      .map((section, index) => {
        let list = normalizedProducts;
        let link = '/produtos';

        if (section.type === 'category') {
          const category = categoryById.get(String(section.categoryId));
          list = normalizedProducts.filter((product) =>
            product.categoryIds.includes(String(section.categoryId)),
          );
          // LOJA-06: o link usa o mesmo valor que o sitemap (slug) — e o filtro
          // do catálogo aceita slug ou nome. Antes era o nome aqui e o slug lá,
          // e só um dos dois filtrava.
          const queryValue = category ? categoryQueryValue(category) : '';
          if (queryValue) {
            link = `/produtos?categoria=${encodeURIComponent(queryValue)}`;
          }
        }

        if (section.type === 'best_sellers') {
          list = [...normalizedProducts].sort((a, b) => {
            if (soldOf(b) !== soldOf(a)) {
              return soldOf(b) - soldOf(a);
            }
            return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
          });
          link = '/produtos?preset=mais-vendidos';
        }

        if (section.type === 'new_arrivals') {
          list = [...normalizedProducts].sort(
            (a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime(),
          );
          link = '/produtos?preset=novidades';
        }

        return {
          key: `${section.type}-${section.categoryId || index}`,
          type: section.type,
          title: section.title,
          link,
          products: list.slice(0, clampLimit(section.limit, 8)),
        };
      })
      // LOJA-02: faixa sem produto nenhum (ex.: categoria recém-criada) virava
      // um título solto com setas de rolagem e nada entre elas.
      .filter((section) => section.products.length > 0);

    // CROSS-07: ver CATALOG_CACHE_CONTROL em lib/public-catalog.js.
    res.setHeader('Cache-Control', CATALOG_CACHE_CONTROL);
    return ok(res, {
      success: true,
      sections: responseSections,
    });
  } catch (error) {
    log.error('handler_failed', { reason: error?.message || String(error) });
    return fail(res, {
      status: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      message: 'Erro ao carregar vitrine da home.',
    });
  }
};
