const { createAdminResourceHandler } = require('../../lib/admin-resource-handler');
const { ERROR_CODES } = require('../../lib/http');
const {
  serviceRoleHelpers: { deleteFromTable, getTableRow, insertIntoTable, listTableRows, updateTable },
} = require('../../lib/supabase');
const { parse } = require('../../validation');
const {
  normalizeSlug,
  productCreateSchema,
  productPatchSchema,
  productUpdateSchema,
  uuidId,
} = require('../../validation/admin.schemas');
const { validateProductMedia } = require('../../lib/product-media');
const { getStaffSession } = require('../../lib/admin-session');
const { getSellerScope } = require('../../lib/seller-scope');
const { getStoreOwnerId } = require('../../lib/store-owner');
const {
  categoryIdsOf,
  formatsOf,
  loadProductExtras,
  normalizeFormats,
  replaceProductCategories,
} = require('../../lib/product-categories');

/** Erro de validação no formato que a factory despacha por `fail()`. */
function invalid(message) {
  return { error: { status: 400, code: ERROR_CODES.VALIDATION_FAILED, message } };
}

// `normalizeSlug` vem de validation/admin.schemas.js: a cópia byte-a-byte que
// morava aqui e em handlers/admin/categories.js era duas verdades sobre a mesma
// regra (F2), e slug divergente entre criar produto e criar categoria produz
// categoria duplicada no menu da loja.

/**
 * Links de imagem/vídeo/arquivo do payload já montado. `sellerId` (sessão de
 * professora que mudou o arquivo) exige o arquivo na pasta dela — M25.
 */
function mediaProblem(payload, sellerId = null) {
  return validateProductMedia({
    images: payload.images,
    imageUrl: payload.image_url,
    videos: payload.videos,
    downloadUrl: payload.download_url,
    sellerId,
  });
}

function resolveArray(input, fallback) {
  if (Array.isArray(input)) return input;
  if (Array.isArray(fallback)) return fallback;
  return [];
}

// ════════════════════════════════════════════════════════════════════
// CATEGORIA-FANTASMA (ADM-22 / CROSS-01 / CROSS-11 da validação de 2026-10-01).
//
// O wizard sempre mandou `categoryId` = UUID da categoria escolhida. Esta
// função só reconhecia id NUMÉRICO (resto de quando `categories.id` era
// serial); o UUID caía no ramo de slug, não achava nada e era INSERIDO como
// categoria nova cujo nome era o próprio UUID. Toda criação e toda edição de
// produto gerava uma categoria "8f3c…" e movia o produto para ela — a categoria
// escolhida nunca era a gravada.
//
// Agora: UUID é procurado por id e TEM de existir; texto é procurado por slug
// (compatibilidade com cliente antigo que mandava o nome). Em nenhum caso a
// rota de produtos cria categoria: categoria nasce na aba Categorias, que
// valida o nome (`categoryName` em validation/admin.schemas.js recusa UUID).
// ════════════════════════════════════════════════════════════════════
async function resolveCategoryId(categoryValue) {
  const rawCategory = String(categoryValue ?? '').trim();
  if (!rawCategory) {
    return { id: null };
  }

  const isUuid = parse(uuidId, rawCategory).ok;
  const existing = await getTableRow('categories', {
    select: 'id',
    filters: isUuid
      ? [{ column: 'id', value: rawCategory.toLowerCase() }]
      : [{ column: 'slug', value: normalizeSlug(rawCategory) }],
  });

  if (existing) {
    return { id: existing.id };
  }

  return {
    error: invalid(
      'Categoria não encontrada. Escolha uma categoria existente ou crie-a na aba Categorias.',
    ),
  };
}

/**
 * Categorias escolhidas no cadastro. O wizard manda `categoryIds` (lista, a
 * PRIMEIRA é a principal); cliente antigo manda uma só em `categoryId` ou
 * `category`. Todas têm de existir — nenhuma é criada aqui.
 *
 * @returns {Promise<{ ids: string[] } | { error: object }>}
 */
async function resolveCategoryIds(body) {
  const asked = Array.isArray(body.categoryIds)
    ? body.categoryIds
    : [body.categoryId ?? body.category];
  const ids = [];
  for (const value of asked) {
    const category = await resolveCategoryId(value);
    if (category.error) return { error: category.error };
    if (category.id && !ids.includes(String(category.id))) ids.push(String(category.id));
  }
  return { ids };
}

function toProductPayload(body = {}, existing = {}) {
  // Ausente (undefined) preserva o gravado; `null`/vazio/0 limpa de propósito.
  // Antes `null` virava `Number(0)` e o "de R$…" riscado da loja sumia como 0.
  const hasOriginalPrice = body.originalPrice !== undefined;
  const originalPrice = hasOriginalPrice
    ? Number(body.originalPrice) > 0
      ? Number(body.originalPrice)
      : null
    : (existing.original_price ?? null);
  // `active`/`featured` ausentes PRESERVAM o gravado (ADM-23): um PUT de
  // edição que não fala de status não pode reativar um produto pausado.
  const active = typeof body.active === 'boolean' ? body.active : existing.active !== false;
  const featured = typeof body.featured === 'boolean' ? body.featured : existing.featured === true;
  const tags = resolveArray(body.tags, existing.tags);
  const productType = String(body.productType ?? existing.product_type ?? 'individual');
  // `is_kit` acompanha o tipo escolhido no wizard quando ele vem no corpo;
  // as duas colunas dizendo coisas diferentes era o "kit" que virava individual.
  const isKit =
    typeof body.isKit === 'boolean'
      ? body.isKit
      : body.productType !== undefined
        ? productType === 'kit'
        : existing.is_kit === true;
  const kitItems = resolveArray(body.kitItems, existing.kit_items);
  const panelSizes = resolveArray(body.panelSizes, existing.panel_sizes);

  // Campos de conversão (Fase 2): editáveis pela aba Conversão do ProductWizard.
  const faq = resolveArray(body.faq, existing.faq)
    .map((entry) => ({
      question: String(entry?.question || '').trim(),
      answer: String(entry?.answer || '').trim(),
    }))
    .filter((entry) => entry.question && entry.answer);
  const reviews = resolveArray(body.reviews, existing.reviews)
    .map((entry) => ({
      author: String(entry?.author || '').trim(),
      role: String(entry?.role || '').trim(),
      location: String(entry?.location || '').trim(),
      text: String(entry?.text || '').trim(),
      rating: entry?.rating == null || entry?.rating === '' ? null : Number(entry.rating),
    }))
    .filter((entry) => entry.author && entry.text);
  const benefits = resolveArray(body.benefits, existing.benefits)
    .map((entry) =>
      typeof entry === 'string'
        ? { icon: '', label: entry.trim() }
        : { icon: String(entry?.icon || '').trim(), label: String(entry?.label || '').trim() },
    )
    .filter((entry) => entry.label);

  const incomingImages = resolveArray(body.images, existing.images)
    .map((url) => String(url || '').trim())
    .filter(Boolean);
  const incomingVideos = resolveArray(body.videos, existing.videos)
    .map((url) => String(url || '').trim())
    .filter(Boolean);

  // image_url (campo legado/principal) = primeira da galeria OU o campo `image` direto
  const primaryImage = String(
    body.image ?? body.imageUrl ?? incomingImages[0] ?? existing.image_url ?? '',
  ).trim();

  const payload = {
    name: String(body.name ?? existing.name ?? '').trim(),
    description: String(body.description ?? existing.description ?? ''),
    price: Number(body.price ?? existing.price ?? 0),
    original_price: originalPrice,
    image_url: primaryImage,
    images: incomingImages,
    videos: incomingVideos,
    download_url: String(body.downloadUrl ?? existing.download_url ?? ''),
    category_id: body.category_id ?? existing.category_id ?? null,
    active,
    featured,
    tags,
    product_type: productType,
    is_kit: isKit,
    page_size: String(body.pageSize ?? existing.page_size ?? ''),
    paper_type: String(body.paperType ?? existing.paper_type ?? ''),
    kit_items: kitItems,
    panel_sizes: panelSizes,
    faq,
    reviews,
    benefits,
  };
  // Formatos do card (PDF, Imprimível, Canva): só entram quando o cadastro
  // os envia — ausentes, fica o que está gravado (ou o padrão do banco).
  if (Array.isArray(body.formats)) payload.formats = normalizeFormats(body.formats);
  return payload;
}

/**
 * Lista os produtos com TODOS os campos editáveis — ou um só, com `id`.
 *
 * O `id` existe para o wizard de edição (ADM-23): ele era alimentado pela linha
 * resumida do /admin/dashboard (sem galeria, preço original, tipo, FAQ,
 * benefícios e depoimentos) e o PUT regravava esses campos vazios.
 */
async function listProducts(id = null, scope = null) {
  const filters = id ? [{ column: 'id', value: id }] : [];
  // Professora: só os materiais dela.
  if (scope) filters.push({ column: 'seller_id', value: scope.sellerId });
  const [productsRows, categoriesRows, extras] = await Promise.all([
    listTableRows('products', {
      select:
        'id,slug,name,description,price,original_price,image_url,images,videos,download_url,category_id,active,featured,tags,product_type,is_kit,page_size,paper_type,kit_items,panel_sizes,faq,reviews,benefits,created_at,updated_at',
      filters,
      orderBy: 'created_at',
      ascending: false,
    }),
    listTableRows('categories', {
      select: 'id,name',
      orderBy: 'name',
      ascending: true,
    }),
    loadProductExtras(id ? [id] : null),
  ]);

  const categoryById = new Map(
    categoriesRows.map((category) => [String(category.id), category.name]),
  );
  return productsRows.map((row) => {
    const images = Array.isArray(row.images) ? row.images : [];
    return {
      id: String(row.id),
      slug: row.slug || String(row.id),
      name: row.name,
      description: row.description,
      price: Number(row.price || 0),
      originalPrice: row.original_price ?? null,
      image: row.image_url || images[0] || '',
      images,
      videos: Array.isArray(row.videos) ? row.videos : [],
      downloadUrl: row.download_url || '',
      category: row.category_id ? categoryById.get(String(row.category_id)) || null : null,
      categoryId: row.category_id ? String(row.category_id) : null,
      // Todas as categorias do produto, a principal primeiro.
      categoryIds: categoryIdsOf(row, extras.categoryIdsByProduct),
      formats: formatsOf(row, extras.formatsByProduct),
      active: row.active !== false,
      featured: row.featured === true,
      tags: Array.isArray(row.tags) ? row.tags : [],
      productType: row.product_type || 'individual',
      isKit: row.is_kit === true,
      pageSize: row.page_size || '',
      paperType: row.paper_type || '',
      kitItems: Array.isArray(row.kit_items) ? row.kit_items : [],
      panelSizes: Array.isArray(row.panel_sizes) ? row.panel_sizes : [],
      faq: Array.isArray(row.faq) ? row.faq : [],
      reviews: Array.isArray(row.reviews) ? row.reviews : [],
      benefits: Array.isArray(row.benefits) ? row.benefits : [],
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  });
}

async function getProduct(rawId) {
  const parsed = parse(uuidId, rawId);
  if (!parsed.ok) return invalid('id inválido');

  const [product] = await listProducts(parsed.data);
  if (!product) {
    return {
      error: {
        status: 404,
        code: ERROR_CODES.PRODUCT_NOT_FOUND,
        message: 'Produto não encontrado',
      },
    };
  }
  return { status: 200, body: { product } };
}

async function createProduct(body, req) {
  const parsed = parse(productCreateSchema, body);
  if (!parsed.ok) return invalid(parsed.message);

  const categories = await resolveCategoryIds(body);
  if (categories.error) return categories.error;
  const payload = toProductPayload({ ...body, category_id: categories.ids[0] || null });
  const mediaError = mediaProblem(payload, getSellerScope(req)?.sellerId);
  if (mediaError) return invalid(mediaError);
  // Produto criado pela dona da loja já nasce dela (products.seller_id). O
  // criado pelo admin da plataforma nasce da DONA (`settings.storeOwner`): sem
  // dono, ele sumia do painel da loja, e com ele os pedidos e as devoluções
  // (M26). Para outro professor, o admin reatribui em "Professores e clientes".
  const session = getStaffSession(req);
  if (session?.role === 'seller' && session.userId) {
    payload.seller_id = session.userId;
  } else {
    const ownerId = await getStoreOwnerId();
    if (ownerId) payload.seller_id = ownerId.toLowerCase();
  }
  // Criado já na loja por quem administra = aprovado (ver teacher/products.js).
  if (payload.active) payload.approved_at = new Date().toISOString();
  try {
    const [created] = await insertIntoTable('products', payload);
    await replaceProductCategories(created.id, categories.ids);
    return {
      status: 201,
      body: { id: String(created.id) },
      audit: { before: null, after: { ...payload, category_ids: categories.ids } },
    };
  } catch (error) {
    // 23502 = not_null_violation: a migration 20261213040000 torna
    // `seller_id` obrigatório quando todo produto já tem dona. Sem dona
    // definida, não há a quem atribuir o produto novo.
    if (error?.details?.code === '23502') {
      return {
        error: {
          status: 409,
          code: ERROR_CODES.CONFLICT,
          message: 'Defina a dona da loja antes de cadastrar produtos por aqui.',
        },
      };
    }
    throw error;
  }
}

async function updateProduct(body, scope = null) {
  const parsedId = parse(uuidId, body.id);
  if (!parsedId.ok) return invalid('id é obrigatório');
  const id = parsedId.data;

  const existing = await getTableRow('products', {
    select:
      'id,name,description,price,original_price,image_url,images,videos,download_url,category_id,active,featured,tags,product_type,is_kit,page_size,paper_type,kit_items,panel_sizes,faq,reviews,benefits',
    filters: [{ column: 'id', value: id }],
  });

  if (!existing) {
    return {
      error: {
        status: 404,
        code: ERROR_CODES.PRODUCT_NOT_FOUND,
        message: 'Produto não encontrado',
      },
    };
  }

  // Sem categoria no corpo, as gravadas ficam como estão.
  const hasCategoryInput =
    body.category !== undefined || body.categoryId !== undefined || Array.isArray(body.categoryIds);
  let categoryId = existing.category_id;
  let categoryIds = null;
  if (hasCategoryInput) {
    const categories = await resolveCategoryIds(body);
    if (categories.error) return categories.error;
    categoryIds = categories.ids;
    categoryId = categoryIds[0] || null;
  }
  const payload = toProductPayload({ ...body, category_id: categoryId }, existing);
  // Nome e preço com as regras do POST, conferidos no produto como vai ser
  // salvo (B15): o PUT gravava `price: 0` e nome em branco com o produto à venda.
  const valid = parse(productUpdateSchema, { id, name: payload.name, price: payload.price });
  if (!valid.ok) return invalid(valid.message);
  payload.name = valid.data.name;
  // A pasta da professora só é exigida quando ELA troca o arquivo: o produto
  // antigo, com arquivo enviado antes da pasta existir, continua editável.
  const fileChanged =
    String(payload.download_url || '').trim() !== String(existing.download_url || '').trim();
  const mediaError = mediaProblem(payload, fileChanged ? scope?.sellerId : null);
  if (mediaError) return invalid(mediaError);
  // Ativar pelo wizard também é aprovar (mesma regra do PATCH abaixo).
  if (payload.active === true && existing.active !== true) {
    payload.approved_at = new Date().toISOString();
  }
  await updateTable('products', { id: `eq.${id}` }, payload);
  if (categoryIds) await replaceProductCategories(id, categoryIds);
  return {
    status: 200,
    body: {},
    audit: {
      before: existing,
      after: categoryIds ? { ...payload, category_ids: categoryIds } : payload,
    },
  };
}

async function patchProduct(body) {
  // O schema exige `id` bem formado E ao menos um de `active`/`featured` —
  // a mesma regra de antes, agora declarada em vez de derivada de
  // `Object.keys(payload).length === 1`.
  const parsed = parse(productPatchSchema, body);
  if (!parsed.ok) {
    return invalid(parsed.message);
  }

  const { id, active, featured } = parsed.data;
  const changes = {};
  if (active !== undefined) changes.active = active;
  if (featured !== undefined) changes.featured = featured;
  // Ativar por aqui é a APROVAÇÃO do material de professora: com ela a
  // professora passa a poder pausar e reativar sozinha (teacher/products.js).
  if (active === true) changes.approved_at = new Date().toISOString();

  // Estado anterior só dos dois campos, para a auditoria (achado B4).
  const before = await getTableRow('products', {
    select: 'active,featured',
    filters: [{ column: 'id', value: id }],
  });
  await updateTable(
    'products',
    { id: `eq.${id}` },
    { updated_at: new Date().toISOString(), ...changes },
  );
  return { status: 200, body: {}, audit: { before, after: changes } };
}

async function deleteProduct(rawId) {
  const parsed = parse(uuidId, rawId);
  if (!parsed.ok) return invalid('id é obrigatório');

  let deleted;
  try {
    deleted = await deleteFromTable('products', { id: `eq.${parsed.data}` });
  } catch (error) {
    // 23503 = foreign_key_violation: `order_items` aponta para o produto. Barrar
    // está CERTO (o histórico de vendas não pode perder o item), mas é escolha
    // da operadora, não falha do servidor — e qualquer checkout aberto, mesmo
    // abandonado, já cria esse vínculo (ACH-04 de 05/10).
    if (error?.details?.code === '23503') {
      return {
        error: {
          status: 409,
          code: ERROR_CODES.CONFLICT,
          message:
            'Este produto já aparece em pedidos e não pode ser excluído. Pause o produto para tirá-lo da loja.',
        },
      };
    }
    throw error;
  }
  // O DELETE já devolve a linha apagada: é ela o "antes" da auditoria (B4).
  const before = Array.isArray(deleted) ? deleted[0] || null : null;
  return { status: 200, body: {}, audit: { before, after: null } };
}

/**
 * Professora só lê/edita/apaga produto com o `seller_id` dela; o de outro
 * professor responde 404, como se não existisse. Admin: sem restrição.
 */
async function onlyOwnProduct(req, rawId, operation) {
  const scope = getSellerScope(req);
  if (!scope) return operation();
  const parsed = parse(uuidId, rawId);
  const row = parsed.ok
    ? await getTableRow('products', {
        select: 'id,seller_id',
        filters: [{ column: 'id', value: parsed.data }],
      })
    : null;
  if (!row || String(row.seller_id || '') !== scope.sellerId) {
    return {
      error: {
        status: 404,
        code: ERROR_CODES.PRODUCT_NOT_FOUND,
        message: 'Produto não encontrado',
      },
    };
  }
  return operation();
}

module.exports = createAdminResourceHandler({
  storeResource: true,
  targetType: 'product',
  errorMessage: 'Erro ao processar produtos do admin',
  loggerName: 'admin-products',
  handlerName: 'adminProductsHandler',
  operations: {
    GET: async (req) => {
      const id = String(req.query?.id || '').trim();
      if (id) return onlyOwnProduct(req, id, () => getProduct(id));
      return { status: 200, body: { products: await listProducts(null, getSellerScope(req)) } };
    },
    POST: (req) => createProduct(req.body || {}, req),
    PUT: (req) =>
      onlyOwnProduct(req, req.body?.id, () => updateProduct(req.body || {}, getSellerScope(req))),
    PATCH: (req) => onlyOwnProduct(req, req.body?.id, () => patchProduct(req.body || {})),
    DELETE: (req) => {
      const id = String(req.query?.id || req.body?.id || '').trim();
      return onlyOwnProduct(req, id, () => deleteProduct(id));
    },
  },
});
