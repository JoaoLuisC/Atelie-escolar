import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  installModuleMock,
  loadHandler,
  resetModuleRegistry,
} from '../../handlers/__tests__/money-path-harness.js';

// ════════════════════════════════════════════════════════════════════
// O QUE `recordEvent` GRAVA — e, principalmente, o que ele não grava.
//
// `analytics_events` tem uma coluna `customer_email`, e dois handlers a
// preenchiam. Ninguém a lia: o único leitor da tabela é
// handlers/admin/funnel.js, que seleciona `event_name, session_id,
// created_at`. Era PII retida sem consumidor.
//
// E ela sobrevivia à exclusão de conta — `orders.customer_email` é anonimizado
// no fluxo do art. 18, e esta cópia ficava até a purga de 180 dias. O e-mail
// de quem pediu para ser esquecido continuava gravado num lugar que ninguém
// lembrava de olhar.
//
// O teste afirma sobre o PAYLOAD que sai para o banco, não sobre a assinatura
// da função: um chamador antigo que ainda passe `customerEmail` não pode
// conseguir gravá-lo de volta por acidente.
// ════════════════════════════════════════════════════════════════════

let inseridos;

beforeEach(() => {
  resetModuleRegistry();
  inseridos = [];
  // O insert vai direto por `supabaseRequest` com `return=minimal` (achado
  // G2): ninguém lê a linha de volta, e o `representation` devolvia o evento
  // inteiro a cada chamada.
  installModuleMock('../../lib/supabase', {
    getSupabaseConfig: () => ({
      url: 'https://projeto-teste.supabase.co',
      anonKey: 'anon-de-teste',
      serviceRoleKey: 'service-role-de-teste',
    }),
    supabaseRequest: vi.fn(async (tabela, options) => {
      inseridos.push({ tabela, payload: JSON.parse(options.body), options });
      return null;
    }),
  });
});

afterEach(() => {
  resetModuleRegistry();
  vi.restoreAllMocks();
});

function carregar() {
  return loadHandler('../../lib/analytics-events.js');
}

describe('recordEvent · payload gravado', () => {
  it('grava o evento com sessão, pedido e propriedades', async () => {
    const { recordEvent } = carregar();

    await recordEvent({
      eventName: 'payment_approved',
      sessionId: 'sess-1',
      orderId: 'order-1',
      properties: { value: 89.9, currency: 'BRL' },
    });

    expect(inseridos).toHaveLength(1);
    expect(inseridos[0].tabela).toBe('analytics_events');
    expect(inseridos[0].payload).toMatchObject({
      event_name: 'payment_approved',
      session_id: 'sess-1',
      order_id: 'order-1',
      properties: { value: 89.9, currency: 'BRL' },
    });
  });

  it('NUNCA grava customer_email, nem quando o chamador insiste', async () => {
    const { recordEvent } = carregar();

    await recordEvent({
      eventName: 'checkout_initiated',
      orderId: 'order-1',
      // Um chamador antigo (ou copiado de um commit velho) ainda pode mandar
      // isto. A propriedade tem que morrer aqui, não no banco.
      customerEmail: 'ana@example.com',
    });

    const payload = inseridos[0].payload;
    expect(payload).not.toHaveProperty('customer_email');
    expect(JSON.stringify(payload)).not.toContain('ana@example.com');
  });

  it('continua removendo PII de dentro de `properties`', async () => {
    // A defesa antiga, que segue valendo: o e-mail podia entrar pela porta
    // dos fundos, dentro do objeto livre de propriedades.
    const { recordEvent } = carregar();

    await recordEvent({
      eventName: 'purchase',
      orderId: 'order-1',
      properties: { value: 10, email: 'ana@example.com', cpf: '12345678900' },
    });

    const { properties } = inseridos[0].payload;
    expect(properties).toEqual({ value: 10 });
  });

  it('o vínculo com a pessoa continua existindo por order_id', async () => {
    // É o que torna a remoção do e-mail uma minimização e não uma perda: o
    // pedido aponta para a identidade, e é ele que a exclusão anonimiza.
    const { recordEvent } = carregar();

    await recordEvent({ eventName: 'payment_approved', orderId: 'order-42' });

    expect(inseridos[0].payload.order_id).toBe('order-42');
  });
});

// ════════════════════════════════════════════════════════════════════
// Achado G2 (revisão 12/12): /api/track-event é público, e o sanitizador
// limitava valores mas não o tamanho das CHAVES nem o total. Um POST anônimo
// gravava ~1 MB por evento; um laço de um IP enchia o banco do plano Free.
// ════════════════════════════════════════════════════════════════════
describe('recordEvent · tetos de tamanho (G2)', () => {
  it('insere com service role e Prefer: return=minimal', async () => {
    const { recordEvent } = carregar();

    await recordEvent({ eventName: 'view_item', properties: { item_id: 'p1' } });

    expect(inseridos[0].tabela).toBe('analytics_events');
    expect(inseridos[0].options).toMatchObject({
      method: 'POST',
      useServiceRole: true,
      headers: { Prefer: 'return=minimal' },
    });
  });

  it('trunca chaves longas em 64 caracteres', async () => {
    const { recordEvent } = carregar();
    const chave = 'k'.repeat(5000);

    await recordEvent({ eventName: 'view_item', properties: { [chave]: 1 } });

    expect(Object.keys(inseridos[0].payload.properties)).toEqual(['k'.repeat(64)]);
  });

  it('descarta o evento cujo properties sanitizado passa de 4 KB', async () => {
    const { MAX_PROPERTIES_BYTES, recordEvent } = carregar();
    // 50 chaves (o teto por nível) × 64 caracteres × valor de 500: ~28 KB.
    const enorme = Object.fromEntries(
      Array.from({ length: 50 }, (_, i) => [`${i}`.padStart(64, 'x'), 'v'.repeat(500)]),
    );

    const gravou = await recordEvent({ eventName: 'view_item', properties: enorme });

    expect(MAX_PROPERTIES_BYTES).toBe(4096);
    expect(gravou).toBe(false);
    expect(inseridos).toHaveLength(0);
  });

  it('carrinho grande perde só a lista de itens: o passo do funil não some', async () => {
    const { recordEvent } = carregar();
    const items = Array.from({ length: 50 }, (_, i) => ({
      item_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      item_name: `Material de alfabetização número ${i} — volume completo`,
      price: 49.9,
      quantity: 1,
    }));

    const gravou = await recordEvent({
      eventName: 'begin_checkout',
      properties: { currency: 'BRL', value: 2495, items },
    });

    expect(gravou).toBe(true);
    expect(inseridos[0].payload.properties).toEqual({
      currency: 'BRL',
      value: 2495,
      items_count: 50,
      items_omitted: true,
    });
  });

  it('evento normal passa inteiro', async () => {
    const { recordEvent } = carregar();
    const properties = {
      currency: 'BRL',
      value: 49.9,
      items: [{ item_id: 'p1', item_name: 'Apostila', price: 49.9 }],
    };

    expect(await recordEvent({ eventName: 'add_to_cart', properties })).toBe(true);
    expect(inseridos[0].payload.properties).toEqual(properties);
  });
});
