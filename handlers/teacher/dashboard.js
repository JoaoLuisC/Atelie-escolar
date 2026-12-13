const { ensureRoleSession, getStaffSession } = require('../../lib/admin-session');
const {
  MAX_PAGED_ROWS,
  getSupabaseConfig,
  listTableRowsInChunks,
  serviceRoleHelpers: { listTableRows },
} = require('../../lib/supabase');
const {
  ERROR_CODES,
  fail,
  guardMethod,
  ok,
  setAdminCorsHeaders,
  setCachePolicy,
} = require('../../lib/http');
const { createLogger } = require('../../lib/logger');

const log = createLogger('teacher-dashboard');

module.exports = async function teacherDashboardHandler(req, res) {
  setAdminCorsHeaders(req, res);
  setCachePolicy(res, 'adminReport');
  if (guardMethod(req, res, ['GET'])) return;
  if (!ensureRoleSession(req, res, ['seller'])) return;

  const sellerId = getStaffSession(req)?.userId;
  if (!sellerId) {
    return fail(res, {
      status: 401,
      code: ERROR_CODES.ADMIN_SESSION_INVALID,
      message: 'Faça login novamente para acessar seus produtos.',
    });
  }

  try {
    if (!getSupabaseConfig()) {
      return fail(res, {
        status: 500,
        code: ERROR_CODES.INTERNAL_ERROR,
        message: 'Supabase não configurado.',
      });
    }

    const [productRows, categoryRows] = await Promise.all([
      listTableRows('products', {
        select: 'id,name,description,price,category_id,active,approved_at,created_at',
        filters: [{ column: 'seller_id', value: sellerId }],
        orderBy: 'created_at',
        ascending: false,
        limit: MAX_PAGED_ROWS,
      }),
      listTableRows('categories', {
        select: 'id,name',
        orderBy: 'name',
        ascending: true,
      }),
    ]);

    // Este painel não tem janela de tempo: os ids crescem com cada venda. Em
    // lotes pequenos e paginados, a URL não estoura (M27) e nenhum lote para
    // nas 1000 linhas do PostgREST (G8).
    const productIds = productRows.map((product) => String(product.id));
    const itemRows = productIds.length
      ? await listTableRowsInChunks(listTableRows, 'order_items', 'product_id', productIds, {
          select: 'order_id,product_id,total_price,charged_total,quantity',
          limit: MAX_PAGED_ROWS,
        })
      : [];
    const orderIds = [...new Set(itemRows.map((item) => String(item.order_id)))];
    const orders = orderIds.length
      ? await listTableRowsInChunks(listTableRows, 'orders', 'id', orderIds, {
          select: 'id,payment_status',
          limit: MAX_PAGED_ROWS,
        })
      : [];
    const approvedOrderIds = new Set(
      orders
        .filter((order) => String(order.payment_status) === 'approved')
        .map((order) => String(order.id)),
    );
    const salesByProduct = new Map();
    for (const item of itemRows) {
      if (!approvedOrderIds.has(String(item.order_id))) continue;
      const productId = String(item.product_id);
      const current = salesByProduct.get(productId) || { sales: 0, revenue: 0 };
      current.sales += Number(item.quantity || 0);
      // Receita = o que foi COBRADO, com o desconto do cupom rateado (B7).
      // Pedido anterior à coluna `charged_total` cai no preço de tabela.
      current.revenue += Number(item.charged_total ?? item.total_price ?? 0);
      salesByProduct.set(productId, current);
    }

    const categoryById = new Map(
      categoryRows.map((category) => [String(category.id), category.name]),
    );
    const products = productRows.map((product) => {
      const stats = salesByProduct.get(String(product.id)) || { sales: 0, revenue: 0 };
      return {
        id: String(product.id),
        name: product.name,
        description: product.description || '',
        price: Number(product.price || 0),
        categoryId: product.category_id ? String(product.category_id) : null,
        category: product.category_id ? categoryById.get(String(product.category_id)) || '' : '',
        active: product.active !== false,
        // Material novo espera o admin publicar (handlers/teacher/products.js).
        approved: Boolean(product.approved_at),
        createdAt: product.created_at,
        sales: stats.sales,
        revenue: Math.round(stats.revenue * 100) / 100,
      };
    });
    const summary = products.reduce(
      (total, product) => ({
        products: total.products + 1,
        activeProducts: total.activeProducts + (product.active ? 1 : 0),
        sales: total.sales + product.sales,
        revenue: total.revenue + product.revenue,
      }),
      { products: 0, activeProducts: 0, sales: 0, revenue: 0 },
    );

    return ok(res, {
      products,
      categories: categoryRows.map((category) => ({
        id: String(category.id),
        name: category.name,
      })),
      summary: { ...summary, revenue: Math.round(summary.revenue * 100) / 100 },
    });
  } catch (error) {
    log.error('handler_failed', { reason: error?.message || String(error) });
    return fail(res, {
      status: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      message: 'Não foi possível carregar o painel de professores.',
    });
  }
};
