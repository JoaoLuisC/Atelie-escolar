import PropTypes from 'prop-types';
import { productImageProps } from '../utils/optimized-image';
import { useContext, useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { CartContext } from '../providers/CartProvider';
import { formatPrice } from '../utils/currency';
import { ROUTES } from '../constants/routes';

/**
 * Drawer lateral de carrinho (regra B3 — carrinho não bloqueia navegação).
 * Substitui o link direto para /checkout.
 *
 * Implementa atalhos:
 * - Esc fecha o drawer
 * - Click no backdrop fecha
 * - Foco volta ao botão que abriu (via prop returnFocus ou useRef)
 *
 * Estado livre é mantido pelo Shell — drawer só consome cart + onClose.
 */
export function CartDrawer({ isOpen, onClose, onCheckout }) {
  // Lê contexto direto (não via useCart) para que renderizar fora de um
  // CartProvider — comum em testes que montam Shell isoladamente — não
  // quebre o componente.
  const ctx = useContext(CartContext);
  const cart = Array.isArray(ctx?.cart) ? ctx.cart : [];
  const total = Number(ctx?.total || 0);
  const removeFromCart = ctx?.removeFromCart || (() => {});
  const clearCart = ctx?.clearCart || (() => {});
  const revalidateCart = ctx?.revalidateCart;
  const dialogRef = useRef(null);

  // Ao abrir, confere preço e disponibilidade no servidor (CROSS-03/CROSS-04):
  // o item guardado pode ter mudado de preço ou sido pausado no painel desde o
  // "Adicionar". Diferença vira aviso no topo da lista.
  useEffect(() => {
    if (isOpen) revalidateCart?.();
  }, [isOpen, revalidateCart]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape') onClose();
    };
    globalThis.document?.addEventListener('keydown', onKeyDown);
    return () => globalThis.document?.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  // Focus trap: ao abrir, move o foco para dentro do drawer; Tab/Shift+Tab
  // ciclam apenas entre os elementos focáveis do dialog; ao fechar, devolve o
  // foco ao elemento que o abriu (o botão do carrinho no Shell).
  useEffect(() => {
    if (!isOpen) return undefined;
    const doc = globalThis.document;
    if (!doc) return undefined;

    const previouslyFocused = doc.activeElement;
    const dialog = dialogRef.current;

    const getFocusable = () => {
      if (!dialog) return [];
      return Array.from(
        dialog.querySelectorAll(
          'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
    };

    const focusables = getFocusable();
    if (focusables.length > 0) {
      focusables[0].focus();
    } else if (dialog) {
      dialog.focus();
    }

    const onKeyDown = (event) => {
      if (event.key !== 'Tab') return;
      const items = getFocusable();
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = doc.activeElement;
      if (event.shiftKey) {
        if (active === first || !dialog?.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !dialog?.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };

    doc.addEventListener('keydown', onKeyDown);
    return () => {
      doc.removeEventListener('keydown', onKeyDown);
      if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
        previouslyFocused.focus();
      }
    };
  }, [isOpen]);

  useEffect(() => {
    if (typeof globalThis.document === 'undefined') return undefined;
    const { body } = globalThis.document;
    if (!body) return undefined;
    if (isOpen) {
      const previous = body.style.overflow;
      body.style.overflow = 'hidden';
      return () => {
        body.style.overflow = previous;
      };
    }
    return undefined;
  }, [isOpen]);

  if (!isOpen) return null;

  function handleCheckout() {
    onClose();
    onCheckout?.();
  }

  return (
    <>
      <button
        type="button"
        aria-label="Fechar carrinho"
        onClick={onClose}
        // z acima do banner de cookies (z-50, LOJA-04): no mobile ele cobria o
        // rodapé do drawer inteiro, inclusive "Finalizar compra". O drawer é
        // modal e curto; o banner volta a aparecer quando ele fecha.
        className="fixed inset-0 z-[55] bg-slate-900/40 backdrop-blur-sm transition-opacity"
      />
      <aside
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="cart-drawer-title"
        className="fixed inset-y-0 right-0 z-[60] flex w-full max-w-md flex-col bg-white shadow-2xl focus:outline-none"
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-widest text-brand-600">
              Seu carrinho
            </p>
            <h2 id="cart-drawer-title" className="font-display text-lg font-bold text-slate-900">
              {cart.length === 0
                ? 'Nada por aqui ainda'
                : `${cart.length} ${cart.length === 1 ? 'item' : 'itens'}`}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar"
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-50"
          >
            <i className="bi bi-x-lg" aria-hidden="true" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          <CartPriceNotice
            notice={ctx?.priceNotice}
            onDismiss={ctx?.dismissPriceNotice}
            className="mb-3"
          />
          {cart.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-slate-500">
              <i className="bi bi-cart3 text-4xl text-slate-300" aria-hidden="true" />
              <p className="text-sm">Seu carrinho está vazio.</p>
              <Link
                to={ROUTES.produtos}
                onClick={onClose}
                className="inline-flex min-h-[44px] items-center rounded-lg bg-brand-600 px-5 py-2 text-sm font-semibold text-white transition hover:bg-brand-700"
              >
                Ver catálogo
              </Link>
            </div>
          ) : (
            <ul className="flex flex-col gap-3">
              {cart.map((item) => (
                <li
                  key={item.id}
                  className="flex gap-3 rounded-xl border border-slate-200 bg-white p-3"
                >
                  <div className="h-16 w-16 shrink-0 overflow-hidden rounded-lg bg-slate-100">
                    {item.image ? (
                      <img
                        {...productImageProps(item.image, 96, 256)}
                        alt={item.name}
                        loading="lazy"
                        decoding="async"
                        className="h-full w-full object-contain"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-slate-400">
                        <i className="bi bi-image" aria-hidden="true" />
                      </div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <strong className="line-clamp-2 text-sm text-slate-800">{item.name}</strong>
                    <p className="mt-1 text-sm font-semibold text-brand-700">
                      {formatPrice(item.price)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => removeFromCart(item.id)}
                    aria-label={`Remover ${item.name}`}
                    className="inline-flex h-11 w-11 shrink-0 items-center justify-center self-center rounded-lg border border-slate-200 bg-white text-base text-slate-500 transition hover:bg-rose-50 hover:text-rose-700"
                  >
                    <i className="bi bi-trash" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {cart.length > 0 ? (
          <footer className="border-t border-slate-200 bg-slate-50 px-5 py-4">
            <div className="mb-3 flex items-baseline justify-between">
              <span className="text-sm font-semibold text-slate-600">Subtotal</span>
              <strong className="font-display text-xl font-bold text-brand-700">
                {formatPrice(total)}
              </strong>
            </div>
            <p className="mb-3 text-xs text-slate-500">
              Cupons e descontos são aplicados na próxima etapa.
            </p>
            <button
              type="button"
              onClick={handleCheckout}
              className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-br from-brand-600 to-brand-800 px-5 py-3 text-base font-semibold text-white shadow-brand transition hover:scale-[1.01]"
            >
              Finalizar compra <i className="bi bi-arrow-right" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={clearCart}
              className="mt-2 inline-flex min-h-[44px] w-full items-center justify-center rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-600 transition hover:bg-slate-100"
            >
              Esvaziar carrinho
            </button>
          </footer>
        ) : null}
      </aside>
    </>
  );
}

/**
 * Aviso de que o carrinho foi atualizado pelo servidor (CROSS-03/CROSS-04).
 *
 * O cliente precisa ver o valor que vai ser cobrado: se o preço mudou no
 * painel, o total da tela muda junto — e a mudança é DITA, não só aplicada.
 * Usado no drawer e no checkout; recebe o aviso por prop para funcionar com o
 * `useCart` (checkout) e com o contexto lido direto (drawer).
 */
export function CartPriceNotice({ notice, onDismiss, className = '' }) {
  const changed = Array.isArray(notice?.changed) ? notice.changed : [];
  const removed = Array.isArray(notice?.removed) ? notice.removed : [];
  if (changed.length === 0 && removed.length === 0) return null;

  return (
    <div
      role="status"
      className={`rounded-xl bg-amber-50 px-3 py-2.5 text-xs text-amber-900 ring-1 ring-amber-200 ${className}`}
    >
      <strong className="block text-sm font-bold">Seu carrinho foi atualizado</strong>
      <ul className="mt-1 list-disc space-y-0.5 pl-4">
        {changed.map((item) => (
          <li key={`p-${item.id}`}>
            O preço de <strong>{item.name}</strong> mudou de {formatPrice(item.oldPrice)} para{' '}
            <strong>{formatPrice(item.newPrice)}</strong>.
          </li>
        ))}
        {removed.map((item) => (
          <li key={`r-${item.id}`}>
            <strong>{item.name}</strong> não está mais disponível e saiu do carrinho.
          </li>
        ))}
      </ul>
      <p className="mt-1">O total abaixo já é o valor que será cobrado.</p>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          className="mt-1.5 inline-flex min-h-[40px] items-center rounded-md border border-amber-300 bg-white px-3 py-1 text-xs font-semibold text-amber-800 transition hover:bg-amber-100"
        >
          Entendi
        </button>
      ) : null}
    </div>
  );
}

CartPriceNotice.propTypes = {
  notice: PropTypes.shape({
    changed: PropTypes.array,
    removed: PropTypes.array,
  }),
  onDismiss: PropTypes.func,
  className: PropTypes.string,
};

CartDrawer.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  onClose: PropTypes.func.isRequired,
  onCheckout: PropTypes.func,
};
