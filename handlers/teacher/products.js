const { ensureRoleSession, getStaffSession } = require('../../lib/admin-session');
const {
  getSupabaseConfig,
  serviceRoleHelpers: { getTableRow, insertIntoTable, updateTable },
} = require('../../lib/supabase');
const { parse } = require('../../validation');
const {
  productCreateSchema,
  productPatchSchema,
  uuidId,
} = require('../../validation/admin.schemas');
const {
  ERROR_CODES,
  fail,
  guardMethod,
  ok,
  setAdminCorsHeaders,
  setCachePolicy,
} = require('../../lib/http');
const { createLogger } = require('../../lib/logger');
const { logAdminAction } = require('../../lib/admin-audit');
const { enforceRateLimit, RATE_LIMITS } = require('../../lib/rate-limit');
const { validateProductMedia } = require('../../lib/product-media');

const log = createLogger('teacher-products');

// ════════════════════════════════════════════════════════════════════
// MATERIAL DE PROFESSORA NASCE FORA DA LOJA (M25/B6 da revisão de 12/12/2026)
//
// Antes o POST gravava `active: true` e o produto entrava na vitrine na hora,
// com qualquer caminho de `product_files` — inclusive o PDF pago de outra
// pessoa. Agora:
//   • o arquivo é obrigatório e precisa estar na pasta dela
//     (`product_files/<sellerId>/…`, lib/product-media.js), que é onde o envio
//     da área do professor grava (handlers/admin/upload-url.js);
//   • o produto nasce `active: false`, sem `approved_at`. Quem publica é o
//     admin da plataforma ("Professores e clientes" → PATCH /admin/products,
//     que grava `approved_at`);
//   • depois de aprovado, ela pausa e reativa à vontade. Antes da aprovação,
//     o PATCH que ativa responde 409.
// ════════════════════════════════════════════════════════════════════

function invalid(message) {
  return { status: 400, code: ERROR_CODES.VALIDATION_FAILED, message };
}

async function categoryExists(categoryId) {
  if (!categoryId) return true;
  return Boolean(
    await getTableRow('categories', {
      select: 'id',
      filters: [{ column: 'id', value: categoryId }],
    }),
  );
}

module.exports = async function teacherProductsHandler(req, res) {
  setAdminCorsHeaders(req, res);
  setCachePolicy(res, 'adminReport');
  if (guardMethod(req, res, ['POST', 'PATCH'])) return;
  const gate = await enforceRateLimit(req, res, RATE_LIMITS.teacherProducts);
  if (gate.blocked) return;
  if (!ensureRoleSession(req, res, ['seller'])) return;

  const sellerId = getStaffSession(req)?.userId;
  if (!sellerId) {
    return fail(res, {
      status: 401,
      code: ERROR_CODES.ADMIN_SESSION_INVALID,
      message: 'Faça login novamente para alterar seus produtos.',
    });
  }
  if (!getSupabaseConfig()) {
    return fail(res, {
      status: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      message: 'Supabase não configurado.',
    });
  }

  try {
    if (req.method === 'POST') {
      const parsed = parse(productCreateSchema, req.body || {});
      if (!parsed.ok) return fail(res, invalid(parsed.message));
      const categoryId = req.body?.categoryId ? parse(uuidId, req.body.categoryId) : null;
      if (categoryId && !categoryId.ok) return fail(res, invalid('Categoria inválida.'));
      const downloadUrl = String(req.body?.downloadUrl || '').trim();
      if (!downloadUrl) {
        return fail(res, invalid('Envie o arquivo do material antes de cadastrar.'));
      }
      const mediaError = validateProductMedia({ downloadUrl, sellerId });
      if (mediaError) return fail(res, invalid(mediaError));
      if (categoryId?.data && !(await categoryExists(categoryId.data))) {
        return fail(res, invalid('Categoria não encontrada.'));
      }

      const [product] = await insertIntoTable('products', {
        seller_id: sellerId,
        name: parsed.data.name,
        price: parsed.data.price,
        description: String(req.body?.description || '').trim(),
        download_url: downloadUrl,
        category_id: categoryId?.data || null,
        // Fora da loja até o admin aprovar (ver o bloco no topo).
        active: false,
      });
      await logAdminAction({
        req,
        action: 'create',
        targetType: 'product',
        targetId: String(product.id),
        after: { name: parsed.data.name, price: parsed.data.price, sellerId, active: false },
      });
      return ok(res, { id: String(product.id), pendingApproval: true }, { status: 201 });
    }

    const parsed = parse(productPatchSchema, req.body || {});
    if (!parsed.ok) return fail(res, invalid(parsed.message));
    const product = await getTableRow('products', {
      select: 'id,approved_at',
      filters: [
        { column: 'id', value: parsed.data.id },
        { column: 'seller_id', value: sellerId },
      ],
    });
    if (!product) {
      return fail(res, {
        status: 404,
        code: ERROR_CODES.PRODUCT_NOT_FOUND,
        message: 'Produto não encontrado.',
      });
    }
    if (parsed.data.active === true && !product.approved_at) {
      return fail(res, {
        status: 409,
        code: ERROR_CODES.CONFLICT,
        message:
          'Este material ainda espera a aprovação do administrador. Ele entra na loja assim que for aprovado.',
      });
    }
    const payload = { updated_at: new Date().toISOString() };
    if (parsed.data.active !== undefined) payload.active = parsed.data.active;
    await updateTable(
      'products',
      { id: 'eq.' + parsed.data.id, seller_id: 'eq.' + sellerId },
      payload,
    );
    await logAdminAction({
      req,
      action: 'patch',
      targetType: 'product',
      targetId: String(parsed.data.id),
      after: { active: payload.active, sellerId },
    });
    return ok(res, {});
  } catch (error) {
    log.error('handler_failed', { reason: error?.message || String(error) });
    return fail(res, {
      status: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      message: 'Não foi possível salvar o produto.',
    });
  }
};
