import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createMockRes,
  installModuleMock,
  installPartialMock,
  installSecurityLoggerMock,
  loadHandler,
  resetModuleRegistry,
} from './money-path-harness.js';

// ════════════════════════════════════════════════════════════════════
// /api/admin/upload-url com sessão de professora (M25/B6, revisão 12/12/2026).
//
// O envio de sessão `seller` grava em `product_files/<sellerId>/…`, com o id
// tirado da SESSÃO. É essa pasta que o cadastro do material exige
// (lib/product-media.js) — sem ela, a professora apontava o produto para o PDF
// pago de outra pessoa. A professora comum só envia o arquivo do material e
// tem teto próprio; a confirmação não lê nem apaga objeto fora da pasta dela.
// ════════════════════════════════════════════════════════════════════

const SELLER_ID = 'CCCCCCCC-cccc-4ccc-8ccc-cccccccccccc';
const FOLDER = SELLER_ID.toLowerCase();
const OTHER_FOLDER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OBJECT = '1765500000000-a1b2c3-kit-natal.pdf';

const SUPABASE_CONFIG = {
  url: 'https://projeto-teste.supabase.co',
  anonKey: 'anon-de-teste',
  serviceRoleKey: 'service-role-de-teste',
};

let auditCalls;
let rateLimitCalls;
let storageCalls;

function installSession(session) {
  installModuleMock('../../lib/admin-session', {
    ensureStaffSession: vi.fn(() => true),
    getStaffSession: () => session,
    canManageStore: (s) =>
      Boolean(s) && (['admin', 'master'].includes(s.role) || (s.role === 'seller' && s.storeOwner)),
  });
}

function installStorage({ objectRows = [] } = {}) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, options = {}) => {
      const href = String(url);
      const method = options.method || 'GET';
      storageCalls.push({ url: href, method, body: options.body });
      if (href.includes('/storage/v1/bucket/')) {
        return { ok: true, json: async () => ({ public: false }) };
      }
      if (href.includes('/storage/v1/object/upload/sign/')) {
        return { ok: true, json: async () => ({ url: '/object/upload/sign/x?token=abc' }) };
      }
      if (href.includes('/storage/v1/object/list/')) {
        return { ok: true, json: async () => objectRows };
      }
      throw new Error(`fetch inesperado: ${method} ${href}`);
    }),
  );
}

async function run(body, { session, storage } = {}) {
  installSession(session);
  installModuleMock('../../lib/supabase', { getSupabaseConfig: () => SUPABASE_CONFIG });
  installStorage(storage);
  const res = createMockRes();
  const handler = loadHandler('../admin/upload-url.js');
  await handler({ method: 'POST', headers: {}, body }, res);
  return res;
}

const teacher = { role: 'seller', userId: SELLER_ID, email: 'prof@teste.com', storeOwner: false };
const owner = { ...teacher, storeOwner: true };
const admin = { role: 'admin', email: 'admin@teste.com' };

beforeEach(() => {
  resetModuleRegistry();
  auditCalls = [];
  rateLimitCalls = [];
  storageCalls = [];
  installModuleMock('../../lib/admin-audit', {
    logAdminAction: vi.fn(async (entry) => {
      auditCalls.push(entry);
    }),
  });
  installPartialMock('../../lib/rate-limit', {
    enforceRateLimit: vi.fn(async (_req, _res, options) => {
      rateLimitCalls.push(options);
      return { blocked: false };
    }),
  });
  installSecurityLoggerMock();
});

afterEach(() => {
  resetModuleRegistry();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('admin/upload-url · pasta da professora', () => {
  it('o arquivo da professora vai para product_files/<id da sessão>/…', async () => {
    const res = await run(
      { kind: 'download', filename: 'Kit Natal.pdf', mimeType: 'application/pdf' },
      { session: teacher },
    );

    expect(res.statusCode).toBe(200);
    expect(res.body.path.startsWith(`${FOLDER}/`)).toBe(true);
    expect(res.body.finalUrl).toBe(`product_files/${res.body.path}`);
    const sign = storageCalls.find((call) => call.url.includes('/upload/sign/'));
    expect(sign.url).toContain(`/upload/sign/product_files/${FOLDER}/`);
    expect(auditCalls[0].targetId).toBe(`product_files/${res.body.path}`);
  });

  it('o corpo não escolhe a pasta: `path`/`folder` enviados são ignorados no sign', async () => {
    const res = await run(
      {
        kind: 'download',
        filename: 'kit.pdf',
        path: `${OTHER_FOLDER}/kit.pdf`,
        folder: OTHER_FOLDER,
      },
      { session: teacher },
    );
    expect(res.body.path.startsWith(`${FOLDER}/`)).toBe(true);
  });

  it('a dona da loja também grava na pasta dela (e pode enviar imagem)', async () => {
    const res = await run({ kind: 'image', filename: 'capa.png' }, { session: owner });
    expect(res.statusCode).toBe(200);
    expect(res.body.path.startsWith(`${FOLDER}/`)).toBe(true);
    // Dona da loja não passa pelo teto da professora comum.
    expect(rateLimitCalls).toEqual([]);
  });

  it('o admin continua gravando na raiz do bucket', async () => {
    const res = await run({ kind: 'download', filename: 'kit.pdf' }, { session: admin });
    expect(res.statusCode).toBe(200);
    expect(res.body.path).not.toContain('/');
  });

  it('professora comum só envia o arquivo do material (imagem/vídeo é 403)', async () => {
    for (const kind of ['image', 'video']) {
      const res = await run({ kind, filename: 'x.png' }, { session: teacher });
      expect(res.statusCode).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    }
    expect(storageCalls).toEqual([]);
    expect(auditCalls).toEqual([]);
  });

  it('professora comum passa pelo teto próprio, contado pela conta dela', async () => {
    await run({ kind: 'download', filename: 'kit.pdf' }, { session: teacher });
    expect(rateLimitCalls).toEqual([
      expect.objectContaining({ bucket: 'teacher-upload', identifier: FOLDER }),
    ]);
  });

  it('sessão de professora sem id válido é 401, sem tocar no Storage', async () => {
    const res = await run(
      { kind: 'download', filename: 'kit.pdf' },
      { session: { ...teacher, userId: '../outra' } },
    );
    expect(res.statusCode).toBe(401);
    expect(storageCalls).toEqual([]);
  });

  it('a confirmação lista a PASTA dela e casa o nome exato', async () => {
    const res = await run(
      { kind: 'download', action: 'confirm', path: `${FOLDER}/${OBJECT}` },
      {
        session: teacher,
        storage: {
          objectRows: [{ name: OBJECT, metadata: { size: 1024, mimetype: 'application/pdf' } }],
        },
      },
    );

    expect(res.statusCode).toBe(200);
    expect(res.body.verified).toBe(true);
    const list = storageCalls.find((call) => call.url.includes('/object/list/'));
    expect(JSON.parse(list.body)).toMatchObject({ prefix: FOLDER, search: OBJECT });
  });

  it.each([
    ['raiz do bucket', OBJECT],
    ['pasta de outra professora', `${OTHER_FOLDER}/${OBJECT}`],
    ['subpasta', `${FOLDER}/sub/${OBJECT}`],
  ])('a confirmação recusa %s, sem ler nem apagar nada', async (_label, path) => {
    const res = await run({ kind: 'download', action: 'confirm', path }, { session: teacher });
    expect(res.statusCode).toBe(400);
    expect(storageCalls).toEqual([]);
    expect(auditCalls).toEqual([]);
  });
});
