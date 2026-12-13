const { forEachWithConcurrency } = require('./concurrency');

function getSupabaseConfig() {
  const url = String(process.env.SUPABASE_URL || '').trim();
  const anonKey = String(process.env.SUPABASE_ANON_KEY || '').trim();
  const serviceRoleKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const storageBucket = String(process.env.SUPABASE_STORAGE_BUCKET || '').trim();

  if (!url || !anonKey || !serviceRoleKey) {
    return null;
  }

  return {
    url,
    anonKey,
    serviceRoleKey,
    storageBucket,
  };
}

// ════════════════════════════════════════════════════════════════════
// REMOVIDOS EM 18/08/2026 (§4 do doc de otimização): `getSupabaseRestUrl` e
// `getSupabaseStorageUrl`, ambos com ZERO consumidores em todo o repositório.
//
// O segundo merece a nota: ele montava URL **pública** de objeto do Storage. O
// projeto entrega arquivo pago por URL **assinada** (`lib/storage-signed-url.js`),
// e `handlers/download.js` só aceita `download_url` que resolva para o Storage,
// falhando fechado caso contrário. Deixar uma função de URL pública exportada,
// ao lado da assinada, era o convite para alguém "simplificar" o download um
// dia e publicar o catálogo inteiro. Remover foi ganho de segurança, não de
// linhas.
// ════════════════════════════════════════════════════════════════════

function buildTableQuery({
  select = '*',
  filters = [],
  orderBy,
  ascending = true,
  limit,
  offset,
  tiebreaker,
} = {}) {
  const searchParams = new URLSearchParams();
  searchParams.set('select', select);

  for (const filter of filters) {
    if (!filter || !filter.column) continue;
    const operator = String(filter.operator || 'eq').trim();
    const value = filter.value;

    if (value === undefined || value === null) {
      continue;
    }

    // `append`, não `set`: dois filtros na mesma coluna (`gte` + `lt` de uma
    // janela de datas) são DOIS parâmetros, e o PostgREST aplica os dois. Com
    // `set`, o segundo apagava o primeiro e a janela virava "tudo antes de X"
    // (G7 da revisão de 12/12). `select`, `order`, `limit` e `offset` seguem
    // com `set`: esses são únicos.
    searchParams.append(filter.column, `${operator}.${String(value)}`);
  }

  // Desempate pela chave (`id`) quando a consulta é paginada: sem ele, linhas
  // com o mesmo valor na coluna de ordem podem trocar de lugar entre uma página
  // e outra, e uma aparece duas vezes enquanto outra some.
  const direction = ascending ? 'asc' : 'desc';
  if (orderBy) {
    const extra = tiebreaker && tiebreaker !== orderBy ? `,${tiebreaker}.${direction}` : '';
    searchParams.set('order', `${orderBy}.${direction}${extra}`);
  } else if (tiebreaker) {
    searchParams.set('order', `${tiebreaker}.asc`);
  }

  if (Number.isFinite(limit)) {
    searchParams.set('limit', String(limit));
  }

  if (Number.isFinite(offset)) {
    searchParams.set('offset', String(offset));
  }

  return searchParams;
}

function buildSupabaseHeaders({ useServiceRole = true } = {}) {
  const config = getSupabaseConfig();
  if (!config) {
    throw new Error('Supabase is not configured');
  }

  return {
    apikey: useServiceRole ? config.serviceRoleKey : config.anonKey,
    Authorization: `Bearer ${useServiceRole ? config.serviceRoleKey : config.anonKey}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
}

// Teto de tempo para qualquer chamada ao PostgREST. Sem isto, um Supabase lento
// ou uma conexão pendurada prende a função serverless até o timeout da
// plataforma, consumindo a invocação inteira e travando o checkout/webhook.
const REQUEST_TIMEOUT_MS = Number(process.env.SUPABASE_REQUEST_TIMEOUT_MS || 10_000);

async function supabaseRequest(pathname, options = {}) {
  const config = getSupabaseConfig();
  if (!config) {
    throw new Error('Supabase is not configured');
  }

  const { useServiceRole = false, headers: extraHeaders, signal, ...fetchOptions } = options;
  const url = `${config.url}/rest/v1/${String(pathname || '').replace(/^\/+/, '')}`;

  let response;
  try {
    response = await fetch(url, {
      ...fetchOptions,
      // Um signal explícito do chamador tem precedência; senão, o teto padrão.
      signal: signal || AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        ...buildSupabaseHeaders({ useServiceRole }),
        ...(extraHeaders || {}),
      },
    });
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      const timeoutError = new Error(`Supabase request timed out after ${REQUEST_TIMEOUT_MS}ms`);
      timeoutError.statusCode = 504;
      throw timeoutError;
    }
    throw err;
  }

  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json')
    ? await response.json()
    : await response.text();

  if (!response.ok) {
    const message =
      typeof data === 'string'
        ? data
        : data?.message || data?.error || `Supabase request failed with status ${response.status}`;
    const error = new Error(message);
    error.statusCode = response.status;
    error.details = data;
    throw error;
  }

  return data;
}

// ════════════════════════════════════════════════════════════════════
// PAGINAÇÃO TRANSPARENTE — G8 da revisão de 12/12/2026.
//
// O PostgREST devolve no máximo `max_rows` linhas por requisição
// (supabase/config.toml: 1000, que é também o padrão do Supabase hospedado) e
// corta SEM ERRO. Pedir `limit: 20000` voltava 1000 linhas, e relatório,
// faturamento e cron trabalhavam com um pedaço da tabela achando que era ela
// inteira.
//
// Agora, quando o chamador pede mais que uma página, `listTableRows` busca em
// páginas de PAGE_SIZE (com `offset` e ordem estável, desempatada pela chave)
// até juntar o que foi pedido ou a tabela acabar. Uma página mais curta que o
// pedido é o fim da tabela — por isso PAGE_SIZE não pode passar do `max_rows`
// do projeto: se alguém baixar o `max_rows`, baixe este número junto.
//
// MAX_PAGED_ROWS é o teto de segurança: nenhuma chamada traz mais que isso,
// por maior que seja o `limit`. Quem encosta nele deve tratar o resultado como
// possivelmente cortado (ver `truncated` em handlers/admin/dashboard.js).
//
// Sem `limit`, ou com `limit` de até uma página, nada muda: uma requisição só.
// ════════════════════════════════════════════════════════════════════
const PAGE_SIZE = 1000;
const MAX_PAGED_ROWS = 50_000;

function fetchRows(tableName, queryOptions, useServiceRole) {
  const searchParams = buildTableQuery(queryOptions);
  return supabaseRequest(`${tableName}?${searchParams.toString()}`, {
    method: 'GET',
    useServiceRole,
  });
}

/**
 * @param {string} tableName
 * @param {object} [options]
 * @param {number} [options.limit]       acima de PAGE_SIZE, a busca é paginada
 * @param {string} [options.stableKey]   coluna única de desempate ao paginar (padrão `id`)
 */
async function listTableRows(tableName, options = {}) {
  const { useServiceRole = false, stableKey = 'id', ...queryOptions } = options;
  const { limit } = queryOptions;

  if (!Number.isFinite(limit) || limit <= PAGE_SIZE) {
    return fetchRows(tableName, queryOptions, useServiceRole);
  }

  const wanted = Math.min(Math.floor(limit), MAX_PAGED_ROWS);
  const baseOffset = Number.isFinite(queryOptions.offset) ? queryOptions.offset : 0;
  let rows = [];
  while (rows.length < wanted) {
    const pageLimit = Math.min(PAGE_SIZE, wanted - rows.length);
    const page = await fetchRows(
      tableName,
      {
        ...queryOptions,
        tiebreaker: stableKey,
        limit: pageLimit,
        offset: baseOffset + rows.length,
      },
      useServiceRole,
    );
    const list = Array.isArray(page) ? page : [];
    rows = rows.concat(list);
    if (list.length < pageLimit) break;
  }
  return rows.length > wanted ? rows.slice(0, wanted) : rows;
}

// Ids por lote num filtro `in.(...)`. Um UUID ocupa ~39 bytes na URL (com a
// vírgula codificada); 100 deles dão ~4 KB, folgado abaixo dos 8 KB que muitos
// gateways aceitam. A lista inteira numa requisição só passava de 30 KB com
// mil pedidos e voltava 414/400 (M27).
const IN_CHUNK_SIZE = 100;
const IN_CHUNK_CONCURRENCY = 4;

/**
 * `listFn(table, { ...options, filters: [...filters, column in (lote)] })` para
 * cada lote de `values`, com concorrência limitada, juntando as linhas.
 *
 * Recebe a função de listagem em vez de escolher a chave: quem chama decide se
 * é anon ou service role, do mesmo jeito que em `listTableRows`. Cada lote
 * respeita o `limit` das opções e, acima de uma página, é paginado.
 *
 * @param {Function} listFn   `listTableRows` (anon) ou `serviceRoleHelpers.listTableRows`
 * @param {string} tableName
 * @param {string} column
 * @param {Array<string|number>} values  repetidos e vazios são descartados
 * @param {object} [options]  as mesmas de `listTableRows`, mais `chunkSize`
 */
async function listTableRowsInChunks(listFn, tableName, column, values, options = {}) {
  const { chunkSize = IN_CHUNK_SIZE, filters = [], ...rest } = options;
  const ids = [...new Set((values || []).map((value) => String(value ?? '').trim()))].filter(
    Boolean,
  );
  const size = Math.max(1, Math.floor(Number(chunkSize) || IN_CHUNK_SIZE));
  const chunks = [];
  for (let i = 0; i < ids.length; i += size) chunks.push(ids.slice(i, i + size));

  const results = new Array(chunks.length);
  await forEachWithConcurrency(chunks, IN_CHUNK_CONCURRENCY, async (chunk, index) => {
    const rows = await listFn(tableName, {
      ...rest,
      filters: [...filters, { column, operator: 'in', value: `(${chunk.join(',')})` }],
    });
    results[index] = Array.isArray(rows) ? rows : [];
  });
  return results.flat();
}

async function getTableRow(tableName, options = {}) {
  const rows = await listTableRows(tableName, { ...options, limit: 1 });
  return Array.isArray(rows) ? rows[0] || null : null;
}

async function insertIntoTable(tableName, rows, { useServiceRole = false } = {}) {
  return supabaseRequest(tableName, {
    method: 'POST',
    useServiceRole,
    headers: {
      Prefer: 'return=representation',
    },
    body: JSON.stringify(rows),
  });
}

/**
 * INSERT com tratamento de conflito, em LOTE.
 *
 * ⚠️ `resolution` NÃO é detalhe: com `merge-duplicates` (o padrão do
 * PostgREST) a linha existente é ATUALIZADA com todas as colunas enviadas. Em
 * `download_tokens` isso reescreveria o `token` de um link já enviado por
 * e-mail e — pior — devolveria `used: false` para um token JÁ CONSUMIDO,
 * transformando o download de uso único em reutilizável. Ali o correto é
 * `ignore-duplicates`. Ver §2.3.a do doc de otimização e
 * `handlers/__tests__/download-single-use.test.js`.
 *
 * @param {string} tableName
 * @param {object|object[]} rows
 * @param {string} [onConflict]  colunas da constraint, ex.: 'order_id,product_id'
 * @param {object} [options]
 * @param {boolean} [options.useServiceRole=false]
 * @param {'merge-duplicates'|'ignore-duplicates'} [options.resolution='merge-duplicates']
 */
async function upsertIntoTable(
  tableName,
  rows,
  onConflict,
  { useServiceRole = false, resolution = 'merge-duplicates' } = {},
) {
  const searchParams = new URLSearchParams();
  if (onConflict) {
    searchParams.set('on_conflict', onConflict);
  }

  return supabaseRequest(
    `${tableName}${searchParams.toString() ? `?${searchParams.toString()}` : ''}`,
    {
      method: 'POST',
      useServiceRole,
      headers: {
        Prefer: `return=representation,resolution=${resolution}`,
      },
      body: JSON.stringify(rows),
    },
  );
}

async function updateTable(tableName, filters, payload, { useServiceRole = false } = {}) {
  const searchParams = new URLSearchParams(filters || {});
  return supabaseRequest(`${tableName}?${searchParams.toString()}`, {
    method: 'PATCH',
    useServiceRole,
    headers: {
      Prefer: 'return=representation',
    },
    body: JSON.stringify(payload),
  });
}

async function deleteFromTable(tableName, filters = {}, { useServiceRole = false } = {}) {
  const searchParams = new URLSearchParams(filters || {});
  return supabaseRequest(`${tableName}?${searchParams.toString()}`, {
    method: 'DELETE',
    useServiceRole,
    headers: {
      Prefer: 'return=representation',
    },
  });
}

// Wrappers explícitos para handlers que precisam bypassar RLS (admin, webhook, downloads).
// O default das helpers acima é anon, garantindo defesa em profundidade: handlers novos só
// veem dados privados se importarem deste namespace.
const serviceRoleHelpers = {
  listTableRows: (table, options = {}) =>
    listTableRows(table, { ...options, useServiceRole: true }),
  getTableRow: (table, options = {}) => getTableRow(table, { ...options, useServiceRole: true }),
  insertIntoTable: (table, rows) => insertIntoTable(table, rows, { useServiceRole: true }),
  // As opções do chamador são REPASSADAS — `resolution` decide se um conflito
  // atualiza a linha existente ou a preserva, e em `download_tokens` a
  // diferença é entre manter um link de download válido e invalidá-lo (ver
  // §2.3.a). Engolir o 4º argumento aqui tornaria a escolha silenciosamente
  // inerte, que é a pior forma de um parâmetro de segurança falhar.
  upsertIntoTable: (table, rows, onConflict, options = {}) =>
    upsertIntoTable(table, rows, onConflict, { ...options, useServiceRole: true }),
  updateTable: (table, filters, payload) =>
    updateTable(table, filters, payload, { useServiceRole: true }),
  deleteFromTable: (table, filters = {}) =>
    deleteFromTable(table, filters, { useServiceRole: true }),
};

// `buildTableQuery` e `buildSupabaseHeaders` continuam existindo e são usados
// aqui dentro (por `listTableRows` e `supabaseRequest`), mas deixaram de ser
// superfície pública: ninguém os importava, e export sem consumidor é convite a
// montar consulta por fora das helpers que já aplicam RLS e teto de tempo.
module.exports = {
  MAX_PAGED_ROWS,
  PAGE_SIZE,
  deleteFromTable,
  getSupabaseConfig,
  getTableRow,
  insertIntoTable,
  listTableRows,
  listTableRowsInChunks,
  serviceRoleHelpers,
  supabaseRequest,
  upsertIntoTable,
  updateTable,
};
