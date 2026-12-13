import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ProductDetailsPage } from '../ProductDetailsPage';
import { fetchProductByIdentifier } from '../../services/products';

// ════════════════════════════════════════════════════════════════════
// Página de produto — LOJA-05, 15, 20 e 22.
// ════════════════════════════════════════════════════════════════════

vi.mock('../../services/products', () => ({
  fetchProductByIdentifier: vi.fn(),
  fetchCrossSellSuggestions: vi.fn(async () => ({ products: [], strategy: '' })),
}));

vi.mock('../../hooks/useCart', () => ({
  useCart: () => ({ addToCart: () => ({ ok: true, message: '' }) }),
}));

vi.mock('../../hooks/useToast', () => ({
  useToast: () => ({ pushToast: vi.fn() }),
}));

vi.mock('../../hooks/useAuth', () => ({
  useAuth: () => ({ customerSession: null, logoutCustomer: vi.fn() }),
}));

function renderEm(caminho) {
  return render(
    <MemoryRouter initialEntries={[caminho]}>
      <Routes>
        <Route path="/produtos/:slug" element={<ProductDetailsPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

afterEach(() => {
  vi.clearAllMocks();
});

describe('ProductDetailsPage', () => {
  it('mostra a descrição comum abaixo da própria, preservando quebras de linha', async () => {
    fetchProductByIdentifier.mockResolvedValue({
      id: 'p1',
      slug: 'kit',
      name: 'Kit Volta às Aulas',
      price: 64.9,
      description: 'Descrição própria',
      sharedDescription: { title: 'Sobre os materiais', text: 'Linha 1\nLinha 2' },
    });
    renderEm('/produtos/kit');

    const bloco = await screen.findByRole('region', { name: 'Sobre os materiais' });
    expect(bloco).toHaveTextContent('Linha 1');
    expect(bloco.querySelector('p')).toHaveClass('whitespace-pre-line');
    expect(screen.getByText('Descrição própria')).toBeInTheDocument();
  });

  it('sem descrição comum, nenhum bloco extra aparece', async () => {
    fetchProductByIdentifier.mockResolvedValue({
      id: 'p1',
      slug: 'kit',
      name: 'Kit Volta às Aulas',
      price: 64.9,
      sharedDescription: null,
    });
    renderEm('/produtos/kit');

    await screen.findByRole('heading', { level: 1, name: 'Kit Volta às Aulas' });
    expect(screen.queryByRole('region', { name: /Sobre os materiais/i })).toBeNull();
  });

  it('produto inexistente é "não encontrado", com saída para o catálogo (LOJA-05)', async () => {
    fetchProductByIdentifier.mockResolvedValue(null);
    renderEm('/produtos/123');

    expect(
      await screen.findByRole('heading', { level: 1, name: /Produto não encontrado/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Ver o catálogo/i })).toHaveAttribute(
      'href',
      '/produtos',
    );
    expect(screen.queryByRole('button', { name: /Tentar novamente/i })).toBeNull();
  });

  it('falha de rede oferece "Tentar novamente", que refaz a busca (LOJA-15)', async () => {
    fetchProductByIdentifier
      .mockRejectedValueOnce(new Error('Não conseguimos falar com a loja.'))
      .mockResolvedValueOnce({ id: 'p1', slug: 'kit', name: 'Kit Volta às Aulas', price: 64.9 });
    renderEm('/produtos/kit');

    fireEvent.click(await screen.findByRole('button', { name: /Tentar novamente/i }));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Kit Volta às Aulas' }),
    ).toBeInTheDocument();
  });

  it('o nome é o h1, e a frase de entrega não se repete com os benefícios padrão (LOJA-20/22)', async () => {
    fetchProductByIdentifier.mockResolvedValue({
      id: 'p1',
      slug: 'kit',
      name: 'Kit Volta às Aulas',
      price: 64.9,
      isKit: true,
      kitItems: ['Painel de boas-vindas', { name: 'Crachás' }],
    });
    renderEm('/produtos/kit');

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Kit Volta às Aulas' }),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/PDF em alta resolução/i)).toHaveLength(1);
    expect(screen.getByText('Painel de boas-vindas')).toBeInTheDocument();
    expect(screen.getByText('Crachás')).toBeInTheDocument();
  });

  it('miniaturas da galeria têm nome acessível e marcam a mídia ativa', async () => {
    fetchProductByIdentifier.mockResolvedValue({
      id: 'p1',
      slug: 'kit',
      name: 'Kit Volta às Aulas',
      price: 64.9,
      images: ['https://cdn.test/a.webp', 'https://cdn.test/b.webp'],
      videos: ['https://cdn.test/demo.mp4'],
    });
    renderEm('/produtos/kit');

    const foto1 = await screen.findByRole('button', { name: 'Ver foto 1 de 3' });
    expect(foto1).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Ver foto 2 de 3' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );

    const video = screen.getByRole('button', { name: 'Ver vídeo 3 de 3' });
    fireEvent.click(video);
    expect(video).toHaveAttribute('aria-pressed', 'true');
    expect(foto1).toHaveAttribute('aria-pressed', 'false');
    expect(document.querySelector('video')).toHaveAttribute('src', 'https://cdn.test/demo.mp4');
  });

  it('link do YouTube vira iframe no domínio youtube-nocookie (o que a CSP libera)', async () => {
    fetchProductByIdentifier.mockResolvedValue({
      id: 'p1',
      slug: 'kit',
      name: 'Kit Volta às Aulas',
      price: 64.9,
      images: ['https://cdn.test/a.webp'],
      videos: ['https://youtu.be/dQw4w9WgXcQ?si=abc'],
    });
    renderEm('/produtos/kit');

    fireEvent.click(await screen.findByRole('button', { name: 'Ver vídeo 2 de 2' }));
    expect(screen.getByTitle('Vídeo do produto')).toHaveAttribute(
      'src',
      'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
    );
  });

  it('vídeo que não carrega vira aviso em vez de player vazio (M29)', async () => {
    const VIDEO = 'https://abc.supabase.co/storage/v1/object/public/product_videos/aula.mp4';
    fetchProductByIdentifier.mockResolvedValue({
      id: 'p1',
      slug: 'kit',
      name: 'Kit Volta às Aulas',
      price: 64.9,
      images: ['https://cdn.test/a.webp'],
      videos: [VIDEO],
    });
    renderEm('/produtos/kit');

    fireEvent.click(await screen.findByRole('button', { name: 'Ver vídeo 2 de 2' }));
    const player = document.querySelector('video');
    expect(player).toHaveAttribute('src', VIDEO);

    fireEvent.error(player);

    expect(document.querySelector('video')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Não foi possível carregar este vídeo');
  });
});
