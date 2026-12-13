const crypto = require('node:crypto');
const { canManageStore, ensureStaffSession, getStaffSession } = require('../../lib/admin-session');
const { logAdminAction } = require('../../lib/admin-audit');
const { enforceRateLimit } = require('../../lib/rate-limit');
const { getSupabaseConfig } = require('../../lib/supabase');
const { isSafeObjectPath } = require('../../lib/storage-signed-url');
const { recordSecurityEvent } = require('../../lib/security-logger');
const {
  ERROR_CODES,
  fail,
  guardMethod,
  ok,
  setAdminCorsHeaders,
  setCachePolicy,
} = require('../../lib/http');
const { createLogger } = require('../../lib/logger');

const log = createLogger('admin-upload-url');

// ════════════════════════════════════════════════════════════════════
// LIMITE DA API DE SIGNED UPLOAD (achado M4) — leia antes de mexer.
//
// `POST /storage/v1/object/upload/sign/<bucket>/<path>` devolve um token que
// autoriza um PUT naquele caminho. O token codifica bucket, path, dono e
// expiração — e SÓ isso. Não existe campo para fixar Content-Type nem tamanho
// máximo: quem faz o PUT escolhe o header `Content-Type` e envia quantos bytes
// quiser. Ou seja, o `mimeType` e o `filename` que este handler valida são
// DECLARAÇÕES do cliente, e o `maxSize` que ele devolve é apenas um aviso para
// a UI — nada disso vincula o upload.
//
// O que fazemos a respeito, em três camadas:
//   1. Validação da declaração (extensão/MIME) — barra o erro honesto e o
//      atacante preguiçoso, e define o path final (sempre com extensão da
//      whitelist no bucket público, para não servir conteúdo ativo).
//   2. Política NO BUCKET (ensureBucketPolicy) — é o único ponto onde o
//      Storage realmente impõe tamanho e content-type. `file_size_limit` e
//      `allowed_mime_types` são verificados pelo storage-api no momento do PUT,
//      inclusive em upload assinado, e valem para qualquer cliente.
//   3. Confirmação PÓS-upload (action: 'confirm') — lê os metadados reais do
//      objeto gravado e apaga o que violar a política, antes que a URL entre em
//      products. É a rede que pega o que passou pelas duas anteriores.
// ════════════════════════════════════════════════════════════════════

// product_files é conteúdo PAGO e permanece privado. Imagens e vídeos são
// mídia da vitrine: o navegador precisa carregá-los sem sessão, então os dois
// buckets públicos convergem para `public: true`.
const BUCKETS = {
  image: {
    name: 'product_images',
    isPublic: true,
    enforcePublic: true,
    maxSize: 10 * 1024 * 1024,
    mimes: ['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif'],
  },
  video: {
    name: 'product_videos',
    isPublic: true,
    enforcePublic: true,
    maxSize: 50 * 1024 * 1024,
    mimes: ['video/mp4', 'video/webm', 'video/quicktime'],
  },
  download: {
    name: 'product_files',
    isPublic: false,
    enforcePrivate: true,
    maxSize: 50 * 1024 * 1024,
    mimes: null,
  },
};

// Extensões aceitas por bucket com whitelist (image/video). Para 'download'
// usamos denylist das extensões web-renderáveis/executáveis (o bucket é
// privado, mas defesa em profundidade).
const EXT_ALLOW = {
  image: new Set(['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif']),
  video: new Set(['mp4', 'webm', 'mov', 'quicktime']),
};
const EXT_DENY = new Set([
  'svg',
  'svgz',
  'html',
  'htm',
  'xhtml',
  'shtml',
  'xml',
  'js',
  'mjs',
  'php',
  'phtml',
  'phar',
  'htaccess',
  'exe',
  'bat',
  'cmd',
  'sh',
]);

// MIMEs que o navegador RENDERIZA como documento ativo. Nunca podem ficar
// gravados no bucket público: o Storage serve o objeto no domínio do projeto
// Supabase, então um text/html ou image/svg+xml ali é XSS armazenado.
const ACTIVE_CONTENT_MIMES = new Set([
  'text/html',
  'application/xhtml+xml',
  'image/svg+xml',
  'text/xml',
  'application/xml',
]);

// O XHR do painel só manda Content-Type quando o browser reconhece o arquivo
// (`if (file.type)` em src/services/admin-panel.js). Sem isso o storage-api
// grava como octet-stream — que o navegador BAIXA em vez de renderizar, logo é
// inofensivo. Precisa estar na allowlist do bucket para não quebrar o upload
// legítimo de um arquivo cujo tipo o browser não soube identificar.
const NEUTRAL_MIME = 'application/octet-stream';

// ─── Pasta por professora (achados M25/B6 da revisão de 12/12/2026) ──
// Envio feito com sessão `seller` (a dona da loja ou outra professora) grava em
// `<sellerId>/<arquivo>`, com o id tirado da SESSÃO — nunca do corpo. É essa
// pasta que lib/product-media.js exige no `download_url` de produto de
// professora: sem ela, qualquer caminho de `product_files` servia, inclusive o
// PDF pago de outra pessoa. Admin/master continuam gravando na raiz.
//
// A professora que NÃO é dona da loja só envia o arquivo do material
// (`download`, bucket privado): imagem e vídeo vão para os buckets públicos, que
// ela não usa, e liberar seria dar a qualquer conta de professora um lugar para
// hospedar mídia pública no domínio da loja. Ela tem teto próprio de envios.
const SELLER_FOLDER = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OBJECT_NAME = /^\d{13}-[0-9a-f]{6}-[a-z0-9\-_]+(\.[a-z0-9]+)?$/;
const TEACHER_UPLOAD_LIMIT = Object.freeze({
  bucket: 'teacher-upload',
  limit: 40,
  windowSeconds: 60 * 60,
  message: 'Muitos envios de arquivo em pouco tempo. Aguarde alguns minutos.',
});

function getExtension(name) {
  const match = String(name || '')
    .toLowerCase()
    .match(/\.([a-z0-9]+)$/);
  return match ? match[1] : '';
}

/**
 * Slug do nome SEM extensão: pontos viram hífen para que o objeto gravado tenha
 * exatamente UMA extensão — a que foi validada. Sem isso, "planilha.html.png"
 * chegaria ao bucket com uma extensão intermediária que servidores mal
 * configurados (e humanos) leem como o tipo do arquivo.
 */
function slugifyBase(name) {
  const withoutExt = String(name || '').replace(/\.[a-z0-9]+$/i, '');
  const cleaned = withoutExt
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9\-_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
  return cleaned || 'arquivo';
}

function storageBase(config) {
  return config.url.replace(/\/+$/, '');
}

function storageHeaders(config, extra = {}) {
  return {
    apikey: config.serviceRoleKey,
    Authorization: `Bearer ${config.serviceRoleKey}`,
    ...extra,
  };
}

function encodePath(path) {
  return String(path).split('/').map(encodeURIComponent).join('/');
}

// ─── Camada 2: política imposta pelo próprio Storage ─────────────────
// Cache por processo: em serverless isso roda uma vez por cold start da função
// de upload, não a cada requisição. Best-effort — se a API de buckets recusar
// (versão antiga, permissão, bucket inexistente), o upload continua funcionando
// com as camadas 1 e 3; o que não pode é a tela do admin quebrar por causa de
// uma convergência de configuração.
const bucketPolicyApplied = new Set();

async function fetchBucketConfig(config, bucketName) {
  const response = await fetch(
    `${storageBase(config)}/storage/v1/bucket/${encodeURIComponent(bucketName)}`,
    {
      method: 'GET',
      headers: storageHeaders(config),
    },
  );
  if (!response.ok) return null;
  return response.json().catch(() => null);
}

/**
 * Decide a visibilidade a enviar no PUT. O flag `public` vai SEMPRE no corpo,
 * com o valor atual quando não há motivo para mudá-lo: omitir um campo num PUT
 * de bucket depende do comportamento da versão do storage-api, e não vale
 * arriscar tornar um bucket público por acidente de serialização.
 */
async function resolveBucketVisibility(bucket, current) {
  const currentPublic = current?.public === true;

  if (bucket.enforcePrivate && currentPublic) {
    await recordSecurityEvent({
      eventName: 'storage_bucket_unexpectedly_public',
      severity: 'error',
      properties: { bucket: bucket.name, action: 'forced_private' },
    });
    return false;
  }

  // Imagens e vídeos da vitrine são conteúdo público: a página do produto
  // precisa conseguir carregá-los em <img>/<video> sem sessão nem URL efêmera.
  if (bucket.enforcePublic && !currentPublic) {
    return true;
  }

  return currentPublic;
}

async function ensureBucketPolicy(config, bucket) {
  if (bucketPolicyApplied.has(bucket.name)) return;
  // Marca ANTES do await: duas requisições concorrentes no mesmo processo não
  // precisam repetir a convergência. Se falhar, a próxima tentativa acontece no
  // próximo cold start — é configuração, não caminho crítico.
  bucketPolicyApplied.add(bucket.name);

  try {
    const current = await fetchBucketConfig(config, bucket.name);
    if (!current) {
      log.warn('nao_foi_possivel_ler_a_config_do_bucket', { bucket: bucket.name });
      return;
    }

    const response = await fetch(
      `${storageBase(config)}/storage/v1/bucket/${encodeURIComponent(bucket.name)}`,
      {
        method: 'PUT',
        headers: storageHeaders(config, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          public: await resolveBucketVisibility(bucket, current),
          file_size_limit: bucket.maxSize,
          allowed_mime_types: bucket.mimes ? [...bucket.mimes, NEUTRAL_MIME] : null,
        }),
      },
    );

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      log.warn('politica_do_bucket_nao_aplicada', {
        bucket: bucket.name,
        status: response.status,
        body: body.slice(0, 200),
      });
    }
  } catch (err) {
    log.warn('politica_do_bucket_falhou', { bucket: bucket.name, reason: err.message });
  }
}

/** Metadados reais do objeto gravado (tamanho e content-type). */
async function fetchObjectMetadata(config, bucket, path) {
  // O `list` do Storage é por PASTA: o objeto `<pasta>/<nome>` só aparece
  // listando `<pasta>`, e a linha volta com o nome relativo a ela.
  const slash = path.lastIndexOf('/');
  const folder = slash >= 0 ? path.slice(0, slash) : '';
  const name = slash >= 0 ? path.slice(slash + 1) : path;
  const response = await fetch(
    `${storageBase(config)}/storage/v1/object/list/${encodeURIComponent(bucket.name)}`,
    {
      method: 'POST',
      headers: storageHeaders(config, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ prefix: folder, limit: 100, offset: 0, search: name }),
    },
  );

  if (!response.ok) return null;

  const rows = await response.json().catch(() => null);
  if (!Array.isArray(rows)) return null;

  // A busca do Storage é por ILIKE; só serve o objeto com o nome EXATO.
  const row = rows.find((item) => item?.name === name);
  if (!row) return null;

  return {
    size: Number(row?.metadata?.size ?? row?.metadata?.contentLength ?? 0),
    mime: String(row?.metadata?.mimetype ?? row?.metadata?.mimeType ?? '').toLowerCase(),
  };
}

async function deleteObject(config, bucket, path) {
  try {
    await fetch(`${storageBase(config)}/storage/v1/object/${encodeURIComponent(bucket.name)}`, {
      method: 'DELETE',
      headers: storageHeaders(config, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ prefixes: [path] }),
    });
  } catch (err) {
    log.warn('falha_ao_remover_objeto_rejeitado', {
      bucket: bucket.name,
      path,
      reason: err.message,
    });
  }
}

function buildFinalUrl(config, bucket, path) {
  return bucket.isPublic
    ? `${storageBase(config)}/storage/v1/object/public/${bucket.name}/${path}`
    : `${bucket.name}/${path}`;
}

/** Validação das DECLARAÇÕES do cliente (camada 1). */
function rejectDeclaredFile(kind, bucket, filename, mimeType) {
  const ext = getExtension(filename);
  const normalizedMime = String(mimeType || '').toLowerCase();

  // Validação por EXTENSÃO (sempre roda — não depende do mimeType, que o cliente
  // pode omitir). Buckets com whitelist exigem extensão permitida; 'download'
  // apenas barra extensões perigosas.
  if (Object.hasOwn(EXT_ALLOW, kind)) {
    if (!ext || !EXT_ALLOW[kind].has(ext)) {
      return `Extensão de arquivo não suportada para ${kind}.`;
    }
  } else if (ext && EXT_DENY.has(ext)) {
    return 'Tipo de arquivo não permitido.';
  }

  // Se o mimeType for enviado, ele também precisa bater com a whitelist do bucket.
  if (bucket.mimes && normalizedMime && !bucket.mimes.includes(normalizedMime)) {
    return `Tipo de arquivo não suportado: ${mimeType}`;
  }

  // Cinturão e suspensório: nunca deixar SVG/HTML entrar no bucket público
  // (renderizados pelo navegador executam <script> → stored XSS no domínio do storage).
  if (
    bucket.isPublic &&
    (ext === 'svg' ||
      ext === 'svgz' ||
      ACTIVE_CONTENT_MIMES.has(normalizedMime) ||
      normalizedMime.includes('html'))
  ) {
    return 'Tipo de arquivo não permitido em bucket público.';
  }

  return null;
}

// ─── Ação 1: emitir a URL assinada ───────────────────────────────────
async function handleSign(req, res, { kind, bucket, config, folder }) {
  const { filename, mimeType } = req.body || {};
  if (!filename || typeof filename !== 'string') {
    return fail(res, {
      status: 400,
      code: ERROR_CODES.VALIDATION_FAILED,
      message: 'filename obrigatório',
    });
  }

  const declaredError = rejectDeclaredFile(kind, bucket, filename, mimeType);
  if (declaredError) {
    return fail(res, {
      status: 400,
      code: ERROR_CODES.VALIDATION_FAILED,
      message: declaredError,
    });
  }

  await ensureBucketPolicy(config, bucket);

  const ext = getExtension(filename);
  const ts = Date.now();
  const rand = crypto.randomBytes(3).toString('hex');
  const objectName = `${ts}-${rand}-${slugifyBase(filename)}${ext ? `.${ext}` : ''}`;
  const path = folder ? `${folder}/${objectName}` : objectName;
  const base = storageBase(config);

  try {
    const r = await fetch(
      `${base}/storage/v1/object/upload/sign/${encodeURIComponent(bucket.name)}/${encodePath(path)}`,
      {
        method: 'POST',
        headers: storageHeaders(config, { 'Content-Type': 'application/json' }),
        body: '{}',
      },
    );

    if (!r.ok) {
      const body = await r.text().catch(() => '');
      log.error('storage_sign_falhou', { status: r.status, body: body.slice(0, 200) });
      return fail(res, {
        status: 500,
        code: ERROR_CODES.INTERNAL_ERROR,
        message: 'Falha ao gerar URL de upload',
      });
    }

    const data = await r.json();
    const signedRel = data?.url || '';
    if (!signedRel) {
      return fail(res, {
        status: 500,
        code: ERROR_CODES.INTERNAL_ERROR,
        message: 'Resposta inválida do Storage',
      });
    }

    // Auditoria de escrita (regra I1). O token assinado é a autorização de
    // gravação: depois daqui o objeto entra no bucket sem passar por mais
    // nenhum handler, então este é o único ponto em que dá para registrar
    // QUEM mandou gravar. `filename`/`mimeType` são declarações do cliente
    // (ver a nota no topo) e vão como tal — o que vincula é o `path`, que
    // quem escolhe é o servidor.
    await logAdminAction({
      req,
      action: 'create',
      targetType: 'storage_object',
      targetId: `${bucket.name}/${path}`,
      after: { bucket: bucket.name, kind, path, mimeType: mimeType || null },
    });

    return ok(res, {
      success: true,
      uploadUrl: `${base}/storage/v1${signedRel.startsWith('/') ? '' : '/'}${signedRel}`,
      finalUrl: buildFinalUrl(config, bucket, path),
      bucket: bucket.name,
      path,
      isPublic: bucket.isPublic,
      // maxSize continua sendo só um aviso para a UI abortar cedo — a imposição
      // real está no bucket (camada 2) e na confirmação (camada 3).
      maxSize: bucket.maxSize,
      // Contrato para o painel: depois do PUT, chame este mesmo endpoint com
      // { action: 'confirm', kind, path } e só grave finalUrl no produto se a
      // confirmação responder success. Ver nota no topo do arquivo.
      confirmRequired: true,
    });
  } catch (err) {
    log.error('handler_failed', { reason: err.message });
    return fail(res, { status: 500, code: ERROR_CODES.INTERNAL_ERROR, message: 'Erro interno' });
  }
}

// ─── Ação 2: conferir o que REALMENTE foi gravado ────────────────────
async function handleConfirm(req, res, { bucket, config, folder }) {
  const path = String(req.body?.path || '').trim();

  // O path é escolhido pelo servidor no sign; aceitar um path arbitrário aqui
  // transformaria a confirmação numa primitiva de LEITURA/EXCLUSÃO de qualquer
  // objeto do bucket. Só o formato que handleSign gera passa — e, para sessão
  // `seller`, só dentro da pasta DELA (a de outra professora não se confere
  // nem se apaga por aqui).
  const prefix = folder ? `${folder}/` : '';
  if (
    !isSafeObjectPath(path) ||
    !path.startsWith(prefix) ||
    !OBJECT_NAME.test(path.slice(prefix.length))
  ) {
    return fail(res, {
      status: 400,
      code: ERROR_CODES.VALIDATION_FAILED,
      message: 'path inválido',
    });
  }

  const meta = await fetchObjectMetadata(config, bucket, path);
  if (!meta) {
    return fail(res, {
      status: 404,
      code: ERROR_CODES.NOT_FOUND,
      message: 'Objeto não encontrado no Storage.',
    });
  }

  const reasons = [];
  if (meta.size > bucket.maxSize) {
    reasons.push('tamanho acima do limite');
  }
  if (
    bucket.mimes &&
    meta.mime &&
    meta.mime !== NEUTRAL_MIME &&
    !bucket.mimes.includes(meta.mime)
  ) {
    reasons.push(`content-type não permitido (${meta.mime})`);
  }
  if (bucket.isPublic && ACTIVE_CONTENT_MIMES.has(meta.mime)) {
    reasons.push('conteúdo ativo em bucket público');
  }

  if (reasons.length > 0) {
    // Apagar é obrigatório, não cosmético: o objeto já está no bucket e, no
    // bucket público, já é alcançável por quem souber o path.
    await deleteObject(config, bucket, path);
    log.warn('objeto_rejeitado_e_removido', {
      bucket: bucket.name,
      path,
      reasons: reasons.join('; '),
    });
    // Auditoria de escrita (regra I1): apagar objeto do Storage é ação de
    // escrita, mesmo quando é o próprio handler que decide apagar. O par
    // create/delete no audit log é o que permite reconstruir depois que um
    // upload foi autorizado e nunca chegou a valer.
    //
    // A confirmação BEM-SUCEDIDA não gera linha: ela não muda estado — o
    // objeto já foi gravado, e a linha que registra isso é o `create` do
    // sign. Registrar as duas dobraria o volume do audit sem acrescentar
    // fato novo.
    await logAdminAction({
      req,
      action: 'delete',
      targetType: 'storage_object',
      targetId: `${bucket.name}/${path}`,
      before: { bucket: bucket.name, path, size: meta.size, contentType: meta.mime || null },
      after: { removed: true, reasons },
    });
    return fail(res, {
      status: 400,
      code: ERROR_CODES.VALIDATION_FAILED,
      message: `Upload rejeitado (${reasons.join('; ')}). O arquivo foi removido.`,
    });
  }

  return ok(res, {
    success: true,
    verified: true,
    bucket: bucket.name,
    path,
    finalUrl: buildFinalUrl(config, bucket, path),
    size: meta.size,
    contentType: meta.mime || null,
    isPublic: bucket.isPublic,
  });
}

module.exports = async function adminUploadUrlHandler(req, res) {
  setAdminCorsHeaders(req, res);
  // Nenhuma resposta admin vai para o cache do navegador (ADM-01/ADM-41).
  setCachePolicy(res, 'adminReport');
  if (guardMethod(req, res, ['POST'])) return;
  // Qualquer staff (admin, master, professora); o que cada um pode enviar e
  // onde grava é decidido logo abaixo, pela sessão.
  if (!ensureStaffSession(req, res)) return;
  const session = getStaffSession(req);

  const { kind, action } = req.body || {};
  // hasOwn: `kind: "constructor"` acha Object.prototype e passava do `if`.
  const bucket = Object.hasOwn(BUCKETS, String(kind)) ? BUCKETS[kind] : null;
  if (!bucket)
    return fail(res, {
      status: 400,
      code: ERROR_CODES.VALIDATION_FAILED,
      message: 'kind inválido (image|video|download)',
    });

  let folder = null;
  if (session?.role === 'seller') {
    folder = String(session.userId || '').toLowerCase();
    if (!SELLER_FOLDER.test(folder)) {
      return fail(res, {
        status: 401,
        code: ERROR_CODES.ADMIN_SESSION_INVALID,
        message: 'Faça login novamente para enviar arquivos.',
      });
    }
  }

  if (!canManageStore(session)) {
    if (kind !== 'download') {
      return fail(res, {
        status: 403,
        code: ERROR_CODES.FORBIDDEN,
        message: 'Pela área do professor só é possível enviar o arquivo do material.',
      });
    }
    const gate = await enforceRateLimit(req, res, {
      ...TEACHER_UPLOAD_LIMIT,
      identifier: folder,
    });
    if (gate.blocked) return;
  }

  const config = getSupabaseConfig();
  if (!config)
    return fail(res, {
      status: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      message: 'Supabase não configurado',
    });

  const normalizedAction = String(action || 'sign').toLowerCase();
  if (normalizedAction === 'confirm') {
    try {
      return await handleConfirm(req, res, { bucket, config, folder });
    } catch (err) {
      log.error('handler_failed', { reason: err.message });
      return fail(res, { status: 500, code: ERROR_CODES.INTERNAL_ERROR, message: 'Erro interno' });
    }
  }

  if (normalizedAction !== 'sign') {
    return fail(res, {
      status: 400,
      code: ERROR_CODES.VALIDATION_FAILED,
      message: 'action inválida (sign|confirm)',
    });
  }

  return handleSign(req, res, { kind, bucket, config, folder });
};
