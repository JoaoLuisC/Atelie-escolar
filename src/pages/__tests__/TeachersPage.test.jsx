import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TeachersPage } from '../TeachersPage';
import {
  createTeacherProduct,
  fetchTeacherDashboard,
  setTeacherProductActive,
  uploadTeacherMaterialFile,
} from '../../services/teacher-panel';

// ════════════════════════════════════════════════════════════════════
// Área do professor — revisão de 12/12/2026.
//   • B6: o arquivo do material é ENVIADO pela página (antes era um campo de
//     link que o servidor sempre recusava) e o material espera aprovação.
//   • B23: "Sair" com a rede fora avisa que a sessão continua aberta.
// ════════════════════════════════════════════════════════════════════

const logoutAdmin = vi.fn();
const pushToast = vi.fn();

vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ logoutAdmin }) }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ pushToast }) }));
vi.mock('../../components/admin/tabs/AccountTab', () => ({ AccountTab: () => null }));
vi.mock('../../services/teacher-panel', () => ({
  createTeacherProduct: vi.fn(),
  fetchTeacherDashboard: vi.fn(),
  setTeacherProductActive: vi.fn(),
  uploadTeacherMaterialFile: vi.fn(),
}));

const DASHBOARD = {
  summary: { products: 3, activeProducts: 1 },
  categories: [],
  products: [
    {
      id: 'p1',
      name: 'Kit na loja',
      price: 10,
      sales: 2,
      revenue: 20,
      active: true,
      approved: true,
    },
    { id: 'p2', name: 'Kit novo', price: 5, sales: 0, revenue: 0, active: false, approved: false },
    {
      id: 'p3',
      name: 'Kit pausado',
      price: 7,
      sales: 1,
      revenue: 7,
      active: false,
      approved: true,
    },
  ],
};

function renderPage() {
  return render(
    <MemoryRouter>
      <TeachersPage />
    </MemoryRouter>,
  );
}

function linhaDo(nome) {
  return screen.getByText(nome).closest('div.flex');
}

beforeEach(() => {
  vi.clearAllMocks();
  fetchTeacherDashboard.mockResolvedValue(DASHBOARD);
});

describe('TeachersPage', () => {
  it('mostra a situação de cada material; o que espera aprovação não tem "Ativar"', async () => {
    renderPage();
    await screen.findByText('Kit novo');

    expect(within(linhaDo('Kit na loja')).getByText('Na loja')).toBeInTheDocument();
    expect(within(linhaDo('Kit na loja')).getByRole('button', { name: 'Pausar' })).toBeEnabled();

    expect(within(linhaDo('Kit novo')).getByText('Aguardando aprovação')).toBeInTheDocument();
    expect(within(linhaDo('Kit novo')).queryByRole('button')).toBeNull();

    expect(within(linhaDo('Kit pausado')).getByText('Pausado')).toBeInTheDocument();
    fireEvent.click(within(linhaDo('Kit pausado')).getByRole('button', { name: 'Ativar' }));
    await waitFor(() => expect(setTeacherProductActive).toHaveBeenCalledWith('p3', true));
  });

  it('o arquivo é enviado pela página e a referência devolvida vai no cadastro (B6)', async () => {
    uploadTeacherMaterialFile.mockResolvedValue('product_files/uid/1765500000000-abc123-kit.pdf');
    createTeacherProduct.mockResolvedValue({ id: 'p9', pendingApproval: true });
    renderPage();
    await screen.findByText('Kit novo');

    fireEvent.change(screen.getByPlaceholderText('Nome do material'), {
      target: { value: 'Kit Natal' },
    });
    fireEvent.change(screen.getByPlaceholderText('Preço'), { target: { value: '12.5' } });
    const pdf = new File(['%PDF'], 'kit-natal.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByLabelText(/Arquivo do material/), { target: { files: [pdf] } });

    expect(await screen.findByText('Arquivo enviado: kit-natal.pdf')).toBeInTheDocument();
    expect(uploadTeacherMaterialFile).toHaveBeenCalledWith(pdf, expect.any(Function));

    fireEvent.click(screen.getByRole('button', { name: 'Cadastrar material' }));

    await waitFor(() => expect(createTeacherProduct).toHaveBeenCalledTimes(1));
    expect(createTeacherProduct.mock.calls[0][0]).toMatchObject({
      name: 'Kit Natal',
      price: 12.5,
      downloadUrl: 'product_files/uid/1765500000000-abc123-kit.pdf',
    });
    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith(expect.stringMatching(/aprovação/), 'success'),
    );
  });

  it('sem arquivo enviado não cadastra', async () => {
    renderPage();
    await screen.findByText('Kit novo');

    fireEvent.change(screen.getByPlaceholderText('Nome do material'), {
      target: { value: 'Kit Natal' },
    });
    fireEvent.change(screen.getByPlaceholderText('Preço'), { target: { value: '12.5' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Cadastrar material' }).closest('form'));

    expect(createTeacherProduct).not.toHaveBeenCalled();
    expect(pushToast).toHaveBeenCalledWith(
      'Envie o arquivo do material antes de cadastrar.',
      'error',
    );
  });

  it('"Sair" que falha avisa que a sessão continua ativa (B23)', async () => {
    logoutAdmin.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    renderPage();
    await screen.findByText('Kit novo');

    fireEvent.click(screen.getByRole('button', { name: 'Sair' }));

    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith(
        expect.stringMatching(/sessão continua ATIVA.*Sem conexão/),
        'error',
      ),
    );
  });
});
