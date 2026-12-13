import { createRequire } from 'node:module';

import { describe, expect, it } from 'vitest';

import { COUPON_CODE_MAX_LENGTH as NA_TELA } from '../coupon';

// O servidor é CommonJS; carregado só no teste, nunca pelo bundle do navegador.
const requireCjs = createRequire(import.meta.url);
const { COUPON_CODE_MAX_LENGTH: NO_SERVIDOR } = requireCjs('../../../validation/common.schemas.js');
const { couponCreateSchema } = requireCjs('../../../validation/admin.schemas.js');
const { createPaymentSchema, validateCouponSchema } = requireCjs(
  '../../../validation/payment.schemas.js',
);

// B14 (revisão de 12/12/2026): o painel aceitava 64 caracteres e o checkout
// cortava em 40 — o cupom nascia impossível de usar.
describe('teto do código de cupom', () => {
  const noLimite = 'A'.repeat(NO_SERVIDOR);
  const acima = 'A'.repeat(NO_SERVIDOR + 1);

  it('é o mesmo na tela e no servidor', () => {
    expect(NA_TELA).toBe(NO_SERVIDOR);
  });

  it('o painel recusa o código acima do teto (sem cortar)', () => {
    const base = { discountType: 'percent', discountValue: 10 };
    expect(couponCreateSchema.safeParse({ ...base, code: noLimite }).success).toBe(true);
    const recusado = couponCreateSchema.safeParse({ ...base, code: acima });
    expect(recusado.success).toBe(false);
  });

  it('a prévia e o checkout recusam o código acima do teto (sem cortar)', () => {
    expect(validateCouponSchema.safeParse({ code: acima, items: [] }).success).toBe(false);
    expect(validateCouponSchema.safeParse({ code: noLimite, items: [] }).success).toBe(true);

    const pedido = {
      items: [{ productId: '11111111-2222-3333-4444-555555555555', quantity: 1 }],
      customer: { email: 'ana@escola.com' },
      acceptedDownloadTerms: true,
    };
    expect(createPaymentSchema.safeParse({ ...pedido, couponCode: acima }).success).toBe(false);
    const aceito = createPaymentSchema.safeParse({ ...pedido, couponCode: noLimite.toLowerCase() });
    expect(aceito.success).toBe(true);
    expect(aceito.data.couponCode).toBe(noLimite);
  });
});
