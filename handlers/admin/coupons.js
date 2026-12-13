// ════════════════════════════════════════════════════════════════════
// CRUD de cupons pelo painel admin. Antes os cupons só
// existiam via SQL bruto. A validação no checkout continua em
// /api/validate-coupon (service role); este endpoint é a gestão.
// applies_to (restrição por produto/categoria) é preservado mas ainda
// não editável pela UI — defaults para {} (vale para tudo).
// ════════════════════════════════════════════════════════════════════

const { createAdminResourceHandler } = require('../../lib/admin-resource-handler');
const {
  serviceRoleHelpers: { deleteFromTable, getTableRow, insertIntoTable, listTableRows, updateTable },
} = require('../../lib/supabase');
const { ERROR_CODES } = require('../../lib/http');
const { parse } = require('../../validation');
const { bigintId, couponCreateSchema } = require('../../validation/admin.schemas');

const SELECT_FIELDS =
  'id,code,discount_type,discount_value,valid_from,valid_until,max_uses,max_uses_per_customer,used_count,min_order_amount,applies_to,audience,eligible_emails,purchases_required,active,created_at';

const EDITABLE_FIELDS =
  'id,code,discount_type,discount_value,valid_from,valid_until,max_uses,max_uses_per_customer,min_order_amount,applies_to,audience,eligible_emails,purchases_required,active';

/** Erro de validação no formato que a factory despacha por `fail()`. */
function invalid(message) {
  return { error: { status: 400, code: ERROR_CODES.VALIDATION_FAILED, message } };
}

function codeConflict() {
  return {
    error: {
      status: 409,
      code: ERROR_CODES.CONFLICT,
      message: 'Já existe um cupom com esse código.',
    },
  };
}

/**
 * Algum pedido usa este cupom? Pelo `coupon_id` e, para pedido gravado antes
 * dele existir, pelo código (B13). É o que decide se o código ainda pode mudar
 * e se o cupom pode ser apagado.
 */
async function isCouponUsed(id, code) {
  const byId = await listTableRows('orders', {
    select: 'id',
    filters: [{ column: 'coupon_id', value: id }],
    limit: 1,
  });
  if (byId.length) return true;
  if (!code) return false;
  const byCode = await listTableRows('orders', {
    select: 'id',
    filters: [{ column: 'coupon_code', value: code }],
    limit: 1,
  });
  return byCode.length > 0;
}

/** Violação de FK do PostgREST (23503): o pedido ainda aponta para o cupom. */
function isForeignKeyViolation(err) {
  return err?.details?.code === '23503' || /foreign key/i.test(String(err?.message || ''));
}

/**
 * Funde o corpo recebido com a linha existente ANTES de validar.
 *
 * A ordem importa e é a mesma de antes: num PUT parcial, o que não veio no
 * corpo é herdado do cupom gravado, e só então o conjunto inteiro passa pelo
 * schema. Validar o corpo isolado rejeitaria uma edição só de `active` por
 * "código obrigatório".
 */
function mergeCouponInput(body = {}, existing = {}) {
  const pick = (key, fromBody, fromExisting) =>
    Object.hasOwn(body, key) ? fromBody : fromExisting;

  return {
    code: body.code ?? existing.code,
    discountType: body.discountType ?? existing.discount_type ?? 'percent',
    discountValue: body.discountValue ?? existing.discount_value ?? 0,
    validFrom: pick('validFrom', body.validFrom, existing.valid_from ?? null),
    validUntil: pick('validUntil', body.validUntil, existing.valid_until ?? null),
    maxUses: pick('maxUses', body.maxUses, existing.max_uses ?? null),
    maxUsesPerCustomer: pick(
      'maxUsesPerCustomer',
      body.maxUsesPerCustomer,
      existing.max_uses_per_customer ?? null,
    ),
    minOrderAmount: pick('minOrderAmount', body.minOrderAmount, existing.min_order_amount ?? null),
    audience: body.audience ?? existing.audience ?? 'all',
    eligibleEmails: pick('eligibleEmails', body.eligibleEmails, existing.eligible_emails ?? []),
    purchasesRequired: pick(
      'purchasesRequired',
      body.purchasesRequired,
      existing.purchases_required ?? null,
    ),
    active: Object.hasOwn(body, 'active') ? Boolean(body.active) : existing.active !== false,
  };
}

/**
 * "Primeira compra" é um uso por cliente por definição (M4). Só o wizard
 * forçava o 1; pela API o cupom saía sem teto individual.
 */
function perCustomerLimit(data) {
  if (data.audience === 'new_customers') return 1;
  return data.maxUsesPerCustomer != null ? Math.max(1, Math.floor(data.maxUsesPerCustomer)) : null;
}

/** Linha a persistir, a partir do payload já validado pelo schema. */
function toCouponRow(data, existing = {}) {
  return {
    code: data.code,
    discount_type: data.discountType || 'percent',
    discount_value: data.discountValue,
    valid_from: data.validFrom ?? null,
    valid_until: data.validUntil ?? null,
    max_uses: data.maxUses != null ? Math.max(0, Math.floor(data.maxUses)) : null,
    max_uses_per_customer: perCustomerLimit(data),
    min_order_amount: data.minOrderAmount != null ? Math.max(0, data.minOrderAmount) : null,
    active: data.active !== false,
    audience: data.audience || 'all',
    eligible_emails: data.audience === 'emails' ? [...new Set(data.eligibleEmails || [])] : [],
    purchases_required:
      data.audience === 'purchase_milestone'
        ? Math.max(1, Math.floor(data.purchasesRequired))
        : null,
    applies_to: existing.applies_to ?? {},
  };
}

function toCouponView(row) {
  return {
    id: String(row.id),
    code: row.code,
    discountType: row.discount_type,
    discountValue: Number(row.discount_value || 0),
    validFrom: row.valid_from ?? null,
    validUntil: row.valid_until ?? null,
    maxUses: row.max_uses ?? null,
    maxUsesPerCustomer: row.max_uses_per_customer ?? null,
    usedCount: Number(row.used_count || 0),
    minOrderAmount: row.min_order_amount ?? null,
    appliesTo: row.applies_to || {},
    audience: row.audience || 'all',
    eligibleEmails: row.eligible_emails || [],
    purchasesRequired: row.purchases_required ?? null,
    active: row.active !== false,
    createdAt: row.created_at,
  };
}

async function listCoupons() {
  const rows = await listTableRows('coupons', {
    select: SELECT_FIELDS,
    orderBy: 'created_at',
    ascending: false,
  });
  return rows.map(toCouponView);
}

async function createCoupon(body) {
  const parsed = parse(couponCreateSchema, mergeCouponInput(body));
  if (!parsed.ok) return invalid(parsed.message);

  const payload = toCouponRow(parsed.data);

  const existing = await getTableRow('coupons', {
    select: 'id',
    filters: [{ column: 'code', value: payload.code }],
  });
  if (existing) return codeConflict();

  const [created] = await insertIntoTable('coupons', payload);
  // Auditoria (achados B4/M21): a linha validada, não o corpo cru. A factory
  // troca a lista de e-mails por quantidade + impressão digital.
  return {
    status: 201,
    body: { id: String(created.id) },
    audit: { before: null, after: payload },
  };
}

async function updateCoupon(body = {}) {
  // `coupons.id` é bigint identity, e não uuid como os outros quatro recursos
  // (supabase/schema.sql:208). Ver a nota em validation/admin.schemas.js.
  const parsedId = parse(bigintId, body.id);
  if (!parsedId.ok) return invalid('id é obrigatório.');

  const id = parsedId.data;
  const existing = await getTableRow('coupons', {
    select: EDITABLE_FIELDS,
    filters: [{ column: 'id', value: id }],
  });
  if (!existing) {
    return {
      error: { status: 404, code: ERROR_CODES.NOT_FOUND, message: 'Cupom não encontrado.' },
    };
  }

  const parsed = parse(couponCreateSchema, mergeCouponInput(body, existing));
  if (!parsed.ok) return invalid(parsed.message);

  const payload = toCouponRow(parsed.data, existing);

  if (payload.code !== existing.code) {
    // Código já usado em pedido é imutável (B13): renomear fazia a devolução
    // da reserva não achar o cupom. O banco também barra (trigger
    // coupons_lock_code_after_use); aqui a mensagem é a da loja.
    if (await isCouponUsed(id, existing.code)) {
      return {
        error: {
          status: 409,
          code: ERROR_CODES.CONFLICT,
          message:
            'Este cupom já foi usado em pedidos, então o código não pode mudar. Para outro código, crie um cupom novo.',
        },
      };
    }
    const clash = await getTableRow('coupons', {
      select: 'id',
      filters: [{ column: 'code', value: payload.code }],
    });
    if (clash && String(clash.id) !== id) return codeConflict();
  }

  await updateTable('coupons', { id: `eq.${id}` }, payload);
  return { status: 200, body: {}, audit: { before: existing, after: payload } };
}

async function deactivateCoupon(id, before = null) {
  await updateTable('coupons', { id: `eq.${id}` }, { active: false });
  return { status: 200, body: { deactivated: true }, audit: { before, after: { active: false } } };
}

/**
 * Cupom sem pedido é apagado. Cupom com pedido é DESATIVADO (B13): o pedido
 * guarda `coupon_id` com FK RESTRICT, e apagar o cupom tirava da devolução da
 * reserva e da recontagem o cupom que elas procuram. Quem chama vê
 * `deactivated: true` e avisa a loja.
 */
async function deleteCoupon(rawId) {
  const parsed = parse(bigintId, rawId);
  if (!parsed.ok) return invalid('id é obrigatório.');
  const id = parsed.data;

  const existing = await getTableRow('coupons', {
    select: 'id,code',
    filters: [{ column: 'id', value: id }],
  });
  if (!existing) return { status: 200, body: {} };

  if (await isCouponUsed(id, existing.code)) return deactivateCoupon(id, existing);

  let deleted;
  try {
    deleted = await deleteFromTable('coupons', { id: `eq.${id}` });
  } catch (err) {
    // Um pedido com o cupom entrou entre a checagem e o DELETE.
    if (isForeignKeyViolation(err)) return deactivateCoupon(id, existing);
    throw err;
  }
  // O DELETE já devolve a linha apagada: é ela o "antes" da auditoria (B4).
  const before = (Array.isArray(deleted) ? deleted[0] : null) || existing;
  return { status: 200, body: {}, audit: { before, after: null } };
}

module.exports = createAdminResourceHandler({
  storeResource: true,
  targetType: 'coupon',
  errorMessage: 'Erro ao processar cupons do admin.',
  loggerName: 'admin-coupons',
  handlerName: 'adminCouponsHandler',
  operations: {
    GET: async () => ({ status: 200, body: { coupons: await listCoupons() } }),
    POST: (req) => createCoupon(req.body || {}),
    PUT: (req) => updateCoupon(req.body || {}),
    DELETE: (req) => deleteCoupon(String(req.query?.id || req.body?.id || '').trim()),
  },
});
