import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createMockRes,
  createSupabaseStore,
  expectApiError,
  installModuleMock,
  installRateLimitPassthrough,
  installSupabaseMock,
  loadHandler,
  resetModuleRegistry,
} from './money-path-harness.js';

// ════════════════════════════════════════════════════════════════════
// Achado G2 (revisão 12/12): /api/track-event é público e anônimo. O parser
// global aceita 1 MB, e era isso que chegava ao banco. O handler agora recusa
// corpo acima de 16 KB antes de gravar qualquer coisa.
// ════════════════════════════════════════════════════════════════════

let recordEvent;

function carregar() {
  resetModuleRegistry();
  installSupabaseMock(createSupabaseStore());
  installRateLimitPassthrough();
  recordEvent = vi.fn(async () => true);
  installModuleMock('../../lib/analytics-events', {
    isClientEventAllowed: () => true,
    recordEvent,
  });
  return loadHandler('../track-event.js');
}

function req({ body, contentLength } = {}) {
  return {
    method: 'POST',
    headers: contentLength === undefined ? {} : { 'content-length': String(contentLength) },
    body,
  };
}

describe('track-event — teto de tamanho (achado G2)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    resetModuleRegistry();
    vi.restoreAllMocks();
  });

  it('evento normal é gravado', async () => {
    const handler = carregar();
    const res = createMockRes();
    await handler(req({ body: { event_name: 'view_item', properties: { id: 'p1' } } }), res);

    expect(res.statusCode).toBe(204);
    expect(recordEvent).toHaveBeenCalledTimes(1);
  });

  it('content-length acima de 16 KB → 413 e nada é gravado', async () => {
    const handler = carregar();
    const res = createMockRes();
    await handler(req({ body: { event_name: 'view_item' }, contentLength: 16 * 1024 + 1 }), res);

    expectApiError(res, { status: 413, code: 'VALIDATION_FAILED' });
    expect(recordEvent).not.toHaveBeenCalled();
  });

  it('sem content-length, mede o JSON recebido', async () => {
    const handler = carregar();
    const res = createMockRes();
    await handler(
      req({ body: { event_name: 'view_item', properties: { lixo: 'x'.repeat(20_000) } } }),
      res,
    );

    expectApiError(res, { status: 413, code: 'VALIDATION_FAILED' });
    expect(recordEvent).not.toHaveBeenCalled();
  });
});
