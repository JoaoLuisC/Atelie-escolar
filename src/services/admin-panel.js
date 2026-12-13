import { apiRequest, apiError } from '../utils/api';
import { ERROR_CODES } from '../constants/error-codes';

async function request(path, options = {}) {
  const { response, data } = await apiRequest(path, {
    credentials: 'include',
    // Nada do painel passa pelo cache HTTP do navegador (ADM-01/ADM-24/CROSS-13
    // da validação de 2026-10-01). O servidor já responde `no-store`, mas
    // respostas antigas com `max-age=3600` podem continuar no cache de quem
    // abriu o painel antes do deploy — e eram elas que reapareciam depois de
    // salvar e depois do logout. O pedido `no-store` ignora o que estiver lá.
    cache: 'no-store',
    ...options,
  });

  if (response.status === 401) {
    throw apiError(data, 'Sessão admin expirada. Faça login novamente.', {
      defaultCode: ERROR_CODES.ADMIN_SESSION_INVALID,
    });
  }

  if (!response.ok || data.success === false) {
    throw apiError(data, 'Falha na operação admin.');
  }

  return data;
}

// M31 (revisão de 12/12/2026): o padrão de 15 s de apiRequest é menor que o
// pior caso destes endpoints. Gemini tem 25 s (lib/gemini.js); as redes sociais
// fazem até duas chamadas de 20 s mais um HEAD de 5 s
// (handlers/admin/social-publish.js). O servidor não para quando a tela
// desiste: o post saía, a tela dizia erro e o segundo clique duplicava.
const AI_TIMEOUT_MS = 40_000;
const SOCIAL_TIMEOUT_MS = 55_000;

/**
 * Estouro de tempo numa escrita que o servidor pode ter concluído: a mensagem
 * diz isso, e `uncertain` deixa a tela tratar sem comparar texto (regra A2).
 */
function uncertainOutcome(error, message) {
  if (error?.name !== 'TimeoutError') return error;
  const uncertain = new Error(message);
  uncertain.name = 'TimeoutError';
  uncertain.uncertain = true;
  return uncertain;
}

export async function fetchAdminDashboardData() {
  return request('/admin/dashboard');
}

export async function fetchAdminCategories() {
  return request('/admin/categories');
}

export async function createAdminCategory(payload) {
  return request('/admin/categories', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function updateAdminCategory(payload) {
  return request('/admin/categories', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function deleteAdminCategory(id) {
  return request(`/admin/categories?id=${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function fetchAdminCoupons() {
  return request('/admin/coupons');
}

export async function createAdminCoupon(payload) {
  return request('/admin/coupons', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function updateAdminCoupon(payload) {
  return request('/admin/coupons', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function deleteAdminCoupon(id) {
  return request(`/admin/coupons?id=${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function fetchAdminUsers() {
  return request('/admin/users');
}

export async function updateAdminUser(payload) {
  return request('/admin/users', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function deleteAdminUser(id) {
  return request(`/admin/users?id=${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function fetchAdminOrders(status = '') {
  const query = status ? `?status=${encodeURIComponent(status)}` : '';
  return request(`/admin/orders${query}`);
}

export async function fetchRefundRequests() {
  return request('/admin/refund-requests');
}

export async function updateRefundRequest(payload) {
  return request('/admin/refund-requests', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function assignAdminProductSeller(productId, sellerId) {
  return request('/admin/product-seller', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ productId, sellerId }),
  });
}

// Qual professora administra a loja (handlers/admin/store-owner.js).
export async function fetchStoreOwner() {
  return request('/admin/store-owner');
}

export async function setStoreOwner(sellerId) {
  return request('/admin/store-owner', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sellerId }),
  });
}

export async function patchAdminProduct(payload) {
  return request('/admin/products', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

/** Última análise salva da aba Vendas → Estudo de vendas (não gasta cota da IA). */
export async function fetchSalesStudy() {
  return request('/admin/sales-study');
}

/** Gera uma análise nova dos últimos `days` dias (usa a IA). */
export async function generateSalesStudy(days = 30) {
  try {
    return await request('/admin/sales-study', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ days }),
      timeoutMs: AI_TIMEOUT_MS,
    });
  } catch (error) {
    throw uncertainOutcome(
      error,
      'A análise demorou para responder e pode ter sido gerada. Confira abaixo antes de gerar de novo.',
    );
  }
}

export async function fetchAdminSetting(key) {
  return request(`/admin/settings?key=${encodeURIComponent(key)}`);
}

/**
 * `extra` leva campos que acompanham a escrita sem serem gravados — hoje,
 * `confirmationCode` (código do 2FA vigente) e `totpVerificationCode` (código
 * gerado a partir de um segredo TOTP novo). Ver handlers/admin/settings.js.
 */
export async function saveAdminSetting({ key, value, ...extra }) {
  return request('/admin/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...extra, key, value }),
  });
}

export async function fetchAdminFunnel(days = 30) {
  const query = Number.isFinite(Number(days)) ? `?days=${encodeURIComponent(days)}` : '';
  return request(`/admin/funnel${query}`);
}

export async function fetchAdminSegments() {
  return request('/admin/segments');
}

export async function fetchAdminAbcProducts({ period = 'month', categoryId = null } = {}) {
  const params = new URLSearchParams({ period });
  if (categoryId) params.set('categoryId', String(categoryId));
  return request(`/admin/abc-products?${params.toString()}`);
}

export async function fetchAdminAbcCustomers({ period = 'quarter' } = {}) {
  return request(`/admin/abc-customers?period=${encodeURIComponent(period)}`);
}

export async function fetchAdminCohort({ months = 12 } = {}) {
  return request(`/admin/cohort?months=${encodeURIComponent(months)}`);
}

export async function fetchAdminKpis({ window = 12 } = {}) {
  return request(`/admin/kpis?window=${encodeURIComponent(window)}`);
}

// ════════════════════════════════════════════════════════════════════
// Upload de mídia/arquivo direto pro Supabase Storage.
// 1. Pede uma URL assinada pro backend (requer admin session)
// 2. Faz PUT do arquivo direto pro Storage — bypassa limite de body
//    do Express (1MB) e libera arquivos até o limite do bucket (10MB
//    imagens / 50MB vídeos e downloads).
// 3. Pede ao backend que confira o objeto gravado (action: 'confirm').
// kind: 'image' | 'video' | 'download'
// Retorna { url, bucket, path } — url é o que deve ser salvo em
// products.image_url / videos[] / download_url.
// ════════════════════════════════════════════════════════════════════
// O Storage responde JSON com `message` quando recusa um upload. Antes o
// painel só dizia "Upload falhou (HTTP 400)" e ninguém sabia o motivo.
const STORAGE_MESSAGES = [
  [
    /exceeded the maximum allowed size|payload too large/i,
    'O arquivo é maior do que o limite do armazenamento (50 MB no plano atual). Reduza o tamanho ou, no caso de vídeo, publique no YouTube e use o link.',
  ],
  [
    /mime type .* is not supported/i,
    'O tipo deste arquivo não é aceito pelo armazenamento. Use JPG, PNG, WebP (imagens) ou MP4, WebM, MOV (vídeos).',
  ],
  [
    /row-level security|violates/i,
    'O armazenamento recusou a gravação por falta de permissão no bucket. Avise o suporte técnico (política de upload do Supabase Storage).',
  ],
  [
    /bucket not found/i,
    'A pasta de armazenamento deste tipo de arquivo ainda não existe no Supabase. Avise o suporte técnico.',
  ],
  [/invalid.*token|jwt|expired/i, 'A autorização de envio expirou. Tente de novo.'],
];

function storageUploadError(xhr) {
  let raw = '';
  try {
    const body = JSON.parse(xhr.responseText || '{}');
    raw = String(body.message || body.error || '');
  } catch {
    raw = '';
  }
  const friendly = STORAGE_MESSAGES.find(([pattern]) => pattern.test(raw))?.[1];
  if (friendly) return new Error(friendly);
  return new Error(
    raw
      ? `O armazenamento recusou o envio (HTTP ${xhr.status}): ${raw}`
      : `Upload falhou (HTTP ${xhr.status}).`,
  );
}

export async function uploadProductAsset({ kind, file, onProgress }) {
  if (!file) throw new Error('Arquivo não informado.');
  if (!['image', 'video', 'download'].includes(kind)) {
    throw new Error(`kind inválido: ${kind}`);
  }

  const sign = await request('/admin/upload-url', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      kind,
      filename: file.name,
      mimeType: file.type || null,
    }),
  });

  const { uploadUrl, finalUrl, bucket, path, maxSize } = sign;

  if (maxSize && file.size > maxSize) {
    const limitMb = Math.floor(maxSize / (1024 * 1024));
    throw new Error(`Arquivo excede ${limitMb}MB.`);
  }

  // XHR ao invés de fetch pra ter progresso real.
  await new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl);
    if (file.type) xhr.setRequestHeader('Content-Type', file.type);
    xhr.upload.addEventListener('progress', (e) => {
      if (e.lengthComputable && typeof onProgress === 'function') {
        onProgress(Math.round((e.loaded / e.total) * 100));
      }
    });
    xhr.addEventListener('load', () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
      } else {
        reject(storageUploadError(xhr));
      }
    });
    xhr.addEventListener('error', () => reject(new Error('Erro de rede no upload.')));
    xhr.addEventListener('abort', () => reject(new Error('Upload cancelado.')));
    xhr.send(file);
  });

  // 3. Confirmação pós-upload (ADM-29): o servidor lê o objeto REAL gravado e
  // apaga o que violar a política do bucket. Sem esta chamada a camada 3 de
  // handlers/admin/upload-url.js nunca rodava, embora o sign pedisse
  // `confirmRequired`. Só a URL confirmada vai para o produto.
  if (sign.confirmRequired) {
    const confirmed = await request('/admin/upload-url', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'confirm', kind, path }),
    });
    return { url: confirmed.finalUrl || finalUrl, bucket, path };
  }

  return { url: finalUrl, bucket, path };
}

// Sugestão de texto pela IA (handlers/admin/ai-assist.js). `task`:
// productCopy | productSeo | homeCopy. Só é chamada no clique do botão.
export async function requestAiAssist(task, input) {
  const data = await request('/admin/ai-assist', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ task, input }),
    timeoutMs: AI_TIMEOUT_MS,
  });
  return data.suggestion;
}

export async function fetchSocialConnections() {
  return request('/admin/social-publish');
}

export async function publishSocialContent(payload) {
  try {
    return await request('/admin/social-publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      timeoutMs: SOCIAL_TIMEOUT_MS,
    });
  } catch (error) {
    // No TikTok o servidor só reserva o envio; sem o vídeo, nada é publicado.
    if (payload?.platform === 'tiktok') throw error;
    throw uncertainOutcome(
      error,
      'A rede social demorou para responder e a publicação pode ter saído. Confira na rede antes de publicar de novo.',
    );
  }
}

/**
 * Avisa o servidor que o vídeo chegou ao TikTok: só então a publicação entra
 * na auditoria (M30). O `publishId` é o `publish_id` do `video/init`.
 */
export async function confirmTikTokPublish(publishId) {
  return request('/admin/social-publish', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform: 'tiktok', action: 'confirm-upload', publishId }),
  });
}

/**
 * Envia o vídeo para a URL de upload que o TikTok devolveu em
 * `publishSocialContent` (fluxo FILE_UPLOAD da Content Posting API). PUT direto
 * no domínio do TikTok, com `Content-Range` do arquivo inteiro num só pedaço;
 * XHR em vez de fetch para ter progresso real, como em `uploadProductAsset`.
 * Regra C1/C2: o componente não monta pedido HTTP — chama isto.
 */
export function uploadTikTokVideo(uploadUrl, file, onProgress) {
  if (!uploadUrl) return Promise.reject(new Error('O TikTok não devolveu a URL de upload.'));
  if (!file) return Promise.reject(new Error('Arquivo não informado.'));

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl);
    xhr.setRequestHeader('Content-Type', file.type || 'video/mp4');
    xhr.setRequestHeader('Content-Range', `bytes 0-${file.size - 1}/${file.size}`);
    xhr.upload.addEventListener('progress', (e) => {
      if (e.lengthComputable && typeof onProgress === 'function') {
        onProgress(Math.round((e.loaded / e.total) * 100));
      }
    });
    xhr.addEventListener('load', () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
      } else {
        reject(new Error('O TikTok recusou o envio do vídeo.'));
      }
    });
    xhr.addEventListener('error', () => reject(new Error('Erro de rede no envio do vídeo.')));
    xhr.addEventListener('abort', () => reject(new Error('Envio do vídeo cancelado.')));
    xhr.send(file);
  });
}
