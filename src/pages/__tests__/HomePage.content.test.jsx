import { MemoryRouter } from 'react-router-dom';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { HomePage } from '../HomePage';
import { fetchHomeContent } from '../../services/products';

// A home montada a partir do conteúdo salvo no painel (aba "Página inicial").

vi.mock('../../services/products', () => ({
  fetchHomeContent: vi.fn(),
  fetchHomeSections: vi.fn(async () => []),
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

function renderHome() {
  return render(
    <MemoryRouter>
      <HomePage />
    </MemoryRouter>,
  );
}

afterEach(() => {
  vi.clearAllMocks();
});

describe('HomePage · conteúdo configurável', () => {
  it('usa o título salvo, com o trecho entre asteriscos destacado', async () => {
    fetchHomeContent.mockResolvedValue({ hero: { title: 'Materiais com *amor*' } });
    renderHome();

    const h1 = await screen.findByRole('heading', { level: 1 });
    expect(h1).toHaveTextContent('Materiais com amor');
    // No banner o destaque sai em letra cursiva.
    expect(screen.getByText('amor').className).toMatch(/font-script/);
  });

  it('bloco desligado não aparece', async () => {
    fetchHomeContent.mockResolvedValue({
      blocks: [{ id: 'howItWorks', enabled: false }],
    });
    renderHome();

    await screen.findByRole('heading', { level: 1 });
    expect(document.getElementById('como-funciona')).toBeNull();
  });

  it('imagem do hero aparece inteira (object-contain) quando configurada', async () => {
    fetchHomeContent.mockResolvedValue({
      hero: { imageUrl: 'https://x.supabase.co/hero.png', imageAlt: 'Painel da professora' },
    });
    renderHome();

    const img = await screen.findByAltText('Painel da professora');
    expect(img).toHaveClass('object-contain');
  });

  it('falha ao carregar a configuração cai nos textos padrão, sem quebrar', async () => {
    fetchHomeContent.mockRejectedValue(new Error('rede'));
    renderHome();

    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(
      /Painéis e recursos pedagógicos/,
    );
  });

  it('testemunhos e redes vazios somem', async () => {
    fetchHomeContent.mockResolvedValue({
      socialProof: { testimonials: [], instagramUrl: '', tiktokUrl: '' },
    });
    renderHome();

    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByText(/Carla M\./)).toBeNull();
    // O rodapé (Shell) tem o próprio botão do Instagram, com o @ da conta; o
    // que some é o botão da seção. Sobra um só.
    expect(screen.getAllByText('@profamarciarcardoso')).toHaveLength(1);
  });
});

describe('HomePage · banner com foto, degradê e enfeites', () => {
  it('com foto do banner, renderiza <picture> com uma versão por tela e o texto por cima', async () => {
    fetchHomeContent.mockResolvedValue({
      hero: {
        title: 'Volta às aulas',
        banner: {
          desktop: 'https://x.supabase.co/d.jpg',
          tablet: 'https://x.supabase.co/t.jpg',
          mobile: 'https://x.supabase.co/m.jpg',
          alt: 'Arte do banner',
          textOverlay: true,
        },
      },
    });
    renderHome();

    const img = await screen.findByAltText('Arte do banner');
    expect(img).toHaveAttribute('src', 'https://x.supabase.co/d.jpg');
    const sources = img.closest('picture').querySelectorAll('source');
    expect([...sources].map((s) => s.getAttribute('srcset'))).toEqual([
      'https://x.supabase.co/m.jpg',
      'https://x.supabase.co/t.jpg',
    ]);
    expect(screen.getByRole('heading', { level: 1 })).toHaveClass('text-white');
  });

  it('degradê usa as cores e o ângulo configurados', async () => {
    fetchHomeContent.mockResolvedValue({
      hero: {
        backgroundStyle: 'linear',
        backgroundStops: ['#111111', '#222222', '#333333'],
        gradientAngle: 90,
      },
    });
    renderHome();

    const h1 = await screen.findByRole('heading', { level: 1 });
    const section = h1.closest('section');
    expect(section.style.background).toContain('90deg');
    // O jsdom normaliza a cor para rgb().
    expect(section.style.background).toContain('rgb(17, 17, 17)');
    expect(section.style.background).toContain('rgb(51, 51, 51)');
  });

  it('sem nada configurado, o enfeite é a estampa de material escolar no fundo — sem estrela', async () => {
    fetchHomeContent.mockResolvedValue({});
    renderHome();

    const h1 = await screen.findByRole('heading', { level: 1 });
    const hero = h1.closest('section');
    // Uma estampa só (SVG) cobrindo o banner, com a coruja e os 8 desenhos.
    const pattern = hero.querySelector('[data-testid="hero-pattern"]');
    expect(pattern).not.toBeNull();
    expect(pattern).toHaveAttribute('aria-hidden', 'true');
    expect(pattern.querySelector('image')).toHaveAttribute('href', '/enfeites/coruja.webp');
    expect(pattern.querySelectorAll('pattern svg').length).toBeGreaterThanOrEqual(8);
    // A única imagem é a ilustração de material escolar, decorativa.
    const images = hero.querySelectorAll('img');
    expect(images).toHaveLength(1);
    expect(images[0]).toHaveAttribute('src', '/enfeites/livros-e-lapis.webp');
    expect(images[0]).toHaveAttribute('alt', '');
    expect(hero).not.toHaveTextContent('⭐');
  });

  it('emojis digitados no painel entram no lugar dos desenhos', async () => {
    fetchHomeContent.mockResolvedValue({ hero: { icons: '🍎, 🎒' } });
    renderHome();

    const h1 = await screen.findByRole('heading', { level: 1 });
    const hero = h1.closest('section');
    expect(hero).toHaveTextContent('🍎');
    expect(hero).toHaveTextContent('🎒');
    // Sem estampa e sem a ilustração: só os emojis (e a onda da base).
    expect(hero.querySelector('[data-testid="hero-pattern"]')).toBeNull();
    expect(hero.querySelector('img')).toBeNull();
  });

  it('imagens flutuantes substituem os emojis', async () => {
    fetchHomeContent.mockResolvedValue({
      hero: { floatingImages: ['https://x.supabase.co/estrela.png'] },
    });
    renderHome();

    await screen.findByRole('heading', { level: 1 });
    const floating = document.querySelectorAll('img[src="https://x.supabase.co/estrela.png"]');
    expect(floating.length).toBeGreaterThan(0);
    expect(screen.queryByText('✏️')).toBeNull();
  });
});
