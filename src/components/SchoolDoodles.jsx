import { useId } from 'react';
import PropTypes from 'prop-types';

// ════════════════════════════════════════════════════════════════════
// Enfeites do banner da home: material escolar desenhado em SVG.
//
// Substituem os emojis de antes (✏️ 📚 ⭐ …), que mudavam de cara em cada
// celular. Arte própria, sem banco de imagens: nada de marca-d'água nem de
// licença para conferir. Cada desenho ocupa um quadro de 64 × 64 e é só
// decoração — quem monta a página marca o grupo com `aria-hidden`.
//
// São 8 desenhos em 4 cores, DOIS de cada: amarelo (lápis, livro), vermelho
// (maçã, tesoura), rosa (régua, caderno) e verde (mochila, apontador).
// ════════════════════════════════════════════════════════════════════

function Frame({ className, children, ...rest }) {
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden="true" focusable="false" {...rest}>
      {children}
    </svg>
  );
}

Frame.propTypes = {
  className: PropTypes.string,
  children: PropTypes.node,
};

const doodlePropTypes = { className: PropTypes.string };

function Scissors({ className, ...rest }) {
  return (
    <Frame className={className} {...rest}>
      <path d="M33.5 31 39.6 56.4a2.3 2.3 0 0 1-4.3 1.5L27 36.5z" fill="#8b95a1" />
      <path d="M30.5 31 24.4 56.4a2.3 2.3 0 0 0 4.3 1.5L37 36.5z" fill="#aeb7c2" />
      <path d="M39.5 27 30 37.5" stroke="#dc2626" strokeWidth="7" strokeLinecap="round" />
      <path d="M24.5 27 34 37.5" stroke="#ef4444" strokeWidth="7" strokeLinecap="round" />
      <ellipse
        cx="19.5"
        cy="16.5"
        rx="9"
        ry="11"
        transform="rotate(-16 19.5 16.5)"
        fill="none"
        stroke="#ef4444"
        strokeWidth="6"
      />
      <ellipse
        cx="44.5"
        cy="16.5"
        rx="9"
        ry="11"
        transform="rotate(16 44.5 16.5)"
        fill="none"
        stroke="#dc2626"
        strokeWidth="6"
      />
      <circle cx="32" cy="34" r="2.4" fill="#5b6470" />
    </Frame>
  );
}
Scissors.propTypes = doodlePropTypes;

function Sharpener({ className, ...rest }) {
  return (
    <Frame className={className} {...rest}>
      <path d="M10 25 38 13l18 8-28 13z" fill="#16a34a" />
      <path d="M16 25.2 38 15.8 49.5 21l-22 9.6z" fill="#e8edf2" />
      <path d="M16 25.2 38 15.8l1.6.7L17.8 26z" fill="#c3ccd6" />
      <ellipse cx="33" cy="23.2" rx="2.6" ry="1.7" fill="#7b8794" />
      <path d="M10 25 28 34v18L10 43z" fill="#22c55e" />
      <ellipse cx="19" cy="38.5" rx="4.2" ry="5.4" fill="#166534" />
      <path d="M28 34 56 21v18L28 52z" fill="#86efac" />
      <path
        d="M36 33.3v12M40 31.4v12M44 29.6v12M48 27.7v12"
        stroke="#16a34a"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </Frame>
  );
}
Sharpener.propTypes = doodlePropTypes;

function OpenBook({ className, ...rest }) {
  return (
    <Frame className={className} {...rest}>
      <path d="M3 19.5 32 25l29-5.5v29L32 54 3 48.5z" fill="#facc15" />
      <path d="M3 46 32 51.5 61 46v2.5L32 54 3 48.5z" fill="#eab308" />
      <path d="M6.5 15.5C16 12 25.5 14 32 20.5v28C25.5 42.5 16 41 6.5 44z" fill="#fffdf7" />
      <path d="M57.5 15.5C48 12 38.5 14 32 20.5v28c6.5-6 16-7.5 25.5-4.5z" fill="#eef2f7" />
      <path
        d="M11 22.5c5.5-1.3 11-.5 16 2.6M11 28.5c5.5-1.3 11-.5 16 2.6M11 34.5c5.5-1.3 11-.5 16 2.6"
        fill="none"
        stroke="#38bdf8"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <path
        d="M53 22.5c-5.5-1.3-11-.5-16 2.6M53 28.5c-5.5-1.3-11-.5-16 2.6M53 34.5c-5.5-1.3-11-.5-16 2.6"
        fill="none"
        stroke="#a78bfa"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <path d="M32 20.5v28" stroke="#cbd5e1" strokeWidth="1.5" />
    </Frame>
  );
}
OpenBook.propTypes = doodlePropTypes;

function Ruler({ className, ...rest }) {
  return (
    <Frame className={className} {...rest}>
      <g transform="rotate(-45 32 32)">
        <rect x="2" y="23" width="60" height="18" rx="3.5" fill="#f9a8d4" />
        <path
          d="M8 23v5.5M12 23v3M16 23v5.5M20 23v3M24 23v5.5M28 23v3M32 23v5.5M36 23v3M40 23v5.5M44 23v3M48 23v5.5M52 23v3M56 23v5.5"
          stroke="#be185d"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
        <path
          d="M32 39c-3.2-2.2-4.6-3.7-4.6-5.4a2.4 2.4 0 0 1 4.6-1 2.4 2.4 0 0 1 4.6 1c0 1.7-1.4 3.2-4.6 5.4z"
          fill="#db2777"
        />
        <circle cx="18" cy="35" r="2.3" fill="#fef08a" />
        <circle cx="46" cy="35" r="2.3" fill="#fef08a" />
        <circle cx="9.5" cy="35" r="1.5" fill="#fff" />
        <circle cx="54.5" cy="35" r="1.5" fill="#fff" />
      </g>
    </Frame>
  );
}
Ruler.propTypes = doodlePropTypes;

function Notebook({ className, ...rest }) {
  return (
    <Frame className={className} {...rest}>
      <rect x="14" y="8" width="41" height="49" rx="5" fill="#f472b6" />
      <rect x="44" y="8" width="4.5" height="49" fill="#5eead4" />
      <rect x="21" y="15" width="19" height="10" rx="2.5" fill="#fef3c7" />
      <circle cx="26" cy="36" r="2.3" fill="#1f2937" />
      <circle cx="36" cy="36" r="2.3" fill="#1f2937" />
      <circle cx="26.8" cy="35.2" r=".8" fill="#fff" />
      <circle cx="36.8" cy="35.2" r=".8" fill="#fff" />
      <path
        d="M29 39.5c1.2 1.4 2.8 1.4 4 0"
        fill="none"
        stroke="#1f2937"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <ellipse cx="22.5" cy="40.2" rx="2.6" ry="1.6" fill="#be185d" opacity=".45" />
      <ellipse cx="39.5" cy="40.2" rx="2.6" ry="1.6" fill="#be185d" opacity=".45" />
      <rect x="9" y="13" width="10" height="4.5" rx="2.25" fill="#38bdf8" />
      <rect x="9" y="21.5" width="10" height="4.5" rx="2.25" fill="#a3e635" />
      <rect x="9" y="30" width="10" height="4.5" rx="2.25" fill="#38bdf8" />
      <rect x="9" y="38.5" width="10" height="4.5" rx="2.25" fill="#a3e635" />
      <rect x="9" y="47" width="10" height="4.5" rx="2.25" fill="#38bdf8" />
    </Frame>
  );
}
Notebook.propTypes = doodlePropTypes;

function Pencil({ className, ...rest }) {
  return (
    <Frame className={className} {...rest}>
      <g transform="rotate(-45 32 32)">
        <rect x="2" y="26" width="8" height="12" rx="2.5" fill="#f472b6" />
        <rect x="8" y="26" width="5" height="12" fill="#cbd5e1" />
        <rect x="13" y="26" width="33" height="12" fill="#facc15" />
        <rect x="13" y="30" width="33" height="4" fill="#eab308" />
        <path d="M46 26 61 32l-15 6z" fill="#fde3c0" />
        <path d="M55.6 29.85 61 32l-5.4 2.15z" fill="#334155" />
      </g>
    </Frame>
  );
}
Pencil.propTypes = doodlePropTypes;

function Apple({ className, ...rest }) {
  return (
    <Frame className={className} {...rest}>
      <path
        d="M32 21c-6-5.5-21-3-21 13 0 12 8.5 23 14.5 23 3 0 4.3-1.5 6.5-1.5S35.5 57 38.5 57C44.5 57 53 46 53 34c0-16-15-18.5-21-13z"
        fill="#ef4444"
      />
      <path
        d="M18.5 33c0-5 3-8.5 7-9.5"
        fill="none"
        stroke="#fca5a5"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
      <path
        d="M32 21c0-5 1.5-8.5 4.5-10.5"
        fill="none"
        stroke="#78350f"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
      <path d="M36.5 13.5c3-5.5 9.5-6.5 14-4.3-2.5 5.5-9 7.6-14 4.3z" fill="#22c55e" />
    </Frame>
  );
}
Apple.propTypes = doodlePropTypes;

function Backpack({ className, ...rest }) {
  return (
    <Frame className={className} {...rest}>
      <path
        d="M24 15c0-5.5 3.5-9 8-9s8 3.5 8 9"
        fill="none"
        stroke="#15803d"
        strokeWidth="4"
        strokeLinecap="round"
      />
      <rect x="7" y="27" width="7" height="20" rx="3.5" fill="#16a34a" />
      <rect x="50" y="27" width="7" height="20" rx="3.5" fill="#16a34a" />
      <rect x="12" y="13" width="40" height="45" rx="11" fill="#22c55e" />
      <path d="M12 30h40" stroke="#15803d" strokeWidth="2.5" />
      <rect x="29" y="26" width="6" height="8.5" rx="2" fill="#fde047" />
      <rect x="20" y="37" width="24" height="15" rx="4" fill="#16a34a" />
      <path d="M20 43h24" stroke="#bbf7d0" strokeWidth="2" strokeLinecap="round" />
    </Frame>
  );
}
Backpack.propTypes = doodlePropTypes;

/**
 * Os enfeites padrão, em ordem de prioridade: quando o espaço é curto (celular,
 * tablet) aparecem só os primeiros. As cores se ALTERNAM na lista, para que
 * qualquer começo dela (2, 3, 4…) já saia com cores diferentes.
 */
export const SCHOOL_DOODLES = Object.freeze([
  { id: 'lapis', Doodle: Pencil },
  { id: 'maca', Doodle: Apple },
  { id: 'regua', Doodle: Ruler },
  { id: 'mochila', Doodle: Backpack },
  { id: 'livro', Doodle: OpenBook },
  { id: 'tesoura', Doodle: Scissors },
  { id: 'caderno', Doodle: Notebook },
  { id: 'apontador', Doodle: Sharpener },
]);

// ════════════════════════════════════════════════════════════════════
// Estampa do banner: os mesmos desenhos, mais a coruja da marca, repetidos
// pelo fundo inteiro e bem clarinhos — a cor do banner (o rosa escolhido no
// painel) continua mandando e o título segue legível por cima.
//
// É um <pattern> de SVG: um azulejo de 520 × 380 (mostrado a 75%) que se repete sozinho em
// qualquer largura de tela. Nada pode passar da borda do azulejo (seria
// cortado na emenda).
// ════════════════════════════════════════════════════════════════════

const PATTERN_TILE = { width: 520, height: 380 };
// [desenho, x, y, tamanho, giro em graus]
const PATTERN_ITEMS = [
  [Sharpener, 24, 10, 44, -8],
  [Pencil, 176, 8, 52, 8],
  [Ruler, 326, 6, 54, 0],
  [Backpack, 448, 24, 50, 0],
  [Scissors, 110, 106, 58, 12],
  [OpenBook, 262, 112, 62, -6],
  [Apple, 384, 96, 44, 0],
  [Notebook, 440, 170, 54, 8],
  [Apple, 40, 236, 46, -6],
  [Ruler, 132, 280, 52, 0],
  [Sharpener, 262, 250, 44, 6],
  [Pencil, 352, 262, 52, -10],
  [OpenBook, 440, 304, 58, 4],
  [Notebook, 200, 318, 50, -8],
];
// Coraçõezinhos pontilhados com um rabicho, entre um desenho e outro.
const PATTERN_HEART =
  'M0 12c-10-14 8-22 14-8 6-14 24-6 14 8-4 6-10 10-14 14-4-4-10-8-14-14zM-44 34c16 6 32 0 42-16M30 14c12-6 26-4 34 6';
const PATTERN_HEARTS = [
  [196, 196],
  [56, 336],
  [372, 196],
];

// `holes`: retângulos (em px, a partir do canto do banner) onde a estampa
// NÃO aparece — as linhas do título, a frase e o botão —, com a borda
// esfumada. Assim nenhum desenho fica atrás das letras.
export function SchoolPattern({ className, opacity = 0.16, holes = [] }) {
  const id = useId();
  const maskId = `${id}-mask`;
  const blurId = `${id}-blur`;
  return (
    <svg
      className={className}
      width="100%"
      height="100%"
      aria-hidden="true"
      focusable="false"
      data-testid="hero-pattern"
    >
      <defs>
        <pattern
          id={id}
          patternUnits="userSpaceOnUse"
          patternTransform="scale(0.75)"
          {...PATTERN_TILE}
        >
          <image href="/enfeites/coruja.webp" x="30" y="92" width="88" height="88" />
          <path
            d="M152 96l-3-12M164 100l8-10"
            fill="none"
            stroke="#a855f7"
            strokeWidth="3"
            strokeLinecap="round"
          />
          {PATTERN_ITEMS.map(([Doodle, x, y, size, turn], i) => (
            <g key={i} transform={`rotate(${turn} ${x + size / 2} ${y + size / 2})`}>
              <Doodle x={x} y={y} width={size} height={size} />
            </g>
          ))}
          {PATTERN_HEARTS.map(([x, y], i) => (
            <path
              key={i}
              d={PATTERN_HEART}
              transform={`translate(${x} ${y})`}
              fill="none"
              stroke="#ec4899"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeDasharray="5 6"
            />
          ))}
        </pattern>
        <filter id={blurId} filterUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%">
          <feGaussianBlur stdDeviation="7" />
        </filter>
        <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%">
          <rect width="100%" height="100%" fill="#fff" />
          <g filter={`url(#${blurId})`}>
            {holes.map((hole, i) => (
              <rect key={i} {...hole} rx="14" fill="#000" />
            ))}
          </g>
        </mask>
      </defs>
      <rect
        width="100%"
        height="100%"
        fill={`url(#${id})`}
        opacity={opacity}
        mask={`url(#${maskId})`}
      />
    </svg>
  );
}

SchoolPattern.propTypes = {
  className: PropTypes.string,
  opacity: PropTypes.number,
  holes: PropTypes.arrayOf(
    PropTypes.shape({
      x: PropTypes.number,
      y: PropTypes.number,
      width: PropTypes.number,
      height: PropTypes.number,
    }),
  ),
};
