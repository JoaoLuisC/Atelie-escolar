import { MemoryRouter } from 'react-router-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DownloadsPage } from '../DownloadsPage';
import { CartContext } from '../../providers/CartProvider';
import { trackPurchaseOnce } from '../../utils/analytics';

const realSetTimeout = globalThis.setTimeout;

function jsonResp(body, { ok = true, status = 200 } = {}) {
  return { ok, status, json: async () => body };
}

/** Pedido aprovado como o verify-payment devolve. */
function pedidoAprovado(orderId = 'ORD-1') {
  return {
    success: true,
    order: {
      orderId,
      paymentStatus: 'approved',
      totalAmount: 20,
      items: [{ id: 'p1', title: 'Kit de leitura', price: 20, quantity: 1 }],
      downloadTokens: [{ productId: 'p1', productName: 'Kit de leitura', token: 'tok-1' }],
    },
  };
}

function abrir(url, { cart } = {}) {
  const tela = (
    <MemoryRouter initialEntries={[url]}>
      <DownloadsPage />
    </MemoryRouter>
  );
  return render(cart ? <CartContext.Provider value={cart}>{tela}</CartContext.Provider> : tela);
}

// `pushToast` ESTÁVEL, como o do ToastProvider real: um `vi.fn()` novo a cada
// render muda a identidade de `loadOrder` e re-dispara a consulta em laço.
const pushToast = vi.fn();
vi.mock('../../hooks/useToast', () => ({
  useToast: () => ({ pushToast }),
}));

const authState = { customerSession: null, logoutCustomer: vi.fn() };

vi.mock('../../hooks/useAuth', () => ({
  useAuth: () => authState,
}));

describe('DownloadsPage', () => {
  beforeEach(() => {
    authState.customerSession = null;
    localStorage.clear();
    pushToast.mockClear();
    trackPurchaseOnce.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('mostra estado vazio quando nao ha pedido selecionado', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, orders: [] }),
    });

    render(
      <MemoryRouter initialEntries={['/downloads']}>
        <DownloadsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Nenhum pedido selecionado')).toBeInTheDocument();
  });

  it('mostra estado de erro quando pedido retorna falha de token invalido', async () => {
    // Envelope da regra A1. A fixture usava `{ error: 'texto' }`, o formato
    // que o CONTRIBUTING dá por extinto — e ela só passava porque o shim de
    // achatamento de `parseJson` ainda existia. Com o shim removido (marco do
    // fim da migração A1), a fixture precisa ser o que o backend realmente
    // emite: `fail()` de lib/http.js.
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      json: async () => ({
        success: false,
        error: { code: 'DOWNLOAD_TOKEN_INVALID', message: 'Token invalido' },
      }),
    });
    authState.customerSession = { email: 'cliente@teste.com' };

    render(
      <MemoryRouter initialEntries={['/downloads?order=ORD-ERRO']}>
        <DownloadsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Falha ao carregar pedido')).toBeInTheDocument();
    expect(screen.getAllByText('Token invalido').length).toBeGreaterThan(0);
  });
  it('sem pedido: nada de stepper "Processando" nem botão "Atualizar" (LOJA-48)', async () => {
    globalThis.fetch = vi.fn();
    render(
      <MemoryRouter initialEntries={['/downloads']}>
        <DownloadsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Nenhum pedido selecionado')).toBeInTheDocument();
    expect(screen.queryByText('Processando')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Atualizar' })).toBeNull();
    // O convite para entrar aparece UMA vez, na caixa própria.
    expect(screen.getAllByText(/entre na sua conta/i)).toHaveLength(1);
  });

  it('logado e sem pedido, não manda "entrar na conta" (LOJA-41)', async () => {
    authState.customerSession = { email: 'cliente@teste.com' };
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, orders: [] }),
    });
    render(
      <MemoryRouter initialEntries={['/downloads']}>
        <DownloadsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Nenhum produto liberado ainda/)).toBeInTheDocument();
    expect(screen.queryByText(/entre na sua conta/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Histórico de pedidos' }));
    expect(screen.getByText(/Escolha um pedido no seu histórico/)).toBeInTheDocument();
  });

  it('lista produtos aprovados e prepara um novo link de download', async () => {
    authState.customerSession = { email: 'cliente@teste.com' };
    globalThis.fetch = vi.fn(async (url) => ({
      ok: true,
      json: async () =>
        String(url).includes('/customer-orders')
          ? {
              success: true,
              orders: [
                {
                  orderId: 'ORD-1',
                  paymentStatus: 'approved',
                  items: [{ id: 'p1', title: 'Material' }],
                },
              ],
            }
          : {
              success: true,
              order: {
                paymentStatus: 'approved',
                downloadTokens: [{ productId: 'p1', token: 'novo-token', available: true }],
              },
            },
    }));
    render(
      <MemoryRouter initialEntries={['/downloads']}>
        <DownloadsPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Material')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Baixar' }));
    expect(await screen.findByRole('link', { name: 'Baixar arquivo' })).toHaveAttribute(
      'href',
      expect.stringContaining('novo-token'),
    );
  });

  function mockRefundApi(eligibility) {
    globalThis.fetch = vi.fn(async (url, init = {}) => ({
      ok: true,
      json: async () => {
        if (String(url).includes('/customer-orders')) {
          return {
            success: true,
            orders: [
              {
                orderId: 'ORD-1',
                internalOrderId: 'pedido-1',
                paymentStatus: 'approved',
                totalAmount: 20,
                createdAt: '2026-10-30T12:00:00.000Z',
                items: [{ id: 'p1', title: 'Kit de leitura' }],
              },
            ],
          };
        }
        if (String(url).includes('/verify-payment')) {
          return {
            success: true,
            order: { orderId: 'ORD-1', paymentStatus: 'approved', items: [], downloadTokens: [] },
          };
        }
        if (String(url).includes('/refund-request') && init.method !== 'POST') {
          return { success: true, requests: [], eligibility: [eligibility] };
        }
        return { success: true, requestId: 'r1', flow: eligibility.flow };
      },
    }));
  }

  function postedRefund() {
    const [, options] = globalThis.fetch.mock.calls.find(
      ([url, init]) => String(url).includes('/refund-request') && init?.method === 'POST',
    );
    return JSON.parse(options.body);
  }

  it('"Seus produtos" conta PRODUTOS liberados, não pedidos', async () => {
    authState.customerSession = { email: 'cliente@teste.com' };
    mockRefundApi({ orderId: 'ORD-1', flow: 'simple' });
    render(
      <MemoryRouter initialEntries={['/downloads']}>
        <DownloadsPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Kit de leitura')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Seus produtos\s*1/ })).toBeInTheDocument();
    expect(screen.queryByText(/pedido\(s\)/)).not.toBeInTheDocument();
  });

  it('histórico: a linha inteira abre o pedido, com data, itens, total e situação', async () => {
    authState.customerSession = { email: 'cliente@teste.com' };
    mockRefundApi({ orderId: 'ORD-1', flow: 'simple' });
    render(
      <MemoryRouter initialEntries={['/downloads']}>
        <DownloadsPage />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Histórico de pedidos' }));
    const row = await screen.findByRole('button', { name: 'Abrir pedido ORD-1' });
    expect(row).toHaveTextContent('30/10/2026');
    expect(row).toHaveTextContent('1 item');
    expect(row).toHaveTextContent('Aprovado');
    expect(screen.queryByRole('button', { name: /Desistir da compra/ })).not.toBeInTheDocument();
  });

  it('sem download e no prazo: desistência com um clique dentro do pedido aberto', async () => {
    authState.customerSession = { email: 'cliente@teste.com' };
    mockRefundApi({ orderId: 'ORD-1', flow: 'simple', deadline: '2026-11-08T12:00:00.000Z' });
    render(
      <MemoryRouter initialEntries={['/downloads?order=ORD-1']}>
        <DownloadsPage />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Histórico de pedidos' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Desistir da compra' }));
    // O formulário abre depois de reler a elegibilidade (M35).
    fireEvent.click(await screen.findByRole('button', { name: 'Confirmar desistência' }));
    expect(await screen.findByText(/Desistência do pedido #ORD-1 registrada/)).toBeInTheDocument();
    expect(postedRefund()).toEqual({
      orderId: 'ORD-1',
      reasonCategory: 'desistencia',
      reason: '',
      phone: '',
    });
  });

  it('já baixou: mostra a data do download e pede categoria e descrição', async () => {
    authState.customerSession = { email: 'cliente@teste.com' };
    mockRefundApi({
      orderId: 'ORD-1',
      flow: 'support',
      flowReason: 'downloaded',
      firstDownloadAt: '2026-10-30T12:00:00.000Z',
      downloadCount: 2,
    });
    render(
      <MemoryRouter initialEntries={['/downloads?order=ORD-1']}>
        <DownloadsPage />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Histórico de pedidos' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Pedir suporte ou devolução' }));
    expect(await screen.findByRole('note')).toHaveTextContent(/já foi baixado em 30\/10\/2026/);
    const select = screen.getByLabelText('O que aconteceu?');
    const descricao = screen.getByLabelText(/Descreva o problema/);
    expect(select).toBeRequired();
    expect(descricao).toBeRequired();
    fireEvent.change(select, { target: { value: 'nao_abre' } });
    fireEvent.change(descricao, { target: { value: 'O PDF abre em branco no computador.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar pedido de suporte' }));
    expect(await screen.findByText(/responde em até 5 dias úteis/)).toBeInTheDocument();
    expect(postedRefund()).toMatchObject({
      reasonCategory: 'nao_abre',
      reason: 'O PDF abre em branco no computador.',
    });
  });

  it('pedido sem e-mail: o campo prometido existe e consulta o pedido (LOJA-42)', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, order: { paymentStatus: 'pending', items: [] } }),
    });
    render(
      <MemoryRouter initialEntries={['/downloads?order=ORD-X']}>
        <DownloadsPage />
      </MemoryRouter>,
    );

    const campo = await screen.findByLabelText('E-mail usado na compra');
    expect(globalThis.fetch).not.toHaveBeenCalled();

    fireEvent.change(campo, { target: { value: 'compradora@escola.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Consultar pedido' }));

    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(1));
    const [url, options] = globalThis.fetch.mock.calls[0];
    expect(String(url)).toContain('/verify-payment');
    expect(JSON.parse(options.body)).toEqual({ orderId: 'ORD-X', email: 'compradora@escola.com' });
  });

  // ── M39: o Purchase só sai na volta da compra ────────────────────────
  it('pedido aprovado aberto pelo histórico ou pelo e-mail NÃO manda Purchase (M39)', async () => {
    authState.customerSession = { email: 'cliente@teste.com', uid: 'u-1' };
    globalThis.fetch = vi.fn(async (url) =>
      String(url).includes('/verify-payment')
        ? jsonResp(pedidoAprovado())
        : jsonResp({ success: true, orders: [], requests: [], eligibility: [] }),
    );

    abrir('/downloads?order=ORD-1');

    expect(await screen.findByRole('link', { name: /Baixar/ })).toBeInTheDocument();
    expect(trackPurchaseOnce).not.toHaveBeenCalled();
  });

  it.each([
    ['o checkout (success=1)', '/downloads?order=ORD-1&success=1'],
    [
      'a aba do Mercado Pago (back_url)',
      '/downloads?order=ORD-1&collection_status=approved&payment_id=123',
    ],
  ])('volta da compra por %s manda o Purchase do pedido (M39)', async (_origem, url) => {
    authState.customerSession = { email: 'cliente@teste.com', uid: 'u-1' };
    globalThis.fetch = vi.fn(async (u) =>
      String(u).includes('/verify-payment')
        ? jsonResp(pedidoAprovado())
        : jsonResp({ success: true, orders: [], requests: [], eligibility: [] }),
    );

    abrir(url);

    await waitFor(() => expect(trackPurchaseOnce).toHaveBeenCalledTimes(1));
    expect(trackPurchaseOnce).toHaveBeenCalledWith(
      'ORD-1',
      expect.objectContaining({ currency: 'BRL', value: 20 }),
    );
  });

  // ── M33: o carrinho perde o que já foi pago ──────────────────────────
  it('pedido aprovado tira do carrinho os produtos dele, um a um (M33)', async () => {
    authState.customerSession = { email: 'cliente@teste.com', uid: 'u-1' };
    const removePurchasedItems = vi.fn(() => 1);
    globalThis.fetch = vi.fn(async (u) =>
      String(u).includes('/verify-payment')
        ? jsonResp(pedidoAprovado())
        : jsonResp({ success: true, orders: [], requests: [], eligibility: [] }),
    );

    abrir('/downloads?order=ORD-1', { cart: { removePurchasedItems } });

    await waitFor(() => expect(removePurchasedItems).toHaveBeenCalled());
    expect(removePurchasedItems.mock.calls[0][0]).toEqual(expect.arrayContaining(['p1']));
    expect(pushToast).toHaveBeenCalledWith('Tiramos do carrinho o que você já comprou.', 'info');
  });

  // ── M37: o pedido lembrado é da conta que comprou ────────────────────
  it('pedido lembrado de OUTRA conta não é aberto nem consultado, e sai do navegador (M37)', async () => {
    localStorage.setItem('lastOrder', JSON.stringify({ orderId: 'ORD-DELA', uid: 'u-a' }));
    authState.customerSession = { email: 'b@teste.com', uid: 'u-b' };
    globalThis.fetch = vi.fn(async () =>
      jsonResp({ success: true, orders: [], requests: [], eligibility: [] }),
    );

    abrir('/downloads');

    expect(await screen.findByText(/Nenhum produto liberado ainda/)).toBeInTheDocument();
    expect(screen.queryByText(/ORD-DELA/)).toBeNull();
    const consultas = globalThis.fetch.mock.calls.map(([url]) => String(url));
    expect(consultas.some((url) => url.includes('/verify-payment'))).toBe(false);
    expect(localStorage.getItem('lastOrder')).toBeNull();
  });

  it('deslogada, o código antigo sem dono (lastOrderId) é ignorado e apagado (M37)', async () => {
    localStorage.setItem('lastOrderId', 'ORD-DA-COLEGA');
    globalThis.fetch = vi.fn();

    abrir('/downloads');

    expect(await screen.findByText('Nenhum pedido selecionado')).toBeInTheDocument();
    expect(screen.queryByText(/ORD-DA-COLEGA/)).toBeNull();
    expect(screen.queryByLabelText('E-mail usado na compra')).toBeNull();
    expect(localStorage.getItem('lastOrderId')).toBeNull();
  });

  it('a mesma conta volta a ver o pedido dela; 404 esquece o pedido (M37)', async () => {
    localStorage.setItem('lastOrder', JSON.stringify({ orderId: 'ORD-A', uid: 'u-a' }));
    authState.customerSession = { email: 'a@teste.com', uid: 'u-a' };
    globalThis.fetch = vi.fn(async (url) =>
      String(url).includes('/verify-payment')
        ? jsonResp(
            {
              success: false,
              error: { code: 'ORDER_NOT_FOUND', message: 'Pedido não encontrado.' },
            },
            { ok: false, status: 404 },
          )
        : jsonResp({ success: true, orders: [], requests: [], eligibility: [] }),
    );

    abrir('/downloads');
    fireEvent.click(screen.getByRole('button', { name: 'Histórico de pedidos' }));

    expect(await screen.findByText('Pedido #ORD-A')).toBeInTheDocument();
    await waitFor(() => expect(localStorage.getItem('lastOrder')).toBeNull());
  });

  // ── B16: resposta atrasada não troca de pedido ──────────────────────
  it('resposta de OUTRO pedido não vira "este pedido" (B16)', async () => {
    authState.customerSession = { email: 'cliente@teste.com', uid: 'u-1' };
    globalThis.fetch = vi.fn(async (url) =>
      String(url).includes('/verify-payment')
        ? jsonResp(pedidoAprovado('ORD-A'))
        : jsonResp({ success: true, orders: [], requests: [], eligibility: [] }),
    );

    abrir('/downloads?order=ORD-B');

    await waitFor(() =>
      expect(
        globalThis.fetch.mock.calls.some(([url]) => String(url).includes('/verify-payment')),
      ).toBe(true),
    );
    await act(async () => {
      await new Promise((resolve) => realSetTimeout(resolve, 20));
    });
    expect(screen.queryByRole('link', { name: /Baixar/ })).toBeNull();
    expect(screen.queryByText('Arquivos disponíveis')).toBeNull();
  });

  it('"Atualizar" em voo é cancelado ao abrir outro pedido (B16)', async () => {
    authState.customerSession = { email: 'cliente@teste.com', uid: 'u-1' };
    const consultas = [];
    globalThis.fetch = vi.fn((url, init) => {
      const u = String(url);
      if (u.includes('/verify-payment')) {
        const { orderId } = JSON.parse(init.body);
        consultas.push({ orderId, signal: init.signal });
        // A 2ª consulta (o "Atualizar" do ORD-1) fica pendurada.
        if (consultas.length === 2) return new Promise(() => {});
        return Promise.resolve(jsonResp(pedidoAprovado(orderId)));
      }
      if (u.includes('/customer-orders')) {
        return Promise.resolve(
          jsonResp({
            success: true,
            orders: ['ORD-1', 'ORD-2'].map((code) => ({
              orderId: code,
              paymentStatus: 'approved',
              items: [{ id: 'p1', title: 'Kit' }],
            })),
          }),
        );
      }
      return Promise.resolve(jsonResp({ success: true, requests: [], eligibility: [] }));
    });

    abrir('/downloads?order=ORD-1');
    const atualizar = await screen.findByRole('button', { name: 'Atualizar' });
    await waitFor(() => expect(atualizar).toBeEnabled());
    fireEvent.click(atualizar);
    await waitFor(() => expect(consultas).toHaveLength(2));

    fireEvent.click(await screen.findByRole('button', { name: 'Abrir pedido ORD-2' }));

    await waitFor(() => expect(consultas).toHaveLength(3));
    expect(consultas[1]).toMatchObject({ orderId: 'ORD-1' });
    expect(consultas[1].signal.aborted).toBe(true);
    expect(consultas[2].signal.aborted).toBe(false);
  });

  it('o polling do pedido pendente cancela a consulta em voo ao sair da tela (B16)', async () => {
    authState.customerSession = { email: 'cliente@teste.com', uid: 'u-1' };
    const agendados = [];
    vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, ms, ...args) => {
      if (callback?.name === 'poll') {
        agendados.push(callback);
        return 700000 + agendados.length;
      }
      return realSetTimeout(callback, ms, ...args);
    });
    const sinais = [];
    globalThis.fetch = vi.fn((url, init) => {
      if (String(url).includes('/verify-payment')) {
        sinais.push(init.signal);
        if (sinais.length === 1) {
          return Promise.resolve(
            jsonResp({ success: true, order: { orderId: 'ORD-1', paymentStatus: 'pending' } }),
          );
        }
        return new Promise(() => {});
      }
      return Promise.resolve(
        jsonResp({ success: true, orders: [], requests: [], eligibility: [] }),
      );
    });

    const { unmount } = abrir('/downloads?order=ORD-1');
    await waitFor(() => expect(agendados).toHaveLength(1));
    agendados.shift()();
    await waitFor(() => expect(sinais).toHaveLength(2));
    // Uma consulta por vez: nada novo agendado com esta em voo.
    expect(agendados).toHaveLength(0);

    unmount();
    expect(sinais[1].aborted).toBe(true);
  });

  // ── M36: link de uso único some depois do clique ─────────────────────
  it('"Baixar arquivo" usado volta a ser "Baixar", que pede um link novo (M36)', async () => {
    authState.customerSession = { email: 'cliente@teste.com' };
    globalThis.fetch = vi.fn(async (url) =>
      jsonResp(
        String(url).includes('/customer-orders')
          ? {
              success: true,
              orders: [
                { orderId: 'ORD-1', paymentStatus: 'approved', items: [{ id: 'p1', title: 'M' }] },
              ],
            }
          : String(url).includes('/refund-request')
            ? { success: true, requests: [], eligibility: [] }
            : {
                success: true,
                order: {
                  paymentStatus: 'approved',
                  downloadTokens: [{ productId: 'p1', token: 'tok-usado', available: true }],
                },
              },
      ),
    );

    abrir('/downloads');
    fireEvent.click(await screen.findByRole('button', { name: 'Baixar' }));
    const link = await screen.findByRole('link', { name: 'Baixar arquivo' });
    link.addEventListener('click', (event) => event.preventDefault());

    fireEvent.click(link);

    expect(await screen.findByRole('button', { name: 'Baixar' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Baixar arquivo' })).toBeNull();
  });

  // ── M35: o fluxo da devolução muda com a tela aberta ─────────────────
  function mockRefundFlow({ eligibilities, postResponses }) {
    const posts = [];
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const u = String(url);
      if (u.includes('/customer-orders')) {
        return jsonResp({
          success: true,
          orders: [
            {
              orderId: 'ORD-1',
              internalOrderId: 'pedido-1',
              paymentStatus: 'approved',
              items: [{ id: 'p1', title: 'Kit' }],
            },
          ],
        });
      }
      if (u.includes('/verify-payment')) {
        return jsonResp({
          success: true,
          order: { orderId: 'ORD-1', paymentStatus: 'approved', items: [], downloadTokens: [] },
        });
      }
      if (u.includes('/refund-request') && init.method === 'POST') {
        posts.push(JSON.parse(init.body));
        const resposta = postResponses.shift();
        return jsonResp(resposta.body, resposta.init);
      }
      const eligibility = eligibilities.length > 1 ? eligibilities.shift() : eligibilities[0];
      return jsonResp({ success: true, requests: [], eligibility: [eligibility] });
    });
    return posts;
  }

  const SUPORTE = {
    orderId: 'ORD-1',
    flow: 'support',
    flowReason: 'downloaded',
    firstDownloadAt: '2026-12-01T12:00:00.000Z',
  };

  it('baixou com a tela aberta: ao abrir, o formulário já é o de suporte (M35)', async () => {
    authState.customerSession = { email: 'cliente@teste.com' };
    mockRefundFlow({
      eligibilities: [{ orderId: 'ORD-1', flow: 'simple' }, SUPORTE],
      postResponses: [],
    });

    abrir('/downloads?order=ORD-1');
    fireEvent.click(screen.getByRole('button', { name: 'Histórico de pedidos' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Desistir da compra' }));

    expect(await screen.findByLabelText('O que aconteceu?')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Confirmar desistência' })).toBeNull();
  });

  it('REFUND_FLOW_CHANGED: relê e troca para o formulário de suporte, sem repetir o envio (M35)', async () => {
    authState.customerSession = { email: 'cliente@teste.com' };
    const posts = mockRefundFlow({
      // Montagem e abertura veem "simple"; depois do erro, "support".
      eligibilities: [
        { orderId: 'ORD-1', flow: 'simple' },
        { orderId: 'ORD-1', flow: 'simple' },
        SUPORTE,
      ],
      postResponses: [
        {
          body: {
            success: false,
            error: { code: 'REFUND_FLOW_CHANGED', message: 'Agora é suporte.' },
          },
          init: { ok: false, status: 400 },
        },
      ],
    });

    abrir('/downloads?order=ORD-1');
    fireEvent.click(screen.getByRole('button', { name: 'Histórico de pedidos' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Desistir da compra' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirmar desistência' }));

    expect(await screen.findByLabelText('O que aconteceu?')).toBeInTheDocument();
    expect(screen.getByText(/situação deste pedido mudou/)).toBeInTheDocument();
    expect(posts).toHaveLength(1);
    expect(pushToast).not.toHaveBeenCalledWith('Agora é suporte.', 'error');
  });

  it('não lê e-mail da URL; pede o segundo fator na própria tela', async () => {
    globalThis.fetch = vi.fn();
    render(
      <MemoryRouter initialEntries={['/downloads?order=ORD-X&email=cliente%40teste.com']}>
        <DownloadsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/informe abaixo o e-mail usado na compra/i)).toBeInTheDocument();
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(screen.getByLabelText('E-mail usado na compra')).toBeInTheDocument();
  });
});
