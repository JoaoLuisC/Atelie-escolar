import { useEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

// ════════════════════════════════════════════════════════════════════
// Rolagem na troca de rota — LOJA-08 e LOJA-09.
//
// O BrowserRouter não mexe na rolagem. Sem este componente:
//   • quem clicava "Produtos", "Privacidade" ou "Termos" no rodapé abria a
//     página nova já no fim (scrollY 2.000+), herdando a rolagem da anterior;
//   • "Como Funciona" (/#como-funciona) era um <a> comum — recarregava o site
//     inteiro e, como a home é carregada sob demanda, a seção ainda não existia
//     quando o navegador procurava a âncora: a página ficava no topo. O mesmo
//     com /privacidade#cookies aberto pela URL.
//
// Regras:
//   • com #âncora → espera o elemento aparecer (a rota é lazy) e rola até ele.
//     Na MESMA página a rolagem é animada; vindo de OUTRA página ela é direta
//     (animar ali fazia a tela nova inteira passar correndo antes de parar) e é
//     conferida de novo enquanto a página termina de montar — a vitrine e os
//     textos chegam depois e empurram a seção para baixo;
//   • navegação nova (PUSH/REPLACE) sem âncora → topo;
//   • voltar/avançar (POP) sem âncora → não faz nada: o navegador restaura a
//     posição de onde a pessoa estava, que é o comportamento esperado.
// ════════════════════════════════════════════════════════════════════

const HASH_WAIT_INTERVAL_MS = 100;
const HASH_WAIT_ATTEMPTS = 30;
// Depois de chegar na âncora vindo de outra página: de quanto em quanto tempo
// confere se ela saiu do lugar, por quanto tempo, e a folga tolerada.
const HASH_SETTLE_INTERVAL_MS = 200;
const HASH_SETTLE_CHECKS = 12;
const HASH_SETTLE_TOLERANCE_PX = 6;
// Qualquer um destes é a pessoa assumindo a rolagem: para de corrigir.
const USER_SCROLL_EVENTS = ['wheel', 'touchmove', 'keydown', 'pointerdown'];

function prefersReducedMotion() {
  try {
    return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
  } catch {
    return false;
  }
}

function findHashTarget(hash) {
  let id = hash.slice(1);
  try {
    id = decodeURIComponent(id);
  } catch {
    /* âncora malformada: usa como veio */
  }
  return id ? globalThis.document?.getElementById(id) : null;
}

export function ScrollToTop() {
  const { pathname, hash, key } = useLocation();
  const navigationType = useNavigationType();
  // `null` na primeira tela: abrir o site direto numa âncora conta como vir de fora.
  const previousPathname = useRef(null);

  useEffect(() => {
    const samePage = previousPathname.current === pathname;
    previousPathname.current = pathname;

    if (hash) {
      const animated = samePage && !prefersReducedMotion();
      let attempts = 0;
      let settleChecks = 0;
      let restingTop = null;
      let userTookOver = false;
      const stopCorrecting = () => {
        userTookOver = true;
      };
      const stopListening = () =>
        USER_SCROLL_EVENTS.forEach((name) =>
          globalThis.removeEventListener?.(name, stopCorrecting),
        );
      const timer = globalThis.setInterval(
        () => {
          const target = findHashTarget(hash);
          if (restingTop === null) {
            attempts += 1;
            if (target) {
              target.scrollIntoView?.({ behavior: animated ? 'smooth' : 'auto', block: 'start' });
              // Rolagem animada (mesma página) não é corrigida depois.
              if (animated) {
                globalThis.clearInterval(timer);
                return;
              }
              restingTop = Math.round(target.getBoundingClientRect?.().top ?? 0);
              USER_SCROLL_EVENTS.forEach((name) =>
                globalThis.addEventListener?.(name, stopCorrecting, { passive: true }),
              );
            } else if (attempts >= HASH_WAIT_ATTEMPTS) {
              globalThis.clearInterval(timer);
            }
            return;
          }
          // Já chegou: se o conteúdo que carregou depois empurrou a seção,
          // volta para ela — sem animação, e só enquanto a pessoa não rolou.
          settleChecks += 1;
          if (!target || userTookOver || settleChecks > HASH_SETTLE_CHECKS) {
            globalThis.clearInterval(timer);
            stopListening();
            return;
          }
          const top = Math.round(target.getBoundingClientRect?.().top ?? restingTop);
          if (Math.abs(top - restingTop) > HASH_SETTLE_TOLERANCE_PX) {
            target.scrollIntoView?.({ behavior: 'auto', block: 'start' });
            restingTop = Math.round(target.getBoundingClientRect?.().top ?? restingTop);
          }
        },
        // O mesmo relógio serve às duas fases; o intervalo é o menor dos dois.
        Math.min(HASH_WAIT_INTERVAL_MS, HASH_SETTLE_INTERVAL_MS),
      );
      return () => {
        globalThis.clearInterval(timer);
        stopListening();
      };
    }

    if (navigationType === 'POP') return undefined;

    try {
      globalThis.scrollTo?.({ top: 0, left: 0 });
    } catch {
      /* ambiente sem rolagem (teste): nada a fazer */
    }
    return undefined;
  }, [pathname, hash, key, navigationType]);

  return null;
}
