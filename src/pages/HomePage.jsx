import PropTypes from 'prop-types';
import { Link } from 'react-router-dom';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { SEO } from '../components/SEO';
import { Shell } from '../components/Shell';
import { SocialProofStrip } from '../components/SocialProofStrip';
import { fetchHomeContent, fetchHomeSections } from '../services/products';
import { formatPrice } from '../utils/currency';
import { ROUTES } from '../constants/routes';
import {
  DEFAULT_HOME_CONTENT,
  HOME_BLOCKS,
  heroGradientStops,
  mergeHomeContent,
  splitHighlights,
  stripHighlights,
} from '../constants/home-content';
import { EditableText } from '../components/EditableText';
import { useEditContext } from '../components/edit-context';
import { SCHOOL_DOODLES, SchoolPattern } from '../components/SchoolDoodles';

// LOJA-13: o JSON-LD apontava para `profamarciarcardoso.com.br`, domínio que
// não resolve DNS. A origem agora é a do próprio site no ar (a mesma que o
// SEO usa no canonical) — certa em produção, em preview e em qualquer domínio
// que vier a ser configurado. A SearchAction (`/produtos?q=`) passou a
// funcionar de fato com o filtro de busca do catálogo (LOJA-23).
// As redes do `sameAs` vêm do bloco de prova social configurado no painel.
function buildHomeJsonLd(origin, socialProof) {
  const sameAs = [socialProof?.instagramUrl, socialProof?.tiktokUrl].filter(Boolean);
  return [
    {
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: 'Profa. Marciar Cardoso · Ateliê da Escola',
      url: origin,
      logo: `${origin}/icon-512.png`,
      ...(sameAs.length ? { sameAs } : {}),
    },
    {
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: 'Ateliê da Escola',
      url: origin,
      potentialAction: {
        '@type': 'SearchAction',
        target: `${origin}/produtos?q={search_term_string}`,
        'query-input': 'required name=search_term_string',
      },
    },
  ];
}

function readOrigin() {
  try {
    return globalThis.location?.origin || '';
  } catch {
    return '';
  }
}

// `text-align` alinha só o texto: o botão é item de flex e o bloco tem largura
// máxima. Sem estas classes, "Centralizado" e "À direita" deixavam o botão (e,
// sem imagem, o bloco inteiro) encostados à esquerda do banner.
const HERO_BUTTON_ALIGN = { center: 'justify-center', right: 'justify-end' };
const HERO_BLOCK_ALIGN = { center: 'mx-auto', right: 'ml-auto' };

// Enfeites ESPALHADOS pelo banner: valem quando há imagem ao lado do texto ou
// o texto está centralizado/à direita (não sobra uma área livre fixa).
const SCATTERED_POSITIONS = [
  'left-[4%] top-[18%]',
  'right-[8%] top-[12%]',
  'left-[12%] bottom-[16%]',
  'right-[14%] bottom-[12%]',
  'left-[40%] top-[8%]',
  'right-[42%] top-[6%]',
  'left-[24%] top-[36%]',
  'right-[22%] bottom-[28%]',
];

// Banner sem imagem, com o texto à esquerda: os enfeites ficam SORTIDOS pela
// faixa inteira (antes formavam um bloco só, à direita do título).
//
// No computador cada enfeite tem um lugar fixo, medido a partir do CENTRO da
// tela (`x`, em px), nunca em cima do título — que a dona da loja edita e pode
// ter uma, duas ou três linhas. Só duas áreas ficam livres com qualquer título:
//   • à direita do bloco de texto (ele vai até +192 px; +280 abaixo de 1280);
//   • a linha do botão, do fim dele para a direita (`row`: o enfeite fica na
//     altura do botão, preso por baixo; `lift` desalinha um pouco cada um).
// Os desenhos alternam entre as duas áreas para as cores se misturarem. Cada
// um só aparece na largura em que cabe (`show`): 5 em 1024 px, os 8 de 1280
// em diante.
const SPREAD_POSITIONS = [
  { x: 240, top: '9%', show: 'hidden xl:block' },
  { x: -300, row: true, lift: 4, show: 'hidden xl:block' },
  { x: 345, top: '52%', show: 'hidden lg:block' },
  { x: -140, row: true, lift: -6, show: 'hidden lg:block' },
  { x: 440, top: '11%', show: 'hidden lg:block' },
  { x: 20, row: true, lift: 6, show: 'hidden lg:block' },
  { x: 535, top: '50%', show: 'hidden xl:block' },
  { x: 165, row: true, lift: -4, show: 'hidden lg:block' },
];
// Respiro de baixo do banner no computador (o `lg:py-*` de `bannerPadding`)
// e a altura do botão: com os dois se centraliza o enfeite na linha do botão.
const BANNER_BOTTOM_PX = { small: 80, medium: 96, large: 112 };
const CTA_HEIGHT_PX = 48;

// No celular e no tablet não sobra faixa livre: os primeiros enfeites formam
// uma fileira ao lado do botão — 2 nos celulares mais estreitos, 3 no celular,
// 5 no tablet.
const GROUPED_VISIBILITY = ['', '', 'max-[339px]:hidden', 'hidden sm:block', 'hidden sm:block'];
const GROUPED_TILT = ['-rotate-6', 'rotate-3', 'rotate-6', '-rotate-3'];
const GROUPED_SIZE = { small: 40, medium: 50, large: 60 };
// No celular a fileira fica na altura do botão: o respiro de baixo do banner
// (o mesmo de `bannerPadding`) mais a folga para centralizar no botão.
const GROUPED_BOTTOM = {
  small: 'bottom-[60px] sm:bottom-[56px]',
  medium: 'bottom-[68px] sm:bottom-[64px]',
  large: 'bottom-[84px] sm:bottom-[80px]',
};

/** O desenho de um enfeite: imagem enviada, emoji ou SVG. */
// Folga em volta de cada linha de texto, para a estampa não encostar nas letras.
const HOLE_PAD_X = 14;
const HOLE_PAD_Y = 6;

/**
 * Onde está o texto do banner (cada LINHA do título e da frase, e o botão), em
 * px a partir do canto do banner. A estampa usa isso para não passar atrás das
 * letras. Mede de novo quando o banner muda de tamanho (tela girou, janela
 * redimensionada) e quando a fonte termina de carregar.
 */
function useHeroTextHoles(sectionRef, textRef, signature) {
  const [holes, setHoles] = useState([]);
  useEffect(() => {
    const section = sectionRef.current;
    const text = textRef.current;
    if (!section || !text || typeof ResizeObserver === 'undefined') return undefined;
    let alive = true;
    const measure = () => {
      if (!alive) return;
      const base = section.getBoundingClientRect();
      const next = [];
      text.querySelectorAll('h1, p, a').forEach((element) => {
        let rects = [element.getBoundingClientRect()];
        if (element.tagName !== 'A') {
          // Uma caixa por linha de texto, do tamanho do que está escrito —
          // não a largura inteira do bloco.
          const range = document.createRange();
          range.selectNodeContents(element);
          rects = [...range.getClientRects()];
        }
        rects.forEach((rect) => {
          if (rect.width < 2 || rect.height < 2) return;
          next.push({
            x: Math.round(rect.left - base.left - HOLE_PAD_X),
            y: Math.round(rect.top - base.top - HOLE_PAD_Y),
            width: Math.round(rect.width + HOLE_PAD_X * 2),
            height: Math.round(rect.height + HOLE_PAD_Y * 2),
          });
        });
      });
      setHoles((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
    };
    // O observador já chama `measure` uma vez ao começar a observar.
    const observer = new ResizeObserver(measure);
    observer.observe(section);
    observer.observe(text);
    document.fonts?.ready?.then(measure);
    return () => {
      alive = false;
      observer.disconnect();
    };
  }, [sectionRef, textRef, signature]);
  return holes;
}

/**
 * Pontas da trilha pontilhada do banner, em px dentro da seção: sai da borda
 * direita do botão e chega na ilustração. `null` enquanto um dos dois não está
 * na tela (celular, banner sem botão) ou quando não sobra espaço entre eles.
 */
function useHeroTrail(sectionRef, textRef, illustrationRef, signature) {
  const [trail, setTrail] = useState(null);
  useEffect(() => {
    const section = sectionRef.current;
    const text = textRef.current;
    if (!section || !text || typeof ResizeObserver === 'undefined') return undefined;
    let alive = true;
    const measure = () => {
      if (!alive) return;
      const cta = text.querySelector('a');
      const art = illustrationRef.current;
      const base = section.getBoundingClientRect();
      const from = cta?.getBoundingClientRect();
      const to = art?.getBoundingClientRect();
      let next = null;
      if (from?.width && to?.width && to.left - from.right > 90) {
        next = {
          x1: Math.round(from.right - base.left + 8),
          y1: Math.round(from.top - base.top + from.height / 2),
          x2: Math.round(to.left - base.left + to.width * 0.14),
          y2: Math.round(to.top - base.top + to.height * 0.66),
        };
      }
      setTrail((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(section);
    observer.observe(text);
    // A ilustração só ganha tamanho quando a tela é larga: medir de novo aí.
    if (illustrationRef.current) observer.observe(illustrationRef.current);
    document.fonts?.ready?.then(measure);
    return () => {
      alive = false;
      observer.disconnect();
    };
  }, [sectionRef, textRef, illustrationRef, signature]);
  return trail;
}

/**
 * Curva da trilha: desce um pouco ao sair do botão, dá uma voltinha, sobe numa
 * onda e desce de novo até a ilustração — nunca em linha reta.
 */
function trailPath({ x1, y1, x2, y2 }) {
  const dx = x2 - x1;
  const wave = Math.max(14, Math.min(30, dx * 0.07));
  const r = Math.round(Math.min(17, dx / 9));
  const cx = Math.round(x1 + dx * 0.34);
  const cy = Math.round(y1 + wave * 0.35);
  const at = (t) => Math.round(x1 + dx * t);
  return [
    `M${x1} ${y1}`,
    // desce ao sair do botão e chega por baixo na voltinha
    `C${at(0.08)} ${Math.round(y1 + wave * 0.9)} ${Math.round(cx - r * 2.2)} ${Math.round(cy + r + wave * 0.5)} ${cx} ${cy + r}`,
    `A${r} ${r} 0 1 0 ${cx} ${cy - r}`,
    `A${r} ${r} 0 1 0 ${cx} ${cy + r}`,
    // sobe numa onda…
    `C${Math.round(cx + r * 2.4)} ${cy + r} ${at(0.56)} ${Math.round(y1 - wave * 1.5)} ${at(0.68)} ${Math.round(y1 - wave * 1.1)}`,
    // …e desce de novo até a ilustração
    `S${at(0.88)} ${Math.round(y2 + wave * 1.1)} ${x2} ${y2}`,
  ].join('');
}

function Decoration({ item, className, style }) {
  if (item.src) {
    return (
      <img
        src={item.src}
        alt=""
        decoding="async"
        className={`object-contain ${className}`}
        style={style}
      />
    );
  }
  if (item.emoji) {
    return (
      <span className={`flex items-center justify-center leading-none ${className}`} style={style}>
        {item.emoji}
      </span>
    );
  }
  const Doodle = item.Doodle;
  return (
    <span className={`block ${className}`} style={style}>
      <Doodle className="h-full w-full" />
    </span>
  );
}

Decoration.propTypes = {
  item: PropTypes.shape({
    src: PropTypes.string,
    emoji: PropTypes.string,
    Doodle: PropTypes.elementType,
  }).isRequired,
  className: PropTypes.string,
  style: PropTypes.object,
};

// Ícone e cor de cada passo do "Como funciona" saem da POSIÇÃO: a admin edita
// título e texto, o visual continua consistente.
const STEP_STYLES = [
  { icon: 'search', accent: 'from-brand-500 to-brand-700' },
  { icon: 'credit-card-fill', accent: 'from-emerald-500 to-emerald-700' },
  { icon: 'cloud-arrow-down-fill', accent: 'from-sky-500 to-sky-700' },
  { icon: 'printer-fill', accent: 'from-amber-500 to-rose-500' },
];

// Mesmo critério para os indicadores e os avatares dos depoimentos.
const STAT_STYLES = [
  { icon: 'instagram', iconColor: 'text-pink-600' },
  { icon: 'tiktok', iconColor: 'text-slate-900' },
  { icon: 'star-fill', iconColor: 'text-accent-yellow' },
  { icon: 'bag-check-fill', iconColor: 'text-accent-sky' },
];

const AVATAR_STYLES = [
  'bg-gradient-to-br from-brand-500 to-accent-pink',
  'bg-gradient-to-br from-accent-sky to-emerald-400',
  'bg-gradient-to-br from-accent-yellow to-accent-pink',
];

const HIGHLIGHT_STYLES = [
  'bg-gradient-to-r from-brand-600 to-accent-pink bg-clip-text text-transparent',
  'bg-gradient-to-r from-emerald-500 to-accent-sky bg-clip-text text-transparent',
];

/**
 * Título com os trechos entre *asteriscos* coloridos. Com `script` (título do
 * banner) o destaque sai em letra cursiva roxa, com um traço lilás embaixo.
 */
function HighlightedText({ value, single = false, script = false }) {
  let highlightIndex = 0;
  return splitHighlights(value).map((part, index) => {
    if (!part.highlight) return <span key={index}>{part.text}</span>;
    if (script) {
      return (
        <span
          key={index}
          className="relative inline-block whitespace-nowrap font-script text-[1.15em] font-normal leading-none text-brand-700"
        >
          {part.text}
          <svg
            aria-hidden="true"
            viewBox="0 0 300 16"
            preserveAspectRatio="none"
            className="absolute -bottom-[0.22em] left-0 h-[0.22em] w-full"
          >
            <path
              d="M4 10C70 2 160 2 296 8"
              fill="none"
              stroke="#d4b8ff"
              strokeWidth="7"
              strokeLinecap="round"
            />
          </svg>
        </span>
      );
    }
    const className = single
      ? 'text-brand-600'
      : HIGHLIGHT_STYLES[highlightIndex++ % HIGHLIGHT_STYLES.length];
    return (
      <span key={index} className={className}>
        {part.text}
      </span>
    );
  });
}

HighlightedText.propTypes = {
  value: PropTypes.string,
  single: PropTypes.bool,
  script: PropTypes.bool,
};

/** Link interno vira <Link>; externo (https) vira <a> em nova aba. */
function SmartLink({ to, className, children }) {
  if (/^https:\/\//i.test(to)) {
    return (
      <a href={to} target="_blank" rel="noopener noreferrer" className={className}>
        {children}
      </a>
    );
  }
  return (
    <Link to={to || ROUTES.produtos} className={className}>
      {children}
    </Link>
  );
}

SmartLink.propTypes = {
  to: PropTypes.string,
  className: PropTypes.string,
  children: PropTypes.node,
};

// Respeita prefers-reduced-motion: desliga animações infinitas (float) que só
// podem ser controladas via JS por usarem `style` inline. O marquee usa
// `motion-reduce:animate-none` diretamente na classe (Tailwind).
//
// ── POR QUE `useSyncExternalStore` E NÃO useState + useEffect (regra D5) ──
// A versão anterior fazia `setReduced(mq.matches)` DENTRO do efeito, e era o
// exemplar do aviso `react-hooks/set-state-in-effect`: o componente pintava uma
// vez com `false` e imediatamente repintava com o valor real. Além do render em
// cascata, havia um erro visível — quem tem "reduzir movimento" ligado via a
// animação rodar no primeiro quadro.
//
// `useSyncExternalStore` é exatamente a API para ler estado que mora FORA do
// React: o valor certo já sai no primeiro render, sem efeito e sem repintura.
// O `getServerSnapshot` (terceiro argumento) devolve `false` porque no servidor
// não há `matchMedia` — e "não sei" tem de significar "não reduza", que é o
// padrão do CSS.
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

function subscribeToReducedMotion(onChange) {
  const mq = globalThis.matchMedia?.(REDUCED_MOTION_QUERY);
  if (!mq?.addEventListener) return () => {};

  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
}

function getReducedMotionSnapshot() {
  return globalThis.matchMedia?.(REDUCED_MOTION_QUERY)?.matches ?? false;
}

function usePrefersReducedMotion() {
  return useSyncExternalStore(subscribeToReducedMotion, getReducedMotionSnapshot, () => false);
}

function Marquee({ items, dark = false, reverse = false }) {
  const doubled = [...items, ...items, ...items, ...items];
  return (
    <div
      aria-hidden="true"
      className={`overflow-hidden border-y py-3 ${
        dark
          ? 'border-slate-700 bg-slate-900 text-white'
          : 'border-brand-100 bg-brand-50 text-brand-700'
      }`}
    >
      <div
        className={`flex w-max whitespace-nowrap font-display text-sm font-bold uppercase tracking-widest motion-reduce:animate-none ${reverse ? 'animate-marquee-reverse' : 'animate-marquee'}`}
      >
        {doubled.map((item, i) => (
          <span key={`${item}-${i}`} className="inline-flex items-center gap-8 pr-8">
            {item}
            <span className="opacity-50">✦</span>
          </span>
        ))}
      </div>
    </div>
  );
}

// Regra C6: componente que RECEBE props declara `propTypes`. `items` é a lista
// que o marquee duplica quatro vezes — um valor não-array quebra o `...items`
// com uma mensagem que não diz de onde veio.
Marquee.propTypes = {
  items: PropTypes.arrayOf(PropTypes.node).isRequired,
  dark: PropTypes.bool,
  reverse: PropTypes.bool,
};

/**
 * Topo da home. O fundo (gradiente + ícones flutuantes) sai já no PRIMEIRO
 * render — o teste de movimento reduzido afirma sobre ele —, e só os textos
 * esperam a configuração chegar (`hero === null`), com um esqueleto no lugar,
 * para não piscar o texto padrão antes do texto salvo pela admin.
 */
function HeroBlock({ hero, prefersReducedMotion, underNav = false }) {
  const { editing } = useEditContext();
  const hasImage = Boolean(hero?.imageUrl);
  const colors = heroGradientStops(hero);
  const angle = Number.isFinite(Number(hero?.gradientAngle)) ? Number(hero.gradientAngle) : 135;
  const backgrounds = {
    solid: colors[0],
    linear: `linear-gradient(${angle}deg, ${colors.join(', ')})`,
    radial: `radial-gradient(circle, ${colors.join(', ')})`,
  };
  const floatingImages = (Array.isArray(hero?.floatingImages) ? hero.floatingImages : []).filter(
    Boolean,
  );
  const banner = hero?.banner || {};
  const hasBanner = Boolean(banner.desktop);
  const textOverBanner = hasBanner && banner.textOverlay !== false;
  // O respiro de baixo é maior que o de cima: ali fica a onda branca.
  const bannerPadding = {
    small: 'pt-5 pb-14 lg:pt-7 lg:pb-20',
    medium: 'pt-7 pb-16 lg:pt-10 lg:pb-24',
    large: 'pt-10 pb-20 lg:pt-14 lg:pb-28',
  };
  const imageAnimation = { fade: 'hero-image-fade', slide: 'hero-image-slide' };
  const selectedIcons = String(hero?.icons || '')
    .split(',')
    .map((icon) => icon.trim())
    .filter(Boolean)
    .slice(0, SCATTERED_POSITIONS.length);
  const iconSize = { small: 'text-xl', medium: 'text-3xl', large: 'text-5xl' };
  const imageSize = { small: 40, medium: 64, large: 96 };
  // O que enfeita o banner, nesta ordem de preferência: as imagens enviadas no
  // painel, os emojis digitados lá ou os desenhos padrão (material escolar).
  let decorations = SCHOOL_DOODLES;
  if (floatingImages.length) decorations = floatingImages.map((src) => ({ src }));
  else if (selectedIcons.length) decorations = selectedIcons.map((emoji) => ({ emoji }));
  const showDecorations = hero?.showIcons !== false;
  // Sem emoji nem imagem enviada no painel, o enfeite é a ESTAMPA: os desenhos
  // de material escolar repetidos, bem clarinhos, pelo fundo inteiro do banner.
  const patterned = showDecorations && decorations === SCHOOL_DOODLES;
  const sectionRef = useRef(null);
  const textRef = useRef(null);
  const textHoles = useHeroTextHoles(
    sectionRef,
    textRef,
    hero ? [hero.title, hero.subtitle, hero.ctaLabel, hero.textAlign, editing].join('|') : '',
  );
  const illustrationRef = useRef(null);
  const trail = useHeroTrail(
    sectionRef,
    textRef,
    illustrationRef,
    hero
      ? [hero.title, hero.subtitle, hero.ctaLabel, hero.textAlign, hero.bannerSize].join('|')
      : '',
  );
  const grouped = !hasImage && (hero?.textAlign || 'left') === 'left';
  // Livros e lápis à direita do texto: a ilustração padrão do banner. Some se a
  // loja enviou uma imagem própria, se o texto não está à esquerda (não sobra
  // lado livre) ou se há emojis/imagens de enfeite ocupando aquele lado.
  const showIllustration = grouped && (patterned || !showDecorations);
  const groupedSize = GROUPED_SIZE[hero?.iconSize] || GROUPED_SIZE.medium;
  const hasCta = !(hero && !hero.ctaLabel);
  // Altura (por baixo) que centraliza um enfeite na linha do botão.
  const rowBottom =
    (BANNER_BOTTOM_PX[hero?.bannerSize] || BANNER_BOTTOM_PX.medium) +
    (CTA_HEIGHT_PX - groupedSize) / 2;
  const floatMotion = (index) =>
    prefersReducedMotion
      ? undefined
      : {
          animation: `float ${5 + index * 0.5}s ease-in-out infinite`,
          animationDelay: `${index * 0.3}s`,
        };

  // Texto do banner (título, frase, botão): por cima da foto ou no bloco de sempre.
  const textBlock = hero ? (
    <div
      ref={textRef}
      className={`max-w-4xl ${showIllustration ? 'lg:max-w-[min(56rem,calc(100%-19rem))]' : ''} ${HERO_BLOCK_ALIGN[hero.textAlign] || ''}`}
      style={{ textAlign: hero.textAlign || 'left' }}
    >
      <h1
        className={`font-rounded text-2xl font-black leading-[1.2] sm:text-[1.75rem] lg:text-[2rem] xl:text-[2.25rem] ${
          textOverBanner ? 'text-white drop-shadow' : 'text-brand-900'
        }`}
      >
        <EditableText path="hero.title" value={hero.title}>
          <HighlightedText value={hero.title} script={!textOverBanner} />
        </EditableText>
      </h1>
      {hero.subtitle || editing ? (
        <EditableText
          path="hero.subtitle"
          value={hero.subtitle}
          as="p"
          className={`mt-2.5 max-w-lg whitespace-pre-line font-rounded text-base font-semibold leading-snug lg:text-lg ${
            textOverBanner ? 'text-white/90' : 'text-brand-900'
          }`}
        >
          {hero.subtitle}
        </EditableText>
      ) : null}

      {hero.ctaLabel ? (
        <div className={`mt-4 flex flex-wrap gap-3 ${HERO_BUTTON_ALIGN[hero.textAlign] || ''}`}>
          <SmartLink
            to={hero.ctaLink || ROUTES.produtos}
            className="inline-flex min-h-[44px] items-center gap-2.5 rounded-full bg-brand-800 px-5 py-2 font-rounded text-base font-extrabold text-white shadow-[0_8px_18px_-10px_rgba(70,33,122,0.7)] transition hover:scale-105 hover:bg-brand-900 lg:min-h-[48px] lg:px-6 lg:text-lg"
          >
            <EditableText path="hero.ctaLabel" value={hero.ctaLabel}>
              {hero.ctaLabel}
            </EditableText>{' '}
            <i className="bi bi-arrow-right" aria-hidden="true" />
          </SmartLink>
        </div>
      ) : null}
    </div>
  ) : (
    <div aria-busy="true" aria-label="Carregando" className="max-w-4xl space-y-3">
      <div className="h-8 w-11/12 max-w-xl animate-pulse rounded-lg bg-white/70" />
      <div className="h-8 w-2/3 max-w-sm animate-pulse rounded-lg bg-white/70" />
      <div className="mt-4 h-11 w-52 animate-pulse rounded-full bg-white/70" />
    </div>
  );

  if (hasBanner) {
    // Foto retangular ocupando o banner: uma versão por tamanho de tela
    // (celular até 639 px, tablet até 1023 px, computador acima).
    return (
      <section className="relative overflow-hidden bg-slate-900">
        <picture>
          {banner.mobile ? <source media="(max-width: 639px)" srcSet={banner.mobile} /> : null}
          {banner.tablet || banner.mobile ? (
            <source media="(max-width: 1023px)" srcSet={banner.tablet || banner.mobile} />
          ) : null}
          <img
            src={banner.desktop}
            alt={banner.alt || ''}
            decoding="async"
            className="block h-auto w-full object-cover"
          />
        </picture>
        {textOverBanner ? (
          <div className="absolute inset-0 flex items-center bg-gradient-to-r from-slate-900/60 via-slate-900/30 to-transparent">
            <div
              className={`mx-auto w-full max-w-6xl px-4 lg:px-6 ${bannerPadding[hero?.bannerSize] || bannerPadding.medium}`}
            >
              {textBlock}
            </div>
          </div>
        ) : null}
        {!textOverBanner ? (
          <div
            className={`mx-auto max-w-6xl bg-white px-4 lg:px-6 ${bannerPadding[hero?.bannerSize] || bannerPadding.medium}`}
          >
            {textBlock}
          </div>
        ) : null}
      </section>
    );
  }

  return (
    <section
      ref={sectionRef}
      className={`relative overflow-hidden bg-gradient-to-br from-brand-100 via-white to-sky-50 ${
        underNav ? '-mt-[var(--nav-h)] pt-[var(--nav-h)]' : ''
      }`}
      style={{ background: backgrounds[hero?.backgroundStyle] }}
    >
      {(!hero || hero.backgroundStyle === 'default') && (
        <>
          <div
            aria-hidden="true"
            className="absolute -top-32 -left-24 h-96 w-96 rounded-full bg-brand-400/30 blur-3xl"
          />
          <div
            aria-hidden="true"
            className="absolute -bottom-32 -right-24 h-96 w-96 rounded-full bg-accent-sky/20 blur-3xl"
          />
          <div
            aria-hidden="true"
            className="absolute top-1/2 left-1/2 h-64 w-64 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent-pink/15 blur-3xl"
          />
        </>
      )}

      {patterned ? (
        <SchoolPattern
          className="pointer-events-none absolute inset-0 h-full w-full"
          holes={textHoles}
        />
      ) : null}

      {showIllustration && trail ? (
        <svg
          aria-hidden="true"
          data-testid="hero-trail"
          className="pointer-events-none absolute inset-0 hidden h-full w-full lg:block"
        >
          <path
            d={trailPath(trail)}
            fill="none"
            stroke="#9B5DE5"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeDasharray="6 8"
          />
        </svg>
      ) : null}

      {/* Onda branca na base do banner. */}
      <svg
        aria-hidden="true"
        viewBox="0 0 1440 120"
        preserveAspectRatio="none"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-9 w-full lg:h-16"
      >
        <path
          d="M0 60C240 10 420 100 720 60C1000 20 1200 90 1440 40V120H0z"
          fill="#fff"
          fillOpacity="0.5"
        />
        <path d="M0 88C300 44 520 122 800 82C1080 44 1260 112 1440 72V120H0z" fill="#fff" />
      </svg>

      {showDecorations && !patterned && !grouped ? (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 hidden sm:block">
          {decorations.slice(0, SCATTERED_POSITIONS.length).map((item, i) => {
            const px = imageSize[hero?.iconSize] || imageSize.medium;
            return (
              <Decoration
                key={i}
                item={item}
                className={`absolute ${SCATTERED_POSITIONS[i]} ${
                  item.emoji
                    ? `${iconSize[hero?.iconSize] || iconSize.medium} opacity-60`
                    : 'opacity-80'
                }`}
                style={item.emoji ? floatMotion(i) : { ...floatMotion(i), width: px, height: px }}
              />
            );
          })}
        </div>
      ) : null}

      {showDecorations && !patterned && grouped ? (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0">
          {decorations.slice(0, SPREAD_POSITIONS.length).map((item, i) => {
            const spot = SPREAD_POSITIONS[i];
            // Sem botão não existe a linha dele: esses enfeites cairiam em
            // cima do título.
            if (spot.row && !hasCta) return null;
            return (
              <span
                key={i}
                className={`absolute ${spot.show}`}
                style={{
                  left: `calc(50% + ${spot.x}px)`,
                  ...(spot.row ? { bottom: rowBottom + spot.lift } : { top: spot.top }),
                  width: groupedSize,
                  height: groupedSize,
                }}
              >
                <span className="block h-full w-full" style={floatMotion(i)}>
                  <Decoration
                    item={item}
                    className={`h-full w-full ${GROUPED_TILT[i % GROUPED_TILT.length]}`}
                    style={item.emoji ? { fontSize: groupedSize * 0.8 } : undefined}
                  />
                </span>
              </span>
            );
          })}
        </div>
      ) : null}

      <div
        className={`relative mx-auto max-w-6xl px-4 lg:px-6 ${bannerPadding[hero?.bannerSize] || bannerPadding.medium} ${
          hasImage ? 'grid items-center gap-5 md:grid-cols-2 md:gap-8' : ''
        }`}
      >
        {textBlock}

        {showIllustration ? (
          <img
            ref={illustrationRef}
            aria-hidden="true"
            src="/enfeites/livros-e-lapis.webp"
            alt=""
            width="640"
            height="640"
            decoding="async"
            className="pointer-events-none absolute bottom-3 right-3 hidden h-auto w-[230px] lg:block xl:right-4 xl:w-[280px]"
          />
        ) : null}

        {grouped && showDecorations && !patterned ? (
          // Sem botão não há linha livre ao lado dele: a fileira some, para não
          // cair em cima do título.
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute right-4 items-center gap-2 sm:gap-3 lg:hidden ${
              hasCta ? 'flex' : 'hidden'
            } ${GROUPED_BOTTOM[hero?.bannerSize] || GROUPED_BOTTOM.medium}`}
          >
            {decorations.slice(0, GROUPED_VISIBILITY.length).map((item, i) => (
              <span key={i} className={`h-9 w-9 shrink-0 sm:h-11 sm:w-11 ${GROUPED_VISIBILITY[i]}`}>
                <span className="block h-full w-full" style={floatMotion(i)}>
                  <Decoration
                    item={item}
                    className={`h-full w-full text-[28px] sm:text-[34px] ${GROUPED_TILT[i % GROUPED_TILT.length]}`}
                  />
                </span>
              </span>
            ))}
          </div>
        ) : null}

        {hasImage ? (
          <div
            className={`flex justify-center ${hero.imagePosition === 'left' ? 'md:order-first' : ''}`}
          >
            <img
              src={hero.imageUrl}
              alt={hero.imageAlt || stripHighlights(hero.title)}
              decoding="async"
              className={`max-h-[260px] w-full rounded-2xl object-contain sm:max-h-[432px] ${!prefersReducedMotion ? imageAnimation[hero.imageAnimation] || '' : ''}`}
            />
          </div>
        ) : null}
      </div>
    </section>
  );
}

HeroBlock.propTypes = {
  // Primeiro bloco da página: o fundo sobe por trás da barra flutuante do topo.
  underNav: PropTypes.bool,
  hero: PropTypes.shape({
    title: PropTypes.string,
    subtitle: PropTypes.string,
    ctaLabel: PropTypes.string,
    ctaLink: PropTypes.string,
    imageUrl: PropTypes.string,
    imageAlt: PropTypes.string,
    banner: PropTypes.object,
    floatingImages: PropTypes.arrayOf(PropTypes.string),
  }),
  prefersReducedMotion: PropTypes.bool,
};

/**
 * Moldura de cada parte da página na prévia do painel ("Editar na página"):
 * rótulo, setas para mover, esconder/mostrar, "Editar campos" e arrastar.
 * Fora da edição devolve só o bloco.
 */
function BlockFrame({ id, enabled, children }) {
  const { editing, onMoveBlock, onToggleBlock, onOpenSection, onDropBlock } = useEditContext();
  const [over, setOver] = useState(false);
  if (!editing) return enabled ? children : null;
  const label = HOME_BLOCKS.find((block) => block.id === id)?.label || id;
  const tool =
    'inline-flex items-center gap-1 rounded-md bg-white/95 px-2 py-1 text-xs font-semibold text-slate-700 shadow ring-1 ring-slate-200 hover:bg-violet-50';
  return (
    <div
      data-block={id}
      data-edit-ui="frame"
      className={`relative ${over ? 'outline outline-4 outline-violet-400' : ''}`}
      onDragOver={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        const from = event.dataTransfer.getData('text/block-id');
        if (from && from !== id) onDropBlock(from, id);
      }}
    >
      <div
        data-edit-ui="toolbar"
        className="absolute left-3 top-3 z-20 flex flex-wrap items-center gap-1"
      >
        <span
          draggable
          onDragStart={(event) => {
            event.dataTransfer.setData('text/block-id', id);
            event.dataTransfer.effectAllowed = 'move';
          }}
          className="inline-flex cursor-grab items-center gap-1 rounded-md bg-violet-600 px-2 py-1 text-xs font-bold text-white shadow active:cursor-grabbing"
          title="Arraste para mudar a ordem"
        >
          <i className="bi bi-grip-vertical" aria-hidden="true" /> {label}
        </span>
        <button
          type="button"
          className={tool}
          aria-label={`Subir ${label}`}
          onClick={() => onMoveBlock(id, -1)}
        >
          <i className="bi bi-arrow-up" aria-hidden="true" />
        </button>
        <button
          type="button"
          className={tool}
          aria-label={`Descer ${label}`}
          onClick={() => onMoveBlock(id, 1)}
        >
          <i className="bi bi-arrow-down" aria-hidden="true" />
        </button>
        <button type="button" className={tool} onClick={() => onToggleBlock(id)}>
          <i className={`bi ${enabled ? 'bi-eye-slash' : 'bi-eye'}`} aria-hidden="true" />{' '}
          {enabled ? 'Esconder' : 'Mostrar'}
        </button>
        <button type="button" className={tool} onClick={() => onOpenSection(id)}>
          <i className="bi bi-pencil-square" aria-hidden="true" /> Editar campos
        </button>
      </div>
      {enabled ? (
        <div className="pt-12">{children}</div>
      ) : (
        <div className="flex min-h-[88px] items-center justify-center bg-slate-100 pt-10 text-sm text-slate-500">
          {label} está escondido — não aparece no site.
        </div>
      )}
    </div>
  );
}

BlockFrame.propTypes = {
  id: PropTypes.string.isRequired,
  enabled: PropTypes.bool,
  children: PropTypes.node,
};

function ProductCard({ product }) {
  return (
    <Link
      to={`/produtos/${product.slug || product.id}`}
      className="group flex w-[42vw] max-w-[238px] shrink-0 snap-start flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-brand-soft transition duration-300 hover:shadow-brand sm:w-[238px] sm:hover:-translate-y-1"
    >
      {/* Imagem INTEIRA (object-contain): a foto que a professora sobe não é
          cortada para caber no quadro. */}
      <div className="aspect-square overflow-hidden bg-slate-50 p-2">
        {product.image ? (
          <img
            src={product.image}
            alt={product.name}
            loading="lazy"
            decoding="async"
            className="h-full w-full object-contain transition group-hover:scale-105"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center rounded-xl bg-gradient-to-br from-brand-100 to-brand-200 text-xs text-white/70">
            Produto
          </div>
        )}
      </div>
      <div className="flex flex-col gap-1 p-3">
        <strong className="line-clamp-2 text-sm text-slate-800">{product.name}</strong>
        <span className="font-display text-base font-bold text-brand-700">
          {formatPrice(product.price || 0)}
        </span>
      </div>
    </Link>
  );
}

ProductCard.propTypes = {
  product: PropTypes.shape({
    id: PropTypes.oneOfType([PropTypes.string, PropTypes.number]).isRequired,
    slug: PropTypes.string,
    name: PropTypes.string,
    image: PropTypes.string,
    price: PropTypes.oneOfType([PropTypes.number, PropTypes.string]),
  }).isRequired,
};

/**
 * @param {object}  [props]
 * @param {object}  [props.previewContent] rascunho do editor "Página da loja"
 *        (aba do painel): a página mostra ESTE conteúdo em vez do salvo, sem
 *        buscá-lo — é a prévia ao vivo.
 * @param {boolean} [props.embedded] sem cabeçalho/rodapé da loja nem SEO —
 *        para a página caber dentro do painel.
 */
export function HomePage({ previewContent = null, embedded = false }) {
  // `null` até a configuração da home responder (ou falhar e cair no padrão).
  const [savedContent, setContent] = useState(null);
  const isPreview = previewContent !== null;
  const previewMerged = useMemo(
    () => (isPreview ? mergeHomeContent(previewContent) : null),
    [isPreview, previewContent],
  );
  const content = previewMerged || savedContent;
  const [homeSections, setHomeSections] = useState([]);
  const [homeSectionsStatus, setHomeSectionsStatus] = useState('');
  const [homeSectionsError, setHomeSectionsError] = useState('');
  // LOJA-15: "Tentar novamente" refaz a busca da vitrine.
  const [attempt, setAttempt] = useState(0);
  const laneRefs = useRef({});
  const prefersReducedMotion = usePrefersReducedMotion();

  const effective = content || mergeHomeContent({});
  const socialProof = effective.socialProof;
  const { editing } = useEditContext();

  const homeJsonLd = useMemo(() => {
    const origin = readOrigin();
    return origin ? buildHomeJsonLd(origin, socialProof) : null;
  }, [socialProof]);

  useEffect(() => {
    // Na prévia o conteúdo vem do editor; nada a buscar.
    if (isPreview) return undefined;
    let mounted = true;
    // Sem setState síncrono aqui (regra D5): o estado só muda quando a
    // resposta chega. Falha de rede não quebra a home — vale o padrão.
    fetchHomeContent()
      .then((saved) => {
        if (mounted) setContent(mergeHomeContent(saved));
      })
      .catch(() => {
        if (mounted) setContent(mergeHomeContent({}));
      });
    return () => {
      mounted = false;
    };
  }, [isPreview]);

  useEffect(() => {
    let mounted = true;

    async function loadHomeSections() {
      try {
        setHomeSectionsError('');
        setHomeSectionsStatus('Carregando vitrine...');
        const data = await fetchHomeSections();
        if (!mounted) return;
        setHomeSections(data);
        setHomeSectionsStatus('');
      } catch (error) {
        if (!mounted) return;
        setHomeSections([]);
        setHomeSectionsStatus('');
        setHomeSectionsError(error.message || 'Erro ao carregar vitrine.');
      }
    }

    loadHomeSections();
    return () => {
      mounted = false;
    };
  }, [attempt]);

  // LOJA-02: faixa sem produto (o backend já as descarta) nunca vira título
  // solto com setas de rolagem — defesa contra resposta antiga em cache.
  const visibleSections = useMemo(
    () =>
      homeSections.filter(
        (section) => Array.isArray(section.products) && section.products.length > 0,
      ),
    [homeSections],
  );
  const hasHomeSections = visibleSections.length > 0;

  function scrollLane(laneKey, direction) {
    const laneElement = laneRefs.current[laneKey];
    if (!laneElement) return;
    const distance = Math.max(240, Math.round(laneElement.clientWidth * 0.8));
    laneElement.scrollBy({
      left: direction === 'left' ? -distance : distance,
      behavior: 'smooth',
    });
  }

  function renderCatalog() {
    const catalog = effective.catalog;
    return (
      <section key="catalog" className="mx-auto max-w-6xl px-4 py-10 sm:py-16 lg:px-6">
        <div className="mb-6 flex flex-col items-start justify-between gap-3 sm:mb-8 sm:flex-row sm:items-end">
          <div>
            {catalog.eyebrow || editing ? (
              <EditableText
                path="catalog.eyebrow"
                value={catalog.eyebrow}
                as="p"
                className="mb-2 text-xs font-bold uppercase tracking-widest text-brand-600"
              >
                {catalog.eyebrow}
              </EditableText>
            ) : null}
            {catalog.title || editing ? (
              <h2 className="max-w-xl font-display text-2xl font-bold text-slate-900 sm:text-4xl">
                <EditableText path="catalog.title" value={catalog.title}>
                  <HighlightedText value={catalog.title} single />
                </EditableText>
              </h2>
            ) : null}
          </div>
          {catalog.ctaLabel ? (
            <Link
              to={ROUTES.produtos}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-brand-700"
            >
              <EditableText path="catalog.ctaLabel" value={catalog.ctaLabel}>
                {catalog.ctaLabel}
              </EditableText>{' '}
              <i className="bi bi-arrow-right" />
            </Link>
          ) : null}
        </div>

        {homeSectionsStatus ? (
          <p className="rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-600">
            {homeSectionsStatus}
          </p>
        ) : null}

        {homeSectionsError ? (
          <div
            role="alert"
            className="flex flex-col items-start gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 sm:flex-row sm:items-center sm:justify-between"
          >
            <p>
              <strong className="block">Não foi possível carregar a vitrine.</strong>
              <span className="text-rose-700/80">{homeSectionsError}</span>
            </p>
            <button
              type="button"
              onClick={() => setAttempt((value) => value + 1)}
              className="inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-lg border border-rose-200 bg-white px-4 py-2 font-semibold text-rose-800 transition hover:bg-rose-100"
            >
              <i className="bi bi-arrow-clockwise" aria-hidden="true" /> Tentar novamente
            </button>
          </div>
        ) : null}

        {hasHomeSections ? (
          <div className="space-y-8 sm:space-y-10">
            {visibleSections.map((section) => (
              <div key={section.key}>
                <div className="mb-2 flex items-center justify-between gap-2 sm:mb-4">
                  <h3 className="font-display text-lg font-bold text-slate-800 sm:text-xl">
                    {section.title}
                  </h3>
                  <Link
                    to={section.link || '/produtos'}
                    className="-mr-2 inline-flex min-h-[44px] shrink-0 items-center px-2 text-sm font-semibold text-brand-700 transition hover:underline"
                  >
                    Mais produtos →
                  </Link>
                </div>

                <div className="relative">
                  <button
                    type="button"
                    aria-label="Rolar para esquerda"
                    onClick={() => scrollLane(section.key, 'left')}
                    className="absolute -left-2 top-1/2 z-10 hidden h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-white text-slate-700 shadow-lg ring-1 ring-slate-200 transition hover:bg-brand-50 hover:text-brand-700 md:flex"
                  >
                    <i className="bi bi-chevron-left" />
                  </button>

                  <div
                    ref={(element) => {
                      laneRefs.current[section.key] = element;
                    }}
                    className="no-scrollbar -mx-4 flex snap-x snap-proximity scroll-px-4 gap-3 overflow-x-auto scroll-smooth px-4 pb-2 sm:mx-0 sm:scroll-px-0 sm:gap-4 sm:px-0"
                  >
                    {(section.products || []).map((product) => (
                      <ProductCard key={product.id} product={product} />
                    ))}
                  </div>

                  <button
                    type="button"
                    aria-label="Rolar para direita"
                    onClick={() => scrollLane(section.key, 'right')}
                    className="absolute -right-2 top-1/2 z-10 hidden h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-white text-slate-700 shadow-lg ring-1 ring-slate-200 transition hover:bg-brand-50 hover:text-brand-700 md:flex"
                  >
                    <i className="bi bi-chevron-right" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </section>
    );
  }

  function renderHowItWorks() {
    const how = effective.howItWorks;
    const steps = Array.isArray(how.steps) ? how.steps : [];
    return (
      // scroll-mt: a âncora /#como-funciona não pode parar embaixo do
      // cabeçalho fixo (LOJA-09).
      <section
        key="howItWorks"
        id="como-funciona"
        className="scroll-mt-20 bg-slate-50 py-10 sm:scroll-mt-28 sm:py-16"
      >
        <div className="mx-auto max-w-6xl px-4 lg:px-6">
          <div className="mb-6 text-center sm:mb-10">
            {how.eyebrow || editing ? (
              <EditableText
                path="howItWorks.eyebrow"
                value={how.eyebrow}
                as="p"
                className="mb-2 text-xs font-bold uppercase tracking-widest text-brand-600"
              >
                {how.eyebrow}
              </EditableText>
            ) : null}
            {how.title || editing ? (
              <h2 className="mx-auto max-w-2xl font-display text-2xl font-bold text-slate-900 sm:text-4xl">
                <EditableText path="howItWorks.title" value={how.title}>
                  <HighlightedText value={how.title} single />
                </EditableText>
              </h2>
            ) : null}
            {how.subtitle || editing ? (
              <EditableText
                path="howItWorks.subtitle"
                value={how.subtitle}
                as="p"
                className="mt-3 text-sm text-slate-500"
              >
                {how.subtitle}
              </EditableText>
            ) : null}
          </div>

          {steps.length ? (
            <ol className="grid grid-cols-2 gap-3 sm:gap-6 lg:grid-cols-4">
              {steps.map((step, index) => {
                const style = STEP_STYLES[index % STEP_STYLES.length];
                return (
                  <li
                    key={index}
                    className="relative rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm transition hover:shadow-md sm:p-5 sm:hover:-translate-y-1"
                  >
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute right-3 top-2 font-display text-4xl font-extrabold text-slate-100 sm:text-5xl"
                    >
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <div
                      className={`relative inline-flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br text-lg text-white shadow-brand sm:h-12 sm:w-12 sm:text-xl ${style.accent}`}
                    >
                      <i className={`bi bi-${style.icon}`} />
                    </div>
                    {/* LOJA-31: h3 logo abaixo do h2 da seção (era h5, pulando níveis). */}
                    <EditableText
                      path={`howItWorks.steps.${index}.title`}
                      value={step.title}
                      as="h3"
                      className="relative mt-3 font-heading text-base font-bold text-slate-900 sm:text-lg"
                    >
                      {step.title}
                    </EditableText>
                    <EditableText
                      path={`howItWorks.steps.${index}.text`}
                      value={step.text}
                      as="p"
                      className="relative mt-1 text-[13px] leading-snug text-slate-600 sm:text-sm sm:leading-normal"
                    >
                      {step.text}
                    </EditableText>
                  </li>
                );
              })}
            </ol>
          ) : null}

          {how.infoTitle || how.infoText ? (
            <div className="mx-auto mt-6 max-w-2xl rounded-2xl border border-brand-200 bg-brand-50/60 p-4 sm:mt-10">
              <div className="flex items-start gap-3">
                <i className="bi bi-info-circle-fill text-2xl text-brand-600" />
                <div>
                  {how.infoTitle || editing ? (
                    <EditableText
                      path="howItWorks.infoTitle"
                      value={how.infoTitle}
                      as="strong"
                      className="block font-semibold text-slate-900"
                    >
                      {how.infoTitle}
                    </EditableText>
                  ) : null}
                  {how.infoText || editing ? (
                    <EditableText
                      path="howItWorks.infoText"
                      value={how.infoText}
                      className="text-sm text-slate-600"
                    >
                      {how.infoText}
                    </EditableText>
                  ) : null}
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </section>
    );
  }

  function renderSocialProof() {
    const stats = (socialProof.stats || []).map((stat, index) => ({
      num: stat.value || '',
      label: stat.label || '',
      ...STAT_STYLES[index % STAT_STYLES.length],
    }));
    const testimonials = socialProof.testimonials || [];
    return (
      <section key="socialProof" className="relative overflow-hidden py-10 sm:py-16">
        <div
          aria-hidden="true"
          className="absolute -top-24 -left-24 h-72 w-72 rounded-full bg-accent-pink/20 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="absolute -bottom-24 -right-24 h-72 w-72 rounded-full bg-accent-sky/20 blur-3xl"
        />

        <div className="relative mx-auto max-w-6xl px-4 lg:px-6">
          <div className="mb-6 text-center sm:mb-10">
            {socialProof.eyebrow || editing ? (
              <EditableText
                path="socialProof.eyebrow"
                value={socialProof.eyebrow}
                as="p"
                className="mb-2 text-xs font-bold uppercase tracking-widest text-brand-600"
              >
                {socialProof.eyebrow}
              </EditableText>
            ) : null}
            {/* LOJA-34: número de audiência é dado do negócio — fica só nos
                indicadores, num lugar só, não no título. */}
            {socialProof.title || editing ? (
              <h2 className="mx-auto max-w-2xl font-display text-2xl font-bold text-slate-900 sm:text-4xl">
                <EditableText path="socialProof.title" value={socialProof.title}>
                  <HighlightedText value={socialProof.title} single />
                </EditableText>
              </h2>
            ) : null}
            {socialProof.subtitle || editing ? (
              <EditableText
                path="socialProof.subtitle"
                value={socialProof.subtitle}
                as="p"
                className="mt-3 text-sm text-slate-500"
              >
                {socialProof.subtitle}
              </EditableText>
            ) : null}
          </div>

          {stats.length ? <SocialProofStrip className="mb-8" stats={stats} /> : null}

          {testimonials.length ? (
            <div className="grid gap-4 md:grid-cols-3">
              {testimonials.map((t, i) => (
                <article
                  key={i}
                  className="flex gap-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
                >
                  <div
                    className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full font-bold text-white ${
                      AVATAR_STYLES[i % AVATAR_STYLES.length]
                    }`}
                  >
                    {String(t.name || '?')
                      .trim()
                      .charAt(0)
                      .toUpperCase()}
                  </div>
                  <div>
                    <EditableText
                      path={`socialProof.testimonials.${i}.text`}
                      value={t.text}
                      as="p"
                      className="text-sm leading-relaxed text-slate-700"
                    >
                      {t.text}
                    </EditableText>
                    <span className="mt-2 block text-xs font-semibold text-slate-500">
                      {[t.name, t.role].filter(Boolean).join(' · ')}
                    </span>
                  </div>
                </article>
              ))}
            </div>
          ) : null}

          {socialProof.instagramUrl || socialProof.tiktokUrl ? (
            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              {socialProof.instagramUrl ? (
                <a
                  href={socialProof.instagramUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-br from-pink-500 via-fuchsia-500 to-amber-400 px-5 py-3 text-sm font-semibold text-white shadow-sm transition hover:scale-105 sm:w-auto"
                >
                  <i className="bi bi-instagram" /> {socialProof.instagramLabel || 'Instagram'}
                </a>
              ) : null}
              {socialProof.tiktokUrl ? (
                <a
                  href={socialProof.tiktokUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white shadow-sm transition hover:scale-105 sm:w-auto"
                >
                  <i className="bi bi-tiktok" /> {socialProof.tiktokLabel || 'TikTok'}
                </a>
              ) : null}
            </div>
          ) : null}
        </div>
      </section>
    );
  }

  // O banner só sobe por trás da barra quando é o primeiro bloco visível. Na
  // edição cada bloco tem moldura, e ele fica no lugar.
  const firstBlockId = content?.blocks.find((block) => block.enabled)?.id;

  function renderBlock(id) {
    switch (id) {
      case 'hero':
        return (
          <HeroBlock
            key="hero"
            hero={effective.hero}
            prefersReducedMotion={prefersReducedMotion}
            underNav={!editing && firstBlockId === 'hero'}
          />
        );
      case 'marquee':
        return effective.marquee.items?.length ? (
          <Marquee key="marquee" items={effective.marquee.items} />
        ) : null;
      case 'catalog':
        return renderCatalog();
      case 'howItWorks':
        return renderHowItWorks();
      case 'socialProof':
        return renderSocialProof();
      default:
        return null;
    }
  }

  const seo = content?.seo || DEFAULT_HOME_CONTENT.seo;

  const blocks = content ? (
    content.blocks
      // Na edição os blocos escondidos aparecem como um aviso, para poderem voltar.
      .filter((block) => block.enabled || editing)
      .map((block) => (
        <BlockFrame key={block.id} id={block.id} enabled={block.enabled}>
          {renderBlock(block.id)}
        </BlockFrame>
      ))
  ) : (
    // Configuração ainda chegando: só o fundo do hero, com esqueleto.
    <HeroBlock hero={null} prefersReducedMotion={prefersReducedMotion} underNav />
  );

  // Prévia do painel: a página inteira, com cabeçalho e rodapé do rascunho,
  // sem SEO (não mexe no <head> do painel).
  if (embedded) return <Shell storeContent={effective}>{blocks}</Shell>;

  return (
    <Shell>
      <SEO
        title={seo.title || DEFAULT_HOME_CONTENT.seo.title}
        description={seo.description || DEFAULT_HOME_CONTENT.seo.description}
        pathname="/"
        jsonLd={homeJsonLd}
      />
      {blocks}
    </Shell>
  );
}

HomePage.propTypes = {
  previewContent: PropTypes.object,
  embedded: PropTypes.bool,
};
