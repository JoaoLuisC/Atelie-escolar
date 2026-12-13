const { createAdminResourceHandler } = require('../../lib/admin-resource-handler');
const {
  serviceRoleHelpers: { deleteFromTable, getTableRow, listTableRows, updateTable },
} = require('../../lib/supabase');
const { ERROR_CODES } = require('../../lib/http');
const { getAdminClient } = require('../../services/supabase-auth');
const { getStoreOwnerId, sameUserId } = require('../../lib/store-owner');
const { revokeStaffSessions } = require('../../lib/admin-session');
const { parse } = require('../../validation');
const { userUpdateSchema, uuidId } = require('../../validation/admin.schemas');

const PRIVILEGED_ROLES = new Set(['admin', 'master']);

// ~100 anos: o GoTrue não tem ban "permanente", só duração.
const REVOKE_BAN_DURATION = '876000h';

/** Erro de validação no formato que a factory despacha por `fail()`. */
function invalid(message) {
  return { error: { status: 400, code: ERROR_CODES.VALIDATION_FAILED, message } };
}

function userNotFound() {
  return {
    error: { status: 404, code: ERROR_CODES.NOT_FOUND, message: 'Usuário não encontrado.' },
  };
}

// O banco grava papéis em MAIÚSCULAS ('CUSTOMER', ver supabase/schema.sql) e a
// constraint `check_valid_role` de produção recusa a forma minúscula: o schema
// normaliza para minúsculas (e aceita sinônimos em português), e era esse valor
// cru que ia para o UPDATE — todo "trocar papel" dava 500 (ACH-02 de 05/10).
// Quem LÊ o papel compara sem caixa (isPrivileged, admin/login.js), então só a
// escrita precisa da forma canônica.
const DB_ROLE_BY_ASSIGNABLE = Object.freeze({
  customer: 'CUSTOMER',
  cliente: 'CUSTOMER',
  seller: 'SELLER',
  vendedor: 'SELLER',
});

// 23514 = check_violation. Se o banco recusar o papel (constraint de produção
// sem SELLER, por exemplo), é um 400 com o motivo, não um 500 genérico.
function isCheckViolation(error) {
  return error?.details?.code === '23514';
}

function normalizeEmail(value) {
  return String(value || '')
    .trim()
    .toLowerCase();
}

function isPrivileged(role) {
  return PRIVILEGED_ROLES.has(String(role || '').toLowerCase());
}

// A dona da loja (`settings.storeOwner`) precisa continuar professora: se ela
// virasse cliente ou perdesse o acesso, o setting apontaria para alguém fora
// do painel e a loja ficaria sem quem a administra. Troca-se a dona primeiro.
function storeOwnerLocked(action) {
  return {
    error: {
      status: 409,
      code: ERROR_CODES.CONFLICT,
      message: `Esta conta é a dona da loja e não pode ${action}. Escolha outra dona em "Professores e clientes" antes.`,
    },
  };
}

// Comparação sem caixa (B27): o id gravado em MAIÚSCULAS fazia esta trava
// deixar de reconhecer a dona.
async function isStoreOwner(id) {
  return sameUserId(await getStoreOwnerId(), id);
}

// 23503 = foreign_key_violation: products.seller_id é ON DELETE RESTRICT.
function isForeignKeyViolation(error) {
  return error?.details?.code === '23503' || error?.code === '23503';
}

// Professora com material cadastrado não pode sumir nem deixar de ser
// professora: products.seller_id é RESTRICT (o DELETE falhava com 500 depois
// do ban) e, rebaixada, os produtos dela continuavam à venda sem dona em
// nenhuma tela (M24 da revisão de 12/12).
async function sellerHasProducts(id) {
  const row = await getTableRow('products', {
    select: 'id',
    filters: [{ column: 'seller_id', value: id }],
  });
  return Boolean(row);
}

function sellerProductsLocked(action) {
  return {
    error: {
      status: 409,
      code: ERROR_CODES.CONFLICT,
      message: `Esta professora tem materiais cadastrados e não pode ${action}. Passe os produtos para outra professora (ou exclua-os) antes.`,
    },
  };
}

function formatUsers(usersRows, statsByEmail) {
  return usersRows
    .map((row) => {
      const email = normalizeEmail(row.email);
      const stats = statsByEmail[email] || { purchases: 0, totalSpent: 0, lastPurchase: null };
      return {
        id: String(row.id),
        email: row.email,
        name: row.display_name || '',
        role: row.role || 'customer',
        provider: row.provider || 'email',
        purchases: stats.purchases,
        totalSpent: stats.totalSpent,
        lastPurchase: stats.lastPurchase,
        createdAt: row.created_at,
      };
    })
    .filter((user) => !isPrivileged(user.role));
}

// Sem `limit`, as duas leituras paravam nas 1000 linhas do PostgREST: clientes
// depois da milésima sumiam da lista e as compras de cada um eram contadas só
// nos 1000 pedidos mais recentes (G8). Com o teto explícito, `listTableRows`
// pagina até ele.
const PROFILES_LIMIT = 20000;
const ORDERS_LIMIT = 20000;

async function listUsers() {
  const [profilesRows, ordersRows] = await Promise.all([
    listTableRows('profiles', {
      select: 'id,email,display_name,role,provider,created_at',
      orderBy: 'created_at',
      ascending: false,
      limit: PROFILES_LIMIT,
    }),
    listTableRows('orders', {
      select: 'customer_email,total_amount,payment_status,completed_at,created_at',
      orderBy: 'created_at',
      ascending: false,
      limit: ORDERS_LIMIT,
    }),
  ]);

  const statsByEmail = {};
  for (const row of ordersRows) {
    if (String(row.payment_status || '') !== 'approved') continue;
    const email = normalizeEmail(row.customer_email);
    if (!email) continue;
    if (!statsByEmail[email]) {
      statsByEmail[email] = { purchases: 0, totalSpent: 0, lastPurchase: null };
    }
    statsByEmail[email].purchases += 1;
    statsByEmail[email].totalSpent += Number(row.total_amount || 0);
    const dt = new Date(row.completed_at || row.created_at || 0);
    if (!statsByEmail[email].lastPurchase || dt > statsByEmail[email].lastPurchase) {
      statsByEmail[email].lastPurchase = dt;
    }
  }

  return formatUsers(profilesRows, statsByEmail).filter(
    (user) => user.email !== 'admin@profamarciarcardoso.com',
  );
}

async function updateUser(body) {
  const parsed = parse(userUpdateSchema, body);
  if (!parsed.ok) return invalid(parsed.message);

  const { id, ...fields } = parsed.data;

  // display_name e provider também: são o "antes" da auditoria (achado B4).
  const existing = await getTableRow('profiles', {
    select: 'id,email,role,display_name,provider',
    filters: [{ column: 'id', value: id }],
  });

  if (!existing) return userNotFound();

  if (isPrivileged(existing.role)) {
    return {
      error: {
        status: 403,
        code: ERROR_CODES.FORBIDDEN,
        message: 'Não é permitido editar usuário admin por este endpoint.',
      },
    };
  }

  // O schema já rejeitou role fora de ASSIGNABLE_ROLES — promover a admin por
  // aqui seria escalada de privilégio, já que a autorização do painel é
  // decidida por `profiles.role`.
  const payload = {};
  if (fields.name !== undefined) payload.display_name = fields.name;
  if (fields.role !== undefined) payload.role = DB_ROLE_BY_ASSIGNABLE[fields.role];
  if (payload.role && payload.role !== 'SELLER' && (await isStoreOwner(id))) {
    return storeOwnerLocked('deixar de ser professora');
  }
  const wasSeller = String(existing.role || '').toUpperCase() === 'SELLER';
  if (payload.role && payload.role !== 'SELLER' && wasSeller && (await sellerHasProducts(id))) {
    return sellerProductsLocked('deixar de ser professora');
  }
  if (fields.provider !== undefined) payload.provider = fields.provider;

  try {
    await updateTable('profiles', { id: `eq.${id}` }, payload);
  } catch (error) {
    if (isCheckViolation(error)) {
      return invalid('O banco recusou este papel para o usuário. Nada foi alterado.');
    }
    throw error;
  }
  // Papel mudou: o cookie antigo já cai pela conferência do papel
  // (lib/admin-session.js); subir a versão garante que ele não volte a valer
  // se o papel for restaurado antes das 8h (M11). Best-effort.
  if (payload.role && String(existing.role || '').toUpperCase() !== payload.role) {
    await revokeStaffSessions(id);
  }
  // Rebaixar uma professora agora registra que ela ERA SELLER (achado B4).
  return { status: 200, body: {}, audit: { before: existing, after: payload } };
}

async function deleteUser(rawId) {
  const parsed = parse(uuidId, rawId);
  if (!parsed.ok) return invalid('id é obrigatório.');

  const id = parsed.data;
  const existing = await getTableRow('profiles', {
    select: 'id,email,role',
    filters: [{ column: 'id', value: id }],
  });

  if (!existing) return userNotFound();

  if (isPrivileged(existing.role)) {
    return {
      error: {
        status: 403,
        code: ERROR_CODES.FORBIDDEN,
        message: 'Não é permitido excluir usuário admin por este endpoint.',
      },
    };
  }

  if (await isStoreOwner(id)) return storeOwnerLocked('perder o acesso');

  // Antes de qualquer escrita (M24): com produto ligado à conta, o DELETE de
  // profiles bate no RESTRICT depois do ban, e a pessoa ficava banida por
  // ~100 anos com o perfil intacto e um 500 genérico na tela.
  if (await sellerHasProducts(id)) return sellerProductsLocked('perder o acesso');

  // REVOGAR = impedir o login, não só sumir da lista (ACH-07 de 05/10). Apagar
  // só `profiles` deixava a conta de auth.users intacta: a pessoa continuava
  // entrando (sem papel), e o próximo checkout com o mesmo e-mail falhava ao
  // provisionar ("e-mail já existe"). O ban vem ANTES e falha fechado — sem ele,
  // nada é apagado. Não usamos deleteUser: ele é irreversível e cascateia
  // (user_products, orders.customer_id), e os pedidos da pessoa precisam ficar.
  // A sessão de equipe cai na próxima requisição (perfil apagado, ver
  // lib/admin-session.js); a de cliente (cookie de 8h) expira sozinha.
  const admin = getAdminClient();
  if (!admin) {
    throw new Error('Supabase Admin API não configurada');
  }
  const { error: banError } = await admin.auth.admin.updateUserById(id, {
    ban_duration: REVOKE_BAN_DURATION,
  });
  // Perfil órfão (sem usuário em auth) não tem login a bloquear: segue.
  if (banError && !/not\s*found/i.test(String(banError.message || ''))) {
    throw banError;
  }

  try {
    await deleteFromTable('profiles', { id: `eq.${id}` });
  } catch (error) {
    // O perfil ficou: desfaz o ban, senão a pessoa fica trancada fora sem
    // ter sido revogada de fato (produto criado entre a checagem e aqui, por
    // exemplo).
    if (!banError) {
      const { error: unbanError } = await admin.auth.admin.updateUserById(id, {
        ban_duration: 'none',
      });
      if (unbanError) error.unbanFailed = String(unbanError.message || unbanError);
    }
    if (isForeignKeyViolation(error)) return sellerProductsLocked('perder o acesso');
    throw error;
  }
  // Só o papel: o e-mail não entra na trilha (achado M21).
  return { status: 200, body: {}, audit: { before: { role: existing.role }, after: null } };
}

module.exports = createAdminResourceHandler({
  targetType: 'user',
  errorMessage: {
    GET: 'Erro ao carregar usuários do admin.',
    PUT: 'Erro ao salvar o usuário.',
    DELETE: 'Erro ao revogar o acesso do usuário.',
    default: 'Erro ao processar usuários do admin.',
  },
  loggerName: 'admin-users',
  handlerName: 'adminUsersHandler',
  operations: {
    GET: async () => ({ status: 200, body: { users: await listUsers() } }),
    PUT: (req) => updateUser(req.body || {}),
    DELETE: (req) => deleteUser(String(req.query?.id || req.body?.id || '').trim()),
  },
});
