import PropTypes from 'prop-types';
import { productImageProps } from '../utils/optimized-image';
import { Link } from 'react-router-dom';
import { prefetchProduct } from '../services/products';
import { formatPrice } from '../utils/currency';

const BADGES = {
  'Festa Junina': { label: 'MAIS VENDIDO', cls: 'bg-rose-500' },
  Formatura: { label: 'DESTAQUE', cls: 'bg-brand-600' },
  'Volta as Aulas': { label: 'LANÇAMENTO', cls: 'bg-emerald-500' },
  'Datas Comemorativas': { label: 'PROMO LIMITADA', cls: 'bg-amber-500' },
  'Decoracao de Sala': { label: 'EXCLUSIVO', cls: 'bg-accent-sky' },
};

// LOJA-02: defesa em profundidade — nome de categoria com cara de UUID nunca
// vira pílula, mesmo que chegue de uma resposta antiga em cache.
const UUID_LOOKING = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function presentableCategory(name) {
  const text = String(name || '').trim();
  return text && !UUID_LOOKING.test(text) ? text : '';
}

// Formatos mostrados no card. Cada produto diz os seus no cadastro (painel →
// Produtos); sem nada gravado, vale o padrão: PDF e Imprimível. "Canva" só
// aparece no produto em que a dona da loja marcar.
const FORMATS = {
  pdf: { label: 'PDF', icon: 'file-pdf-fill', color: 'text-rose-500' },
  imprimivel: { label: 'Imprimível', icon: 'printer-fill', color: 'text-brand-600' },
  canva: { label: 'Canva', icon: 'pencil-square', color: 'text-accent-sky' },
};
const DEFAULT_FORMATS = ['pdf', 'imprimivel'];

function productFormats(product) {
  const list = Array.isArray(product.formats) ? product.formats : DEFAULT_FORMATS;
  return Object.keys(FORMATS).filter((key) => list.includes(key));
}

function truncate(text = '', max = 90) {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

// ── CARD NO CELULAR ──────────────────────────────────────────────────
// Abaixo de `sm` a grade tem DUAS colunas (era uma): com um card por linha,
// cada produto ocupava quase a tela inteira e os 9 do catálogo pediam ~6.000 px
// de rolagem. O card estreito mostra só o que decide o toque — foto, nome,
// preço e "Adicionar"; descrição, formatos e o botão "Detalhes" voltam do
// `sm` para cima. A foto e o NOME levam à página do produto.
function ProductCard({ onAddToCart, product }) {
  const badge = BADGES[product.category];
  const productHref = `/produtos/${product.slug || product.id}`;
  const category = presentableCategory(product.category);
  const formats = productFormats(product);
  const hasDiscount =
    Number(product.originalPrice) > 0 && Number(product.originalPrice) > Number(product.price);

  return (
    <article
      // Ao encostar no card já busca o produto: a página abre com ele pronto.
      onPointerEnter={() => prefetchProduct(product.slug || product.id)}
      className="group flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-brand-soft transition duration-300 hover:shadow-brand sm:rounded-2xl sm:hover:-translate-y-1"
    >
      <Link
        to={productHref}
        // O nome logo abaixo já é link para o mesmo lugar: a foto sai da ordem
        // do Tab e do leitor de tela para não anunciar o destino duas vezes.
        tabIndex={-1}
        aria-hidden="true"
        className={`relative block aspect-square overflow-hidden sm:aspect-[4/3] ${
          product.image
            ? 'bg-slate-50 p-1.5 sm:p-2'
            : 'bg-gradient-to-br from-brand-100 to-brand-200'
        }`}
      >
        {product.image ? (
          <img
            {...productImageProps(product.image, 256, 640)}
            alt=""
            loading="lazy"
            decoding="async"
            className="h-full w-full object-contain transition duration-500 group-hover:scale-105"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center">
            <i className="bi bi-image text-5xl text-white/40" />
          </div>
        )}
        {badge ? (
          <span
            className={`absolute left-2 top-2 rounded-full px-2 py-1 text-[10px] font-bold uppercase tracking-wide text-white shadow-md sm:left-3 sm:top-3 sm:px-2.5 ${badge.cls}`}
          >
            {badge.label}
          </span>
        ) : null}
        <span className="pointer-events-none absolute inset-x-0 bottom-0 hidden translate-y-full bg-gradient-to-t sm:block from-slate-900/80 to-transparent p-3 text-center text-sm font-semibold text-white transition group-hover:translate-y-0">
          Ver detalhes →
        </span>
      </Link>

      <div className="flex flex-1 flex-col p-2.5 sm:p-4 lg:p-3">
        {category ? (
          <span className="mb-2 hidden w-fit rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-brand-700 sm:inline-flex">
            {category}
          </span>
        ) : null}
        <h3 className="font-heading text-sm font-bold leading-snug text-slate-900 sm:text-base">
          <Link to={productHref} className="line-clamp-2 hover:text-brand-700">
            {product.name}
          </Link>
        </h3>
        <p className="mt-1 hidden text-sm text-slate-600 sm:line-clamp-2">
          {truncate(product.description)}
        </p>

        {formats.length > 0 ? (
          <ul className="mt-3 hidden flex-wrap gap-x-3 gap-y-1 text-xs text-slate-500 sm:flex">
            {formats.map((key) => (
              <li key={key} className="inline-flex items-center gap-1">
                <i
                  className={`bi bi-${FORMATS[key].icon} ${FORMATS[key].color}`}
                  aria-hidden="true"
                />{' '}
                {FORMATS[key].label}
              </li>
            ))}
          </ul>
        ) : null}

        <div className="mt-auto flex flex-wrap items-baseline gap-x-2 pt-1.5 sm:mt-3 sm:justify-between sm:pt-0">
          <span className="font-display text-lg font-bold text-brand-700 sm:text-xl">
            {formatPrice(product.price)}
          </span>
          {/* LOJA-19: o "de/por" só aparecia na página do produto. */}
          {hasDiscount ? (
            <span className="text-xs text-slate-500 line-through sm:text-sm">
              <span className="sr-only">Preço anterior: </span>
              {formatPrice(Number(product.originalPrice))}
            </span>
          ) : null}
        </div>

        <div className="mt-2 flex gap-2 sm:mt-4">
          <button
            type="button"
            onClick={() => onAddToCart(product)}
            aria-label={`Adicionar ${product.name} ao carrinho`}
            className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-lg bg-brand-600 px-2 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-brand-700 active:bg-brand-800 sm:px-3"
          >
            <i className="bi bi-cart-plus" aria-hidden="true" /> Adicionar
          </button>
          <Link
            to={productHref}
            aria-label={`Detalhes de ${product.name}`}
            className="hidden min-h-[44px] items-center justify-center rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 sm:inline-flex lg:hidden"
          >
            Detalhes
          </Link>
        </div>
      </div>
    </article>
  );
}

ProductCard.propTypes = {
  onAddToCart: PropTypes.func.isRequired,
  product: PropTypes.shape({
    category: PropTypes.string,
    description: PropTypes.string,
    formats: PropTypes.arrayOf(PropTypes.string),
    id: PropTypes.oneOfType([PropTypes.string, PropTypes.number]).isRequired,
    image: PropTypes.string,
    name: PropTypes.string.isRequired,
    originalPrice: PropTypes.oneOfType([PropTypes.number, PropTypes.string]),
    price: PropTypes.number,
  }).isRequired,
};

function ProductSkeletonCard() {
  return (
    <article
      aria-hidden="true"
      className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white sm:rounded-2xl"
    >
      <div className="aspect-square animate-pulse bg-slate-200 sm:aspect-[4/3]" />
      <div className="flex flex-col gap-2 p-2.5 sm:p-4">
        <div className="hidden h-3 w-16 animate-pulse rounded-full bg-slate-200 sm:block" />
        <div className="h-4 w-3/4 animate-pulse rounded bg-slate-200" />
        <div className="hidden h-3 w-full animate-pulse rounded bg-slate-200 sm:block" />
        <div className="hidden h-3 w-2/3 animate-pulse rounded bg-slate-200 sm:block" />
        <div className="mt-3 h-5 w-20 animate-pulse rounded bg-slate-200" />
        <div className="mt-2 flex gap-2">
          <div className="h-11 flex-1 animate-pulse rounded-lg bg-slate-200" />
          <div className="hidden h-11 w-20 animate-pulse rounded-lg bg-slate-200 sm:block" />
        </div>
      </div>
    </article>
  );
}

export function ProductGrid({
  error,
  hasActiveFilters = false,
  loading,
  onAddToCart,
  onClearFilters,
  onRetry,
  products,
}) {
  if (loading) {
    return (
      <>
        <p className="mb-3 text-sm text-slate-500">Carregando catálogo…</p>
        <div className="grid grid-cols-2 gap-3 sm:gap-5 lg:grid-cols-4 lg:gap-4">
          {Array.from({ length: 6 }, (_, i) => i).map((skeletonId) => (
            <ProductSkeletonCard key={skeletonId} />
          ))}
        </div>
      </>
    );
  }

  // LOJA-15: a mensagem do serviço já é legível; aqui entra o botão.
  if (error) {
    return (
      <div
        role="alert"
        className="flex flex-col items-start gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"
      >
        <p>
          <strong className="block">Não foi possível carregar os produtos.</strong>
          <span className="text-rose-700/80">{error}</span>
        </p>
        {onRetry ? (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-rose-200 bg-white px-4 py-2 font-semibold text-rose-800 transition hover:bg-rose-100"
          >
            <i className="bi bi-arrow-clockwise" aria-hidden="true" /> Tentar novamente
          </button>
        ) : null}
      </div>
    );
  }

  // LOJA-33: a mensagem culpava "essa categoria" com qualquer filtro (faixa de
  // preço, busca) e até sem filtro nenhum.
  if (!products.length) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-slate-200 bg-slate-50/60 px-4 py-12 text-center">
        <i className="bi bi-search text-3xl text-slate-400" aria-hidden="true" />
        <p className="text-sm font-semibold text-slate-700">
          {hasActiveFilters
            ? 'Nenhum produto encontrado com esses filtros.'
            : 'Nenhum produto disponível no momento.'}
        </p>
        {hasActiveFilters && onClearFilters ? (
          <button
            type="button"
            onClick={onClearFilters}
            className="mt-1 inline-flex min-h-[44px] items-center rounded-lg px-3 text-sm font-semibold text-brand-700 hover:underline"
          >
            Limpar filtros
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-2 gap-3 sm:gap-5 lg:grid-cols-4 lg:gap-4">
      {products.map((product) => (
        <ProductCard key={product.id} onAddToCart={onAddToCart} product={product} />
      ))}
    </div>
  );
}

ProductGrid.propTypes = {
  error: PropTypes.string.isRequired,
  hasActiveFilters: PropTypes.bool,
  loading: PropTypes.bool.isRequired,
  onAddToCart: PropTypes.func.isRequired,
  onClearFilters: PropTypes.func,
  onRetry: PropTypes.func,
  products: PropTypes.arrayOf(PropTypes.object).isRequired,
};
