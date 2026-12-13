import { createRequire } from 'node:module';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ════════════════════════════════════════════════════════════════════
// `lib/customer-segmentation.js` — item P4.1.
//
// É a base dos e-mails automáticos: `inativo_90d` é o alvo da reativação e
// `inativo_180d` é quem NÃO pode receber marketing (regra D7). Uma tag errada
// aqui não quebra tela nenhuma — ela manda e-mail para quem não devia receber,
// que é a falha que custa reputação de domínio.
//
// ⚠️ ACHADO REGISTRADO, NÃO CORRIGIDO: as faixas se SOBREPÕEM. Quem comprou há
// 45 dias recebe `cliente_ativo` E `inativo_30d`; quem comprou há exatamente 90
// recebe `cliente_ativo` E `inativo_90d` — ou seja, um cliente "ativo" entra no
// alvo da reativação. Está fora dos dois documentos que esta rodada executa, e
// mudar faixa é decisão de quem opera a comunicação, não digitação. Os testes
// abaixo TRAVAM o comportamento atual e o deixam visível, que é o passo que
// permite decidir depois com dado na mão.
// ════════════════════════════════════════════════════════════════════

const requireCjs = createRequire(import.meta.url);
const {
  VIP_THRESHOLD,
  buildSegmentationReport,
  computeCustomerTags,
  daysSince,
  loadCustomerHistory,
} = requireCjs('../customer-segmentation.js');

const DIA_MS = 24 * 60 * 60 * 1000;

function haDias(dias) {
  return new Date(Date.now() - dias * DIA_MS).toISOString();
}

/** Histórico mínimo: N pedidos, o mais recente primeiro. */
function historico(pedidos) {
  return {
    orders: pedidos,
    itemsByOrder: new Map(),
    products: new Map(),
  };
}

function pedido({ dias = 10, total = 50 } = {}) {
  return { id: `o-${dias}-${total}`, total_amount: total, completed_at: haDias(dias) };
}

describe('daysSince', () => {
  it('conta dias inteiros para trás', () => {
    expect(daysSince(haDias(10))).toBe(10);
  });

  it('sem data devolve Infinity — nunca 0', () => {
    // 0 significaria "comprou hoje", que é o oposto do que a ausência diz. Com
    // Infinity o cliente cai em `inativo_180d`, que é o lado seguro: sem
    // marketing.
    expect(daysSince(null)).toBe(Infinity);
    expect(daysSince(undefined)).toBe(Infinity);
    expect(daysSince('')).toBe(Infinity);
  });
});

describe('computeCustomerTags', () => {
  it('sem pedido, sem tag — nem sequer "inativo"', () => {
    expect(computeCustomerTags(historico([]))).toEqual([]);
  });

  it('compra recente marca cliente_ativo', () => {
    expect(computeCustomerTags(historico([pedido({ dias: 5 })]))).toContain('cliente_ativo');
  });

  it('dois pedidos marcam cliente_recorrente', () => {
    const tags = computeCustomerTags(
      historico([pedido({ dias: 5, total: 10 }), pedido({ dias: 40, total: 10 })]),
    );
    expect(tags).toContain('cliente_recorrente');
  });

  it('cinco pedidos marcam VIP mesmo com LTV baixo', () => {
    const tags = computeCustomerTags(
      historico(Array.from({ length: 5 }, (_, i) => pedido({ dias: i + 1, total: 1 }))),
    );
    expect(tags).toContain('cliente_vip');
  });

  it('LTV acima do limiar marca VIP com um pedido só', () => {
    const tags = computeCustomerTags(historico([pedido({ dias: 1, total: VIP_THRESHOLD + 1 })]));
    expect(tags).toContain('cliente_vip');
  });

  it('LTV exatamente no limiar NÃO marca VIP (a comparação é estrita)', () => {
    const tags = computeCustomerTags(historico([pedido({ dias: 1, total: VIP_THRESHOLD })]));
    expect(tags).not.toContain('cliente_vip');
  });

  it('180+ dias marca inativo_180d — o corte de marketing da regra D7', () => {
    const tags = computeCustomerTags(historico([pedido({ dias: 200 })]));
    expect(tags).toContain('inativo_180d');
    expect(tags).not.toContain('cliente_ativo');
    expect(tags).not.toContain('inativo_90d');
  });

  it('entre 90 e 179 dias marca inativo_90d — o alvo da reativação', () => {
    const tags = computeCustomerTags(historico([pedido({ dias: 120 })]));
    expect(tags).toContain('inativo_90d');
    expect(tags).not.toContain('inativo_180d');
  });

  it('total ilegível conta como zero e não vira NaN no LTV', () => {
    const tags = computeCustomerTags(
      historico([{ id: 'x', total_amount: 'muito', completed_at: haDias(1) }]),
    );
    expect(tags).toContain('cliente_ativo');
    expect(tags).not.toContain('cliente_vip');
  });

  it('cai para created_at quando não há completed_at', () => {
    const tags = computeCustomerTags(
      historico([{ id: 'x', total_amount: 10, completed_at: null, created_at: haDias(3) }]),
    );
    expect(tags).toContain('cliente_ativo');
  });

  describe('sobreposição de faixas (comportamento ATUAL, registrado)', () => {
    it('45 dias recebe cliente_ativo E inativo_30d ao mesmo tempo', () => {
      const tags = computeCustomerTags(historico([pedido({ dias: 45 })]));
      expect(tags).toContain('cliente_ativo');
      expect(tags).toContain('inativo_30d');
    });

    it('exatamente 90 dias recebe cliente_ativo E inativo_90d', () => {
      // O caso mais incômodo da sobreposição: `inativo_90d` é o alvo do e-mail
      // de reativação com cupom, e este cliente também está marcado como ativo.
      const tags = computeCustomerTags(historico([pedido({ dias: 90 })]));
      expect(tags).toContain('cliente_ativo');
      expect(tags).toContain('inativo_90d');
    });
  });

  describe('tags de categoria', () => {
    it('uma tag por categoria comprada, sem repetição', () => {
      const base = historico([pedido({ dias: 5 })]);
      base.itemsByOrder.set('o1', [{ product_id: 'p1' }, { product_id: 'p2' }]);
      base.products.set('p1', { id: 'p1', category_id: 'c1' });
      base.products.set('p2', { id: 'p2', category_id: 'c1' });

      const tags = computeCustomerTags(base, new Map([['c1', 'alfabetizacao']]));
      expect(tags.filter((t) => t === 'categoria:alfabetizacao')).toHaveLength(1);
    });

    it('produto sem categoria, ou categoria fora do mapa, não gera tag', () => {
      const base = historico([pedido({ dias: 5 })]);
      base.itemsByOrder.set('o1', [{ product_id: 'p1' }, { product_id: 'p3' }]);
      base.products.set('p1', { id: 'p1', category_id: null });
      base.products.set('p3', { id: 'p3', category_id: 'c-desconhecida' });

      const tags = computeCustomerTags(base, new Map([['c1', 'alfabetizacao']]));
      expect(tags.some((t) => t.startsWith('categoria:'))).toBe(false);
    });

    it('sem mapa de categorias, nenhuma tag de categoria é inventada', () => {
      const base = historico([pedido({ dias: 5 })]);
      base.itemsByOrder.set('o1', [{ product_id: 'p1' }]);
      base.products.set('p1', { id: 'p1', category_id: 'c1' });

      expect(computeCustomerTags(base).some((t) => t.startsWith('categoria:'))).toBe(false);
    });
  });
});

describe('loadCustomerHistory', () => {
  let ambienteOriginal;

  beforeEach(() => {
    ambienteOriginal = { ...process.env };
    process.env.SUPABASE_URL = 'https://stub.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service';
  });

  afterEach(() => {
    process.env = ambienteOriginal;
    vi.restoreAllMocks();
  });

  it('sem Supabase configurado devolve histórico vazio, sem lançar', async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    globalThis.fetch = vi.fn();

    const historicoVazio = await loadCustomerHistory('cliente@exemplo.test');
    expect(historicoVazio.orders).toEqual([]);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('filtra por e-mail normalizado e só pedidos aprovados', async () => {
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => [],
      text: async () => '[]',
    }));

    await loadCustomerHistory('Cliente@Exemplo.TEST');

    const params = new URL(String(globalThis.fetch.mock.calls[0][0])).searchParams;
    expect(params.get('customer_email')).toBe('eq.cliente@exemplo.test');
    expect(params.get('payment_status')).toBe('eq.approved');
    expect(Number(params.get('limit'))).toBeGreaterThan(0);
  });

  it('sem pedidos, nem consulta itens nem produtos', async () => {
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => [],
      text: async () => '[]',
    }));

    await loadCustomerHistory('cliente@exemplo.test');
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });
});

// ════════════════════════════════════════════════════════════════════
// Achado B31 (revisão 12/12): o relatório chamava loadCustomerHistory para
// cada inscrito, todos de uma vez — 3 consultas por pessoa, sockets sem teto,
// e uma falha derrubava tudo. Aqui o PostgREST é simulado por tabela, e o
// stub conta quantas chamadas houve e quantas ficaram em voo ao mesmo tempo.
// ════════════════════════════════════════════════════════════════════
describe('buildSegmentationReport · consultas em lote (B31)', () => {
  let ambienteOriginal;
  let emVoo;
  let picoEmVoo;

  /** Lê `in.(...)` com ou sem aspas, como o PostgREST. */
  function valoresDoIn(valor) {
    return String(valor)
      .replace(/^in\.\(|\)$/g, '')
      .split(',')
      .map((v) => v.replace(/^"|"$/g, ''));
  }

  function instalarBanco({ inscritos, pedidos = [], itens = [], produtos = [], falhaSe } = {}) {
    emVoo = 0;
    picoEmVoo = 0;
    globalThis.fetch = vi.fn(async (url) => {
      emVoo += 1;
      picoEmVoo = Math.max(picoEmVoo, emVoo);
      await new Promise((resolve) => setTimeout(resolve, 1));
      emVoo -= 1;

      const endereco = new URL(String(url));
      const tabela = endereco.pathname.split('/').pop();
      const params = endereco.searchParams;
      let linhas = [];
      if (falhaSe?.(tabela, params)) {
        return {
          ok: false,
          status: 500,
          headers: { get: () => 'application/json' },
          json: async () => ({ message: 'falha simulada' }),
        };
      }
      if (tabela === 'email_subscribers') linhas = inscritos;
      if (tabela === 'categories') linhas = [{ id: 'c1', slug: 'alfabetizacao' }];
      if (tabela === 'orders') {
        const emails = valoresDoIn(params.get('customer_email'));
        linhas = pedidos.filter((p) => emails.includes(p.customer_email));
      }
      if (tabela === 'order_items') {
        const ids = valoresDoIn(params.get('order_id'));
        linhas = itens.filter((i) => ids.includes(String(i.order_id)));
      }
      if (tabela === 'products') {
        const ids = valoresDoIn(params.get('id'));
        linhas = produtos.filter((p) => ids.includes(String(p.id)));
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => linhas,
      };
    });
  }

  function inscrito(n) {
    return { id: n, email: `pessoa${n}@exemplo.test`, confirmed: true, unsubscribed_at: null };
  }

  function chamadasA(tabela) {
    return globalThis.fetch.mock.calls.filter(([url]) =>
      new URL(String(url)).pathname.endsWith(`/${tabela}`),
    );
  }

  beforeEach(() => {
    ambienteOriginal = { ...process.env };
    process.env.SUPABASE_URL = 'https://stub.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service';
  });

  afterEach(() => {
    process.env = ambienteOriginal;
    vi.restoreAllMocks();
  });

  it('120 inscritos custam poucas consultas, com concorrência limitada', async () => {
    const inscritos = Array.from({ length: 120 }, (_, i) => inscrito(i + 1));
    instalarBanco({ inscritos });

    const relatorio = await buildSegmentationReport();

    expect(relatorio.subscribers).toHaveLength(120);
    // 50 e-mails por lote: 3 consultas de pedidos, não 120.
    expect(chamadasA('orders')).toHaveLength(3);
    // Sem pedidos, nem itens nem produtos.
    expect(chamadasA('order_items')).toHaveLength(0);
    expect(globalThis.fetch.mock.calls.length).toBeLessThanOrEqual(5);
    expect(picoEmVoo).toBeLessThanOrEqual(4);
    expect(relatorio.incomplete).toBe(false);
  });

  it('agrupa pedidos, itens e categorias por pessoa', async () => {
    const inscritos = [inscrito(1), inscrito(2)];
    const pedidos = [
      {
        id: 'o1',
        customer_email: 'pessoa1@exemplo.test',
        total_amount: 10,
        completed_at: haDias(3),
      },
      {
        id: 'o2',
        customer_email: 'pessoa1@exemplo.test',
        total_amount: 10,
        completed_at: haDias(20),
      },
    ];
    instalarBanco({
      inscritos,
      pedidos,
      itens: [{ order_id: 'o1', product_id: 'p1' }],
      produtos: [{ id: 'p1', category_id: 'c1' }],
    });

    const relatorio = await buildSegmentationReport();
    const porEmail = Object.fromEntries(relatorio.subscribers.map((s) => [s.email, s.tags]));

    expect(porEmail['pessoa1@exemplo.test']).toEqual(
      expect.arrayContaining(['cliente_ativo', 'cliente_recorrente', 'categoria:alfabetizacao']),
    );
    expect(porEmail['pessoa2@exemplo.test']).toEqual([]);
    expect(relatorio.byTag.cliente_recorrente).toBe(1);
  });

  it('e-mail vai entre aspas no in.(...)', async () => {
    instalarBanco({ inscritos: [inscrito(1)] });

    await buildSegmentationReport();

    const [url] = chamadasA('orders')[0];
    expect(new URL(String(url)).searchParams.get('customer_email')).toBe(
      'in.("pessoa1@exemplo.test")',
    );
  });

  it('um lote que falha não derruba o relatório: marca só os seus como não calculados', async () => {
    const inscritos = Array.from({ length: 60 }, (_, i) => inscrito(i + 1));
    instalarBanco({
      inscritos,
      // O segundo lote (10 pessoas) é o que contém pessoa60.
      falhaSe: (tabela, params) =>
        tabela === 'orders' && String(params.get('customer_email')).includes('pessoa60@'),
    });

    const relatorio = await buildSegmentationReport();

    expect(relatorio.incomplete).toBe(true);
    expect(relatorio.failedCount).toBe(10);
    expect(relatorio.subscribers.filter((s) => s.computed)).toHaveLength(50);
  });
});
