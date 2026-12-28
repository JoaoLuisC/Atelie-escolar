import PropTypes from 'prop-types';
import { useRef } from 'react';
import { heroBackgroundCss } from '../constants/home-content';
import { useHeroTextHoles } from '../hooks/useHeroTextHoles';
import { SchoolPattern } from './SchoolDoodles';
import { useStoreContent } from './store-content-context';

/**
 * Topo de página com a mesma cara do banner da home: o fundo configurado na
 * loja, a estampa de material escolar (recortada atrás do texto), a onda branca
 * na base — e sobe por trás da barra flutuante. Só texto: sem ilustração.
 *
 * `signature` muda quando o texto muda, para a estampa medir o recorte de novo.
 */
export function PageBanner({ children, signature = '' }) {
  const { hero } = useStoreContent();
  const sectionRef = useRef(null);
  const textRef = useRef(null);
  const holes = useHeroTextHoles(sectionRef, textRef, signature);

  return (
    <section
      ref={sectionRef}
      className="relative -mt-[var(--nav-h)] overflow-hidden bg-gradient-to-br from-brand-100 via-white to-sky-50 pt-[var(--nav-h)]"
      style={{ background: heroBackgroundCss(hero) }}
    >
      <SchoolPattern className="pointer-events-none absolute inset-0 h-full w-full" holes={holes} />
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
      <div
        ref={textRef}
        className="relative mx-auto max-w-6xl px-4 pb-14 pt-5 lg:px-6 lg:pb-20 lg:pt-7"
      >
        {children}
      </div>
    </section>
  );
}

PageBanner.propTypes = {
  children: PropTypes.node.isRequired,
  signature: PropTypes.string,
};
