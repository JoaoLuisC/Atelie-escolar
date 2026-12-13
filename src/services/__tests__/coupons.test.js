import { afterEach, describe, expect, it, vi } from 'vitest';
import { validateCoupon } from '../coupons';

describe('validateCoupon', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('manda o cookie da conta: cupom restrito a cliente olha a sessão (B11)', async () => {
    // Em dev a API é outra origem (localhost:3000): sem `include`, o cookie não
    // ia e a prévia dizia "Entre na sua conta" para quem já estava logada.
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ success: true, coupon: { code: 'X' }, discount: 1, items: [] }),
    }));

    await validateCoupon('X', [{ id: 'p1', quantity: 1 }]);

    const [url, init] = globalThis.fetch.mock.calls[0];
    expect(String(url)).toContain('/validate-coupon');
    expect(init.credentials).toBe('include');
  });
});
