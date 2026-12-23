const {
  serviceRoleHelpers: { getTableRow, listTableRows },
} = require('./supabase');
const { ERROR_CODES } = require('./http');
const { getAdminClient } = require('../services/supabase-auth');
const { createLogger } = require('./logger');

const log = createLogger('coupons');

// Sem corte: o teto (COUPON_CODE_MAX_LENGTH) é conferido nos schemas, que
// RECUSAM o código longo. Cortar aqui fazia valer o cupom do prefixo (B14).
function normalizeCode(value) {
  return String(value || '')
    .trim()
    .toUpperCase();
}

/**
 * Teto de usos por cliente que vale de fato.
 *
 * "Primeira compra" é, por definição, um uso por cliente — também quando o
 * cupom foi gravado sem `max_uses_per_customer` (pela API, ou antes de o
 * painel forçar o 1). A RPC `increment_coupon_usage` aplica a MESMA regra
 * (migration 20261213010000); se as duas divergirem, a prévia diz "liberado" e
 * o checkout recusa.
 */
function effectiveCustomerLimit(coupon) {
  if (coupon?.max_uses_per_customer != null) return Number(coupon.max_uses_per_customer);
  if (coupon?.audience === 'new_customers') return 1;
  return null;
}

/**
 * O e-mail da conta está confirmado no Supabase Auth? Lido de `auth.users`
 * pelo uid, nunca do cookie. Falha fechada: sem cliente admin, erro ou e-mail
 * diferente, a resposta é "não".
 */
async function hasConfirmedEmail(uid, email) {
  const admin = getAdminClient();
  if (!admin || !uid) return false;
  try {
    const { data, error } = await admin.auth.admin.getUserById(uid);
    const user = data?.user;
    if (error || !user?.id || String(user.id) !== String(uid)) return false;
    const authEmail = String(user.email || '')
      .trim()
      .toLowerCase();
    return Boolean(user.email_confirmed_at) && authEmail === email;
  } catch (err) {
    log.warn('falha_ao_conferir_email_confirmado', { reason: err?.message || String(err) });
    return false;
  }
}

function nowIso() {
  return new Date().toISOString();
}

// Mesmo formato de src/utils/currency.js (Intl pt-BR). O Intl separa "R$" do
// número com espaço não separável; trocamos por espaço comum para a mensagem
// não depender de fonte nem de comparação exata em teste.
const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
function formatBrl(value) {
  return BRL.format(Number(value) || 0).replace(/\s/g, ' ');
}

// Um produto pode estar em várias categorias (`categoryIds`); o cupom por
// categoria vale se QUALQUER uma delas for do cupom. `categoryId` (a
// principal) cobre o item que chega sem a lista.
function itemCategoryIds(item) {
  const list = Array.isArray(item.categoryIds) ? item.categoryIds : [];
  return [...list, item.categoryId].filter(Boolean).map(String);
}

function buildEligibleSet(appliesTo, items) {
  // appliesTo: { category_ids: [...], product_ids: [...] } | {}
  const productIds = Array.isArray(appliesTo?.product_ids) ? appliesTo.product_ids.map(String) : [];
  const categoryIds = Array.isArray(appliesTo?.category_ids)
    ? appliesTo.category_ids.map(String)
    : [];

  if (productIds.length === 0 && categoryIds.length === 0) {
    return { eligible: items, restricted: false };
  }

  const eligible = items.filter(
    (item) =>
      productIds.includes(String(item.productId)) ||
      itemCategoryIds(item).some((id) => categoryIds.includes(id)),
  );
  return { eligible, restricted: true };
}

function computeDiscount(coupon, subtotal, eligibleSubtotal) {
  const base =
    coupon.applies_to &&
    (coupon.applies_to.product_ids?.length || coupon.applies_to.category_ids?.length)
      ? eligibleSubtotal
      : subtotal;

  if (base <= 0) return 0;

  if (coupon.discount_type === 'percent') {
    const pct = Math.max(0, Math.min(100, Number(coupon.discount_value)));
    return Math.round(base * (pct / 100) * 100) / 100;
  }

  const fixed = Math.max(0, Number(coupon.discount_value));
  return Math.min(fixed, base);
}

async function loadCoupon(code) {
  return getTableRow('coupons', {
    select:
      'id,code,discount_type,discount_value,valid_from,valid_until,max_uses,max_uses_per_customer,used_count,applies_to,min_order_amount,audience,eligible_emails,purchases_required,active',
    filters: [{ column: 'code', value: code }],
  });
}

async function validateCouponAudience(coupon, identity = {}) {
  const audience = coupon?.audience || 'all';
  if (audience === 'all') return { ok: true };

  const email = String(identity.email || '')
    .trim()
    .toLowerCase();
  if (!email) {
    return {
      ok: false,
      code: ERROR_CODES.COUPON_NOT_ELIGIBLE,
      message: 'Entre na sua conta para usar este cupom.',
    };
  }
  if (audience === 'emails') {
    const allowed = (coupon.eligible_emails || []).map((value) => String(value).toLowerCase());
    if (!allowed.includes(email)) {
      return {
        ok: false,
        code: ERROR_CODES.COUPON_NOT_ELIGIBLE,
        message: 'Este cupom não está disponível para esta conta.',
      };
    }
    // O e-mail é a credencial deste público (B1): a sessão provisória do
    // checkout (`pending`) carrega um e-mail que ninguém provou ser seu — quem
    // criasse conta com o e-mail de uma pessoa da lista usaria o cupom dela.
    // Só vale sessão normal E e-mail confirmado em auth.users.
    const confirmed =
      !identity.pending && (await hasConfirmedEmail(String(identity.uid || '').trim(), email));
    return confirmed
      ? { ok: true }
      : {
          ok: false,
          code: ERROR_CODES.COUPON_NOT_ELIGIBLE,
          message:
            'Confirme seu e-mail pelo link que enviamos e entre na sua conta para usar este cupom.',
        };
  }
  if (audience === 'customers') return { ok: true };

  if (audience === 'purchase_milestone') {
    const uid = String(identity.uid || '').trim();
    if (!uid)
      return {
        ok: false,
        code: ERROR_CODES.COUPON_NOT_ELIGIBLE,
        message: 'Entre na sua conta para usar a recompensa.',
      };
    const approved = await listTableRows('orders', {
      select: 'id',
      filters: [
        { column: 'customer_id', value: uid },
        { column: 'payment_status', value: 'approved' },
      ],
    });
    // Usos LIBERADOS = floor(compras aprovadas / purchases_required). Esta é a
    // triagem que dá a mensagem certa; a conta CANÔNICA, que de fato reserva o
    // uso sob lock, é a RPC `increment_coupon_usage` (migration
    // 20261031010000): `floor(count(*) / greatest(purchases_required, 1))`
    // sobre `orders` com `payment_status = 'approved'`. Os dois precisam mudar
    // JUNTOS — se divergirem, a prévia diz "liberado" e o checkout recusa (ou
    // o contrário), com o mesmo cupom e a mesma conta.
    const required = Math.max(1, Number(coupon.purchases_required || 1));
    const earned = Math.floor(approved.length / required);
    const usage = await getTableRow('coupon_customer_usage', {
      select: 'used_count',
      filters: [
        { column: 'coupon_id', value: coupon.id },
        { column: 'customer_key', value: `user:${uid}` },
      ],
    });
    return Number(usage?.used_count || 0) < earned
      ? { ok: true }
      : {
          ok: false,
          code: ERROR_CODES.COUPON_NOT_ELIGIBLE,
          message: `Faça ${required} compra(s) aprovada(s) para liberar sua próxima recompensa.`,
        };
  }

  // Pela conta (customer_id) e pelo e-mail SEM caixa: pedido antigo gravado
  // como "Ana@Ex.com" não pode fazer a cliente parecer nova.
  //
  // Na sessão provisória (`pending`, e-mail ainda não confirmado) a busca por
  // e-mail só vale CONTRA a cliente (B1): ela impede a "primeira compra" de
  // quem já comprou com aquele e-mail, mas não faz de ninguém "cliente que já
  // comprou" com o histórico de outra pessoa.
  const uid = String(identity.uid || '').trim();
  const emailIsProven = !identity.pending;
  const byAccount = uid
    ? await listTableRows('orders', {
        select: 'id',
        filters: [
          { column: 'customer_id', value: uid },
          { column: 'payment_status', value: 'approved' },
        ],
        limit: 1,
      })
    : [];
  const skipEmailLookup =
    byAccount.length > 0 || (audience === 'returning_customers' && !emailIsProven);
  const byEmail = skipEmailLookup
    ? []
    : await listTableRows('orders', {
        select: 'id',
        filters: [
          // Curinga do ilike (% e _) escapado: o e-mail é comparado literalmente.
          {
            column: 'customer_email',
            operator: 'ilike',
            value: email.replaceAll(/[%_\\]/g, '\\$&'),
          },
          { column: 'payment_status', value: 'approved' },
        ],
        limit: 1,
      });
  const hasPurchase = byAccount.length > 0 || byEmail.length > 0;
  if (audience === 'new_customers' && hasPurchase) {
    return {
      ok: false,
      code: ERROR_CODES.COUPON_NOT_ELIGIBLE,
      message: 'Este cupom é exclusivo para a primeira compra.',
    };
  }
  if (audience === 'returning_customers' && !hasPurchase) {
    return {
      ok: false,
      code: ERROR_CODES.COUPON_NOT_ELIGIBLE,
      message: 'Este cupom é exclusivo para quem já comprou.',
    };
  }
  return { ok: true };
}

async function validateCouponCustomerLimit(coupon, customerKey) {
  const limit = effectiveCustomerLimit(coupon);
  if (limit == null) return { ok: true };
  if (!customerKey) {
    return {
      ok: false,
      code: ERROR_CODES.COUPON_NOT_ELIGIBLE,
      message: 'Entre na sua conta para usar este cupom.',
    };
  }
  const usage = await getTableRow('coupon_customer_usage', {
    select: 'used_count',
    filters: [
      { column: 'coupon_id', value: coupon.id },
      { column: 'customer_key', value: customerKey },
    ],
  });
  return Number(usage?.used_count || 0) < limit
    ? { ok: true }
    : {
        ok: false,
        code: ERROR_CODES.COUPON_EXHAUSTED,
        message: 'Você já atingiu o limite de uso deste cupom.',
      };
}

/**
 * Estado de aplicabilidade do cupom.
 *
 * REGRA A2: o `code` sai daqui já no formato canônico SCREAMING_SNAKE do
 * catálogo em lib/http.js, e não numa grafia própria (`not_found`, `below_min`)
 * que o handler precisasse traduzir. Duas grafias para a mesma condição é
 * exatamente a divergência que a regra existe para evitar — e traduzir no
 * handler significaria que cada novo consumidor de `validateCouponState`
 * precisaria repetir a tradução.
 *
 * Seguro renomear: a varredura de 13/08/2026 confirmou que nenhum consumidor
 * (nem o frontend, nem handlers/create-payment.js) lia `state.code` — só `state.ok`
 * e `state.message`. O único leitor era handlers/validate-coupon.js, que reemitia o
 * valor cru no corpo da resposta.
 */
function validateCouponState(coupon, subtotal) {
  if (!coupon)
    return { ok: false, code: ERROR_CODES.COUPON_NOT_FOUND, message: 'Cupom não encontrado.' };
  if (coupon.active === false) {
    return {
      ok: false,
      code: ERROR_CODES.COUPON_INACTIVE,
      message: 'Este cupom não está mais ativo.',
    };
  }

  // Instantes comparados como NÚMERO, não como texto (B2): "2026-12-20T00:00:00-03:00"
  // e "2026-12-20T03:00:00.000Z" são o mesmo instante e não se ordenam como
  // strings — bastava o banco devolver a data em outro fuso para a janela andar
  // 3 h. Data ilegível conta como fora da janela (falha fechada).
  const now = Date.now();
  if (coupon.valid_from) {
    const startsAt = Date.parse(coupon.valid_from);
    if (!Number.isFinite(startsAt) || startsAt > now) {
      return {
        ok: false,
        code: ERROR_CODES.COUPON_NOT_YET_VALID,
        message: 'Este cupom ainda não está disponível.',
      };
    }
  }
  if (coupon.valid_until) {
    const endsAt = Date.parse(coupon.valid_until);
    if (!Number.isFinite(endsAt) || endsAt < now) {
      return { ok: false, code: ERROR_CODES.COUPON_EXPIRED, message: 'Este cupom expirou.' };
    }
  }
  if (coupon.max_uses != null && Number(coupon.used_count || 0) >= Number(coupon.max_uses)) {
    return {
      ok: false,
      code: ERROR_CODES.COUPON_EXHAUSTED,
      message: 'Este cupom já atingiu o limite de uso.',
    };
  }
  if (coupon.min_order_amount != null && subtotal < Number(coupon.min_order_amount)) {
    return {
      ok: false,
      code: ERROR_CODES.COUPON_MINIMUM_NOT_MET,
      // Formato brasileiro (CROSS-05): `toFixed(2)` mostrava "R$ 1000.00" na
      // loja enquanto o painel mostrava "R$ 1.000,00" para o mesmo cupom.
      message: `Pedido mínimo para este cupom é ${formatBrl(coupon.min_order_amount)}.`,
    };
  }
  return { ok: true };
}

module.exports = {
  normalizeCode,
  nowIso,
  effectiveCustomerLimit,
  loadCoupon,
  validateCouponState,
  buildEligibleSet,
  computeDiscount,
  validateCouponAudience,
  validateCouponCustomerLimit,
};
