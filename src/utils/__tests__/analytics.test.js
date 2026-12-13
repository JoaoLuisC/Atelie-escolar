import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// O setupTests.js global mocka `../utils/analytics` para que páginas
// não disparem eventos durante os testes de componente. Para testar o
// módulo real, precisamos desmockar antes de importar.
vi.unmock('../analytics');

import { buildCartPayload, buildItemPayload, trackEvent, trackPurchaseOnce } from '../analytics';
import { CONSENT_POLICY_VERSION } from '../consent';

function grantConsent() {
  // purchase NÃO é essencial — depende de consentimento de marketing.
  // Tests de dedup/disparo precisam simular o usuário tendo aceitado.
  globalThis.localStorage.setItem('lgpd_consent', 'granted');
  globalThis.localStorage.setItem('lgpd_consent_version', CONSENT_POLICY_VERSION);
  globalThis.localStorage.setItem('lgpd_consent_at', new Date().toISOString());
}

beforeEach(() => {
  globalThis.localStorage.clear();
  // Reset fetch entre testes
  globalThis.fetch = vi.fn(() => Promise.resolve({ ok: true, status: 204 }));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('analytics.buildItemPayload', () => {
  it('mapeia produto para shape esperado pelos trackers', () => {
    const payload = buildItemPayload({
      id: 42,
      name: 'Painel de Alfabetização',
      price: 49.9,
      category: 'Alfabetização',
    });

    expect(payload).toEqual({
      item_id: '42',
      item_name: 'Painel de Alfabetização',
      price: 49.9,
      item_category: 'Alfabetização',
      currency: 'BRL',
    });
  });

  it('lida com produto sem categoria', () => {
    const payload = buildItemPayload({ id: 1, name: 'X', price: 10 });
    expect(payload.item_category).toBeUndefined();
    expect(payload.currency).toBe('BRL');
  });

  it('retorna objeto vazio quando produto é null', () => {
    expect(buildItemPayload(null)).toEqual({});
    expect(buildItemPayload(undefined)).toEqual({});
  });
});

describe('analytics.buildCartPayload', () => {
  it('agrega itens + total no shape GA4', () => {
    const cart = [
      { id: 1, name: 'A', price: 10, quantity: 2 },
      { id: 2, name: 'B', price: 25 },
    ];
    const payload = buildCartPayload(cart, 45);

    expect(payload.currency).toBe('BRL');
    expect(payload.value).toBe(45);
    expect(payload.items).toEqual([
      { item_id: '1', item_name: 'A', price: 10, quantity: 2 },
      { item_id: '2', item_name: 'B', price: 25, quantity: 1 },
    ]);
  });

  it('trata carrinho vazio', () => {
    const payload = buildCartPayload([], 0);
    expect(payload.items).toEqual([]);
    expect(payload.value).toBe(0);
  });
});

describe('analytics.trackPurchaseOnce', () => {
  beforeEach(() => grantConsent());

  it('dispara purchase no primeiro orderId mas dedup no segundo', () => {
    // 3 chamadas com mesmo orderId → só 1 POST efetivo (dedup pelo Set
    // interno trackedPurchases — garantia da regra A2: nunca duplicar).
    trackPurchaseOnce('ORD-123', { value: 49.9 });
    trackPurchaseOnce('ORD-123', { value: 49.9 });
    trackPurchaseOnce('ORD-123', { value: 49.9 });

    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it('aceita orderId diferente como nova compra', () => {
    trackPurchaseOnce('ORD-A', { value: 10 });
    trackPurchaseOnce('ORD-B', { value: 20 });

    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

  it('ignora orderId vazio ou nulo', () => {
    trackPurchaseOnce('', { value: 10 });
    trackPurchaseOnce(null, { value: 10 });
    trackPurchaseOnce(undefined, { value: 10 });

    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('a marca é PERSISTENTE: outra aba (ou um F5) não manda o mesmo pedido de novo (M39)', () => {
    // A aba do Mercado Pago volta com um `Set` vazio; o localStorage é o mesmo.
    globalThis.localStorage.setItem('trackedPurchases', JSON.stringify(['ORD-OUTRA-ABA']));

    trackPurchaseOnce('ORD-OUTRA-ABA', { value: 10 });

    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('grava a marca do pedido enviado, e a lista não cresce sem limite', () => {
    globalThis.localStorage.setItem(
      'trackedPurchases',
      JSON.stringify(Array.from({ length: 50 }, (_, i) => `ORD-V${i}`)),
    );

    trackPurchaseOnce('ORD-NOVO', { value: 10 });

    const marcas = JSON.parse(globalThis.localStorage.getItem('trackedPurchases'));
    expect(marcas).toContain('ORD-NOVO');
    expect(marcas).toHaveLength(50);
    expect(marcas).not.toContain('ORD-V0');
  });
});

describe('analytics · Pixel do Meta', () => {
  let fbq;

  async function carregarComPixel(url = '/') {
    vi.stubEnv('VITE_META_PIXEL_ID', '123456');
    vi.stubEnv('VITE_GA4_ID', '');
    globalThis.window.history.replaceState({}, '', url);
    grantConsent();
    fbq = vi.fn();
    globalThis.window.fbq = fbq;
    vi.resetModules();
    const modulo = await import('../analytics');
    modulo.initAnalytics();
    return modulo;
  }

  afterEach(() => {
    vi.unstubAllEnvs();
    delete globalThis.window.fbq;
    globalThis.window.history.replaceState({}, '', '/');
  });

  it('desliga a configuração automática ANTES do init (B19)', async () => {
    await carregarComPixel();

    const chamadas = fbq.mock.calls.map((args) => args.slice(0, 2).join(':'));
    expect(fbq).toHaveBeenCalledWith('set', 'autoConfig', false, '123456');
    expect(chamadas.indexOf('set:autoConfig')).toBeLessThan(chamadas.indexOf('init:123456'));
    expect(fbq).toHaveBeenCalledWith('track', 'PageView');
  });

  it('não manda PageView com token de login na URL (B19)', async () => {
    await carregarComPixel('/reset-password?token_hash=segredo&type=recovery');

    expect(fbq).toHaveBeenCalledWith('init', '123456');
    expect(fbq).not.toHaveBeenCalledWith('track', 'PageView');
  });

  it('Purchase vai com eventID estável por pedido (M39)', async () => {
    const { trackPurchaseOnce: track } = await carregarComPixel();

    track('ORD-77', { currency: 'BRL', value: 20, items: [{ item_id: 'p1' }] });

    expect(fbq).toHaveBeenCalledWith(
      'track',
      'Purchase',
      expect.objectContaining({ value: 20, currency: 'BRL', content_ids: ['p1'] }),
      { eventID: 'purchase-ORD-77' },
    );
  });
});

describe('analytics.trackEvent', () => {
  it('ignora eventos fora da whitelist canônica', () => {
    trackEvent('admin_login', { foo: 'bar' });
    trackEvent('hack_attempt', {});

    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('dispara fetch para evento essencial mesmo sem consent', () => {
    trackEvent('view_item', { item_id: '1', price: 49 });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);

    const [url, options] = globalThis.fetch.mock.calls[0];
    expect(url).toContain('/track-event');
    expect(options.method).toBe('POST');
  });
});
