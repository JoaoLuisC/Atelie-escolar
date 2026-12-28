// ════════════════════════════════════════════════════════════════════
// FOTOS DE PRODUTO MENORES — otimizador de imagens da hospedagem (Vercel).
//
// As fotos sobem para o Storage do jeito que saem do celular (130 a 200 kB
// cada). A home mostra 11 delas em cards de ~230 px: 1,7 MB só de foto, que era
// o que deixava a página lenta — o resto (HTML, JS, API) responde em ~100 ms.
//
// `/_vercel/image` devolve a mesma foto redimensionada, em WebP e com cache na
// borda. As larguras e a origem permitida estão em `vercel.json` ("images");
// largura fora daquela lista é recusada.
//
// REDE DE SEGURANÇA: o otimizador só existe em produção. Em dev, teste e
// prévia local a função devolve a URL original; e em produção, se ele falhar
// (cota do plano, origem fora do ar), `onError` troca para a foto original —
// a imagem nunca fica quebrada por causa dele.
// ════════════════════════════════════════════════════════════════════

const STORAGE_PATH = '/storage/v1/object/public/';
const QUALITY = 75;

function optimizerEnabled() {
  return import.meta.env.PROD && import.meta.env.MODE !== 'test';
}

function isOptimizable(url) {
  return (
    typeof url === 'string' &&
    url.startsWith('https://') &&
    url.includes('.supabase.co' + STORAGE_PATH) &&
    !/\.(svg|gif)(\?|$)/i.test(url)
  );
}

function optimizedUrl(url, width) {
  return `/_vercel/image?url=${encodeURIComponent(url)}&w=${width}&q=${QUALITY}`;
}

/**
 * Atributos de `<img>` para uma foto de produto: `src` na largura pedida,
 * `srcSet` para tela de alta densidade e o `onError` que volta para a foto
 * original. Espalhe no lugar do `src`: `<img {...productImageProps(url, 384, 640)} />`.
 *
 * @param {string} url      URL original da foto
 * @param {number} width    largura para tela comum (uma das de vercel.json)
 * @param {number} [width2x] largura para tela de alta densidade
 */
export function productImageProps(url, width, width2x) {
  if (!optimizerEnabled() || !isOptimizable(url)) return { src: url };
  const src = optimizedUrl(url, width);
  return {
    src,
    srcSet: width2x ? `${src} 1x, ${optimizedUrl(url, width2x)} 2x` : undefined,
    onError(event) {
      const img = event.currentTarget;
      if (img.dataset.fallback) return;
      img.dataset.fallback = '1';
      img.removeAttribute('srcset');
      img.src = url;
    },
  };
}
