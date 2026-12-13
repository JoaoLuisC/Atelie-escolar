const { ensureStoreSession, getStaffSession, ADMIN_ROLES } = require('../../lib/admin-session');
const { logAdminAction } = require('../../lib/admin-audit');
const { recordSecurityEvent, extractClientIp } = require('../../lib/security-logger');
const { enforceRateLimit } = require('../../lib/rate-limit');
const {
  ERROR_CODES,
  fail,
  methodNotAllowed,
  ok,
  guardMethod,
  setAdminCorsHeaders,
  setCachePolicy,
} = require('../../lib/http');
const { createLogger } = require('../../lib/logger');

const log = createLogger('admin-settings');
const {
  getSupabaseConfig,
  serviceRoleHelpers: { getTableRow, insertIntoTable, updateTable },
} = require('../../lib/supabase');
// Primitivos de 2º fator. Moravam em `./login` (a dívida que o próprio
// arquivo anotava); saíram para `lib/admin-2fa.js` quando `totpSecret` passou
// a ser cifrado em repouso — gravar e conferir precisam das MESMAS primitivas,
// e deixá-las penduradas no handler de login faria este importar aquele só
// para escrever um campo.
const {
  isSecondFactorRequired,
  extractSecondFactorMethods,
  verifySecondFactorCode,
  encryptSecret,
  hashPin,
  decryptSecret,
  isHashedPin,
  matchTotpCounter,
  verifyPin,
} = require('../../lib/admin-2fa');

const {
  sanitizeHomeContent,
  sanitizeHomeSections,
  sanitizeProductDefaults,
} = require('../../lib/store-content');

const ALLOWED_KEYS = new Set(['homeSections', 'adminConfig', 'homeContent', 'productDefaults']);

// Conteúdo que sai renderizado para o visitante: o servidor fecha o formato
// antes de gravar (whitelist, tetos, links só https/internos). Ver
// lib/store-content.js.
const CONTENT_SANITIZERS = Object.freeze({
  homeContent: sanitizeHomeContent,
  productDefaults: sanitizeProductDefaults,
  homeSections: sanitizeHomeSections,
});

const MIN_FALLBACK_PIN_LENGTH = 6;
const MAX_FALLBACK_PIN_LENGTH = 64;
const MIN_TOTP_SECRET_LENGTH = 16;

// Balde do gate de reautenticação. Declarado AQUI, e não em RATE_LIMITS
// (lib/rate-limit.js), porque só este handler o usa e enforceRateLimit aceita a
// configuração inline — evita editar um módulo compartilhado por causa de um
// caso de uso local. Espelha adminLoginSecondFactor: 5 tentativas / 10 min,
// por CONTA da sessão (o identificador é passado na chamada) e fail-CLOSED.
// Antes a chave era o IP e o balde herdava o fail-open: uma sessão roubada
// trocava de IP para ganhar mais 5 chutes de PIN/TOTP, e com o contador fora
// do ar não havia teto nenhum (M13 da revisão de 12/12). Conta TODA passagem
// pelo gate, não só as que falham — o atacante não escolhe quais tentativas
// contam, e 5 salvamentos do 2FA a cada 10 minutos é folga de sobra.
const REAUTH_RATE_LIMIT = Object.freeze({
  bucket: 'admin-settings-2fa',
  limit: 5,
  windowSeconds: 10 * 60,
  failMode: 'closed',
  message: 'Muitas tentativas de confirmação. Aguarde 10 minutos e tente novamente.',
});

// ════════════════════════════════════════════════════════════════════
// Whitelist explícita do adminConfig (achado M3)
//
// O merge antigo era `{ ...incoming }`: TUDO que chegasse no corpo era
// persistido. Como este handler exige apenas "ser admin", qualquer sessão
// administrativa (ou um CSRF/XSS que a carregasse) podia mandar
// `{"requireSecondFactor": false}` e desligar o 2º fator de TODOS, ou gravar um
// `totpSecret`/`fallbackPin` sob controle do atacante — escalada de privilégio
// dentro do próprio admin, sem tocar em profiles.role.
//
// Agora só existem os campos abaixo, cada um com tipo próprio. Campo
// desconhecido é DESCARTADO (não 400): o painel devolve no PUT o mesmo objeto
// que recebeu no GET, então rejeitar sobra legada travaria o botão "Salvar" —
// descartar limpa a sujeira no primeiro save e fica registrado na auditoria.
//
// `secret: true` alimenta ao mesmo tempo três comportamentos que ANTES viviam em
// listas separadas e podiam divergir: redação no GET, redação na auditoria e
// preservação "pegajosa" do valor já gravado. Campo sensível novo entra numa
// linha só e já nasce coberto nos três.
//
// `security: true` marca o campo como parte do MECANISMO de autenticação: mexer
// nele exige reautenticação (ver changedSecurityFields). `default` é o valor
// que vale quando o campo está AUSENTE — sem ele, "ausente" e "false" seriam
// coisas diferentes na comparação e omitir um campo viraria uma forma de mudar
// a política sem ser detectado.
// ════════════════════════════════════════════════════════════════════
const ADMIN_CONFIG_FIELDS = Object.freeze({
  // Três nomes para a mesma ideia por herança do código; handlers/admin/login.js
  // considera 2FA exigido se QUALQUER um for verdadeiro.
  requireSecondFactor: { type: 'boolean', security: true, default: false },
  require2FA: { type: 'boolean', security: true, default: false },
  twoFactorEnabled: { type: 'boolean', security: true, default: false },
  // Default TRUE: extractSecondFactorMethods usa `!== false`, então ausente
  // significa "fallback por PIN LIBERADO". Repetir esse default aqui mantém as
  // duas leituras da mesma config em acordo.
  allowPinFallback: { type: 'boolean', security: true, default: true },
  // Código de 6 dígitos por e-mail no login. Default FALSE: ligar exige ação
  // explícita, e só vale com TOTP ou PIN ao lado (ver a trava em
  // prepareAdminConfigWrite e lib/admin-2fa.js#extractSecondFactorMethods).
  allowEmailCode: { type: 'boolean', security: true, default: false },
  totpSecret: { type: 'totpSecret', secret: true, security: true, default: '' },
  fallbackPin: { type: 'pin', secret: true, security: true, default: '' },
});

const SECRET_FIELDS = Object.freeze(
  Object.keys(ADMIN_CONFIG_FIELDS).filter((field) => ADMIN_CONFIG_FIELDS[field].secret),
);

const SECURITY_FIELDS = Object.freeze(
  Object.keys(ADMIN_CONFIG_FIELDS).filter((field) => ADMIN_CONFIG_FIELDS[field].security),
);

// Flags transitórias que o GET adiciona para o painel saber se há segredo
// configurado. Nunca são persistidas (o painel as devolve no PUT).
const TRANSIENT_FIELDS = Object.freeze(['has2FA', 'hasPin']);

// Rede de segurança para chaves LEGADAS/desconhecidas na linha já gravada.
// A whitelist protege o que ENTRA, mas o `before` do audit log e o GET partem
// do objeto CRU do banco, que pode carregar sobra de versões antigas
// (`totpSecretBackup`, `recoveryCodes`, `smtpPassword`…). Sem isto, um segredo
// que a whitelist nunca aceitaria vazaria justamente pelos dois canais que
// existem para NÃO vazar segredo. Só se aplica a chave FORA da whitelist —
// `allowPinFallback` contém "pin" e não é segredo nenhum.
//
// A comparação é por TOKEN (camelCase/snake_case quebrados antes), não por
// substring: `/pin/` casaria com "shipping" e `/seed/` com "feedback". Falso
// positivo aqui é barato (a chave legada só some do GET/audit; ela é descartada
// pela whitelist na próxima gravação de qualquer forma), falso NEGATIVO é um
// segredo em texto puro numa tabela de auditoria.
const LEGACY_SENSITIVE_TOKENS = new Set([
  'secret',
  'secrets',
  'senha',
  'senhas',
  'password',
  'passwd',
  'pass',
  'pin',
  'pins',
  'token',
  'tokens',
  'key',
  'keys',
  'apikey',
  'hash',
  'salt',
  'recovery',
  'seed',
  'otp',
  'totp',
  'credential',
  'credentials',
]);

function isField(field) {
  // Object.hasOwn e não `ADMIN_CONFIG_FIELDS[field]`: com o acesso cru,
  // `constructor`/`toString`/`valueOf` vêm do prototype e passariam pelo teste
  // de existência, levando o coercer a estourar (500) em vez de o campo ser
  // descartado como qualquer outro desconhecido.
  return Object.hasOwn(ADMIN_CONFIG_FIELDS, field);
}

function isLegacySensitiveKey(key) {
  if (isField(key) || TRANSIENT_FIELDS.includes(key)) return false;
  return String(key)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .some((token) => LEGACY_SENSITIVE_TOKENS.has(token.toLowerCase()));
}

function coerceBoolean(value) {
  if (typeof value === 'boolean') return { value };
  // Tolerância deliberada a 'true'/'false': configs antigas foram gravadas sem
  // validação de tipo e o painel devolve no PUT o que leu no GET. Coagimos para
  // booleano real antes de persistir, em vez de travar o save do admin.
  const normalized = String(value).trim().toLowerCase();
  if (normalized === 'true') return { value: true };
  if (normalized === 'false') return { value: false };
  return { error: 'valor deve ser verdadeiro ou falso' };
}

function coerceTotpSecret(value) {
  // Base32 (RFC 4648) é o formato que os apps autenticadores exportam e o
  // único que decodeBase32 (handlers/admin/login.js) entende. Validar aqui evita
  // gravar um segredo que só falharia na hora do login.
  const normalized = String(value ?? '')
    .toUpperCase()
    .replaceAll(/[\s-]+/g, '');
  if (!normalized) return { value: '' };
  if (!/^[A-Z2-7]+$/.test(normalized)) {
    return { error: 'o TOTP secret deve estar em Base32 (letras A-Z e dígitos 2-7)' };
  }
  if (normalized.length < MIN_TOTP_SECRET_LENGTH) {
    return { error: `o TOTP secret deve ter ao menos ${MIN_TOTP_SECRET_LENGTH} caracteres` };
  }
  // Valida em claro, GRAVA cifrado. O segredo do TOTP não pode ser hasheado
  // — o servidor precisa dele para recalcular o HMAC de cada janela —, então a
  // proteção possível é cifra em repouso: quem obtiver um dump da tabela
  // `settings` não leva o segundo fator junto. Ver lib/admin-2fa.js.
  return { value: encryptSecret(normalized) };
}

function coercePin(value) {
  const pin = String(value ?? '').trim();
  if (!pin) return { value: '' };
  if (pin.length < MIN_FALLBACK_PIN_LENGTH) {
    return { error: `o PIN de fallback deve ter ao menos ${MIN_FALLBACK_PIN_LENGTH} caracteres` };
  }
  if (pin.length > MAX_FALLBACK_PIN_LENGTH) {
    return { error: `o PIN de fallback deve ter no máximo ${MAX_FALLBACK_PIN_LENGTH} caracteres` };
  }
  if (/^(\d)\1+$/.test(pin) || pin === '123456' || pin === '000000') {
    return {
      error: 'o PIN de fallback é fraco demais (evite dígitos repetidos ou sequências óbvias)',
    };
  }
  // Ao contrário do totpSecret, o PIN só é comparado contra o que a pessoa
  // digita — nunca precisa voltar ao claro. Então hash (scrypt com sal), que
  // é mais forte que cifra: nem com a chave em mãos ele é recuperável.
  return { value: hashPin(pin) };
}

const COERCERS = Object.freeze({
  boolean: coerceBoolean,
  totpSecret: coerceTotpSecret,
  pin: coercePin,
});

// Como cada segredo é guardado. Cifra para o que precisa voltar ao claro
// (TOTP), hash para o que só é comparado (PIN). Usado também para migrar
// valores herdados em texto puro — ambas são idempotentes.
const SECRET_AT_REST = Object.freeze({
  totpSecret: encryptSecret,
  fallbackPin: hashPin,
});

/**
 * Aplica a whitelist + validação de tipo e funde com a config já persistida.
 *
 * Segredo que chega vazio/ausente PRESERVA o valor guardado: o GET redige
 * totpSecret/fallbackPin, então o painel nunca os recebe de volta e um "Salvar"
 * comum não pode apagar o 2FA por acidente.
 *
 * @returns {{error: string}|{value: object, ignored: string[]}}
 */
function sanitizeAdminConfig(incoming, existing) {
  const source =
    incoming && typeof incoming === 'object' && !Array.isArray(incoming) ? incoming : {};
  const current = existing && typeof existing === 'object' ? existing : {};
  const result = {};
  const ignored = [];

  for (const [field, rawValue] of Object.entries(source)) {
    if (TRANSIENT_FIELDS.includes(field)) continue;

    if (!isField(field)) {
      ignored.push(field);
      continue;
    }
    const spec = ADMIN_CONFIG_FIELDS[field];

    // null/undefined = "não enviado". Para um segredo isso preserva o valor
    // atual (laço abaixo); para uma flag isso a faz voltar ao default, o que
    // PODE enfraquecer a política — por isso a detecção compara valores
    // EFETIVOS (com default aplicado) e não "o campo veio no corpo?".
    if (rawValue === null || rawValue === undefined) continue;

    const coerced = COERCERS[spec.type](rawValue);
    if (coerced.error) {
      return { error: `Campo "${field}" inválido: ${coerced.error}.` };
    }
    if (spec.secret && coerced.value === '') continue; // vazio = "manter o atual"

    result[field] = coerced.value;
  }

  // Segredos não enviados permanecem como estão.
  for (const field of SECRET_FIELDS) {
    if (result[field] !== undefined) continue;
    const stored = String(current[field] ?? '').trim();
    // MIGRAÇÃO AUTOMÁTICA do formato antigo (valor em claro). As duas funções
    // são idempotentes, então aplicá-las a um valor já protegido é no-op — e
    // com isso QUALQUER salvamento do painel migra os segredos herdados, não
    // só um que reenvie o próprio campo (que o GET redige, e portanto o painel
    // quase nunca reenvia).
    if (stored) result[field] = SECRET_AT_REST[field](stored);
  }

  return { value: result, ignored };
}

/**
 * Nunca gravar segredos em texto puro na trilha de auditoria.
 *
 * Aplica-se ao `before` e ao `after`. O `after` já passou pela whitelist, mas o
 * `before` vem CRU do banco: por isso, além dos SECRET_FIELDS declarados,
 * qualquer chave legada com cara de segredo também é redigida.
 */
function redactForAudit(key, value) {
  if (key !== 'adminConfig' || !value || typeof value !== 'object') return value;

  const redacted = { ...value };
  for (const field of SECRET_FIELDS) {
    if (String(redacted[field] ?? '').trim()) {
      redacted[field] = '[REDACTED]';
    } else {
      delete redacted[field];
    }
  }
  for (const field of Object.keys(redacted)) {
    if (isLegacySensitiveKey(field)) redacted[field] = '[REDACTED]';
  }
  return redacted;
}

/** Versão do GET: sem segredos, com flags de "está configurado". */
function toPublicAdminConfig(value) {
  const safeConfig = { ...value };
  for (const field of SECRET_FIELDS) {
    delete safeConfig[field];
  }
  // Mesma rede do audit: chave legada com cara de segredo não sai pelo GET.
  // Some por inteiro (em vez de virar '[REDACTED]') porque o painel devolve no
  // PUT o que leu no GET, e gravar a string literal '[REDACTED]' por cima de um
  // segredo real seria pior que não devolvê-la.
  for (const field of Object.keys(safeConfig)) {
    if (isLegacySensitiveKey(field)) delete safeConfig[field];
  }
  return {
    ...safeConfig,
    has2FA: Boolean(String(value?.totpSecret ?? '').trim()),
    hasPin: Boolean(String(value?.fallbackPin ?? '').trim()),
  };
}

/**
 * Valor EFETIVO de um campo de segurança, para comparar os dois lados da
 * escrita sob a mesma régua.
 *
 * FLAG: passa pelo coercer e cai no `default` quando ausente/ilegível.
 * Normalizar é o que evita falso positivo — configs antigas guardam
 * `requireSecondFactor: "true"` (string, gravada antes de existir validação de
 * tipo) e o painel devolve booleano de verdade; sem isto, todo "Salvar" comum
 * passaria a pedir código.
 *
 * SEGREDO: comparação literal (só trim), de propósito. A pergunta que interessa
 * é "os bytes gravados vão mudar?" — normalizar aqui poderia declarar iguais um
 * segredo antigo e um novo que apenas se parecem, e é o segredo GRAVADO que
 * autentica no login.
 */
function effectiveSecurityValue(config, field) {
  const spec = ADMIN_CONFIG_FIELDS[field];
  const raw = config?.[field];
  if (spec.secret) return String(raw ?? '').trim();
  const coerced = COERCERS[spec.type](raw);
  return coerced.error ? spec.default : coerced.value;
}

/**
 * Dois valores guardados representam o MESMO segredo?
 *
 * POR QUE ISTO NÃO É `a === b`
 * O critério antigo era "os bytes gravados vão mudar?", e funcionava enquanto
 * segredo era texto puro. Com cifra e hash em repouso, os bytes mudam sem que
 * o segredo mude: migrar um `totpSecret` herdado de claro para `enc:v1:...` é
 * troca de EMBALAGEM. Pelo critério literal, o primeiro "Salvar" depois do
 * deploy passaria a exigir um código de 2FA sem que nada de segurança tivesse
 * sido alterado — e o round-trip do painel deixaria de ser inofensivo.
 *
 * A propriedade do R5 continua de pé: plantar um segredo INÉDITO ou trocar o
 * existente muda o valor decifrado (ou falha na conferência do PIN), e o gate
 * dispara igual. O que deixa de disparar é exclusivamente a mudança de
 * formato do MESMO segredo.
 */
function sameSecret(field, before, after) {
  const a = String(before ?? '').trim();
  const b = String(after ?? '').trim();
  if (a === b) return true;
  if (!a || !b) return false;

  // TOTP é reversível: compara os segredos em claro dos dois lados.
  if (field === 'totpSecret') return decryptSecret(a) === decryptSecret(b);

  // PIN é hash: não dá para "abrir" o lado protegido, mas dá para CONFERIR o
  // lado em claro contra ele — que é exatamente a pergunta ("o hash novo
  // corresponde ao PIN antigo?").
  if (field === 'fallbackPin') {
    if (isHashedPin(b) && !isHashedPin(a)) return verifyPin(b, a);
    if (isHashedPin(a) && !isHashedPin(b)) return verifyPin(a, b);
  }

  return false;
}

/**
 * A escrita mexe no MECANISMO de autenticação do admin?
 *
 * REGRESSÃO CORRIGIDA (R5). A versão anterior chamava-se isSecurityWeakening e
 * só olhava para segredo JÁ GRAVADO (`if (stored && ...)`). Com isso, PLANTAR um
 * segundo fator INÉDITO escapava do gate: numa config com requireSecondFactor
 * ligado e fallbackPin cadastrado, mas totpSecret vazio, quem tivesse a sessão
 * admin gravava um totpSecret próprio SEM reautenticar e ganhava um segundo
 * fator permanente na conta. A ausência de valor anterior não torna a operação
 * inofensiva — é exatamente assim que se instala uma porta dos fundos.
 *
 * Agora a pergunta é outra: o valor efetivo de QUALQUER campo de segurança
 * mudou? Isso cobre de uma vez definir, plantar pela primeira vez, trocar,
 * remover, ligar e desligar — sem depender de haver valor prévio.
 *
 * E o argumento do "endurecimento não pode exigir código que ainda não existe"?
 * Ele continua valendo, mas mora no CHAMADOR, não aqui: o gate só é aplicado
 * quando já existe 2FA exigido E com método funcionando (`enforcedNow`). Na
 * configuração inicial — 2FA desligado, nenhum segredo — nada disto roda e o
 * admin cadastra o primeiro fator livremente. Depois que o 2FA está de pé, o
 * admin legítimo SEMPRE consegue produzir um código, então exigi-lo para
 * acrescentar um fator novo não tranca ninguém para fora; apenas impede que uma
 * sessão roubada acrescente um fator que o dono não escolheu.
 *
 * Devolve os NOMES dos campos alterados (lista vazia = nada sensível mudou):
 * a mesma chamada decide se o gate dispara e alimenta o evento de segurança
 * com o que foi tocado, sem nunca carregar os valores.
 */
function changedSecurityFields(before, after) {
  return SECURITY_FIELDS.filter((field) => {
    const antes = effectiveSecurityValue(before, field);
    const depois = effectiveSecurityValue(after, field);

    if (ADMIN_CONFIG_FIELDS[field].secret) return !sameSecret(field, antes, depois);
    return antes !== depois;
  });
}

function safeJsonParse(value, fallback) {
  if (value === null || value === undefined) {
    return fallback;
  }

  if (typeof value === 'object') {
    return value;
  }

  try {
    return JSON.parse(String(value));
  } catch {
    return fallback;
  }
}

async function readSetting(key) {
  const row = await getTableRow('settings', {
    select: 'setting_key,setting_value',
    filters: [{ column: 'setting_key', value: key }],
  });

  if (!row) {
    return null;
  }

  return safeJsonParse(row.setting_value, null);
}

async function writeSetting(key, value) {
  const payload = {
    setting_key: key,
    setting_value: value ?? null,
  };

  const existing = await getTableRow('settings', {
    select: 'setting_key',
    filters: [{ column: 'setting_key', value: key }],
  });

  if (existing) {
    await updateTable('settings', { setting_key: `eq.${key}` }, payload);
    return;
  }

  await insertIntoTable('settings', payload);
}

/**
 * Prepara o valor de adminConfig a ser gravado, incluindo o gate de
 * reautenticação. Devolve `{ error }` quando a requisição deve terminar com
 * aquele status, ou `{ handled: true }` quando a resposta JÁ foi escrita em
 * `res` (caminho do 429 do rate limit).
 */
async function prepareAdminConfigWrite(req, res, incoming) {
  const existingConfig = (await readSetting('adminConfig')) || {};
  const sanitized = sanitizeAdminConfig(incoming, existingConfig);
  if (sanitized.error) {
    return {
      error: {
        status: 400,
        code: ERROR_CODES.VALIDATION_FAILED,
        message: sanitized.error,
      },
    };
  }

  // Só faz sentido exigir o 2º fator para mudar o 2º fator quando existe um
  // método funcionando — senão o admin ficaria trancado fora da própria
  // configuração (e o login já responde 500 nesse estado inconsistente).
  const enforcedNow =
    isSecondFactorRequired(existingConfig) && extractSecondFactorMethods(existingConfig).length > 0;

  const changedFields = enforcedNow ? changedSecurityFields(existingConfig, sanitized.value) : [];

  if (changedFields.length > 0) {
    // Balde PRÓPRIO para o gate. Sem ele, o gate seria um oráculo de força
    // bruta sem limite: o fallbackPin tem mínimo de 6 caracteres e o TOTP são 6
    // dígitos, então uma sessão roubada poderia simplesmente varrer o espaço
    // chamando este PUT em laço. handlers/admin/login.js já isola o 2º fator num
    // balde separado pelo mesmo motivo (P1-3); este é o mesmo controle na outra
    // porta que aceita o mesmo código. Chave = conta da sessão (não o IP) e
    // fail-closed: sem contador, recusa com 503 (ver REAUTH_RATE_LIMIT).
    const sessionUserId = getStaffSession(req)?.userId;
    const gate = await enforceRateLimit(req, res, {
      ...REAUTH_RATE_LIMIT,
      ...(sessionUserId ? { identifier: `conta:${sessionUserId}` } : {}),
    });
    if (gate.blocked) return { handled: true }; // o 429/503 já foi escrito

    // Reautenticação com o fator VIGENTE. Sem isso, "estar logado" bastava para
    // desativar o 2FA de todo mundo — a sessão admin é um cookie HMAC de 8h
    // (achado A4; desde o M11 cai no logout e na troca de papel, mas um token
    // roubado vale até lá), então ela sozinha é prova fraca demais para
    // autorizar mexer no próprio mecanismo de autenticação.
    //
    // O código NÃO é consumido como uso único aqui (ao contrário do login): a
    // verificação é prova de posse recente, não emissão de sessão, e queimar o
    // contador quebraria o fluxo comum de "logar e ajustar o 2FA em seguida",
    // que usa o mesmo código TOTP dentro da mesma janela de 30s.
    if (!verifySecondFactorCode(existingConfig, req.body?.confirmationCode)) {
      await recordSecurityEvent({
        eventName: 'admin_2fa_settings_reauth_failed',
        severity: 'error',
        ip: extractClientIp(req),
        userAgent: req.headers['user-agent'],
        properties: {
          provided: Boolean(String(req.body?.confirmationCode || '').trim()),
          // NOMES dos campos que a requisição tentava mexer — nunca os valores.
          // É o que separa "admin errou o código ao trocar o PIN" de "alguém
          // tentou plantar um totpSecret", que é o cenário do achado R5 e o
          // sinal que o respondente precisa ver primeiro.
          fields: changedFields,
        },
      });
      // Item P1.5: o código estava em minúsculo E fora do objeto `error`, então
      // `parseJson` devolvia `errorCode: null` no cliente. `SECOND_FACTOR_REQUIRED`
      // já existia no catálogo de `lib/http.js` esperando por isto.
      return {
        error: {
          status: 403,
          code: ERROR_CODES.SECOND_FACTOR_REQUIRED,
          message:
            'Alterações no segundo fator exigem o código TOTP (ou PIN) atual em "confirmationCode".',
        },
      };
    }
  }

  // ── Trava contra trancar o admin fora (ADM-38) ────────────────────────
  // Ligar o 2FA sem nenhum método utilizável gravava uma config em que o login
  // responde 500 ("2FA ativado sem método configurado") — e a única saída era
  // SQL. A aba Segurança chegou a abrir com "Exigir 2FA" marcado e adminConfig
  // vazio, a um clique disso. Vale para qualquer cliente, não só o painel.
  if (
    isSecondFactorRequired(sanitized.value) &&
    extractSecondFactorMethods(sanitized.value).length === 0
  ) {
    return {
      error: {
        status: 400,
        code: ERROR_CODES.VALIDATION_FAILED,
        message:
          'Não é possível exigir 2FA sem um método configurado: cadastre o segredo TOTP (ou o PIN de recuperação) antes de ativar.',
      },
    };
  }

  // ── Código por e-mail nunca sozinho ────────────────────────────────────
  // O e-mail pode não chegar, e não serve para a reautenticação desta mesma
  // aba (não há desafio onde o código esteja selado). Ligado sem TOTP nem PIN,
  // ele seria o único caminho de entrada — e um caminho que pode falhar.
  if (sanitized.value.allowEmailCode === true) {
    const offline = extractSecondFactorMethods({ ...sanitized.value, allowEmailCode: false });
    if (offline.length === 0) {
      return {
        error: {
          status: 400,
          code: ERROR_CODES.VALIDATION_FAILED,
          message:
            'O código por e-mail precisa de uma reserva: cadastre o app autenticador (TOTP) ou o PIN de recuperação antes de ativá-lo.',
        },
      };
    }
  }

  // ── Segredo TOTP novo só entra provado ─────────────────────────────────
  // Um segredo digitado com um caractere trocado é Base32 válido, passa no
  // coercer e só falha na hora do login — com o 2FA já exigido. Exigir um
  // código gerado pelo app A PARTIR DO SEGREDO NOVO prova que app e servidor
  // estão em acordo antes de o segredo valer. É outro código, distinto do
  // `confirmationCode` (que prova posse do fator VIGENTE).
  const newTotp = sanitized.value.totpSecret;
  if (newTotp && !sameSecret('totpSecret', existingConfig.totpSecret, newTotp)) {
    if (matchTotpCounter(newTotp, req.body?.totpVerificationCode) === null) {
      return {
        error: {
          status: 400,
          code: ERROR_CODES.VALIDATION_FAILED,
          message:
            'Confirme o novo segredo TOTP: informe em "totpVerificationCode" o código de 6 dígitos que o app autenticador gerou com ele.',
        },
      };
    }
  }

  return { value: sanitized.value, ignored: sanitized.ignored };
}

module.exports = async function adminSettingsHandler(req, res) {
  setAdminCorsHeaders(req, res);
  // Nenhuma resposta admin vai para o cache do navegador (ADM-01/ADM-41).
  setCachePolicy(res, 'adminReport');
  if (guardMethod(req, res, ['GET', 'PUT'])) return;
  if (!ensureStoreSession(req, res)) return;

  try {
    if (!getSupabaseConfig()) {
      return fail(res, {
        status: 500,
        code: ERROR_CODES.INTERNAL_ERROR,
        message: 'Supabase não configurado.',
      });
    }

    const key = String(req.query?.key || req.body?.key || '').trim();
    if (!ALLOWED_KEYS.has(key)) {
      return fail(res, {
        status: 400,
        code: ERROR_CODES.VALIDATION_FAILED,
        message: 'Chave de configuração inválida.',
      });
    }

    // 2FA é da administração da plataforma (aba Segurança): a dona da loja
    // usa as outras chaves (página, vitrine, descrição padrão), não esta.
    if (key === 'adminConfig' && !ADMIN_ROLES.has(getStaffSession(req)?.role)) {
      return fail(res, {
        status: 403,
        code: ERROR_CODES.FORBIDDEN,
        message: 'Só a administração da plataforma altera a segurança.',
      });
    }

    if (req.method === 'GET') {
      const value = await readSetting(key);
      // adminConfig guarda segredos (totpSecret, fallbackPin). NUNCA os
      // devolvemos no GET — o painel só precisa saber se estão configurados.
      if (key === 'adminConfig' && value && typeof value === 'object') {
        return ok(res, { key, value: toPublicAdminConfig(value) });
      }
      return ok(res, { key, value });
    }

    if (req.method === 'PUT') {
      let valueToWrite = req.body?.value ?? null;
      let ignoredFields = [];

      if (key === 'adminConfig') {
        const prepared = await prepareAdminConfigWrite(req, res, valueToWrite);
        // `handled` = a resposta já saiu de dentro do gate (429). Escrever de
        // novo em `res` aqui só produziria um ERR_HTTP_HEADERS_SENT.
        if (prepared.handled) return;
        if (prepared.error) {
          return fail(res, prepared.error);
        }
        valueToWrite = prepared.value;
        ignoredFields = prepared.ignored;
      }

      if (CONTENT_SANITIZERS[key]) {
        const sanitized = CONTENT_SANITIZERS[key](valueToWrite);
        valueToWrite = sanitized.value;
        ignoredFields = sanitized.ignored;
      }

      const before = await readSetting(key);
      await writeSetting(key, valueToWrite);
      await logAdminAction({
        req,
        action: 'update',
        targetType: 'setting',
        targetId: key,
        before: before != null ? { value: redactForAudit(key, before) } : null,
        after: {
          value: redactForAudit(key, valueToWrite),
          // Deixa rastro de que o corpo trazia campos fora da whitelist — é o
          // sinal que diferencia "painel desatualizado" de tentativa de injeção.
          ...(ignoredFields.length ? { ignoredFields } : {}),
        },
      });
      return ok(res, { key, ...(ignoredFields.length ? { ignoredFields } : {}) });
    }

    // Inalcançável: `guardMethod` no topo já barrou tudo fora de GET/PUT, e o
    // header `Allow` do 405 agora sai da mesma lista — antes ele dizia só
    // `OPTIONS`, que era falso.
    return methodNotAllowed(res, ['GET', 'PUT', 'OPTIONS']);
  } catch (error) {
    log.error('handler_failed', { reason: error?.message || String(error) });
    return fail(res, {
      status: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      message: 'Erro ao processar configurações do admin.',
    });
  }
};
