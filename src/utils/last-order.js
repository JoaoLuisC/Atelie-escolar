// ════════════════════════════════════════════════════════════════════
// Último pedido criado neste navegador — e DE QUEM ele é (M37, revisão de
// 12/12/2026).
//
// O checkout guardava só o código (`lastOrderId`), e "Meus produtos" o abria
// para qualquer pessoa: no computador da escola, quem chegasse depois via o
// "Pedido #ORD-…" da colega (e, deslogada, o campo de e-mail que o
// autocomplete preenchia com o dela). Agora o código vai junto do `uid` da
// conta que comprou, e só volta para essa mesma conta. A marca sai no logout,
// na troca de conta, quando o pedido não é achado e quando ele termina
// (aprovado ou recusado).
// ════════════════════════════════════════════════════════════════════

const STORAGE_KEY = 'lastOrder';
// Formato antigo (só o código, sem dono): não dá para saber de quem é.
const LEGACY_KEYS = ['lastOrderId', 'lastOrderEmail'];

function storage() {
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

export function rememberLastOrder(orderId, uid) {
  const store = storage();
  const id = String(orderId || '').trim();
  const owner = String(uid || '').trim();
  if (!store || !id || !owner) return;
  try {
    store.setItem(STORAGE_KEY, JSON.stringify({ orderId: id, uid: owner }));
    LEGACY_KEYS.forEach((key) => store.removeItem(key));
  } catch {
    /* storage cheio ou bloqueado: só não lembra o pedido */
  }
}

export function forgetLastOrder() {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(STORAGE_KEY);
    LEGACY_KEYS.forEach((key) => store.removeItem(key));
  } catch {
    /* nada a apagar */
  }
}

function readSaved(store) {
  try {
    const saved = JSON.parse(store.getItem(STORAGE_KEY) || 'null');
    return saved && typeof saved === 'object' ? saved : null;
  } catch {
    return null;
  }
}

/**
 * Código do último pedido, se ele for da conta `uid`; `''` em qualquer outro
 * caso (sem conta, outra conta, formato antigo). Pura: pode rodar no render.
 */
export function readLastOrder(uid) {
  const store = storage();
  const owner = String(uid || '').trim();
  if (!store || !owner) return '';
  const saved = readSaved(store);
  return saved?.orderId && saved.uid === owner ? String(saved.orderId) : '';
}

/** Apaga a marca se ela for do pedido `orderId` (pedido terminou ou não existe). */
export function forgetLastOrderIf(orderId) {
  const store = storage();
  const id = String(orderId || '').trim();
  if (!store || !id) return;
  if (String(readSaved(store)?.orderId || '') === id) forgetLastOrder();
}

/**
 * Apaga a marca quando ela não é da conta `uid` (troca de conta no mesmo
 * navegador) ou está no formato antigo, sem dono.
 */
export function forgetLastOrderOfOthers(uid) {
  const store = storage();
  if (!store) return;
  const owner = String(uid || '').trim();
  const saved = owner ? readSaved(store) : null;
  if (saved && saved.uid !== owner) {
    forgetLastOrder();
    return;
  }
  try {
    LEGACY_KEYS.forEach((key) => store.removeItem(key));
  } catch {
    /* nada a apagar */
  }
}
