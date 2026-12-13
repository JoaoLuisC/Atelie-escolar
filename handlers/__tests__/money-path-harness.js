// ════════════════════════════════════════════════════════════════════
// Harness dos testes do CAMINHO DO DINHEIRO (handlers/webhook.js,
// handlers/verify-payment.js, handlers/download.js).
//
// Não é um arquivo de teste — o `include` padrão do Vitest só coleta
// `*.test.js`, então este módulo é apenas importado pelos três.
//
// ── POR QUE NÃO É `vi.mock` ──────────────────────────────────────────
// Os handlers de `api/` e as libs de `lib/` são CommonJS e se resolvem por
// `require`. Dentro do Vitest, um `await import('../webhook.js')` de um
// módulo CJS é delegado ao carregador nativo do Node, e TODO o grafo
// (`handlers/webhook.js` → `lib/supabase.js` → …) é carregado por fora do module
// runner do Vitest. Consequência medida neste repo: `vi.mock('../../lib/supabase')`
// é silenciosamente ignorado — o handler continua falando com o módulo real.
// (A nota em `lib/__tests__/rate-limit.test.js:5-11` registra o mesmo achado.)
//
// Um mock silenciosamente ignorado é PIOR que mock nenhum: o teste vira
// verde/vermelho por motivo diferente do declarado. Por isso a interceptação
// acontece na única camada que o Node de fato consulta — o `require.cache`.
// É semântica documentada do CommonJS, não monkey-patch de runtime, e não
// exige dependência nova nem mudar o código de produção só para testá-lo.
//
// ── POR QUE NÃO STUBAR SÓ O `fetch` GLOBAL ───────────────────────────
// É a técnica de `handlers/__tests__/query-authz-regression.test.js`, e continua
// certa lá: aquele arquivo afirma sobre a URL REAL enviada ao PostgREST, que
// é justamente o controle sob teste. Aqui ela não serve por dois motivos:
//   1. o SDK do Mercado Pago usa `node-fetch` (`node_modules/mercadopago/
//      dist/utils/restClient/index.js:32`), não o `fetch` global — stubar o
//      global deixaria `getPaymentInfo` batendo na rede de verdade;
//   2. estes testes precisam afirmar sobre EFEITO (o pedido foi aprovado? o
//      token foi emitido? o e-mail disparou?), não sobre a forma da query.
//      Um fake de tabela expressa isso direto; emular respostas HTTP do
//      PostgREST só acrescentaria uma camada de tradução para errar.
// ════════════════════════════════════════════════════════════════════

import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, vi } from 'vitest';

const requireCjs = createRequire(import.meta.url);
const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Módulos injetados nesta rodada, para o afterEach devolver os reais. */
const installedMocks = new Set();

/**
 * Descarta do cache do Node todo módulo do PRÓPRIO projeto (node_modules
 * fica intacto — recarregar o SDK do MP a cada teste seria caro e inútil).
 *
 * Precisa rodar ANTES de instalar os mocks: `handlers/webhook.js` captura suas
 * dependências no topo do arquivo, então só um require novo enxerga o que
 * foi injetado. Como efeito colateral desejável, zera também o estado de
 * módulo das libs (ex.: o `mpClient` memoizado em lib/mercadopago-config.js),
 * dando isolamento real entre testes.
 */
export function resetModuleRegistry() {
  for (const filename of Object.keys(requireCjs.cache)) {
    if (filename.startsWith(PROJECT_ROOT) && !filename.includes('node_modules')) {
      delete requireCjs.cache[filename];
    }
  }
  for (const filename of installedMocks) {
    delete requireCjs.cache[filename];
  }
  installedMocks.clear();
}

/** Substitui um módulo inteiro. `request` é relativo A ESTE arquivo. */
export function installModuleMock(request, exports) {
  const filename = requireCjs.resolve(request);
  installedMocks.add(filename);
  requireCjs.cache[filename] = {
    id: filename,
    filename,
    path: path.dirname(filename),
    loaded: true,
    exports,
    children: [],
    paths: [],
  };
  return filename;
}

/**
 * Mantém o módulo REAL e troca só os membros indicados. Usado quando parte do
 * módulo é a lógica sob teste e parte é I/O — ex.: em lib/storage-signed-url.js
 * `parseStorageRef` é função pura (queremos a de verdade) e
 * `createSignedDownloadUrl` fala com o Storage (precisa ser stub).
 */
export function installPartialMock(request, overrides) {
  const real = requireCjs(request);
  return installModuleMock(request, { ...real, ...overrides });
}

/** Carrega o handler CommonJS já enxergando os mocks instalados. */
export function loadHandler(request) {
  return requireCjs(request);
}

// ─── Duplos de resposta/requisição ───────────────────────────────────

/**
 * Afirma o ENVELOPE DE ERRO da regra A1 — `{ success:false, error:{code,message} }`.
 *
 * Existe para que a forma do envelope seja afirmada num lugar só. Antes, cada
 * suíte escrevia `expect(res.body).toEqual({ error: 'texto' })`, o que fixava
 * DUAS coisas ao mesmo tempo: a forma da resposta e a redação da mensagem.
 * Resultado: reescrever uma frase em português quebrava testes de segurança que
 * nada tinham a ver com a frase, e a forma do envelope nunca era conferida de
 * propósito — ela só era conferida por acidente.
 *
 * Aqui as duas coisas ficam separadas: `code` é o contrato (afirmado sempre),
 * `message` é opcional e aceita RegExp para quando só o assunto importa.
 *
 * @param {object} res              duplo de createMockRes()
 * @param {object} expected
 * @param {number} expected.status
 * @param {string} expected.code
 * @param {string|RegExp} [expected.message]
 */
export function expectApiError(res, { status, code, message } = {}) {
  expect(res.statusCode).toBe(status);
  expect(res.body?.success).toBe(false);
  expect(res.body?.error?.code).toBe(code);

  if (message instanceof RegExp) {
    expect(res.body?.error?.message).toMatch(message);
  } else if (typeof message === 'string') {
    expect(res.body?.error?.message).toBe(message);
  }
}

export function createMockRes() {
  const res = {
    statusCode: 200,
    body: undefined,
    headers: {},
    redirectedTo: undefined,
    setHeader: vi.fn((key, value) => {
      res.headers[key] = value;
    }),
    status: vi.fn((code) => {
      res.statusCode = code;
      return res;
    }),
    json: vi.fn((payload) => {
      res.body = payload;
      return res;
    }),
    end: vi.fn(() => res),
    redirect: vi.fn((url) => {
      res.redirectedTo = url;
      return res;
    }),
  };
  return res;
}

/**
 * Assinatura HMAC no formato do Mercado Pago.
 *
 * `tsSeconds` é parâmetro porque a janela de frescor (P1-5) só pode ser
 * testada escolhendo o instante assinado: uma notificação REPLAYADA é
 * exatamente isto — assinatura criptograficamente válida com `ts` antigo.
 */
export function buildSignedWebhookHeaders({
  paymentId,
  requestId = 'req-teste',
  secret,
  tsSeconds = Math.floor(Date.now() / 1000),
}) {
  const ts = String(tsSeconds);
  const manifest = `id:${paymentId};request-id:${requestId};ts:${ts};`;
  const hash = crypto.createHmac('sha256', secret).update(manifest).digest('hex');
  return { 'x-signature': `ts=${ts},v1=${hash}`, 'x-request-id': requestId };
}

// ─── Fake de tabelas do Supabase ─────────────────────────────────────
// Implementa os operadores do PostgREST que o código realmente usa. Um
// operador não previsto LANÇA em vez de ser ignorado: se um handler passar a
// filtrar de outro jeito, o teste quebra alto em vez de continuar verde
// afirmando sobre um filtro que o fake silenciosamente descartou.

function matchOperator(row, column, operator, rawValue) {
  const value = String(rawValue);
  const actual = row[column];

  switch (operator) {
    case 'eq':
      return String(actual) === value;
    case 'neq':
      return String(actual) !== value;
    case 'is':
      if (value === 'null') return actual === null || actual === undefined;
      if (value === 'false') return actual === false;
      if (value === 'true') return actual === true;
      throw new Error(`fake supabase: valor não suportado em is.${value}`);
    case 'in':
      return value
        .replace(/^\(|\)$/g, '')
        .split(',')
        .includes(String(actual));
    // Busca sem caixa de lib/coupons.js (pedido antigo gravado como
    // "Ana@Ex.com"): `%` e `_` são curingas, `\` escapa.
    case 'ilike': {
      let pattern = '';
      for (let i = 0; i < value.length; i += 1) {
        const char = value[i];
        if (char === '\\' && i + 1 < value.length) {
          i += 1;
          pattern += value[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        } else if (char === '%') pattern += '.*';
        else if (char === '_') pattern += '.';
        else pattern += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      }
      return new RegExp(`^${pattern}$`, 'i').test(String(actual ?? ''));
    }
    // Faixas de data (relatórios do painel): datas ISO comparam bem como
    // texto; números comparam como número.
    case 'gte':
    case 'lte': {
      const isNumber = typeof actual === 'number' && !Number.isNaN(Number(value));
      const a = isNumber ? actual : String(actual ?? '');
      const b = isNumber ? Number(value) : value;
      return operator === 'gte' ? a >= b : a <= b;
    }
    default:
      throw new Error(`fake supabase: operador não suportado "${operator}"`);
  }
}

/** Filtros de listTableRows/getTableRow: [{ column, operator, value }]. */
function matchListFilters(row, filters = []) {
  return filters.every((filter) => {
    if (!filter?.column || filter.value === undefined || filter.value === null) return true;
    return matchOperator(row, filter.column, String(filter.operator || 'eq'), filter.value);
  });
}

/** Filtros de updateTable: objeto plano { coluna: 'op.valor' }. */
function matchUpdateFilters(row, filters = {}) {
  return Object.entries(filters).every(([column, spec]) => {
    const raw = String(spec);
    // `or=(col.op.valor,col.op.valor)` do PostgREST. Só a forma simples, sem
    // vírgula dentro do valor (o `in.(a,b)` dentro de um `or` lança).
    if (column === 'or') {
      const inner = raw.replace(/^\(|\)$/g, '');
      if (inner.includes('(')) throw new Error(`fake supabase: or aninhado não suportado "${raw}"`);
      return inner.split(',').some((clause) => {
        const [col, operator, ...rest] = clause.split('.');
        if (!col || !operator)
          throw new Error(`fake supabase: cláusula de or inválida "${clause}"`);
        return matchOperator(row, col, operator, rest.join('.'));
      });
    }
    const separator = raw.indexOf('.');
    if (separator < 0) throw new Error(`fake supabase: filtro sem operador "${column}=${raw}"`);
    return matchOperator(row, column, raw.slice(0, separator), raw.slice(separator + 1));
  });
}

/**
 * Aplica o `select` como o PostgREST: só as colunas pedidas voltam, e coluna
 * pedida que a linha não tem volta `null` (M1 da revisão de 12/12/2026).
 *
 * Antes o fake devolvia a linha inteira, e um handler que esquecia uma coluna
 * no `select` (o `payment_id` do pedido, no webhook) lia o valor do fake e
 * passava no teste — em produção, o campo vinha `undefined`.
 *
 * Fica de fora o que o fake não modela: `*` e recursos embutidos `tabela(...)`
 * devolvem a linha inteira. `alias:coluna` e `coluna::tipo` são aceitos.
 */
function projectRow(row, select) {
  if (typeof select !== 'string' || !select.trim() || /[*(]/.test(select)) {
    return { ...row };
  }
  const projected = {};
  for (const field of select.split(',')) {
    const trimmed = field.trim();
    if (!trimmed) continue;
    const match = /^(?:(\w+):)?(\w+)(?:::\w+)?$/.exec(trimmed);
    if (!match) throw new Error(`fake supabase: coluna de select não suportada "${trimmed}"`);
    const [, alias, column] = match;
    projected[alias || column] = row[column] === undefined ? null : row[column];
  }
  return projected;
}

/**
 * Banco em memória com as poucas tabelas do caminho do dinheiro.
 *
 * Reproduz quatro comportamentos do Postgres que SÃO o controle sob teste:
 *  • UPDATE condicional devolve as linhas AFETADAS (`Prefer: return=representation`),
 *    então 0 linhas ⇒ "outro processo venceu a corrida" — é assim que
 *    webhook.js decide `isFirstApproval` e download.js decide o uso único;
 *  • `download_tokens` tem UNIQUE(order_id, product_id) (migration
 *    phase5_payment_hardening) e viola com 23505/409;
 *  • o filtro é aplicado de verdade, então um handler que "esquecer" a guarda
 *    de pedido em aberto passa a sobrescrever o pedido e o teste acusa;
 *  • o `select` é respeitado (`projectRow`): coluna fora da lista não volta,
 *    então um handler que lê campo que não pediu falha aqui como em produção.
 */
export function createSupabaseStore(initial = {}) {
  const state = {
    orders: [],
    order_items: [],
    download_tokens: [],
    products: [],
    download_logs: [],
    // Contador individual das RPCs de cupom (migration 20261031010000).
    coupon_customer_usage: [],
    // Tabelas extras declaradas pelo teste (ex.: `coupons` no checkout).
    //
    // A lista era FIXA, e o efeito colateral foi caro: um handler que tocasse
    // qualquer outra tabela estourava "tabela desconhecida" dentro do try/catch
    // do handler, virava um 500 genérico, e um teste que tolerasse "pedido não
    // gravado" passava sem exercitar nada. Foi exatamente o que aconteceu em
    // handlers/__tests__/checkout-money.test.js antes do assert duro.
    ...Object.fromEntries(
      Object.entries(initial).map(([name, rows]) => [
        name,
        (Array.isArray(rows) ? rows : []).map((row) => ({ ...row })),
      ]),
    ),
  };

  function table(name) {
    if (!state[name]) throw new Error(`fake supabase: tabela desconhecida "${name}"`);
    return state[name];
  }

  const listTableRows = vi.fn(async (name, options = {}) =>
    table(name)
      .filter((row) => matchListFilters(row, options.filters))
      .map((row) => projectRow(row, options.select)),
  );

  const getTableRow = vi.fn(async (name, options = {}) => {
    const rows = await listTableRows(name, options);
    return rows[0] || null;
  });

  const insertIntoTable = vi.fn(async (name, rows) => {
    const incoming = (Array.isArray(rows) ? rows : [rows]).map((row) => ({ ...row }));

    if (name === 'download_tokens') {
      const collides = incoming.some((row) =>
        table(name).some(
          (existing) =>
            String(existing.order_id) === String(row.order_id) &&
            String(existing.product_id) === String(row.product_id),
        ),
      );
      if (collides) {
        // Mesma forma do erro que lib/supabase.js constrói a partir do 409 do
        // PostgREST — é nela que webhook.js/verify-payment.js decidem tratar a
        // colisão como "corrida vencida por outro processo".
        const error = new Error('duplicate key value violates unique constraint');
        error.statusCode = 409;
        error.details = { code: '23505' };
        throw error;
      }
    }

    table(name).push(...incoming);
    return incoming;
  });

  /**
   * `upsert` com a semântica REAL do PostgREST, incluindo a diferença entre
   * `merge-duplicates` e `ignore-duplicates` (§2.3.a).
   *
   * A distinção não é cosmética em `download_tokens`: com `merge`, um segundo
   * verify-payment reescreveria o `token` de um link já enviado por e-mail E
   * devolveria `used: false` para um token já consumido, reabrindo o produto
   * pago. É por isso que o harness modela os dois — um stub que sempre insere
   * deixaria essa regressão passar sem barulho.
   */
  const upsertIntoTable = vi.fn(async (name, rows, onConflict, options = {}) => {
    const resolution = options.resolution || 'merge-duplicates';
    const chaves = String(onConflict || '')
      .split(',')
      .map((coluna) => coluna.trim())
      .filter(Boolean);
    const incoming = (Array.isArray(rows) ? rows : [rows]).map((row) => ({ ...row }));
    const persistidas = [];

    for (const row of incoming) {
      const existente = chaves.length
        ? table(name).find((linha) =>
            chaves.every((coluna) => String(linha[coluna]) === String(row[coluna])),
          )
        : undefined;

      if (!existente) {
        table(name).push(row);
        persistidas.push({ ...row });
        continue;
      }

      if (resolution === 'merge-duplicates') {
        Object.assign(existente, row);
      }
      persistidas.push({ ...existente });
    }

    return persistidas;
  });

  const updateTable = vi.fn(async (name, filters, payload) => {
    const affected = table(name).filter((row) => matchUpdateFilters(row, filters));
    for (const row of affected) Object.assign(row, payload);
    return affected.map((row) => ({ ...row }));
  });

  // ── RPCs de cupom: espelho de 20261213010000_coupon_reservation_hardening ──
  // Mesmas regras do SQL (ativo, datas, teto global, teto individual efetivo,
  // "primeira compra" revalidada), sem o lock — o fake é sequencial.

  function customerUsageRow(couponId, customerKey) {
    let row = table('coupon_customer_usage').find(
      (entry) => String(entry.coupon_id) === String(couponId) && entry.customer_key === customerKey,
    );
    if (!row) {
      row = { coupon_id: couponId, customer_key: customerKey, used_count: 0 };
      table('coupon_customer_usage').push(row);
    }
    return row;
  }

  function incrementCouponUsage({ p_coupon_id: couponId, p_customer_key: customerKey }) {
    const coupon = table('coupons').find((row) => String(row.id) === String(couponId));
    const now = Date.now();
    if (
      !coupon ||
      coupon.active === false ||
      (coupon.valid_from && Date.parse(coupon.valid_from) > now) ||
      (coupon.valid_until && Date.parse(coupon.valid_until) < now) ||
      (coupon.max_uses !== null &&
        coupon.max_uses !== undefined &&
        Number(coupon.used_count || 0) >= Number(coupon.max_uses))
    ) {
      return null;
    }

    const perCustomerLimit =
      coupon.max_uses_per_customer ?? (coupon.audience === 'new_customers' ? 1 : null);
    if (perCustomerLimit !== null || coupon.audience === 'purchase_milestone') {
      if (!String(customerKey || '').trim()) return null;
      const usage = customerUsageRow(coupon.id, customerKey);
      if (perCustomerLimit !== null && usage.used_count >= perCustomerLimit) return null;

      if (['purchase_milestone', 'new_customers'].includes(coupon.audience)) {
        const uuid = /^user:([0-9a-fA-F-]{36})$/.exec(customerKey)?.[1];
        if (!uuid) return null;
        const approved = table('orders').filter((order) => order.payment_status === 'approved');
        if (coupon.audience === 'purchase_milestone') {
          const earned = Math.floor(
            approved.filter((order) => order.customer_id === uuid).length /
              Math.max(Number(coupon.purchases_required) || 1, 1),
          );
          if (usage.used_count >= earned) return null;
        } else {
          const email = (state.profiles || [])
            .find((profile) => profile.id === uuid)
            ?.email?.toLowerCase();
          const hasPurchase = approved.some(
            (order) =>
              order.customer_id === uuid ||
              (email && String(order.customer_email || '').toLowerCase() === email),
          );
          if (hasPurchase) return null;
        }
      }
      usage.used_count += 1;
    }

    coupon.used_count = Number(coupon.used_count || 0) + 1;
    return coupon.used_count;
  }

  function decrementCouponUsage({ p_coupon_id: couponId, p_customer_key: customerKey }) {
    const coupon = table('coupons').find((row) => String(row.id) === String(couponId));
    if (!coupon) return null;
    coupon.used_count = Math.max(0, Number(coupon.used_count || 0) - 1);
    if (customerKey) {
      const usage = table('coupon_customer_usage').find(
        (entry) =>
          String(entry.coupon_id) === String(couponId) && entry.customer_key === customerKey,
      );
      if (usage) usage.used_count = Math.max(0, usage.used_count - 1);
    }
    return coupon.used_count;
  }

  const supabaseRequest = vi.fn(async (path, options = {}) => {
    const payload = options.body ? JSON.parse(options.body) : {};

    if (path === 'rpc/increment_coupon_usage') {
      return incrementCouponUsage(payload);
    }

    if (path === 'rpc/decrement_coupon_usage') {
      return decrementCouponUsage(payload);
    }

    if (path === 'rpc/release_coupon_reservation') {
      const order = table('orders').find(
        (row) =>
          String(row.id) === String(payload.p_order_id) &&
          row.coupon_code &&
          !row.coupon_released_at &&
          ['pending', 'rejected', 'cancelled'].includes(row.payment_status),
      );
      if (!order) return false;

      // Pelo id; o código só para pedido gravado sem `coupon_id`. Sem cupom, o
      // pedido NÃO é marcado (B13).
      const coupon =
        order.coupon_id !== null && order.coupon_id !== undefined
          ? table('coupons').find((row) => String(row.id) === String(order.coupon_id))
          : table('coupons').find((row) => row.code === order.coupon_code);
      if (!coupon) return false;

      order.coupon_released_at = '2026-10-26T00:00:00.000Z';
      decrementCouponUsage({ p_coupon_id: coupon.id, p_customer_key: order.coupon_customer_key });
      return true;
    }

    throw new Error('fake supabase: RPC não suportada');
  });

  return {
    state,
    // Formato de `serviceRoleHelpers` — é o namespace que os handlers do
    // caminho do dinheiro importam (bypassa RLS por desenho).
    serviceRoleHelpers: {
      getTableRow,
      listTableRows,
      insertIntoTable,
      updateTable,
      upsertIntoTable,
    },
    spies: {
      getTableRow,
      listTableRows,
      insertIntoTable,
      updateTable,
      upsertIntoTable,
      supabaseRequest,
    },
    /** Linhas de uma tabela, cópia — para afirmar sobre o estado final. */
    rows: (name) => table(name).map((row) => ({ ...row })),
    /** Chamadas de um spy restritas a uma tabela. */
    callsFor(spy, name) {
      return spy.mock.calls.filter((args) => args[0] === name);
    },
  };
}

/** Mock de lib/supabase.js apoiado num store — configurado, nunca vazio. */
export function installSupabaseMock(store) {
  // Constantes e o helper de lotes são lógica pura (recebem a função de
  // listagem por parâmetro): vêm do módulo real e passam pelo store.
  const { MAX_PAGED_ROWS, PAGE_SIZE, listTableRowsInChunks } = requireCjs('../../lib/supabase');
  return installModuleMock('../../lib/supabase', {
    MAX_PAGED_ROWS,
    PAGE_SIZE,
    listTableRowsInChunks,
    getSupabaseConfig: () => ({
      url: 'https://projeto-teste.supabase.co',
      anonKey: 'anon-de-teste',
      serviceRoleKey: 'service-role-de-teste',
      storageBucket: '',
    }),
    serviceRoleHelpers: store.serviceRoleHelpers,
    supabaseRequest: store.spies.supabaseRequest,
    ...store.serviceRoleHelpers,
  });
}

/** Mock de lib/security-logger.js; devolve os spies para asserção. */
export function installSecurityLoggerMock() {
  const recordSecurityEvent = vi.fn(async () => {});
  const extractClientIp = vi.fn(() => '203.0.113.7');
  installModuleMock('../../lib/security-logger', { recordSecurityEvent, extractClientIp });
  return { recordSecurityEvent, extractClientIp };
}

/**
 * Duplo do pacote `mercadopago`.
 *
 * Injetado no lugar do SDK real para que lib/mercadopago-config.js continue
 * sendo o módulo VERDADEIRO nos testes de webhook — é lá que moram o HMAC e a
 * janela de frescor (P1-5), que são controles sob teste e não podem ser
 * substituídos por um `() => true`.
 */
export function installMercadoPagoSdkMock({ payment = null, searchResults = [] } = {}) {
  const get = vi.fn(async () => payment);
  const search = vi.fn(async () => ({ results: searchResults }));

  class FakePayment {
    constructor(client) {
      this.client = client;
    }
    get(args) {
      return get(args);
    }
    search(args) {
      return search(args);
    }
  }

  installModuleMock('mercadopago', {
    MercadoPagoConfig: class FakeConfig {
      constructor(options) {
        this.options = options;
      }
    },
    Payment: FakePayment,
    Preference: class FakePreference {},
  });

  return { get, search };
}

/**
 * Rate limit sempre liberado: o gate tem testes próprios em lib/__tests__.
 *
 * PARCIAL, e não um módulo inventado: o `RATE_LIMITS` real continua valendo.
 * A versão anterior devolvia um objeto com um único preset escrito à mão
 * (`verifyPayment`), então um handler que lesse qualquer outro recebia
 * `undefined` — o mock passava mesmo assim, porque o duplo ignora os
 * argumentos. Resultado: um preset com nome errado passava despercebido no
 * teste e só falharia em produção, onde `enforceRateLimit(req, res, undefined)`
 * cai no bucket 'default'. Com o módulo real, o preset citado pelo handler
 * precisa existir de verdade.
 */
export function installRateLimitPassthrough() {
  const enforceRateLimit = vi.fn(async () => ({ blocked: false, failOpen: false }));
  installPartialMock('../../lib/rate-limit', { enforceRateLimit });
  return enforceRateLimit;
}
