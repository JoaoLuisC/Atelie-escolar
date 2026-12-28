import { useEffect, useState } from 'react';

// Folga em volta de cada linha de texto, para a estampa não encostar nas letras.
const HOLE_PAD_X = 14;
const HOLE_PAD_Y = 6;

/**
 * Onde está o texto do banner (cada LINHA do título e da frase, e o botão), em
 * px a partir do canto do banner. A estampa usa isso para não passar atrás das
 * letras. Mede de novo quando o banner muda de tamanho (tela girou, janela
 * redimensionada) e quando a fonte termina de carregar.
 */
export function useHeroTextHoles(sectionRef, textRef, signature) {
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
