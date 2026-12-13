import { MemoryRouter } from 'react-router-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CheckoutPage } from '../CheckoutPage';
import { ROUTES } from '../../constants/routes';

const realSetTimeout = globalThis.setTimeout;

/**
 * O polling agenda cada consulta com `setTimeout(poll, …)` DEPOIS de a anterior
 * responder (B18). Aqui os tiques do polling vão para uma fila e o teste decide
 * quando cada um roda; os demais timers (debounce, timeout do apiRequest)
 * seguem reais.
 */
function capturarPolling() {
  const fila = [];
  vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, ms, ...args) => {
    if (callback?.name === 'poll') {
      fila.push({ callback, ms });
      return 900000 + fila.length;
    }
    return realSetTimeout(callback, ms, ...args);
  });
  return {
    get pendentes() {
      return fila.length;
    },
    get ultimoAtraso() {
      return fila.at(-1)?.ms;
    },
    /** Roda o próximo tique e espera a consulta terminar. */
    async tique() {
      const proximo = fila.shift();
      if (!proximo) throw new Error('nenhum tique do polling agendado');
      await act(async () => {
        await proximo.callback();
      });
    },
    /** Dispara o próximo tique sem esperar (consulta fica em voo). */
    disparar() {
      const proximo = fila.shift();
      if (!proximo) throw new Error('nenhum tique do polling agendado');
      return proximo.callback();
    },
  };
}

/** Promessa controlada pelo teste. */
function adiada() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function jsonOk(body) {
  return Promise.resolve({ ok: true, status: 200, json: async () => body });
}

/** Mock de fetch por URL; `verify` decide a resposta de cada consulta. */
function mockApi({ orderId = 'ORD-1', verify, create } = {}) {
  globalThis.fetch.mockImplementation((url, init) => {
    const u = String(url);
    if (u.includes('/create-payment')) {
      return create
        ? create(init)
        : jsonOk({ success: true, orderId, initPoint: 'https://mp.test/pagar' });
    }
    if (u.includes('/verify-payment')) return verify(init);
    return jsonOk({ success: true });
  });
}

async function esperarPedido(polling) {
  await waitFor(() => expect(polling.pendentes).toBe(1));
}

// Só o `useNavigate` é substituído: o MemoryRouter continua real.
const navigateMock = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, useNavigate: () => navigateMock };
});

// Estado mutável dos mocks: cada teste ajusta o que precisa e o beforeEach
// devolve ao padrão (cliente logado, carrinho com 1 item, sem mudança de preço).
const cartState = {};
const authState = {};

function resetMockState() {
  Object.assign(cartState, {
    cart: [{ id: 1, name: 'Produto Teste', price: 10, quantity: 1 }],
    total: 10,
    removeFromCart: vi.fn(),
    clearCart: vi.fn(),
    applyQuote: undefined,
    revalidateCart: undefined,
    priceNotice: null,
    dismissPriceNotice: vi.fn(),
  });
  Object.assign(authState, {
    customerSession: { email: 'cliente@teste.com', name: 'Cliente Teste' },
    setCustomerSession: vi.fn(),
    logoutCustomer: vi.fn(),
    registerCustomer: vi.fn(),
  });
}
resetMockState();

vi.mock('../../hooks/useCart', () => ({
  useCart: () => cartState,
}));

// `pushToast` ESTÁVEL, como o do ToastProvider real: um `vi.fn()` novo a cada
// render mudaria a dependência do efeito do polling e o reiniciaria.
const pushToastMock = vi.fn();
vi.mock('../../hooks/useToast', () => ({
  useToast: () => ({
    pushToast: pushToastMock,
  }),
}));

vi.mock('../../hooks/useAuth', () => ({
  useAuth: () => authState,
}));

function renderAt(url = '/checkout') {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <CheckoutPage />
    </MemoryRouter>,
  );
}

/** Marca a caixa de ciência (obrigatória) e clica em pagar. */
function payNow() {
  fireEvent.click(screen.getByRole('checkbox', { name: /download é liberado imediatamente/i }));
  fireEvent.click(screen.getByRole('button', { name: 'Ir para pagamento' }));
}

describe('CheckoutPage', () => {
  beforeEach(() => {
    resetMockState();
    navigateMock.mockClear();
    pushToastMock.mockClear();
    localStorage.clear();
    globalThis.fetch = vi.fn();
    globalThis.open = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('preenche dados com a sessao do cliente', () => {
    render(
      <MemoryRouter>
        <CheckoutPage />
      </MemoryRouter>,
    );

    expect(screen.getByDisplayValue('cliente@teste.com')).toBeInTheDocument();
    expect(screen.getByText('Comprando como')).toBeInTheDocument();
  });

  it('recusa não é final: polling e link continuam, e a aprovação depois ainda leva aos downloads (M32)', async () => {
    const polling = capturarPolling();
    const respostas = ['rejected', 'rejected', 'approved'];
    mockApi({
      orderId: 'ORD-1',
      verify: () => jsonOk({ success: true, order: { paymentStatus: respostas.shift() } }),
    });

    renderAt();
    payNow();
    await esperarPedido(polling);

    await polling.tique();
    expect(
      screen.getByText(/Tente outro cartão ou Pix na aba do Mercado Pago — confirmamos aqui/),
    ).toBeInTheDocument();
    // O link da mesma cobrança continua, e a saída é explícita.
    expect(screen.getByRole('link', { name: /Abrir pagamento/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Começar novo pedido/ })).toBeInTheDocument();
    expect(polling.pendentes).toBe(1);

    // Segunda recusa: o aviso não se repete.
    await polling.tique();
    expect(pushToastMock).toHaveBeenCalledTimes(2); // "Pagamento gerado" + 1 aviso de recusa

    // Ela pagou com outro cartão na aba do MP.
    await polling.tique();
    expect(navigateMock).toHaveBeenCalledWith(`${ROUTES.downloads}?order=ORD-1&success=1`);
    expect(cartState.clearCart).toHaveBeenCalled();
  });

  it('"Começar novo pedido" encerra a espera e devolve o formulário', async () => {
    const polling = capturarPolling();
    mockApi({ verify: () => jsonOk({ success: true, order: { paymentStatus: 'rejected' } }) });

    renderAt();
    payNow();
    await esperarPedido(polling);
    await polling.tique();

    fireEvent.click(screen.getByRole('button', { name: /Começar novo pedido/ }));

    expect(screen.getByRole('button', { name: 'Ir para pagamento' })).toBeEnabled();
    expect(screen.queryByRole('link', { name: /Abrir pagamento/ })).toBeNull();
  });

  it('mostra timeout quando pedido fica pendente por muito tempo', async () => {
    const polling = capturarPolling();
    mockApi({
      orderId: 'ORD-2',
      verify: () => jsonOk({ success: true, order: { paymentStatus: 'pending' } }),
    });

    renderAt();
    payNow();
    await esperarPedido(polling);

    // 150 consultas e o tique que encerra.
    for (let i = 0; i < 200 && polling.pendentes > 0; i += 1) {
      await polling.tique();
    }

    expect(screen.getByText(/Demorou mais do que esperávamos/i)).toBeInTheDocument();
    expect(polling.pendentes).toBe(0);
  });

  it('uma consulta por vez: o próximo tique só é agendado quando a anterior responde (B18)', async () => {
    const polling = capturarPolling();
    const lenta = adiada();
    mockApi({ verify: () => lenta.promise });

    renderAt();
    payNow();
    await esperarPedido(polling);

    const emVoo = polling.disparar();
    await act(async () => {
      await new Promise((resolve) => realSetTimeout(resolve, 0));
    });
    // Rede lenta: nada de empilhar outra consulta enquanto esta não volta.
    expect(polling.pendentes).toBe(0);

    await act(async () => {
      lenta.resolve({
        ok: true,
        status: 200,
        json: async () => ({ success: true, order: { paymentStatus: 'pending' } }),
      });
      await emVoo;
    });
    expect(polling.pendentes).toBe(1);
  });

  it('sair da tela cancela a consulta em voo (B18)', async () => {
    const polling = capturarPolling();
    const lenta = adiada();
    mockApi({ verify: () => lenta.promise });

    const { unmount } = renderAt();
    payNow();
    await esperarPedido(polling);
    polling.disparar();
    await waitFor(() =>
      expect(
        globalThis.fetch.mock.calls.some(([url]) => String(url).includes('/verify-payment')),
      ).toBe(true),
    );

    unmount();

    const [, init] = globalThis.fetch.mock.calls.find(([url]) =>
      String(url).includes('/verify-payment'),
    );
    expect(init.signal.aborted).toBe(true);
    expect(init.cache).toBe('no-store');
  });

  it('"Cancelar" só aparece depois que o pedido existe (B17)', async () => {
    const criacao = adiada();
    mockApi({ create: () => criacao.promise, verify: () => new Promise(() => {}) });

    renderAt();
    payNow();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Processando/ })).toBeInTheDocument(),
    );
    expect(screen.queryByRole('button', { name: /Cancelar e tentar de novo/ })).toBeNull();

    await act(async () => {
      criacao.resolve({
        ok: true,
        status: 200,
        json: async () => ({ success: true, orderId: 'ORD-7', initPoint: 'https://mp.test/p' }),
      });
    });

    expect(
      await screen.findByRole('button', { name: /Cancelar e tentar de novo/ }),
    ).toBeInTheDocument();
  });

  it('sair da tela durante a criação do pagamento não abre o Mercado Pago depois (B17)', async () => {
    const criacao = adiada();
    mockApi({ create: () => criacao.promise, verify: () => new Promise(() => {}) });

    const { unmount } = renderAt();
    payNow();
    await waitFor(() =>
      expect(
        globalThis.fetch.mock.calls.some(([url]) => String(url).includes('/create-payment')),
      ).toBe(true),
    );

    unmount();
    const [, init] = globalThis.fetch.mock.calls.find(([url]) =>
      String(url).includes('/create-payment'),
    );
    expect(init.signal.aborted).toBe(true);

    // A resposta chega atrasada mesmo assim (o servidor já tinha criado).
    await act(async () => {
      criacao.resolve({
        ok: true,
        status: 200,
        json: async () => ({ success: true, orderId: 'ORD-8', initPoint: 'https://mp.test/p' }),
      });
      await new Promise((resolve) => realSetTimeout(resolve, 0));
    });

    expect(globalThis.open).not.toHaveBeenCalled();
    expect(localStorage.getItem('lastOrder')).toBeNull();
  });

  it('sessão do checkout vencida: volta a oferecer o login, com aviso do e-mail (M34)', async () => {
    authState.setCustomerSession = vi.fn((session) => {
      authState.customerSession = session;
    });
    mockApi({
      create: () =>
        Promise.resolve({
          ok: false,
          status: 401,
          json: async () => ({
            success: false,
            error: {
              code: 'CUSTOMER_SESSION_INVALID',
              message: 'Entre ou crie sua conta antes de finalizar a compra.',
            },
          }),
        }),
      verify: () => new Promise(() => {}),
    });

    renderAt();
    payNow();

    const link = await screen.findByRole('link', { name: /Entrar na conta/ });
    expect(authState.setCustomerSession).toHaveBeenCalledWith(null);
    expect(link.getAttribute('href')).toBe(
      `${ROUTES.login}?mode=login&redirect=${ROUTES.checkout}`,
    );
    expect(screen.getByText(/Sua sessão expirou/)).toHaveTextContent(/confirmou o e-mail/);
    // Os caminhos de entrada voltam a aparecer.
    expect(screen.queryByText('Comprando como')).toBeNull();
    expect(screen.getByRole('link', { name: 'Já tenho conta' })).toBeInTheDocument();
  });

  it('o pedido lembrado fica amarrado à conta que comprou (M37)', async () => {
    authState.customerSession = { email: 'cliente@teste.com', name: 'Cliente', uid: 'u-1' };
    const polling = capturarPolling();
    mockApi({ orderId: 'ORD-3', verify: () => new Promise(() => {}) });

    renderAt();
    payNow();
    await esperarPedido(polling);

    expect(JSON.parse(localStorage.getItem('lastOrder'))).toEqual({ orderId: 'ORD-3', uid: 'u-1' });
    expect(localStorage.getItem('lastOrderId')).toBeNull();
  });

  it('volta do MP sem ?order= não mostra o pedido de OUTRA conta (M37)', () => {
    localStorage.setItem('lastOrder', JSON.stringify({ orderId: 'ORD-DELA', uid: 'u-outra' }));
    authState.customerSession = { email: 'cliente@teste.com', uid: 'u-1' };

    renderAt('/checkout?status=failure');

    expect(screen.getByRole('alert')).not.toHaveTextContent('ORD-DELA');
  });
  it('logado, o e-mail é o da conta e não é editável (LOJA-40)', () => {
    renderAt();
    const email = screen.getByLabelText('E-mail');
    expect(email).toHaveValue('cliente@teste.com');
    expect(email).toHaveAttribute('readonly');
    expect(screen.getByText(/O pedido fica na sua conta/)).toBeInTheDocument();
  });

  it('convidado digita o e-mail normalmente', () => {
    authState.customerSession = null;
    renderAt();
    expect(screen.getByLabelText('E-mail')).not.toHaveAttribute('readonly');
  });

  it('cria conta com senha e aguarda confirmação antes de gerar pagamento', async () => {
    authState.customerSession = null;
    authState.registerCustomer.mockResolvedValue({ verificationRequired: true });
    renderAt();
    fireEvent.change(screen.getByLabelText('Nome completo'), { target: { value: 'Maria Silva' } });
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'maria@exemplo.com' } });
    fireEvent.change(screen.getByLabelText('Crie uma senha'), { target: { value: 'Segura123!' } });
    payNow();
    expect(await screen.findByText(/Confirme seu e-mail/)).toBeInTheDocument();
    expect(authState.registerCustomer).toHaveBeenCalledWith({
      source: 'checkout',
      name: 'Maria Silva',
      email: 'maria@exemplo.com',
      password: 'Segura123!',
    });
    expect(
      globalThis.fetch.mock.calls.some(([url]) => String(url).includes('/create-payment')),
    ).toBe(false);
  });

  it('volta do Mercado Pago com ?status=failure avisa a recusa (LOJA-38)', () => {
    renderAt('/checkout?status=failure&order=ORD-9');
    const alerta = screen.getByRole('alert');
    expect(alerta).toHaveTextContent('O pagamento não foi concluído');
    expect(alerta).toHaveTextContent('ORD-9');
  });

  it('volta do Mercado Pago com ?status=pending avisa a análise e aponta o pedido (LOJA-38)', () => {
    renderAt('/checkout?status=pending&order=ORD-9');
    expect(screen.getByText('Pagamento em análise')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /Acompanhar pedido/ });
    expect(link.getAttribute('href')).toContain('/downloads?order=ORD-9');
  });

  it('checkout normal não mostra aviso de retorno', () => {
    renderAt('/checkout');
    expect(screen.queryByText(/O pagamento não foi concluído/)).toBeNull();
    expect(screen.queryByText('Pagamento em análise')).toBeNull();
  });

  it('revalida o carrinho ao abrir (CROSS-03)', () => {
    cartState.revalidateCart = vi.fn(async () => ({
      ok: true,
      cart: cartState.cart,
      changed: [],
      removed: [],
    }));
    renderAt();
    expect(cartState.revalidateCart).toHaveBeenCalledTimes(1);
  });

  it('preço mudou no servidor: a cobrança NÃO sai e o aviso aparece (CROSS-03)', async () => {
    const novoCarrinho = [{ id: 1, name: 'Produto Teste', price: 12.9, quantity: 1 }];
    cartState.priceNotice = {
      changed: [{ id: 1, name: 'Produto Teste', oldPrice: 10, newPrice: 12.9 }],
      removed: [],
    };
    cartState.revalidateCart = vi.fn(async () => ({
      ok: true,
      cart: novoCarrinho,
      changed: cartState.priceNotice.changed,
      removed: [],
    }));
    globalThis.fetch.mockImplementation(() =>
      Promise.resolve({ ok: true, json: async () => ({ success: true }) }),
    );

    renderAt();
    expect(screen.getByText('Seu carrinho foi atualizado')).toBeInTheDocument();

    payNow();

    await waitFor(() => {
      expect(screen.getByText(/Confira o novo total/)).toBeInTheDocument();
    });
    const chamadas = globalThis.fetch.mock.calls.map(([url]) => String(url));
    expect(chamadas.some((url) => url.includes('/create-payment'))).toBe(false);
  });

  it('logado, o create-payment leva o e-mail da conta e o cookie', async () => {
    globalThis.fetch.mockImplementation((url) => {
      if (String(url).includes('/create-payment')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ success: true, orderId: 'ORD-3', initPoint: 'https://mp/pagar' }),
        });
      }
      return Promise.resolve({ ok: true, json: async () => ({ success: true }) });
    });

    renderAt();
    payNow();

    await waitFor(() => {
      const chamada = globalThis.fetch.mock.calls.find(([url]) =>
        String(url).includes('/create-payment'),
      );
      expect(chamada).toBeTruthy();
      expect(chamada[1].credentials).toBe('include');
      expect(JSON.parse(chamada[1].body).customer.email).toBe('cliente@teste.com');
    });
  });

  it('sem marcar a caixa de ciência, o pagamento não é criado', async () => {
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ success: true }) }));
    renderAt();
    fireEvent.click(screen.getByRole('button', { name: 'Ir para pagamento' }));
    const erro = await screen.findByText(
      /Confirme que leu como funcionam o download e a devolução/,
    );
    expect(erro).toBeInTheDocument();
    // O leitor de tela liga o erro à caixa: o <p> tem id e a caixa aponta para ele.
    expect(erro).toHaveAttribute('id', 'checkout-terms-error');
    expect(
      screen.getByRole('checkbox', { name: /download é liberado imediatamente/i }),
    ).toHaveAttribute('aria-describedby', 'checkout-terms-error');
    const calls = globalThis.fetch.mock.calls.map(([url]) => String(url));
    expect(calls.some((url) => url.includes('/create-payment'))).toBe(false);
  });

  it('o link dos Termos abre em nova aba com rel seguro e aviso acessível', () => {
    renderAt();
    const link = screen.getByRole('link', { name: /Ver a regra completa/ });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link).toHaveTextContent('(abre em nova aba)');
    expect(link.getAttribute('href')).toContain(ROUTES.termos);
  });

  it('pagamento aprovado leva para a rota de downloads com o pedido, uma vez só', async () => {
    const polling = capturarPolling();
    mockApi({
      orderId: 'ORD-OK',
      verify: () => jsonOk({ success: true, order: { paymentStatus: 'approved' } }),
    });

    renderAt();
    payNow();
    await esperarPedido(polling);
    await polling.tique();

    expect(navigateMock).toHaveBeenCalledTimes(1);
    expect(navigateMock).toHaveBeenCalledWith(`${ROUTES.downloads}?order=ORD-OK&success=1`);
    expect(cartState.clearCart).toHaveBeenCalled();
    // Aprovado: nada mais é agendado.
    expect(polling.pendentes).toBe(0);
  });

  it('429 desacelera sem encerrar a espera nem gastar a cobrança', async () => {
    const polling = capturarPolling();
    const respostas = [
      Promise.resolve({
        ok: false,
        status: 429,
        headers: { get: () => null },
        json: async () => ({
          success: false,
          error: { code: 'RATE_LIMITED', message: 'Calma.' },
          retryAfterSeconds: 30,
        }),
      }),
      jsonOk({ success: true, order: { paymentStatus: 'approved' } }),
    ];
    mockApi({ verify: () => respostas.shift() });

    renderAt();
    payNow();
    await esperarPedido(polling);
    await polling.tique();

    expect(screen.getByText(/Muita gente confirmando pagamento agora/)).toBeInTheDocument();
    expect(polling.ultimoAtraso).toBe(30000);

    await polling.tique();
    expect(navigateMock).toHaveBeenCalledWith(`${ROUTES.downloads}?order=ORD-1&success=1`);
  });
});
