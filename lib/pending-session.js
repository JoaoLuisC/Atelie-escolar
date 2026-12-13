// Sessão PROVISÓRIA do cliente (`pending`): a conta criada no checkout entra
// sem confirmar o e-mail, só para pagar e baixar o que acabou de comprar (ver
// customerRegister em lib/customer-auth-handlers.js).
//
// O cadastro só abre essa sessão para conta NOVA (G4 da revisão de 12/12): se o
// e-mail já tinha conta, pede login. Isto aqui é a segunda trava, para o caso
// de a primeira falhar: com sessão provisória, as rotas da conta só enxergam
// pedidos feitos DEPOIS que ela nasceu. Pedido antigo daquele uid (que, se a
// primeira trava funcionou, nem existe) não aparece, não entrega token de
// download e não aceita pedido de devolução.
//
// Módulo separado de lib/customer-session.js de propósito: os testes de várias
// rotas mockam aquele módulo só com getCustomerSessionFromRequest.

// Folga para relógio: o created_at do pedido vem do Postgres, o início da
// sessão vem do relógio do servidor.
const PENDING_CLOCK_TOLERANCE_MS = 5 * 60 * 1000;

/**
 * Data ISO a partir da qual os pedidos contam para a sessão provisória, ou
 * `null` quando a sessão é normal (sem restrição).
 */
function pendingOrdersSince(session) {
  if (!session?.pending) return null;
  const startedAt = Date.parse(String(session.pendingSince || ''));
  // Sem o início legível, falha fechada: só o que vier de agora em diante.
  const base = Number.isFinite(startedAt) ? startedAt : Date.now();
  return new Date(base - PENDING_CLOCK_TOLERANCE_MS).toISOString();
}

/** Filtro `created_at >= início` para listTableRows/getTableRow (vazio se a sessão é normal). */
function pendingCreatedAtFilters(session) {
  const since = pendingOrdersSince(session);
  return since ? [{ column: 'created_at', operator: 'gte', value: since }] : [];
}

module.exports = { PENDING_CLOCK_TOLERANCE_MS, pendingCreatedAtFilters, pendingOrdersSince };
