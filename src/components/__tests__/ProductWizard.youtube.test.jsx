import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ProductWizard } from '../ProductWizard';

// ════════════════════════════════════════════════════════════════════
// M41 (revisão de 12/12/2026): o campo "Ou cole um link do YouTube" era um
// <form> DENTRO do form do wizard. O submit dele subia até o ModalWizard:
// "Usar link" e o Enter pulavam para "Preço e tipo", e o link de outro site
// sumia sem a mensagem de erro aparecer.
// ════════════════════════════════════════════════════════════════════

const pushToast = vi.fn();
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ pushToast }) }));
vi.mock('../../services/admin-panel', () => ({
  requestAiAssist: vi.fn(),
  uploadProductAsset: vi.fn(),
}));

const PRODUTO = {
  id: 'p1',
  name: 'Kit Festa Junina',
  categoryId: 'c1',
  description: 'Kit completo',
  downloadUrl: 'product_files/kit.pdf',
  price: 19.9,
  images: ['https://abc.supabase.co/storage/v1/object/public/product_images/a.png'],
  videos: [''],
};

function abrirPassoDeMidia(onSubmit = vi.fn()) {
  render(
    <ProductWizard
      isOpen
      onClose={vi.fn()}
      onSubmit={onSubmit}
      categories={[{ id: 'c1', name: 'Festas' }]}
      initialProduct={PRODUTO}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: /Avançar/ }));
  return screen.getByLabelText('Link do YouTube para Vídeo 1');
}

function aindaNoPassoDeMidia() {
  expect(screen.getByLabelText('Link do YouTube para Vídeo 1')).toBeInTheDocument();
  expect(screen.queryByLabelText('Preço (R$) *')).toBeNull();
}

describe('ProductWizard · link do YouTube (M41)', () => {
  beforeEach(() => pushToast.mockClear());

  it('"Usar link" aplica o vídeo e NÃO avança o wizard', () => {
    const onSubmit = vi.fn();
    const campo = abrirPassoDeMidia(onSubmit);

    fireEvent.change(campo, { target: { value: 'https://youtu.be/dQw4w9WgXcQ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Usar link' }));

    aindaNoPassoDeMidia();
    expect(campo).toHaveValue('');
    expect(screen.getByText(/dQw4w9WgXcQ/)).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(pushToast).not.toHaveBeenCalledWith(expect.anything(), 'error');
  });

  it('Enter no campo do link também só aplica o link', () => {
    const campo = abrirPassoDeMidia();

    fireEvent.change(campo, { target: { value: 'https://youtu.be/dQw4w9WgXcQ' } });
    fireEvent.keyDown(campo, { key: 'Enter' });

    aindaNoPassoDeMidia();
    expect(screen.getByText(/dQw4w9WgXcQ/)).toBeInTheDocument();
  });

  it('link de outro site mostra o erro e fica no passo', () => {
    const campo = abrirPassoDeMidia();

    fireEvent.change(campo, { target: { value: 'https://vimeo.com/123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Usar link' }));

    aindaNoPassoDeMidia();
    expect(screen.getByText(/Cole um link do YouTube/)).toBeInTheDocument();
  });
});
