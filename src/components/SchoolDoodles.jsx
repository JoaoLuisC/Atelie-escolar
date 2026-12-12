import PropTypes from 'prop-types';

// ════════════════════════════════════════════════════════════════════
// Enfeites do banner da home: material escolar desenhado em SVG.
//
// Substituem os emojis de antes (✏️ 📚 ⭐ …), que mudavam de cara em cada
// celular. Arte própria, sem banco de imagens: nada de marca-d'água nem de
// licença para conferir. Cada desenho ocupa um quadro de 64 × 64 e é só
// decoração — quem monta a página marca o grupo com `aria-hidden`.
// ════════════════════════════════════════════════════════════════════

function Frame({ className, children }) {
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}

Frame.propTypes = {
  className: PropTypes.string,
  children: PropTypes.node,
};

const doodlePropTypes = { className: PropTypes.string };

function Scissors({ className }) {
  return (
    <Frame className={className}>
      <path d="M33.5 31 39.6 56.4a2.3 2.3 0 0 1-4.3 1.5L27 36.5z" fill="#8b95a1" />
      <path d="M30.5 31 24.4 56.4a2.3 2.3 0 0 0 4.3 1.5L37 36.5z" fill="#aeb7c2" />
      <path d="M39.5 27 30 37.5" stroke="#e4570f" strokeWidth="7" strokeLinecap="round" />
      <path d="M24.5 27 34 37.5" stroke="#f47521" strokeWidth="7" strokeLinecap="round" />
      <ellipse
        cx="19.5"
        cy="16.5"
        rx="9"
        ry="11"
        transform="rotate(-16 19.5 16.5)"
        fill="none"
        stroke="#f47521"
        strokeWidth="6"
      />
      <ellipse
        cx="44.5"
        cy="16.5"
        rx="9"
        ry="11"
        transform="rotate(16 44.5 16.5)"
        fill="none"
        stroke="#e4570f"
        strokeWidth="6"
      />
      <circle cx="32" cy="34" r="2.4" fill="#5b6470" />
    </Frame>
  );
}
Scissors.propTypes = doodlePropTypes;

const SHARPENER_COLORS = {
  orange: { top: '#fb8a3c', front: '#f59e0b', side: '#fcd34d', hole: '#b45309' },
  blue: { top: '#1d8fd8', front: '#38a8e8', side: '#8dd0f7', hole: '#15609e' },
};

function Sharpener({ className, color = 'orange' }) {
  const c = SHARPENER_COLORS[color] || SHARPENER_COLORS.orange;
  return (
    <Frame className={className}>
      <path d="M10 25 38 13l18 8-28 13z" fill={c.top} />
      <path d="M16 25.2 38 15.8 49.5 21l-22 9.6z" fill="#e8edf2" />
      <path d="M16 25.2 38 15.8l1.6.7L17.8 26z" fill="#c3ccd6" />
      <ellipse cx="33" cy="23.2" rx="2.6" ry="1.7" fill="#7b8794" />
      <path d="M10 25 28 34v18L10 43z" fill={c.front} />
      <ellipse cx="19" cy="38.5" rx="4.2" ry="5.4" fill={c.hole} />
      <path d="M28 34 56 21v18L28 52z" fill={c.side} />
      <path
        d="M36 33.3v12M40 31.4v12M44 29.6v12M48 27.7v12"
        stroke={c.top}
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </Frame>
  );
}
Sharpener.propTypes = { ...doodlePropTypes, color: PropTypes.oneOf(['orange', 'blue']) };

function BlueSharpener({ className }) {
  return <Sharpener className={className} color="blue" />;
}
BlueSharpener.propTypes = doodlePropTypes;

function OpenBook({ className }) {
  return (
    <Frame className={className}>
      <path d="M3 19.5 32 25l29-5.5v29L32 54 3 48.5z" fill="#f59e0b" />
      <path d="M3 46 32 51.5 61 46v2.5L32 54 3 48.5z" fill="#d97706" />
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

function Ruler({ className }) {
  return (
    <Frame className={className}>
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
          fill="#f43f5e"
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

function Notebook({ className }) {
  return (
    <Frame className={className}>
      <rect x="14" y="8" width="41" height="49" rx="5" fill="#fb7185" />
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
      <ellipse cx="22.5" cy="40.2" rx="2.6" ry="1.6" fill="#e11d48" opacity=".45" />
      <ellipse cx="39.5" cy="40.2" rx="2.6" ry="1.6" fill="#e11d48" opacity=".45" />
      <rect x="9" y="13" width="10" height="4.5" rx="2.25" fill="#38bdf8" />
      <rect x="9" y="21.5" width="10" height="4.5" rx="2.25" fill="#a3e635" />
      <rect x="9" y="30" width="10" height="4.5" rx="2.25" fill="#38bdf8" />
      <rect x="9" y="38.5" width="10" height="4.5" rx="2.25" fill="#a3e635" />
      <rect x="9" y="47" width="10" height="4.5" rx="2.25" fill="#38bdf8" />
    </Frame>
  );
}
Notebook.propTypes = doodlePropTypes;

function Pencil({ className }) {
  return (
    <Frame className={className}>
      <g transform="rotate(-45 32 32)">
        <rect x="2" y="26" width="8" height="12" rx="2.5" fill="#fb7185" />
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

function Palette({ className }) {
  return (
    <Frame className={className}>
      <path
        d="M32 8C17 8 6 18.5 6 31.5S16.5 55 30 55c4.5 0 6.5-2.6 5.5-6.2-.9-3.2 1.2-5.8 5-5.8h5.5C53.5 43 58 38 58 30.5 58 17.5 46.5 8 32 8z"
        fill="#e7c08a"
      />
      <circle cx="19" cy="27" r="4.6" fill="#f43f5e" />
      <circle cx="29.5" cy="18.5" r="4.6" fill="#facc15" />
      <circle cx="42" cy="19.5" r="4.6" fill="#38bdf8" />
      <circle cx="49" cy="30.5" r="4.2" fill="#84cc16" />
      <circle cx="20.5" cy="40.5" r="4.2" fill="#9b5de5" />
    </Frame>
  );
}
Palette.propTypes = doodlePropTypes;

/**
 * Os enfeites padrão, em ordem de prioridade: quando o espaço é curto (celular,
 * tablet) aparecem só os primeiros. A coruja é a mascote da loja — a mesma arte
 * que ficava grande ao lado do título, agora do tamanho dos outros enfeites.
 */
export const SCHOOL_DOODLES = Object.freeze([
  { id: 'coruja', src: '/enfeites/coruja.webp' },
  { id: 'livro', Doodle: OpenBook },
  { id: 'tesoura', Doodle: Scissors },
  { id: 'apontador', Doodle: Sharpener },
  { id: 'caderno', Doodle: Notebook },
  { id: 'regua', Doodle: Ruler },
  { id: 'lapis', Doodle: Pencil },
  { id: 'paleta', Doodle: Palette },
  { id: 'apontador-azul', Doodle: BlueSharpener },
]);
