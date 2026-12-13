import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createMockRes,
  installModuleMock,
  installPartialMock,
  loadHandler,
  resetModuleRegistry,
} from './money-path-harness.js';

// /api/me-profile — o nome do cliente. Só com sessão, e o nome só vale se o
// perfil foi de fato atualizado no banco.

let session;
let updateTable;
let getTableRow;
let renewCustomerSessionCookie;
let setCustomerSessionCookie;
let handler;

beforeEach(() => {
  resetModuleRegistry();
  session = { uid: 'uid-ana', email: 'ana@ex.com', name: 'Ana' };
  updateTable = vi.fn(async () => [{ id: 'uid-ana' }]);
  getTableRow = vi.fn(async () => null);
  renewCustomerSessionCookie = vi.fn(() => true);
  setCustomerSessionCookie = vi.fn();
  installModuleMock('../../lib/customer-session', {
    getCustomerSessionFromRequest: () => session,
    renewCustomerSessionCookie,
    setCustomerSessionCookie,
  });
  installPartialMock('../../lib/rate-limit', {
    enforceRateLimit: async () => ({ blocked: false }),
  });
  installPartialMock('../../lib/supabase', {
    getSupabaseConfig: () => ({ url: 'https://stub' }),
    serviceRoleHelpers: { getTableRow, updateTable },
  });
  handler = loadHandler('../me-profile.js');
});

afterEach(() => resetModuleRegistry());

async function put(body) {
  const res = createMockRes();
  await handler({ method: 'PUT', headers: {}, body }, res);
  return res;
}

async function get() {
  const res = createMockRes();
  await handler({ method: 'GET', headers: {}, query: {} }, res);
  return res;
}

describe('me-profile', () => {
  it('sem sessão é 401', async () => {
    session = null;
    const res = await put({ name: 'Ana Lima' });
    expect(res.statusCode).toBe(401);
    expect(updateTable).not.toHaveBeenCalled();
  });

  it('salva o nome no perfil da própria conta', async () => {
    const res = await put({ name: '  Ana   Lima ' });
    expect(res.statusCode).toBe(200);
    expect(updateTable).toHaveBeenCalledWith(
      'profiles',
      { id: 'eq.uid-ana' },
      expect.objectContaining({ display_name: 'Ana Lima' }),
    );
    expect(res.body.user.name).toBe('Ana Lima');
  });

  it('nome curto ou longo demais é 400', async () => {
    expect((await put({ name: 'A' })).statusCode).toBe(400);
    expect((await put({ name: 'x'.repeat(121) })).statusCode).toBe(400);
  });

  it('perfil inexistente: 404 e o cookie não leva o nome', async () => {
    updateTable.mockResolvedValueOnce([]);
    const res = await put({ name: 'Ana Lima' });
    expect(res.statusCode).toBe(404);
    expect(renewCustomerSessionCookie).not.toHaveBeenCalled();
    expect(setCustomerSessionCookie).not.toHaveBeenCalled();
  });

  // M8: o PUT reemitia a sessão com TTL novo a cada chamada (a provisória de
  // 1h virava eterna). Agora só troca o nome, mantendo a validade original.
  it('troca só o nome no cookie, sem emitir sessão nova', async () => {
    const res = await put({ name: 'Ana Lima' });
    expect(res.statusCode).toBe(200);
    expect(renewCustomerSessionCookie).toHaveBeenCalledWith(expect.anything(), res, {
      name: 'Ana Lima',
    });
    expect(setCustomerSessionCookie).not.toHaveBeenCalled();
  });

  // G4: a sessão provisória do checkout não prova que a pessoa é dona do
  // e-mail. Não lê nem altera o perfil da conta.
  describe('sessão provisória do checkout', () => {
    beforeEach(() => {
      session = {
        uid: 'uid-ana',
        email: 'ana@ex.com',
        name: 'Quem digitou',
        pending: true,
        pendingSince: '2026-12-13T10:00:00.000Z',
      };
    });

    it('PUT é 403 e não grava nada', async () => {
      const res = await put({ name: 'Outro Nome' });
      expect(res.statusCode).toBe(403);
      expect(updateTable).not.toHaveBeenCalled();
      expect(renewCustomerSessionCookie).not.toHaveBeenCalled();
      expect(setCustomerSessionCookie).not.toHaveBeenCalled();
    });

    it('GET devolve só a própria sessão, sem ler o perfil do banco', async () => {
      getTableRow.mockResolvedValue({ display_name: 'Nome Real da Dona' });
      const res = await get();
      expect(res.statusCode).toBe(200);
      expect(res.body.user.name).toBe('Quem digitou');
      expect(getTableRow).not.toHaveBeenCalled();
    });
  });
});
