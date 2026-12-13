import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createMockRes,
  installModuleMock,
  loadHandler,
  resetModuleRegistry,
} from './money-path-harness';

// /api/auth/customer/session devolve nome, e-mail e uid da conta. Sem
// `no-store`, o navegador podia guardar a resposta em disco e mostrar a conta
// de outra pessoa num computador compartilhado (B3).

let customerSession;
let handler;

beforeEach(() => {
  resetModuleRegistry();
  customerSession = vi.fn((req, res) =>
    res.status(200).json({ success: true, user: { uid: 'cliente-1', email: 'a@b.com' } }),
  );
  installModuleMock('../../lib/customer-auth-handlers', { customerSession });
  handler = loadHandler('../auth/customer/session');
});
afterEach(() => resetModuleRegistry());

describe('sessão da cliente · cache', () => {
  it('responde com no-store', async () => {
    const res = createMockRes();
    await handler({ method: 'GET', headers: {} }, res);

    expect(customerSession).toHaveBeenCalledTimes(1);
    expect(res.headers['Cache-Control']).toBe('no-store, max-age=0');
  });

  it('também no 405: nenhuma resposta dessa rota vai para o cache', async () => {
    const res = createMockRes();
    await handler({ method: 'POST', headers: {} }, res);

    expect(res.statusCode).toBe(405);
    expect(customerSession).not.toHaveBeenCalled();
    expect(res.headers['Cache-Control']).toBe('no-store, max-age=0');
  });
});
