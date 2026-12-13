import { createRequire } from 'node:module';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// lib/mercadopago-config.js · createPaymentPreference — o que vai para o MP.
// O pacote `mercadopago` é trocado por um falso: nada sai para a rede.

const requireCjs = createRequire(import.meta.url);
const SDK = requireCjs.resolve('mercadopago');
const CONFIG = requireCjs.resolve('../mercadopago-config.js');

let enviado;
let ambienteOriginal;

beforeEach(() => {
  enviado = null;
  ambienteOriginal = { ...process.env };
  process.env.MERCADOPAGO_ACCESS_TOKEN = 'TEST-token-falso';
  process.env.APP_URL = 'https://loja.exemplo';
  requireCjs.cache[SDK] = {
    id: SDK,
    filename: SDK,
    loaded: true,
    exports: {
      MercadoPagoConfig: class {},
      Preference: class {
        async create({ body }) {
          enviado = body;
          return { id: 'PREF-1' };
        }
      },
      Payment: class {},
    },
  };
  delete requireCjs.cache[CONFIG];
});

afterEach(() => {
  process.env = ambienteOriginal;
  delete requireCjs.cache[SDK];
  delete requireCjs.cache[CONFIG];
});

async function criar(now) {
  const { createPaymentPreference } = requireCjs('../mercadopago-config.js');
  const itens = [{ id: 'p1', title: 'Apostila', price: 10 }];
  await createPaymentPreference(itens, 'pedido-1', 'a@b.com', { now });
  return enviado;
}

describe('createPaymentPreference', () => {
  it('pede só o formato Webhooks, sem o IPN legado (B35)', async () => {
    const body = await criar(new Date('2026-12-13T10:00:00.000Z'));
    expect(body.notification_url).toBe('https://loja.exemplo/api/webhook?source_news=webhooks');
  });

  it('a preferência expira antes da devolução do cupom pelo cron (M2/M4)', async () => {
    const body = await criar(new Date('2026-12-13T10:00:00.000Z'));
    expect(body.expires).toBe(true);
    // Horário de Brasília, no formato que o MP aceita.
    expect(body.expiration_date_from).toBe('2026-12-13T07:00:00.000-03:00');
    expect(body.expiration_date_to).toBe('2026-12-13T08:00:00.000-03:00');

    const { PREFERENCE_TTL_MINUTES } = requireCjs('../mercadopago-config.js');
    const validadeMs = Date.parse(body.expiration_date_to) - Date.parse(body.expiration_date_from);
    expect(validadeMs).toBe(PREFERENCE_TTL_MINUTES * 60 * 1000);
    // release_stale_coupon_reservations devolve o uso depois de 2 h.
    expect(validadeMs).toBeLessThan(2 * 60 * 60 * 1000);
  });
});
