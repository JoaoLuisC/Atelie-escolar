// ════════════════════════════════════════════════════════════════════
// DONA DA LOJA — a professora que administra a loja white label.
//
// Hoje a plataforma tem uma loja só (professoramarcia.ateliedaescola.com.br).
// Quem a administra é uma PROFESSORA (perfil SELLER), não o admin da
// plataforma: ela cuida de produtos, pedidos, cupons, vendas e da página; o
// admin fica com usuários, segurança e professores.
//
// A escolha mora em `settings.storeOwner = { sellerId }`, gravada pelo admin
// (handlers/admin/store-owner.js). O login consulta aqui e assina o resultado
// no cookie (`storeOwner: true`), e os endpoints da loja aceitam essa sessão
// por `ensureStoreSession`. Trocar a dona derruba as sessões da antiga e da
// nova (versão de sessão, lib/admin-session.js).
//
// Outro professor (perfil SELLER sem ser a dona) continua só com a área
// simples de /professores: não vê pedidos nem clientes da loja.
// ════════════════════════════════════════════════════════════════════

const {
  serviceRoleHelpers: { getTableRow },
} = require('./supabase');

const SETTING_KEY = 'storeOwner';

function parseValue(raw) {
  if (raw && typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw || 'null'));
  } catch {
    return null;
  }
}

/**
 * Uuid em forma canônica (minúsculas, sem espaços), ou null.
 *
 * B27 da revisão de 12/12: o id gravado na config era comparado com o do login
 * em minúsculas, mas lido como veio. Um id gravado em MAIÚSCULAS (pela API ou
 * por um script) fazia a dona perder o painel da loja sem erro nenhum, e o
 * bloqueio de "não rebaixar a dona" (handlers/admin/users.js) deixava de valer.
 */
function normalizeUserId(value) {
  const id = String(value ?? '')
    .trim()
    .toLowerCase();
  return id || null;
}

/** Os dois ids são a mesma conta? Ignora maiúsculas e espaços. */
function sameUserId(a, b) {
  const left = normalizeUserId(a);
  return left !== null && left === normalizeUserId(b);
}

/** Id (uuid, minúsculo) da dona da loja, ou `null` se ninguém foi definido. */
async function getStoreOwnerId() {
  const row = await getTableRow('settings', {
    select: 'setting_value',
    filters: [{ column: 'setting_key', value: SETTING_KEY }],
  });
  return normalizeUserId(parseValue(row?.setting_value)?.sellerId);
}

/**
 * A conta é a dona da loja? Só professor(a) pode ser. Falha de leitura conta
 * como "não": o login segue, só que sem o painel da loja.
 */
async function isStoreOwner({ role, userId }) {
  if (String(role || '').toLowerCase() !== 'seller' || !userId) return false;
  try {
    return sameUserId(await getStoreOwnerId(), userId);
  } catch {
    return false;
  }
}

module.exports = { SETTING_KEY, getStoreOwnerId, isStoreOwner, normalizeUserId, sameUserId };
