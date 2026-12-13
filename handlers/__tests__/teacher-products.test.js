import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createMockRes,
  installModuleMock,
  installPartialMock,
  loadHandler,
  resetModuleRegistry,
} from './money-path-harness.js';

// /api/teacher/products — área simples do professor(a). Cada escrita entra no
// audit log (regra I1) e o endpoint tem teto próprio: cada POST cria uma linha
// de produto. O material nasce FORA da loja (M25/B6): só com arquivo da pasta
// dela no Storage e só entra na vitrine quando o admin aprova.

const SELLER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const PRODUCT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

let logAdminAction;
let enforceRateLimit;
let insertIntoTable;
let updateTable;
let getTableRow;
let handler;

beforeEach(() => {
  resetModuleRegistry();
  logAdminAction = vi.fn(async () => {});
  enforceRateLimit = vi.fn(async () => ({ blocked: false }));
  insertIntoTable = vi.fn(async () => [{ id: PRODUCT_ID }]);
  updateTable = vi.fn(async () => [{}]);
  getTableRow = vi.fn(async () => ({ id: PRODUCT_ID }));

  installModuleMock('../../lib/admin-session', {
    ensureRoleSession: vi.fn(() => true),
    getStaffSession: () => ({ userId: SELLER_ID, role: 'seller' }),
  });
  installModuleMock('../../lib/admin-audit', { logAdminAction });
  installPartialMock('../../lib/rate-limit', { enforceRateLimit });
  installPartialMock('../../lib/supabase', {
    getSupabaseConfig: () => ({ url: 'https://stub' }),
    serviceRoleHelpers: { getTableRow, insertIntoTable, updateTable },
  });
  handler = loadHandler('../teacher/products.js');
});

afterEach(() => {
  resetModuleRegistry();
  vi.restoreAllMocks();
});

async function call(method, body) {
  const res = createMockRes();
  await handler({ method, headers: {}, body }, res);
  return res;
}

describe('teacher/products', () => {
  it('criar produto grava com o seller_id da sessão, FORA da loja, e entra no audit log', async () => {
    const res = await call('POST', {
      name: 'Painel de leitura',
      price: 12.9,
      downloadUrl: `product_files/${SELLER_ID}/1765500000000-abc123-painel.pdf`,
    });

    expect(res.statusCode).toBe(201);
    expect(res.body).toMatchObject({ id: PRODUCT_ID, pendingApproval: true });
    expect(insertIntoTable).toHaveBeenCalledWith(
      'products',
      expect.objectContaining({ seller_id: SELLER_ID, active: false }),
    );
    // Quem aprova é o admin: o insert da professora nunca grava approved_at.
    expect(insertIntoTable.mock.calls[0][1]).not.toHaveProperty('approved_at');
    expect(logAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'create', targetType: 'product', targetId: PRODUCT_ID }),
    );
  });

  it('arquivo fora da pasta dela (o PDF pago de outra pessoa) é 400 e não grava (M25)', async () => {
    const casos = [
      'product_files/painel.pdf',
      'product_files/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/kit-pago.pdf',
      `product_files/x${SELLER_ID}/kit.pdf`,
      `product_images/${SELLER_ID}/kit.pdf`,
      'https://outro.site/kit.pdf',
    ];
    for (const downloadUrl of casos) {
      const res = await call('POST', { name: 'Kit', price: 5, downloadUrl });
      expect(res.statusCode, downloadUrl).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    }
    expect(insertIntoTable).not.toHaveBeenCalled();
    expect(logAdminAction).not.toHaveBeenCalled();
  });

  it('sem arquivo não cadastra: material sem arquivo não tem o que entregar (B6)', async () => {
    const res = await call('POST', { name: 'Kit', price: 5 });
    expect(res.statusCode).toBe(400);
    expect(res.body.error.message).toMatch(/arquivo/);
    expect(insertIntoTable).not.toHaveBeenCalled();
  });

  it('pausar produto próprio entra no audit log', async () => {
    const res = await call('PATCH', { id: PRODUCT_ID, active: false });

    expect(res.statusCode).toBe(200);
    expect(logAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'patch', targetId: PRODUCT_ID }),
    );
  });

  it('ativar material que o admin ainda não aprovou é 409 e não grava (B6)', async () => {
    getTableRow.mockResolvedValueOnce({ id: PRODUCT_ID, approved_at: null });

    const res = await call('PATCH', { id: PRODUCT_ID, active: true });

    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
    expect(updateTable).not.toHaveBeenCalled();
    expect(logAdminAction).not.toHaveBeenCalled();
  });

  it('reativar material já aprovado volta para a loja', async () => {
    getTableRow.mockResolvedValueOnce({ id: PRODUCT_ID, approved_at: '2026-12-01T00:00:00Z' });

    const res = await call('PATCH', { id: PRODUCT_ID, active: true });

    expect(res.statusCode).toBe(200);
    expect(updateTable).toHaveBeenCalledWith(
      'products',
      { id: 'eq.' + PRODUCT_ID, seller_id: 'eq.' + SELLER_ID },
      expect.objectContaining({ active: true }),
    );
  });

  it('acima do teto não grava nem audita', async () => {
    enforceRateLimit.mockImplementationOnce(async (_req, res) => {
      res.status(429).json({ success: false });
      return { blocked: true };
    });

    const res = await call('POST', { name: 'X', price: 1 });

    expect(res.statusCode).toBe(429);
    expect(enforceRateLimit).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ bucket: 'teacher-products' }),
    );
    expect(insertIntoTable).not.toHaveBeenCalled();
    expect(logAdminAction).not.toHaveBeenCalled();
  });
});
