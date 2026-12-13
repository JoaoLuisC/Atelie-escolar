import { createHash } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createMockRes,
  expectApiError,
  installModuleMock,
  installRateLimitPassthrough,
  loadHandler,
  resetModuleRegistry,
} from './money-path-harness.js';

// ════════════════════════════════════════════════════════════════════
// Double opt-in da newsletter — achados da revisão de 12/12/2026:
//   • M14 — a regex de e-mail é quadrática: o teto de 254 vem antes dela.
//   • M17 — o dedup do e-mail de confirmação era por inscrito, então o link
//           novo nunca saía (e a tela dizia "enviado"). Agora é por token, e
//           o retorno do envio é conferido antes de responder.
//   • G6  — um POST de qualquer pessoa reativava quem tinha saído da lista,
//           sem clique. Agora a volta exige o clique num link emitido DEPOIS
//           da saída.
//   • M16 — a confirmação gravava `null` numa coluna NOT NULL: ninguém
//           conseguia confirmar.
//   • G5  — o descadastro grava o hash na lista de supressão; só a
//           confirmação de um novo opt-in o tira de lá.
// ════════════════════════════════════════════════════════════════════

const HOUR_MS = 60 * 60 * 1000;
const agoIso = (ms) => new Date(Date.now() - ms).toISOString();
const tokenHash = (token) => createHash('sha256').update(String(token)).digest('hex').slice(0, 16);
const emailHash = (email) =>
  createHash('sha256').update(email.trim().toLowerCase(), 'utf8').digest('hex');

let state;
let sendEmail;
let enviados;
let falhaAoTirarDaLista;

function matches(row, filters = []) {
  return filters.every((f) => String(row[f.column]) === String(f.value));
}

function installBanco(inicial = {}) {
  state = {
    email_subscribers: (inicial.email_subscribers || []).map((r) => ({ ...r })),
    email_suppressions: (inicial.email_suppressions || []).map((r) => ({ ...r })),
  };
  falhaAoTirarDaLista = false;
  const helpers = {
    getTableRow: vi.fn(async (tabela, options = {}) => {
      const row = state[tabela].find((r) => matches(r, options.filters));
      return row ? { ...row } : null;
    }),
    insertIntoTable: vi.fn(async (tabela, linha) => {
      const nova = { id: state[tabela].length + 1, ...linha };
      state[tabela].push(nova);
      return [{ ...nova }];
    }),
    updateTable: vi.fn(async (tabela, filtros, payload) => {
      const id = String(filtros.id).replace(/^eq\./, '');
      const afetadas = state[tabela].filter((r) => String(r.id) === id);
      for (const r of afetadas) Object.assign(r, payload);
      return afetadas.map((r) => ({ ...r }));
    }),
    upsertIntoTable: vi.fn(async (tabela, linha, chave) => {
      if (!state[tabela].some((r) => r[chave] === linha[chave])) state[tabela].push({ ...linha });
      return [];
    }),
    deleteFromTable: vi.fn(async (tabela, filtros) => {
      if (falhaAoTirarDaLista) throw new Error('falha simulada');
      const hash = String(filtros.email_hash).replace(/^eq\./, '');
      state[tabela] = state[tabela].filter((r) => r.email_hash !== hash);
      return [];
    }),
  };
  installModuleMock('../../lib/supabase', {
    getSupabaseConfig: () => ({
      url: 'https://projeto-teste.supabase.co',
      anonKey: 'anon',
      serviceRoleKey: 'service',
    }),
    serviceRoleHelpers: helpers,
    ...helpers,
  });
  return helpers;
}

/**
 * Envio falso com o dedup REAL do email-sender: a mesma (e-mail, kind,
 * entityId) não sai duas vezes.
 */
function installEnvio({ falhar = false } = {}) {
  enviados = [];
  const vistos = new Set();
  sendEmail = vi.fn(async (params) => {
    if (falhar) return { sent: false, reason: 'smtp_error' };
    const chave = `${params.to}|${params.kind}|${params.entityId}`;
    if (vistos.has(chave)) return { sent: false, skipped: true, reason: 'already_sent' };
    vistos.add(chave);
    enviados.push(params);
    return { sent: true };
  });
  installModuleMock('../../lib/email-sender', {
    sendEmail,
    getAppUrl: () => 'https://loja.test',
  });
}

async function chamar(arquivo, req) {
  const res = createMockRes();
  const handler = loadHandler(arquivo);
  await handler({ headers: {}, query: {}, body: {}, ...req }, res);
  return res;
}

const inscrever = (email, extra = {}) =>
  chamar('../subscribe.js', { method: 'POST', body: { email, source: 'footer', ...extra } });
const confirmar = (token) =>
  chamar('../confirm-subscription.js', { method: 'GET', query: { token } });

beforeEach(() => {
  resetModuleRegistry();
  installRateLimitPassthrough();
  installBanco();
  installEnvio();
});

afterEach(() => {
  resetModuleRegistry();
  vi.restoreAllMocks();
});

describe('subscribe · e-mail gigante (M14)', () => {
  it('recusa antes da regex, sem tocar no banco', async () => {
    const helpers = installBanco();
    const inicio = performance.now();

    const res = await inscrever(`a@${'a.'.repeat(150_000)}@`);

    expectApiError(res, { status: 400, code: 'VALIDATION_FAILED' });
    expect(performance.now() - inicio).toBeLessThan(500);
    expect(helpers.getTableRow).not.toHaveBeenCalled();
  });
});

describe('subscribe · o e-mail precisa ter saído (M17)', () => {
  it('inscrição nova: a chave do envio é por token', async () => {
    const res = await inscrever('nova@exemplo.com');

    expect(res.statusCode).toBe(200);
    const [linha] = state.email_subscribers;
    expect(enviados[0].entityId).toBe(`${linha.id}:${tokenHash(linha.confirmation_token)}`);
  });

  it('se o e-mail não saiu, responde 503 em vez de "enviado"', async () => {
    installEnvio({ falhar: true });

    const res = await inscrever('nova@exemplo.com');

    expectApiError(res, { status: 503, code: 'SERVICE_UNAVAILABLE' });
  });

  it('link vencido: token novo E e-mail novo (antes, o dedup engolia o envio)', async () => {
    installBanco({
      email_subscribers: [
        {
          id: 7,
          email: 'pendente@exemplo.com',
          confirmed: false,
          confirmation_token: 'token-antigo',
          confirmation_sent_at: agoIso(80 * HOUR_MS),
          unsubscribed_at: null,
        },
      ],
    });
    installEnvio();
    // O primeiro envio, com o token antigo, já está no log.
    await sendEmail({
      to: 'pendente@exemplo.com',
      kind: 'opt_in_confirmation',
      entityId: `7:${tokenHash('token-antigo')}`,
    });
    enviados = [];

    const res = await inscrever('pendente@exemplo.com');

    expect(res.statusCode).toBe(200);
    expect(res.body.message).toMatch(/enviada/);
    expect(enviados).toHaveLength(1);
    const [linha] = state.email_subscribers;
    expect(linha.confirmation_token).not.toBe('token-antigo');
    expect(enviados[0].entityId).toBe(`7:${tokenHash(linha.confirmation_token)}`);
  });

  it('falha no envio do link novo não troca o token (o link antigo segue valendo)', async () => {
    installBanco({
      email_subscribers: [
        {
          id: 7,
          email: 'pendente@exemplo.com',
          confirmed: false,
          confirmation_token: 'token-antigo',
          confirmation_sent_at: agoIso(30 * HOUR_MS),
          unsubscribed_at: null,
        },
      ],
    });
    installEnvio({ falhar: true });

    const res = await inscrever('pendente@exemplo.com');

    expectApiError(res, { status: 503, code: 'SERVICE_UNAVAILABLE' });
    expect(state.email_subscribers[0].confirmation_token).toBe('token-antigo');
  });

  it('pedido repetido logo depois reaproveita o link e não manda outro e-mail', async () => {
    await inscrever('nova@exemplo.com');
    const token = state.email_subscribers[0].confirmation_token;

    const res = await inscrever('nova@exemplo.com');

    expect(res.statusCode).toBe(200);
    expect(res.body.alreadySent).toBe(true);
    expect(enviados).toHaveLength(1);
    expect(state.email_subscribers[0].confirmation_token).toBe(token);
  });
});

describe('subscribe · quem saiu não volta sem clique (G6)', () => {
  const saiu = () => ({
    id: 9,
    email: 'saiu@exemplo.com',
    confirmed: true,
    confirmed_at: agoIso(100 * HOUR_MS),
    confirmation_token: 'token-velho',
    confirmation_sent_at: agoIso(200 * HOUR_MS),
    unsubscribed_at: agoIso(48 * HOUR_MS),
    unsubscribe_token: 'u-9',
  });

  it('POST manda um link novo, mas NÃO limpa o descadastro nem mantém confirmed', async () => {
    installBanco({ email_subscribers: [saiu()] });

    const res = await inscrever('saiu@exemplo.com');

    expect(res.statusCode).toBe(200);
    const [linha] = state.email_subscribers;
    expect(linha.unsubscribed_at).not.toBeNull();
    expect(linha.confirmed).toBe(false);
    expect(linha.confirmation_token).not.toBe('token-velho');
  });

  it('POSTs repetidos de terceiros não viram uma enxurrada de e-mails para quem saiu', async () => {
    installBanco({ email_subscribers: [saiu()] });

    await inscrever('saiu@exemplo.com');
    await inscrever('saiu@exemplo.com');
    await inscrever('saiu@exemplo.com');

    expect(enviados).toHaveLength(1);
  });

  it('o link ANTIGO (emitido antes da saída) não reativa', async () => {
    installBanco({ email_subscribers: [saiu()] });

    const res = await confirmar('token-velho');

    expectApiError(res, { status: 409, code: 'CONFLICT' });
    expect(state.email_subscribers[0].unsubscribed_at).not.toBeNull();
  });

  it('o clique no link NOVO reativa e tira o endereço da lista de supressão (G5)', async () => {
    installBanco({
      email_subscribers: [saiu()],
      email_suppressions: [{ email_hash: emailHash('saiu@exemplo.com') }],
    });
    await inscrever('saiu@exemplo.com');
    const tokenNovo = state.email_subscribers[0].confirmation_token;

    const res = await confirmar(tokenNovo);

    expect(res.statusCode).toBe(200);
    expect(res.body.confirmed).toBe(true);
    expect(state.email_subscribers[0]).toMatchObject({ confirmed: true, unsubscribed_at: null });
    expect(state.email_suppressions).toEqual([]);
  });
});

describe('confirm-subscription', () => {
  const pendente = (extra = {}) => ({
    id: 3,
    email: 'ana@exemplo.com',
    confirmed: false,
    confirmation_token: 'token-ok',
    confirmation_sent_at: agoIso(HOUR_MS),
    unsubscribed_at: null,
    ...extra,
  });

  it('confirma e troca o token por outro NÃO nulo (M16: a coluna é NOT NULL)', async () => {
    const helpers = installBanco({ email_subscribers: [pendente()] });

    const res = await confirmar('token-ok');

    expect(res.statusCode).toBe(200);
    const payload = helpers.updateTable.mock.calls[0][2];
    expect(typeof payload.confirmation_token).toBe('string');
    expect(payload.confirmation_token.length).toBeGreaterThanOrEqual(32);
    expect(payload.confirmation_token).not.toBe('token-ok');
    expect(state.email_subscribers[0].confirmed).toBe(true);
  });

  it('o mesmo link não confirma duas vezes (uso único)', async () => {
    installBanco({ email_subscribers: [pendente()] });
    await confirmar('token-ok');

    const res = await confirmar('token-ok');

    expectApiError(res, { status: 404, code: 'NOT_FOUND' });
  });

  it('se não deu para tirar da lista de supressão, nada é confirmado', async () => {
    installBanco({ email_subscribers: [pendente()] });
    falhaAoTirarDaLista = true;

    const res = await confirmar('token-ok');

    expect(res.statusCode).toBe(500);
    expect(state.email_subscribers[0].confirmed).toBe(false);
  });

  it('linha de contato do cron (sentinela no futuro) não confirma nada', async () => {
    installBanco({
      email_subscribers: [pendente({ confirmation_sent_at: '9999-12-31T00:00:00.000Z' })],
    });

    const res = await confirmar('token-ok');

    expectApiError(res, { status: 410, code: 'CONFIRMATION_EXPIRED' });
  });
});

describe('unsubscribe · grava a supressão permanente (G5)', () => {
  it('o descadastro por token grava o hash do e-mail', async () => {
    installBanco({
      email_subscribers: [
        {
          id: 5,
          email: 'sai@exemplo.com',
          unsubscribe_token: 'tok-de-descadastro-0123456789',
          unsubscribed_at: null,
        },
      ],
    });

    const res = await chamar('../unsubscribe.js', {
      method: 'GET',
      query: { token: 'tok-de-descadastro-0123456789' },
    });

    expect(res.statusCode).toBe(200);
    expect(state.email_subscribers[0].unsubscribed_at).toBeTruthy();
    expect(state.email_suppressions).toEqual([
      expect.objectContaining({ email_hash: emailHash('sai@exemplo.com') }),
    ]);
  });
});
