// ════════════════════════════════════════════════════════════════════
// LINKS DE MÍDIA E ARQUIVO DO PRODUTO — validados na gravação.
//
// Imagens, vídeos e o arquivo de download eram gravados como texto livre. O
// registro de 24/05 dizia que um schema bloqueava `javascript:`/`data:`, mas ele
// morava numa rota de dev que foi removida — a proteção afirmada não existia.
//
// As regras:
//   • imagem e vídeo: só `https://` com host. Viram `src` na página pública;
//     `http:` quebraria o HTTPS da loja e `javascript:`/`data:` não têm uso
//     legítimo aqui.
//   • e o host precisa ser um que a CSP da loja deixa carregar
//     (lib/security-headers.js): imagem de outro site passava aqui e depois o
//     navegador a bloqueava em silêncio na página do produto. Vídeo: YouTube
//     (vira iframe sem cookie) ou o Storage (`media-src`).
//   • arquivo de download: precisa ser uma referência que a ENTREGA aceita —
//     a mesma `parseStorageRef` de lib/storage-signed-url.js (bucket da
//     allowlist, sem travessia de caminho). Antes, um link do Drive ou um
//     caminho errado era aceito no cadastro e só falhava na hora em que a
//     cliente, já tendo pago, clicava em "Baixar".
//   • arquivo de PROFESSORA (`sellerId` informado): precisa estar na pasta dela,
//     `product_files/<sellerId>/…`, que é onde handlers/admin/upload-url.js grava
//     o envio de sessão `seller`. Sem isso, qualquer professora apontava o
//     produto dela para o PDF pago de outra (o caminho aparece no link assinado
//     do download de quem comprou) e vendia o arquivo alheio.
//   • vazio é permitido no arquivo (produto ainda sem arquivo, completado depois).
// ════════════════════════════════════════════════════════════════════

const { parseStorageRef } = require('./storage-signed-url');
const { CSP_IMG_HOSTS, CSP_MEDIA_HOSTS } = require('./security-headers');

const MAX_URL_LENGTH = 1000;

// Bucket onde o painel grava o arquivo pago (BUCKETS.download em
// handlers/admin/upload-url.js).
const DOWNLOAD_BUCKET = 'product_files';

// Os mesmos hosts que src/pages/ProductDetailsPage.jsx converte em iframe do
// youtube-nocookie (o único YouTube que a CSP libera em frame-src).
const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'youtu.be',
  'www.youtube-nocookie.com',
]);

function parseHttpsUrl(value) {
  const text = String(value || '').trim();
  if (!text || text.length > MAX_URL_LENGTH) return null;
  try {
    const url = new URL(text);
    return url.protocol === 'https:' && url.hostname ? url : null;
  } catch {
    return null;
  }
}

function isHttpsUrl(value) {
  return Boolean(parseHttpsUrl(value));
}

/** `host` casa com uma entrada da CSP (`https://www.x.com` ou `https://*.x.com`)? */
function hostAllowedByCsp(hostname, cspHosts) {
  const host = String(hostname || '').toLowerCase();
  return cspHosts.some((entry) => {
    const pattern = String(entry)
      .replace(/^https:\/\//, '')
      .toLowerCase();
    if (pattern.startsWith('*.')) {
      const suffix = pattern.slice(1); // ".supabase.co"
      return host.endsWith(suffix) && host.length > suffix.length;
    }
    return host === pattern;
  });
}

function isAllowedImageUrl(value) {
  const url = parseHttpsUrl(value);
  return Boolean(url) && hostAllowedByCsp(url.hostname, CSP_IMG_HOSTS);
}

function isAllowedVideoUrl(value) {
  const url = parseHttpsUrl(value);
  if (!url) return false;
  return (
    YOUTUBE_HOSTS.has(url.hostname.toLowerCase()) || hostAllowedByCsp(url.hostname, CSP_MEDIA_HOSTS)
  );
}

/**
 * O arquivo está na pasta da professora (`product_files/<sellerId>/…`)?
 * Comparação sem caixa: o id vem do token da sessão e o caminho, do banco.
 */
function isInSellerFolder(ref, sellerId) {
  const prefix = `${String(sellerId || '')
    .trim()
    .toLowerCase()}/`;
  if (prefix === '/') return false;
  return ref.bucket === DOWNLOAD_BUCKET && ref.path.toLowerCase().startsWith(prefix);
}

/**
 * Devolve a mensagem de erro (para a pessoa) ou `null` quando tudo é válido.
 *
 * @param {object} media
 * @param {string[]} [media.images]
 * @param {string}   [media.imageUrl]
 * @param {string[]} [media.videos]
 * @param {string}   [media.downloadUrl]
 * @param {string|null} [media.sellerId] professora dona do produto: com ele, o
 *   arquivo precisa estar na pasta dela. Sem ele (admin), só a regra geral.
 */
function validateProductMedia({
  images = [],
  imageUrl = '',
  videos = [],
  downloadUrl = '',
  sellerId = null,
} = {}) {
  const allImages = [...(Array.isArray(images) ? images : []), imageUrl].filter((url) =>
    String(url || '').trim(),
  );
  if (allImages.some((url) => !isAllowedImageUrl(url))) {
    return 'Toda imagem do produto precisa ser enviada pelo painel (endereço https:// do Storage da loja). Imagem de outro site não aparece na loja.';
  }

  if ((Array.isArray(videos) ? videos : []).some((url) => !isAllowedVideoUrl(url))) {
    return 'Todo vídeo do produto precisa ser um link do YouTube ou um vídeo enviado pelo painel.';
  }

  const file = String(downloadUrl || '').trim();
  if (file) {
    const ref = parseStorageRef(file);
    if (!ref) {
      return 'O arquivo para download precisa ser um arquivo enviado pelo painel (Storage da loja). Links externos, como Google Drive, não são entregues.';
    }
    if (sellerId && !isInSellerFolder(ref, sellerId)) {
      return 'O arquivo para download precisa ser um arquivo enviado por você pelo painel (botão "Enviar arquivo").';
    }
  }

  return null;
}

module.exports = { validateProductMedia, isHttpsUrl };
