import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ResetPasswordPage } from '../ResetPasswordPage';

const sessaoDoLink = { data: { session: { access_token: 'token-do-link' } }, error: null };
const auth = {
  // Sessão que SOBROU no navegador (outra pessoa): nunca habilita o formulário.
  getSession: vi.fn(async () => ({ data: { session: { access_token: 'velha' } }, error: null })),
  exchangeCodeForSession: vi.fn(async () => sessaoDoLink),
  setSession: vi.fn(),
  verifyOtp: vi.fn(async () => sessaoDoLink),
  updateUser: vi.fn(async () => ({ data: {}, error: null })),
  signOut: vi.fn(async () => ({ error: null })),
};
// `clearSupabaseBrowserSession` é a de verdade: chama o `signOut` do cliente
// abaixo e apaga as chaves do storage.
vi.mock('../../services/supabase-browser', async (importOriginal) => ({
  ...(await importOriginal()),
  getSupabaseBrowserClient: async () => ({ auth }),
}));
const pushToast = vi.fn();
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ pushToast }) }));

function abrir(url) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <ResetPasswordPage />
    </MemoryRouter>,
  );
}

const SENHA = 'NovaSenha1!';

describe('recuperação de senha', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('link no formato ?code=: troca o código UMA vez, explicitamente, e habilita o formulário', async () => {
    abrir('/reset-password?code=unico');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Salvar nova senha' })).toBeEnabled(),
    );
    expect(auth.exchangeCodeForSession).toHaveBeenCalledTimes(1);
    expect(auth.exchangeCodeForSession).toHaveBeenCalledWith('unico');
    expect(auth.getSession).not.toHaveBeenCalled();
    expect(auth.setSession).not.toHaveBeenCalled();
  });

  it('troca token_hash por sessão somente quando a página é aberta', async () => {
    abrir('/reset-password?redirect=%2Fdownloads&token_hash=abc&type=recovery');
    await waitFor(() =>
      expect(auth.verifyOtp).toHaveBeenCalledWith({ token_hash: 'abc', type: 'recovery' }),
    );
  });

  it('limpa token_hash e type da URL sem deixar "?" sobrando', async () => {
    const replaceState = vi.spyOn(globalThis.history, 'replaceState');
    abrir('/reset-password?token_hash=abc&type=recovery');
    await waitFor(() => expect(replaceState).toHaveBeenCalledWith({}, '', '/reset-password'));
    replaceState.mockRestore();
  });

  it('mantém os parâmetros que sobram depois de consumir o token', async () => {
    const replaceState = vi.spyOn(globalThis.history, 'replaceState');
    abrir('/reset-password?token_hash=abc&type=recovery&redirect=%2Fcheckout');
    await waitFor(() =>
      expect(replaceState).toHaveBeenCalledWith({}, '', '/reset-password?redirect=%2Fcheckout'),
    );
    replaceState.mockRestore();
  });

  it('link no formato do template (SiteURL + next) mostra o destino de dentro do next', async () => {
    const next = encodeURIComponent('https://loja.test/reset-password?redirect=/admin');
    abrir(`/reset-password?token_hash=abc&type=recovery&next=${next}`);
    expect(await screen.findByText('o login do painel')).toBeInTheDocument();
  });

  it('next apontando para fora da allowlist cai em Meus produtos', async () => {
    const next = encodeURIComponent('https://evil.test/x?redirect=https://evil.test');
    abrir(`/reset-password?token_hash=abc&type=recovery&next=${next}`);
    expect(await screen.findByText('Meus produtos')).toBeInTheDocument();
  });
});

describe('a sessão do link não sobra no navegador (G3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sem link nesta visita, a sessão que sobrou NÃO habilita o formulário', async () => {
    abrir('/reset-password');

    expect(await screen.findByRole('alert')).toHaveTextContent(/abra o link que enviamos/i);
    expect(screen.getByRole('button', { name: 'Salvar nova senha' })).toBeDisabled();
    expect(screen.getByLabelText('Nova senha')).toBeDisabled();
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it('link vencido: a sessão antiga sai ANTES da troca e o formulário fica desabilitado', async () => {
    auth.verifyOtp.mockResolvedValueOnce({
      data: { session: null },
      error: Object.assign(new Error('Token has expired or is invalid'), { code: 'otp_expired' }),
    });

    abrir('/reset-password?token_hash=vencido&type=recovery');

    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith(expect.stringMatching(/expirou/), 'error'),
    );
    expect(screen.getByRole('button', { name: 'Salvar nova senha' })).toBeDisabled();
    expect(auth.signOut.mock.invocationCallOrder[0]).toBeLessThan(
      auth.verifyOtp.mock.invocationCallOrder[0],
    );
  });

  it('erro do Supabase na URL do link: nem tenta a troca', async () => {
    abrir('/reset-password?error=access_denied&error_code=otp_expired');

    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith(expect.stringMatching(/expirou/), 'error'),
    );
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    expect(auth.exchangeCodeForSession).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Salvar nova senha' })).toBeDisabled();
  });

  it('senha trocada: a sessão do link sai do navegador logo depois do updateUser', async () => {
    abrir('/reset-password?token_hash=abc&type=recovery');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Salvar nova senha' })).toBeEnabled(),
    );
    auth.signOut.mockClear();

    fireEvent.change(screen.getByLabelText('Nova senha'), { target: { value: SENHA } });
    fireEvent.change(screen.getByLabelText('Confirmar nova senha'), { target: { value: SENHA } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar nova senha' }));

    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith('Senha redefinida com sucesso.', 'success'),
    );
    expect(auth.updateUser).toHaveBeenCalledWith({ password: SENHA });
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(auth.updateUser.mock.invocationCallOrder[0]).toBeLessThan(
      auth.signOut.mock.invocationCallOrder[0],
    );
  });

  it('falha que não é da senha: a sessão sai e o formulário trava', async () => {
    abrir('/reset-password?token_hash=abc&type=recovery');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Salvar nova senha' })).toBeEnabled(),
    );
    auth.signOut.mockClear();
    auth.updateUser.mockResolvedValueOnce({
      data: null,
      error: Object.assign(new Error('Auth session missing!'), {
        name: 'AuthSessionMissingError',
      }),
    });

    fireEvent.change(screen.getByLabelText('Nova senha'), { target: { value: SENHA } });
    fireEvent.change(screen.getByLabelText('Confirmar nova senha'), { target: { value: SENHA } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar nova senha' }));

    await waitFor(() => expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Salvar nova senha' })).toBeDisabled(),
    );
  });

  it('senha igual à anterior: mantém a sessão do link para ela tentar outra', async () => {
    abrir('/reset-password?token_hash=abc&type=recovery');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Salvar nova senha' })).toBeEnabled(),
    );
    auth.signOut.mockClear();
    auth.updateUser.mockResolvedValueOnce({
      data: null,
      error: Object.assign(new Error('New password should be different from the old password.'), {
        code: 'same_password',
      }),
    });

    fireEvent.change(screen.getByLabelText('Nova senha'), { target: { value: SENHA } });
    fireEvent.change(screen.getByLabelText('Confirmar nova senha'), { target: { value: SENHA } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar nova senha' }));

    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith(
        'A nova senha precisa ser diferente da anterior.',
        'error',
      ),
    );
    expect(auth.signOut).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Salvar nova senha' })).toBeEnabled();
  });
});
