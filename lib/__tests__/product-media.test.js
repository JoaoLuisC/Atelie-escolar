import { createRequire } from 'node:module';

import { describe, expect, it } from 'vitest';

// lib/product-media.js — links de imagem, vídeo e arquivo do
// produto validados na gravação.

const { validateProductMedia, isHttpsUrl } = createRequire(import.meta.url)('../product-media.js');

const STORAGE_IMG = 'https://abc.supabase.co/storage/v1/object/public/product_images/a.png';

describe('validateProductMedia', () => {
  it('aceita imagens https, vídeo do YouTube e arquivo do Storage', () => {
    expect(
      validateProductMedia({
        images: [STORAGE_IMG],
        imageUrl: STORAGE_IMG,
        videos: ['https://www.youtube.com/watch?v=abc'],
        downloadUrl: 'product_files/kit-natal.pdf',
      }),
    ).toBeNull();
  });

  it('produto sem arquivo ainda é permitido', () => {
    expect(validateProductMedia({ images: [STORAGE_IMG], downloadUrl: '' })).toBeNull();
  });

  it.each([
    'javascript:alert(1)',
    'data:image/png;base64,AAAA',
    'http://site.com/a.png',
    '//evil.com/a.png',
    'a.png',
  ])('recusa imagem "%s"', (url) => {
    expect(validateProductMedia({ images: [url] })).toMatch(/imagem/);
  });

  it('recusa a imagem principal fora do padrão mesmo com a galeria ok', () => {
    expect(validateProductMedia({ images: [STORAGE_IMG], imageUrl: 'javascript:x' })).toMatch(
      /imagem/,
    );
  });

  it('recusa vídeo sem https', () => {
    expect(validateProductMedia({ videos: ['http://youtube.com/x'] })).toMatch(/vídeo/);
  });

  it('recusa arquivo de download fora do Storage (Drive, caminho com ..)', () => {
    expect(
      validateProductMedia({ downloadUrl: 'https://drive.google.com/file/d/123/view' }),
    ).toMatch(/Storage/);
    expect(validateProductMedia({ downloadUrl: 'product_files/../segredo.pdf' })).toMatch(
      /Storage/,
    );
  });

  it('recusa arquivo de download nos buckets públicos da vitrine', () => {
    // product_images/product_videos são públicos: o PDF pago ficaria aberto.
    for (const ref of ['product_videos/aula.mp4', 'product_images/kit.pdf']) {
      expect(validateProductMedia({ downloadUrl: ref })).toMatch(/Storage/);
    }
    expect(validateProductMedia({ downloadUrl: 'product_files/kit.pdf' })).toBeNull();
  });

  it('recusa imagem https de host que a CSP bloqueia (sumiria na página do produto)', () => {
    expect(validateProductMedia({ images: ['https://cdn.outro-site.com/a.png'] })).toMatch(
      /imagem/,
    );
    // `*.supabase.co` não pode virar "qualquer coisa terminada em supabase.co".
    expect(validateProductMedia({ images: ['https://evilsupabase.co/a.png'] })).toMatch(/imagem/);
  });

  it('vídeo: YouTube ou Storage (media-src); outro host é recusado', () => {
    const storageVideo = 'https://abc.supabase.co/storage/v1/object/public/product_videos/a.mp4';
    expect(validateProductMedia({ videos: ['https://youtu.be/abc', storageVideo] })).toBeNull();
    expect(validateProductMedia({ videos: ['https://vimeo.com/123'] })).toMatch(/vídeo/);
  });

  describe('arquivo de professora (sellerId)', () => {
    const SELLER = 'CCCCCCCC-cccc-4ccc-8ccc-cccccccccccc';
    const own = `product_files/${SELLER.toLowerCase()}/1765500000000-abc123-kit.pdf`;

    it('aceita arquivo da pasta dela, inclusive pela URL do Storage', () => {
      expect(validateProductMedia({ downloadUrl: own, sellerId: SELLER })).toBeNull();
      expect(
        validateProductMedia({
          downloadUrl: `https://abc.supabase.co/storage/v1/object/public/${own}`,
          sellerId: SELLER,
        }),
      ).toBeNull();
    });

    it.each([
      ['raiz do bucket (arquivo da dona)', 'product_files/kit-pago.pdf'],
      ['pasta de outra professora', 'product_files/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/k.pdf'],
      ['prefixo parecido', 'product_files/cccccccc-cccc-4ccc-8ccc-cccccccccccc0/k.pdf'],
      ['travessia', 'product_files/cccccccc-cccc-4ccc-8ccc-cccccccccccc/../kit-pago.pdf'],
    ])('recusa %s', (_label, downloadUrl) => {
      expect(validateProductMedia({ downloadUrl, sellerId: SELLER })).not.toBeNull();
    });

    it('sem sellerId (admin) a raiz do bucket continua valendo', () => {
      expect(validateProductMedia({ downloadUrl: 'product_files/kit-pago.pdf' })).toBeNull();
    });
  });

  it('isHttpsUrl recusa endereço longo demais', () => {
    expect(isHttpsUrl(`https://a.com/${'x'.repeat(1000)}`)).toBe(false);
  });
});
