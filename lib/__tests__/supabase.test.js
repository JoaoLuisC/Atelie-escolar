import { createRequire } from 'node:module';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ════════════════════════════════════════════════════════════════════
// `lib/supabase.js` — item P4.1.
//
// É o cliente compartilhado por todos os handlers, e o que ele decide não é
// "como falar com o banco": é COM QUAL CHAVE. O default de `useServiceRole` é
// `false` de propósito — defesa em profundidade —, e handler novo só enxerga
// dado privado se importar de `serviceRoleHelpers` explicitamente. Um default
// invertido aqui abriria RLS em 44 handlers de uma vez, sem uma linha de diff
// em nenhum deles.
//
// O outro controle é o TETO DE TEMPO: sem ele, um Postgres lento consome o
// orçamento inteiro da função serverless e a requisição morre sem resposta.
// ════════════════════════════════════════════════════════════════════

const requireCjs = createRequire(import.meta.url);
const {
  getSupabaseConfig,
  getTableRow,
  insertIntoTable,
  listTableRows,
  listTableRowsInChunks,
  MAX_PAGED_ROWS,
  PAGE_SIZE,
  serviceRoleHelpers,
  supabaseRequest,
  updateTable,
  deleteFromTable,
} = requireCjs('../supabase.js');

function json(body, status = 200, contentType = 'application/json') {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => contentType },
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

/** Query string da n-ésima chamada. */
function paramsDa(indice = 0) {
  return new URL(String(globalThis.fetch.mock.calls[indice][0])).searchParams;
}

function initDa(indice = 0) {
  return globalThis.fetch.mock.calls[indice][1];
}

describe('lib/supabase', () => {
  let ambienteOriginal;

  beforeEach(() => {
    ambienteOriginal = { ...process.env };
    process.env.SUPABASE_URL = 'https://stub.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'chave-anon';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'chave-service';
    process.env.SUPABASE_STORAGE_BUCKET = 'product_files';

    globalThis.fetch = vi.fn(async () => json([]));
  });

  afterEach(() => {
    process.env = ambienteOriginal;
    vi.restoreAllMocks();
  });

  describe('getSupabaseConfig', () => {
    it('exige url, anon E service role — os três', () => {
      expect(getSupabaseConfig()).toMatchObject({ url: 'https://stub.supabase.co' });

      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      expect(getSupabaseConfig()).toBeNull();
    });

    it('bucket ausente não invalida a configuração', () => {
      delete process.env.SUPABASE_STORAGE_BUCKET;
      expect(getSupabaseConfig()).not.toBeNull();
      expect(getSupabaseConfig().storageBucket).toBe('');
    });
  });

  describe('escolha de chave (defesa em profundidade)', () => {
    it('o default é ANON, não service role', async () => {
      await listTableRows('products', { select: 'id' });
      expect(initDa().headers.apikey).toBe('chave-anon');
    });

    it('`serviceRoleHelpers` é o caminho EXPLÍCITO para bypassar RLS', async () => {
      await serviceRoleHelpers.listTableRows('orders', { select: 'id' });
      expect(initDa().headers.apikey).toBe('chave-service');
    });

    it('todos os helpers de service role usam a chave privilegiada', async () => {
      const chamadas = [
        () => serviceRoleHelpers.getTableRow('orders', { select: 'id' }),
        () => serviceRoleHelpers.insertIntoTable('orders', { id: 1 }),
        () => serviceRoleHelpers.updateTable('orders', { id: 'eq.1' }, { status: 'x' }),
        () => serviceRoleHelpers.deleteFromTable('orders', { id: 'eq.1' }),
        () => serviceRoleHelpers.upsertIntoTable('orders', [{ id: 1 }], 'id'),
      ];

      for (const chamada of chamadas) {
        globalThis.fetch.mockClear();
        await chamada();
        expect(initDa().headers.apikey).toBe('chave-service');
      }
    });

    it('sem configuração, falha antes de tocar a rede', async () => {
      delete process.env.SUPABASE_URL;
      await expect(supabaseRequest('products')).rejects.toThrow(/not configured/i);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });
  });

  describe('construção da query', () => {
    it('monta select, filtros, ordem e limite', async () => {
      await listTableRows('orders', {
        select: 'id,total',
        filters: [
          { column: 'payment_status', value: 'approved' },
          { column: 'created_at', operator: 'gte', value: '2026-01-01' },
        ],
        orderBy: 'created_at',
        ascending: false,
        limit: 10,
        offset: 5,
      });

      const params = paramsDa();
      expect(params.get('select')).toBe('id,total');
      expect(params.get('payment_status')).toBe('eq.approved');
      expect(params.get('created_at')).toBe('gte.2026-01-01');
      expect(params.get('order')).toBe('created_at.desc');
      expect(params.get('limit')).toBe('10');
      expect(params.get('offset')).toBe('5');
    });

    it('filtro com valor nulo/indefinido é IGNORADO, não vira `eq.null`', async () => {
      // Um filtro que some silenciosamente é perigoso — mas `eq.undefined`
      // seria pior: casaria zero linhas e a tela apareceria vazia sem erro. O
      // comentário de `validation/payment.schemas.js` já registra esse
      // comportamento como algo em que os chamadores confiam.
      await listTableRows('products', {
        select: 'id',
        filters: [
          { column: 'id', value: undefined },
          { column: 'slug', value: null },
          { column: 'active', value: true },
        ],
      });

      const params = paramsDa();
      expect(params.has('id')).toBe(false);
      expect(params.has('slug')).toBe(false);
      expect(params.get('active')).toBe('eq.true');
    });

    it('G7: dois filtros na MESMA coluna chegam os dois (intervalo de datas)', async () => {
      // Com `searchParams.set`, o segundo filtro apagava o primeiro: o recorte
      // "de 01/11 até 01/12" virava "antes de 01/12" — o histórico inteiro.
      await listTableRows('orders', {
        select: 'id',
        filters: [
          { column: 'created_at', operator: 'gte', value: '2026-11-01' },
          { column: 'created_at', operator: 'lt', value: '2026-12-01' },
        ],
      });

      expect(paramsDa().getAll('created_at')).toEqual(['gte.2026-11-01', 'lt.2026-12-01']);
    });

    it('sem limit, nenhum limit é emitido — é o chamador que decide', async () => {
      // Quem não passa `limit` recebe o que o `max_rows` do PostgREST deixar
      // (1000), e o corte é silencioso. Por isso toda listagem que pode passar
      // de mil linhas passa um `limit` — e acima de 1000 ela é paginada (G8).
      await listTableRows('orders', { select: 'id' });
      expect(paramsDa().has('limit')).toBe(false);
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });
  });

  describe('paginação acima de uma página (G8)', () => {
    /** PostgREST com `total` linhas: honra limit/offset e corta em 1000. */
    function tabelaCom(total) {
      globalThis.fetch = vi.fn(async (url) => {
        const params = new URL(String(url)).searchParams;
        const offset = Number(params.get('offset') || 0);
        const limite = Math.min(Number(params.get('limit') || Infinity), 1000);
        const fim = Math.min(total, offset + limite);
        const linhas = [];
        for (let i = offset; i < fim; i += 1) linhas.push({ id: i });
        return json(linhas);
      });
    }

    it('limit de até uma página continua sendo UMA requisição', async () => {
      tabelaCom(5000);
      const linhas = await listTableRows('orders', { select: 'id', limit: PAGE_SIZE });

      expect(linhas).toHaveLength(1000);
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      expect(paramsDa().has('offset')).toBe(false);
    });

    it('limit 20000 com 2500 linhas traz as 2500, em páginas com offset', async () => {
      // Antes: uma requisição com `limit=20000`, o PostgREST devolvia 1000 e
      // ninguém percebia.
      tabelaCom(2500);
      const linhas = await listTableRows('orders', {
        select: 'id',
        orderBy: 'created_at',
        ascending: false,
        limit: 20000,
      });

      expect(linhas).toHaveLength(2500);
      expect(new Set(linhas.map((linha) => linha.id)).size).toBe(2500);
      expect(globalThis.fetch).toHaveBeenCalledTimes(3);
      expect([0, 1, 2].map((i) => paramsDa(i).get('offset'))).toEqual(['0', '1000', '2000']);
      expect([0, 1, 2].map((i) => paramsDa(i).get('limit'))).toEqual(['1000', '1000', '1000']);
    });

    it('a ordem desempata pela chave estável — `created_at` repetido não pula linha', async () => {
      tabelaCom(1500);
      await listTableRows('orders', {
        select: 'id',
        orderBy: 'created_at',
        ascending: false,
        limit: 5000,
      });
      expect(paramsDa(0).get('order')).toBe('created_at.desc,id.desc');

      globalThis.fetch.mockClear();
      await listTableRows('orders', { select: 'id', limit: 5000 });
      expect(paramsDa(0).get('order')).toBe('id.asc');

      globalThis.fetch.mockClear();
      await listTableRows('settings', { select: 'key', limit: 5000, stableKey: 'key' });
      expect(paramsDa(0).get('order')).toBe('key.asc');
    });

    it('para no limite pedido, mesmo que a tabela tenha mais', async () => {
      tabelaCom(5000);
      const linhas = await listTableRows('orders', { select: 'id', limit: 1500 });

      expect(linhas).toHaveLength(1500);
      expect(paramsDa(1).get('limit')).toBe('500');
    });

    it('respeita o offset do chamador', async () => {
      tabelaCom(5000);
      await listTableRows('orders', { select: 'id', limit: 1200, offset: 300 });

      expect(paramsDa(0).get('offset')).toBe('300');
      expect(paramsDa(1).get('offset')).toBe('1300');
    });

    it(`nenhuma chamada passa de MAX_PAGED_ROWS (${MAX_PAGED_ROWS}), por maior que seja o limit`, async () => {
      tabelaCom(MAX_PAGED_ROWS + 3000);
      const linhas = await listTableRows('orders', { select: 'id', limit: 10_000_000 });

      expect(linhas).toHaveLength(MAX_PAGED_ROWS);
    });
  });

  describe('listTableRowsInChunks (G9/M27)', () => {
    const ids = (n) => Array.from({ length: n }, (_, i) => `id-${i}`);

    it('quebra o `in.(...)` em lotes de 100 — a lista inteira estourava a URL', async () => {
      await listTableRowsInChunks(
        serviceRoleHelpers.listTableRows,
        'order_items',
        'order_id',
        ids(250),
        {
          select: 'order_id',
        },
      );

      expect(globalThis.fetch).toHaveBeenCalledTimes(3);
      const tamanhos = globalThis.fetch.mock.calls.map(([url]) => {
        const filtro = new URL(String(url)).searchParams.get('order_id');
        return filtro.slice('in.('.length, -1).split(',').length;
      });
      expect(tamanhos).toEqual([100, 100, 50]);
      expect(initDa().headers.apikey).toBe('chave-service');
    });

    it('junta as linhas dos lotes, na ordem dos lotes, e mantém os outros filtros', async () => {
      globalThis.fetch = vi.fn(async (url) => {
        const filtro = new URL(String(url)).searchParams.get('product_id');
        return json(
          filtro
            .slice(4, -1)
            .split(',')
            .map((id) => ({ id })),
        );
      });

      const linhas = await listTableRowsInChunks(listTableRows, 'products', 'product_id', ids(5), {
        select: 'id',
        filters: [{ column: 'active', value: true }],
        chunkSize: 2,
      });

      expect(linhas.map((linha) => linha.id)).toEqual(ids(5));
      expect(paramsDa().get('active')).toBe('eq.true');
    });

    it('descarta repetidos e vazios; sem ids, não chama a rede', async () => {
      await listTableRowsInChunks(listTableRows, 'orders', 'id', ['a', 'a', ' ', null, 'b']);
      expect(paramsDa().get('id')).toBe('in.(a,b)');

      globalThis.fetch.mockClear();
      expect(await listTableRowsInChunks(listTableRows, 'orders', 'id', [])).toEqual([]);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it('cada lote é paginado quando o limit passa de uma página', async () => {
      globalThis.fetch = vi.fn(async (url) => {
        const offset = Number(new URL(String(url)).searchParams.get('offset') || 0);
        return json(
          offset === 0 ? Array.from({ length: 1000 }, (_, i) => ({ id: i })) : [{ id: 'x' }],
        );
      });

      const linhas = await listTableRowsInChunks(listTableRows, 'order_items', 'order_id', ['o1'], {
        limit: 50000,
      });

      expect(linhas).toHaveLength(1001);
      expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    });
  });

  describe('getTableRow', () => {
    it('devolve a primeira linha', async () => {
      globalThis.fetch = vi.fn(async () => json([{ id: 1 }, { id: 2 }]));
      expect(await getTableRow('products', { select: 'id' })).toEqual({ id: 1 });
    });

    it('devolve null quando não há linha', async () => {
      globalThis.fetch = vi.fn(async () => json([]));
      expect(await getTableRow('products', { select: 'id' })).toBeNull();
    });
  });

  describe('escrita', () => {
    it('insert pede a representação de volta', async () => {
      await insertIntoTable('orders', { id: 1 });
      expect(initDa().method).toBe('POST');
      expect(initDa().headers.Prefer).toContain('return=representation');
    });

    it('update usa PATCH com os filtros na query string', async () => {
      await updateTable('orders', { id: 'eq.7' }, { status: 'completed' });
      expect(initDa().method).toBe('PATCH');
      expect(paramsDa().get('id')).toBe('eq.7');
    });

    it('delete usa DELETE com os filtros na query string', async () => {
      await deleteFromTable('orders', { id: 'eq.7' });
      expect(initDa().method).toBe('DELETE');
      expect(paramsDa().get('id')).toBe('eq.7');
    });
  });

  describe('erro e teto de tempo', () => {
    it('resposta não-ok vira Error com statusCode e detalhes', async () => {
      globalThis.fetch = vi.fn(async () => json({ message: 'coluna inexistente' }, 400));

      await expect(listTableRows('orders', { select: 'nao_existe' })).rejects.toMatchObject({
        message: 'coluna inexistente',
        statusCode: 400,
      });
    });

    it('resposta não-JSON não quebra o parser', async () => {
      globalThis.fetch = vi.fn(async () => json('erro em texto puro', 500, 'text/plain'));
      await expect(listTableRows('orders', { select: 'id' })).rejects.toThrow(/erro em texto puro/);
    });

    it('toda requisição leva um AbortSignal — sem ele a função serverless morre esperando', async () => {
      await listTableRows('products', { select: 'id' });
      expect(initDa().signal).toBeDefined();
    });

    it('timeout vira erro 504, não AbortError cru', async () => {
      // O chamador precisa distinguir "o banco demorou" de "alguém cancelou".
      globalThis.fetch = vi.fn(async () => {
        const err = new Error('abortado');
        err.name = 'TimeoutError';
        throw err;
      });

      await expect(listTableRows('orders', { select: 'id' })).rejects.toMatchObject({
        statusCode: 504,
      });
    });
  });
});
