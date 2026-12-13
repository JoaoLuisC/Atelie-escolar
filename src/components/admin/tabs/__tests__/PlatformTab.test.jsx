import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PlatformTab } from '../PlatformTab';
import {
  assignAdminProductSeller,
  fetchAdminDashboardData,
  fetchAdminUsers,
  fetchStoreOwner,
  patchAdminProduct,
  updateAdminUser,
} from '../../../../services/admin-panel';
import { NETWORK_ERROR_MESSAGE } from '../../utils/errors';

// ════════════════════════════════════════════════════════════════════
// Aba "Professores e clientes" — revisão de 12/12/2026.
//   • M24: produto de quem não é mais professora ativa é órfão; "Remover
//     acesso" de quem tem produtos orienta a transferir antes; 409 do
//     servidor vira aviso claro.
//   • B6: material novo de professora espera o admin publicar.
//   • B24: erro de rede em português e sessão vencida → re-login.
// ════════════════════════════════════════════════════════════════════

const pushToast = vi.fn();
vi.mock('../../../../hooks/useToast', () => ({ useToast: () => ({ pushToast }) }));
vi.mock('../../../../services/admin-panel', () => ({
  assignAdminProductSeller: vi.fn(),
  fetchAdminDashboardData: vi.fn(),
  fetchAdminUsers: vi.fn(),
  fetchStoreOwner: vi.fn(),
  patchAdminProduct: vi.fn(),
  setStoreOwner: vi.fn(),
  updateAdminUser: vi.fn(),
}));

const DONA = { id: 'dona', name: 'Profa. Márcia', email: 'dona@loja.test', role: 'seller' };
const ANA = { id: 'ana', name: 'Ana', email: 'ana@loja.test', role: 'seller' };
const BIA = { id: 'bia', name: 'Bia', email: 'bia@loja.test', role: 'seller' };

const PRODUTOS = [
  { id: 'p1', name: 'Kit da dona', sellerId: 'dona', active: true, approvedAt: '2026-01-01' },
  { id: 'p2', name: 'Kit da Ana', sellerId: 'ana', active: true, approvedAt: '2026-01-01' },
  { id: 'p3', name: 'Kit novo da Ana', sellerId: 'ana', active: false, approvedAt: null, price: 9 },
  { id: 'p4', name: 'Kit de quem saiu', sellerId: 'ex-professora', active: true },
  { id: 'p5', name: 'Kit sem dono', sellerId: null, active: true },
];

function carregar({ users = [DONA, ANA, BIA], products = PRODUTOS } = {}) {
  fetchAdminDashboardData.mockResolvedValue({ summary: {}, products });
  fetchAdminUsers.mockResolvedValue({ users });
  fetchStoreOwner.mockResolvedValue({ sellerId: 'dona' });
}

function linhaDe(texto) {
  return screen.getByText(texto).closest('li');
}

beforeEach(() => {
  vi.clearAllMocks();
  carregar();
});

describe('<PlatformTab />', () => {
  it('produto de quem perdeu o acesso aparece entre os sem professor (M24)', async () => {
    render(<PlatformTab />);
    const card = (await screen.findByText('Produtos sem professor')).closest('section');

    await within(card).findByText('Kit de quem saiu');
    expect(within(card).getByText('Kit sem dono')).toBeInTheDocument();
    expect(within(card).getByText(/não tem mais acesso · ainda à venda/)).toBeInTheDocument();
    expect(within(card).queryByText('Kit da Ana')).toBeNull();
  });

  it('"Remover acesso" de quem tem produtos orienta a transferir e não chama o servidor', async () => {
    render(<PlatformTab />);
    await screen.findByText('ana@loja.test · 2 produtos');

    fireEvent.click(
      within(linhaDe('ana@loja.test · 2 produtos')).getByRole('button', { name: 'Remover acesso' }),
    );

    expect(updateAdminUser).not.toHaveBeenCalled();
    expect(pushToast).toHaveBeenCalledWith(
      expect.stringMatching(/Ana ainda tem 2 produtos.*Transferir produtos/),
      'warning',
    );
  });

  it('"Transferir produtos para…" passa todos os produtos e libera a remoção', async () => {
    assignAdminProductSeller.mockResolvedValue({});
    render(<PlatformTab />);
    await screen.findByText('ana@loja.test · 2 produtos');

    fireEvent.change(screen.getByLabelText('Transferir produtos de Ana'), {
      target: { value: 'bia' },
    });

    await waitFor(() => expect(assignAdminProductSeller).toHaveBeenCalledTimes(2));
    expect(assignAdminProductSeller).toHaveBeenCalledWith('p2', 'bia');
    expect(assignAdminProductSeller).toHaveBeenCalledWith('p3', 'bia');
  });

  it('quem não tem produtos perde o acesso direto', async () => {
    updateAdminUser.mockResolvedValue({});
    render(<PlatformTab />);
    await screen.findByText('bia@loja.test · 0 produtos');

    fireEvent.click(
      within(linhaDe('bia@loja.test · 0 produtos')).getByRole('button', { name: 'Remover acesso' }),
    );

    await waitFor(() =>
      expect(updateAdminUser).toHaveBeenCalledWith({ id: 'bia', role: 'customer' }),
    );
  });

  it('409 do servidor vira aviso com a orientação, não erro cru (M24)', async () => {
    const conflito = Object.assign(new Error('Ela ainda tem produtos: reatribua ou pause.'), {
      code: 'CONFLICT',
    });
    updateAdminUser.mockRejectedValueOnce(conflito);
    render(<PlatformTab />);
    await screen.findByText('bia@loja.test · 0 produtos');

    fireEvent.click(
      within(linhaDe('bia@loja.test · 0 produtos')).getByRole('button', { name: 'Remover acesso' }),
    );

    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith(
        'Ela ainda tem produtos: reatribua ou pause.',
        'warning',
      ),
    );
    // Relê a lista para mostrar o estado real.
    expect(fetchAdminUsers).toHaveBeenCalledTimes(2);
  });

  it('material novo de professora aparece para aprovação e "Publicar na loja" ativa (B6)', async () => {
    patchAdminProduct.mockResolvedValue({});
    render(<PlatformTab />);
    const card = (await screen.findByText('Materiais aguardando aprovação')).closest('section');

    await within(card).findByText('Kit novo da Ana');
    expect(within(card).queryByText('Kit da Ana')).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: 'Publicar na loja' }));

    await waitFor(() => expect(patchAdminProduct).toHaveBeenCalledWith({ id: 'p3', active: true }));
  });

  it('falha de rede ao carregar mostra mensagem em português com "Tentar de novo" (B24)', async () => {
    fetchAdminUsers.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    render(<PlatformTab />);

    expect(await screen.findByRole('alert')).toHaveTextContent(NETWORK_ERROR_MESSAGE);
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }));

    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(fetchAdminUsers).toHaveBeenCalledTimes(2);
  });

  it('sessão vencida chama onAuthExpired (B24)', async () => {
    const onAuthExpired = vi.fn();
    fetchAdminUsers.mockRejectedValueOnce(
      Object.assign(new Error('Sessão admin expirada.'), { code: 'ADMIN_SESSION_INVALID' }),
    );
    render(<PlatformTab onAuthExpired={onAuthExpired} />);

    await waitFor(() => expect(onAuthExpired).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
