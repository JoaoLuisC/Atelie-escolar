import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createMockRes,
  createSupabaseStore,
  installRateLimitPassthrough,
  installSupabaseMock,
  loadHandler,
  resetModuleRegistry,
} from './money-path-harness.js';

// ════════════════════════════════════════════════════════════════════
// Achado M20 (revisão 12/12): a busca do carrinho existente pegava também o
// carrinho já recuperado (virou pedido) e o atualizava sem zerar
// `recovered_at`. Como o `session_id` do navegador não expira, o carrinho
// abandonado seguinte da mesma cliente nunca recebia lembrete.
// ════════════════════════════════════════════════════════════════════

const EMAIL = 'cliente@exemplo.test';
const SESSAO = 'sessao-1';

let store;

function carregar(carrinhos) {
  resetModuleRegistry();
  store = createSupabaseStore({ abandoned_carts: carrinhos });
  installSupabaseMock(store);
  installRateLimitPassthrough();
  return loadHandler('../abandoned-cart.js');
}

function post() {
  return {
    method: 'POST',
    headers: {},
    body: {
      email: EMAIL,
      sessionId: SESSAO,
      items: [{ productId: 'p1', name: 'Kit', price: 10, quantity: 1 }],
    },
  };
}

describe('abandoned-cart — carrinho recuperado não é reaproveitado (achado M20)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    resetModuleRegistry();
    vi.restoreAllMocks();
  });

  it('com o carrinho anterior já recuperado, o novo ganha linha própria', async () => {
    const handler = carregar([
      {
        id: 'antigo',
        email: EMAIL,
        session_id: SESSAO,
        items: [],
        recovered_at: '2026-12-01T10:00:00.000Z',
        reminder_sent_at: '2026-11-30T10:00:00.000Z',
      },
    ]);
    const res = createMockRes();
    await handler(post(), res);

    expect(res.statusCode).toBe(204);
    const linhas = store.rows('abandoned_carts');
    expect(linhas).toHaveLength(2);
    // O recuperado fica como estava.
    expect(linhas.find((l) => l.id === 'antigo')).toMatchObject({
      recovered_at: '2026-12-01T10:00:00.000Z',
      items: [],
    });
    // O novo está em aberto: o cron vai poder lembrar.
    const novo = linhas.find((l) => l.id !== 'antigo');
    expect(novo.recovered_at ?? null).toBeNull();
    expect(novo.items).toHaveLength(1);
  });

  it('com um carrinho em aberto, atualiza o mesmo e zera o lembrete', async () => {
    const handler = carregar([
      {
        id: 'aberto',
        email: EMAIL,
        session_id: SESSAO,
        items: [],
        recovered_at: null,
        reminder_sent_at: '2026-12-10T10:00:00.000Z',
      },
    ]);
    const res = createMockRes();
    await handler(post(), res);

    const linhas = store.rows('abandoned_carts');
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({ id: 'aberto', reminder_sent_at: null });
    expect(linhas[0].items).toHaveLength(1);
  });
});
