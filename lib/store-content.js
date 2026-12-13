// ════════════════════════════════════════════════════════════════════
// CONTEÚDO EDITÁVEL DA LOJA — a home e a descrição comum dos produtos.
//
// Duas chaves de `settings`, gravadas pelo painel (handlers/admin/settings.js)
// e lidas por endpoints PÚBLICOS (handlers/home-content.js e
// handlers/product-details.js):
//
//   • `homeContent`     — blocos da página inicial (ordem, liga/desliga) e os
//                         textos de cada um;
//   • `productDefaults` — texto mostrado em TODA página de produto, abaixo da
//                         descrição própria.
//
// POR QUE A LIMPEZA MORA AQUI, E NÃO SÓ NO FORMULÁRIO
// O que entra aqui sai renderizado para qualquer visitante. O painel é a única
// porta de escrita, mas a sessão admin é o que protege — não a forma do
// formulário. Então o servidor fecha o formato: whitelist de campos, teto de
// tamanho, sem caractere de controle, e link só `https://` ou caminho interno.
// A mesma função roda de novo na LEITURA pública, para que uma linha gravada à
// mão no banco (ou por uma versão antiga do painel) não fure a regra.
//
// OS TEXTOS PADRÃO NÃO MORAM AQUI
// Eles vivem no front (src/constants/home-content.js), que é quem renderiza.
// O servidor guarda só o que a admin salvou; o front completa com o padrão o
// que estiver AUSENTE. String vazia é escolha da admin ("sem subtítulo") e é
// respeitada — por isso a limpeza preserva `''` em vez de descartar.
// ════════════════════════════════════════════════════════════════════

const {
  serviceRoleHelpers: { getTableRow },
} = require('./supabase');

const HOME_BLOCK_IDS = Object.freeze(['hero', 'marquee', 'catalog', 'howItWorks', 'socialProof']);

const LIMITS = Object.freeze({
  short: 80,
  title: 160,
  text: 600,
  url: 500,
  longText: 4000,
  marqueeItems: 12,
  steps: 4,
  stats: 4,
  testimonials: 6,
});

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/**
 * Texto limpo, ou `undefined` quando o campo não veio como string.
 * `multiline` preserva quebras de linha (\n); o resto vira uma linha só.
 */
function cleanText(value, max, { multiline = false } = {}) {
  if (typeof value !== 'string') return undefined;
  let text = value.replace(/\r\n?/g, '\n').replace(CONTROL_CHARS, '');
  if (!multiline) text = text.replace(/\n+/g, ' ');
  return text.trim().slice(0, max);
}

/**
 * Link de botão: caminho interno (`/produtos`, `/#como-funciona`) ou `https://`.
 * `//host` é recusado de propósito — o navegador o trata como externo.
 */
function cleanLink(value) {
  const text = cleanText(value, LIMITS.url);
  if (text === undefined) return undefined;
  if (text === '') return '';
  // `/\host` é lido pelo navegador como `//host` (externo): barra invertida
  // não entra em link nenhum.
  if (text.includes('\\')) return undefined;
  if (text.startsWith('/') && !text.startsWith('//')) return text;
  return /^https:\/\/[^\s/]+/i.test(text) ? text : undefined;
}

/** URL externa obrigatoriamente `https://` (imagem do hero, redes sociais). */
function cleanHttpsUrl(value) {
  const text = cleanText(value, LIMITS.url);
  if (text === undefined) return undefined;
  if (text === '') return '';
  return /^https:\/\/[^\s/]+/i.test(text) ? text : undefined;
}

/** Copia só os campos da whitelist que passaram na limpeza. */
function pickFields(source, spec) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return undefined;
  const out = {};
  for (const [field, clean] of Object.entries(spec)) {
    const value = clean(source[field]);
    if (value !== undefined) out[field] = value;
  }
  return out;
}

function cleanList(value, max, cleanItem) {
  if (!Array.isArray(value)) return undefined;
  return value
    .slice(0, max)
    .map(cleanItem)
    .filter((item) => item !== undefined);
}

const text = (max, options) => (value) => cleanText(value, max, options);

function cleanBlocks(value) {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set();
  const blocks = [];
  for (const item of value) {
    const id = item && typeof item === 'object' ? String(item.id || '') : '';
    if (!HOME_BLOCK_IDS.includes(id) || seen.has(id)) continue;
    seen.add(id);
    blocks.push({ id, enabled: item.enabled !== false });
  }
  return blocks;
}

const oneOf = (choices) => (value) => (choices.includes(value) ? value : undefined);
const color = (value) =>
  typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : undefined;
const boolean = (value) => (typeof value === 'boolean' ? value : undefined);
const integerBetween = (min, max) => (value) =>
  Number.isInteger(value) && value >= min && value <= max ? value : undefined;

/** E-mail de contato do rodapé: vazio = usa o do vendedor (SELLER). */
function cleanEmail(value) {
  const text = cleanText(value, 254);
  if (text === undefined) return undefined;
  if (text === '') return '';
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(text) ? text.toLowerCase() : undefined;
}

const LIMITS_HERO = Object.freeze({ gradientStops: 4, floatingImages: 8 });

const HOME_SPEC = {
  blocks: cleanBlocks,
  navigation: (value) =>
    pickFields(value, {
      title: text(LIMITS.short),
      size: oneOf(['small', 'medium', 'large']),
      logoUrl: cleanHttpsUrl,
      showTitle: boolean,
    }),
  footer: (value) =>
    pickFields(value, {
      title: text(LIMITS.short),
      description: text(LIMITS.text, { multiline: true }),
      navigationTitle: text(LIMITS.short),
      contactTitle: text(LIMITS.short),
      instagramUrl: cleanHttpsUrl,
      facebookUrl: cleanHttpsUrl,
      pinterestUrl: cleanHttpsUrl,
      whatsappUrl: cleanHttpsUrl,
      whatsappLabel: text(LIMITS.short),
      logoUrl: cleanHttpsUrl,
      copyright: text(LIMITS.title),
      contactEmail: cleanEmail,
    }),
  seo: (value) => pickFields(value, { title: text(LIMITS.title), description: text(LIMITS.text) }),
  hero: (value) =>
    pickFields(value, {
      title: text(LIMITS.title),
      subtitle: text(LIMITS.text),
      ctaLabel: text(LIMITS.short),
      ctaLink: cleanLink,
      imageUrl: cleanHttpsUrl,
      imageAlt: text(LIMITS.title),
      imagePosition: oneOf(['left', 'right']),
      imageAnimation: oneOf(['none', 'fade', 'slide']),
      backgroundStyle: oneOf(['default', 'solid', 'linear', 'radial']),
      backgroundColor: color,
      backgroundColorEnd: color,
      backgroundStops: (stops) => cleanList(stops, LIMITS_HERO.gradientStops, color),
      gradientAngle: integerBetween(0, 360),
      bannerSize: oneOf(['small', 'medium', 'large']),
      textAlign: oneOf(['left', 'center', 'right']),
      showIcons: boolean,
      icons: text(100),
      iconSize: oneOf(['small', 'medium', 'large']),
      floatingImages: (urls) =>
        cleanList(urls, LIMITS_HERO.floatingImages, (url) => cleanHttpsUrl(url) || undefined),
      banner: (value) =>
        pickFields(value, {
          desktop: cleanHttpsUrl,
          tablet: cleanHttpsUrl,
          mobile: cleanHttpsUrl,
          alt: text(LIMITS.title),
          textOverlay: boolean,
        }),
    }),
  marquee: (value) =>
    pickFields(value, {
      items: (items) =>
        cleanList(items, LIMITS.marqueeItems, (item) => cleanText(item, 40) || undefined),
    }),
  catalog: (value) =>
    pickFields(value, {
      eyebrow: text(LIMITS.short),
      title: text(LIMITS.title),
      ctaLabel: text(LIMITS.short),
    }),
  howItWorks: (value) =>
    pickFields(value, {
      eyebrow: text(LIMITS.short),
      title: text(LIMITS.title),
      subtitle: text(LIMITS.text),
      steps: (steps) =>
        cleanList(steps, LIMITS.steps, (step) =>
          pickFields(step, { title: text(LIMITS.short), text: text(LIMITS.text) }),
        ),
      infoTitle: text(LIMITS.short),
      infoText: text(LIMITS.text),
    }),
  socialProof: (value) =>
    pickFields(value, {
      eyebrow: text(LIMITS.short),
      title: text(LIMITS.title),
      subtitle: text(LIMITS.text),
      stats: (stats) =>
        cleanList(stats, LIMITS.stats, (stat) =>
          pickFields(stat, { value: text(20), label: text(40) }),
        ),
      testimonials: (items) =>
        cleanList(items, LIMITS.testimonials, (item) =>
          pickFields(item, {
            name: text(LIMITS.short),
            role: text(LIMITS.short),
            text: text(LIMITS.text),
          }),
        ),
      instagramUrl: cleanHttpsUrl,
      instagramLabel: text(LIMITS.short),
      tiktokUrl: cleanHttpsUrl,
      tiktokLabel: text(LIMITS.short),
    }),
};

const PRODUCT_DEFAULTS_SPEC = {
  sharedDescriptionTitle: text(LIMITS.title),
  sharedDescription: text(LIMITS.longText, { multiline: true }),
  descriptionOrder: oneOf(['product-first', 'shared-first']),
  descriptionAlign: oneOf(['left', 'center', 'right']),
  descriptionSize: oneOf(['small', 'medium', 'large']),
};

/**
 * Limpa um objeto pela especificação de topo. Devolve o valor limpo e a lista
 * de campos de topo que vieram e foram descartados (desconhecidos ou de tipo
 * errado) — o painel usa o mesmo sinal no audit log do adminConfig.
 */
function sanitizeWithSpec(input, spec) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { value: {}, ignored: [] };
  }
  const value = {};
  const ignored = [];
  for (const [field, raw] of Object.entries(input)) {
    const clean = spec[field];
    const result = clean ? clean(raw) : undefined;
    if (result === undefined) ignored.push(field);
    else value[field] = result;
  }
  return { value, ignored };
}

function sanitizeHomeContent(input) {
  return sanitizeWithSpec(input, HOME_SPEC);
}

function sanitizeProductDefaults(input) {
  return sanitizeWithSpec(input, PRODUCT_DEFAULTS_SPEC);
}

function parseSettingValue(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return null;
  }
}

/** Lê uma chave de `settings` (service role) e devolve o JSON, ou null. */
async function readSettingValue(key) {
  const row = await getTableRow('settings', {
    select: 'setting_key,setting_value',
    filters: [{ column: 'setting_key', value: key }],
  });
  return row ? parseSettingValue(row.setting_value) : null;
}

/**
 * Descrição comum pronta para o endpoint público: `null` quando não há texto,
 * para a página não desenhar um bloco vazio.
 */
function toPublicSharedDescription(productDefaults) {
  const { value } = sanitizeProductDefaults(productDefaults);
  const body = value.sharedDescription || '';
  if (!body) return null;
  return { title: value.sharedDescriptionTitle || '', text: body };
}

const HOME_SECTION_TYPES = new Set(['category', 'best_sellers', 'new_arrivals']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Teto de faixas da vitrine. O painel tem o espelho (`MAX_HOME_SECTIONS` em
// src/components/admin/utils/derive.js) e barra o salvar acima dele; o que
// passar daqui vai para `ignored` e o painel avisa (B8).
const MAX_HOME_SECTIONS = 12;

/**
 * Faixas da vitrine (`settings.homeSections`): até MAX_HOME_SECTIONS seções,
 * tipo em enum, título limpo e curto, limite 4–20. Antes gravava o JSON como
 * veio (até 1 MB) e a leitura pública devolvia tudo.
 */
function sanitizeHomeSections(input) {
  const ignored = [];
  const raw = Array.isArray(input?.sections) ? input.sections : [];
  if (!Array.isArray(input?.sections)) ignored.push('sections');
  const sections = [];
  raw.slice(0, MAX_HOME_SECTIONS).forEach((section, index) => {
    const type = String(section?.type || '').trim();
    if (!HOME_SECTION_TYPES.has(type)) {
      ignored.push(`sections[${index}]`);
      return;
    }
    const categoryId = String(section?.categoryId || '').trim();
    if (type === 'category' && !UUID_RE.test(categoryId)) {
      ignored.push(`sections[${index}].categoryId`);
      return;
    }
    const limit = Number(section?.limit);
    sections.push({
      type,
      ...(type === 'category' ? { categoryId } : {}),
      title: cleanText(section?.title, 80) || '',
      limit: Number.isFinite(limit) ? Math.max(4, Math.min(20, Math.round(limit))) : 8,
      enabled: section?.enabled !== false,
    });
  });
  if (raw.length > MAX_HOME_SECTIONS) ignored.push(`sections (mais de ${MAX_HOME_SECTIONS})`);
  return { value: { sections }, ignored };
}

module.exports = {
  sanitizeHomeSections,
  HOME_BLOCK_IDS,
  LIMITS,
  MAX_HOME_SECTIONS,
  sanitizeHomeContent,
  sanitizeProductDefaults,
  readSettingValue,
  toPublicSharedDescription,
};
