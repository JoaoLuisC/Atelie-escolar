import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AdminPage } from '../AdminPage';

// ════════════════════════════════════════════════════════════════════
// B8 e B25 da revisão de 12/12/2026, pela cadeia real (AdminPage → serviço →
// `fetch`), com só o `fetch` trocado.
//
//   B8  a vitrine com mais de 12 faixas era cortada em silêncio pelo servidor,
//       e o painel dizia "Vitrine salva com sucesso.".
//   B25 a confirmação de excluir categoria contava só os produtos DA DONA; os
//       de outras professoras e os sem dono também ficam "Sem categoria".
// ════════════════════════════════════════════════════════════════════

const pushToast = vi.fn();
// Funções ESTÁVEIS entre renders, como as do contexto de verdade: uma função
// nova a cada render refaz o efeito de carga da aba sem parar.
const logoutAdmin = vi.fn();
const setAdminAuthenticated = vi.fn();

vi.mock('../../hooks/useAuth', () => ({
  useAuth: () => ({ logoutAdmin, setAdminAuthenticated, adminAuthenticated: true }),
}));

vi.mock('../../hooks/useToast', () => ({
  useToast: () => ({ pushToast }),
}));

const CATEGORIA_ID = 'd8f53f51-0074-41c5-b825-888237692d36';
const LAZY = { timeout: 8000 };

function respond(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function installFetch({ homeSections, categories, settingsPut = { success: true } }) {
  globalThis.fetch = vi.fn(async (url, options = {}) => {
    const path = String(url).replace(/^.*\/api/, '');
    const method = options.method || 'GET';
    if (path.startsWith('/admin/session')) {
      return respond({ success: true, authenticated: true, email: 'dona@loja.test' });
    }
    if (path.startsWith('/admin/dashboard')) {
      return respond({
        success: true,
        summary: {},
        products: [],
        categories,
        orders: [],
        users: [],
        settings: homeSections ? { homeSections } : {},
      });
    }
    if (path.startsWith('/admin/kpis')) return respond({ success: true, kpis: null });
    if (path === '/admin/settings' && method === 'PUT') return respond(settingsPut);
    return respond({ success: false, error: { code: 'NOT_FOUND', message: path } }, 404);
  });
}

function renderAdminPage() {
  return render(
    <MemoryRouter>
      <AdminPage />
    </MemoryRouter>,
  );
}

async function abrirVitrine() {
  fireEvent.click(await screen.findByRole('button', { name: /Página da loja/ }, LAZY));
  fireEvent.click(await screen.findByRole('tab', { name: /Vitrine \(faixas de produtos\)/ }, LAZY));
  return screen.findByRole('button', { name: 'Salvar vitrine' }, LAZY);
}

const putsDeSettings = () =>
  globalThis.fetch.mock.calls.filter(
    ([url, options]) => String(url).includes('/admin/settings') && options?.method === 'PUT',
  );

const faixa = (title) => ({ type: 'new_arrivals', title, limit: 8, enabled: true });

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('AdminPage · vitrine (B8)', () => {
  it('com mais de 12 faixas, avisa e não envia', { timeout: 30000 }, async () => {
    installFetch({
      homeSections: { sections: Array.from({ length: 13 }, (_, i) => faixa(`Faixa ${i + 1}`)) },
      categories: [],
    });
    renderAdminPage();

    fireEvent.click(await abrirVitrine());

    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith(
        expect.stringMatching(/aceita até 12 faixas\. Remova 1 faixa/),
        'error',
      ),
    );
    expect(putsDeSettings()).toHaveLength(0);
  });

  it('se o servidor ignorou faixas, não diz "salva com sucesso"', { timeout: 30000 }, async () => {
    installFetch({
      homeSections: { sections: [faixa('Novidades')] },
      categories: [],
      settingsPut: { success: true, key: 'homeSections', ignoredFields: ['sections[0]'] },
    });
    renderAdminPage();

    fireEvent.click(await abrirVitrine());

    await waitFor(() => expect(putsDeSettings()).toHaveLength(1));
    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith(
        expect.stringMatching(/algumas faixas não foram aceitas/),
        'error',
      ),
    );
    expect(pushToast).not.toHaveBeenCalledWith('Vitrine salva com sucesso.', 'success');
  });
});

describe('AdminPage · excluir categoria (B25)', () => {
  it('a confirmação conta TODOS os produtos da categoria, não só os da dona', async () => {
    // A lista de produtos da dona está vazia, mas a categoria tem 5 produtos
    // de outras professoras/sem dono (`productCount` do /admin/dashboard).
    installFetch({
      categories: [{ id: CATEGORIA_ID, name: 'Festa Junina', productCount: 5 }],
    });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderAdminPage();

    fireEvent.click(await screen.findByRole('button', { name: /^Produtos$/ }, LAZY));
    fireEvent.click(screen.getByRole('button', { name: 'Categorias' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Excluir Festa Junina' }, LAZY));

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0][0]).toContain('5 produtos ficarão "Sem categoria".');
  });
});
