import PropTypes from 'prop-types';
import { useEffect } from 'react';
import { SEO } from '../components/SEO';
import { Shell } from '../components/Shell';
import { ProductGrid } from '../components/ProductGrid';
import { ProductSidebar } from '../components/ProductSidebar';
import { SortDropdown } from '../components/SortDropdown';
import { useCart } from '../hooks/useCart';
import { useToast } from '../hooks/useToast';
import { PRESET_LABELS, useProductFilters } from '../hooks/useProductFilters';
import { trackEvent } from '../utils/analytics';

export function ProductsPage() {
  const { addToCart } = useCart();
  const { pushToast } = useToast();

  // Primeira etapa do funil canônico (PLANO_ECOMMERCE §"Fase 0").
  // Disparado uma vez por montagem — re-renders por filtro/ordenação
  // não devem contar como nova "visita ao catálogo".
  useEffect(() => {
    trackEvent('view_catalog', { source: 'products_page' });
  }, []);
  const {
    activeCategory,
    activePreset,
    activePriceRange,
    activeSort,
    categories,
    clearFilters,
    clearSearch,
    closeSidebar,
    error,
    featuredCategories,
    filteredProducts,
    hasActiveFilters,
    isCategorySectionOpen,
    isPriceSectionOpen,
    isSidebarOpen,
    loading,
    openSidebar,
    resetPreset,
    retry,
    searchQuery,
    selectCategory,
    selectPriceRange,
    setActiveSort,
    toggleCategorySection,
    togglePriceSection,
    totalByCategory,
  } = useProductFilters();

  function onAddToCart(product) {
    const result = addToCart(product);
    pushToast(result.message, result.ok ? 'success' : 'warning');
  }

  const canShowResultsCount = !loading && !error;
  const resultSuffix = filteredProducts.length === 1 ? '' : 's';

  return (
    <Shell>
      <SEO
        title="Catálogo de materiais educativos"
        description="Banners, painéis e atividades pedagógicas em PDF, organizados por categoria. Pague uma vez e use o ano todo na sala de aula."
        pathname="/produtos"
      />
      <section className="relative overflow-hidden bg-gradient-to-br from-brand-100 via-white to-sky-50">
        <div
          aria-hidden="true"
          className="absolute -top-24 -left-24 h-72 w-72 rounded-full bg-brand-400/30 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="absolute -bottom-24 -right-24 h-72 w-72 rounded-full bg-accent-sky/20 blur-3xl"
        />

        <div className="relative mx-auto max-w-6xl px-4 py-8 sm:py-12 lg:px-6 lg:py-16">
          <h1 className="font-display text-3xl font-extrabold text-slate-900 sm:text-4xl lg:text-5xl">
            Banners para toda
            <br />
            <span className="bg-gradient-to-r from-brand-600 to-accent-pink bg-clip-text text-transparent">
              ocasião escolar
            </span>
          </h1>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-4 py-5 sm:py-8 lg:px-6">
        <div className="flex flex-col gap-6 lg:flex-row">
          <div className="lg:w-64 lg:shrink-0">
            <ProductSidebar
              activeCategory={activeCategory}
              activePriceRange={activePriceRange}
              categories={categories}
              isCategorySectionOpen={isCategorySectionOpen}
              isOpen={isSidebarOpen}
              isPriceSectionOpen={isPriceSectionOpen}
              onClose={closeSidebar}
              onSelectCategory={selectCategory}
              onSelectPriceRange={selectPriceRange}
              onToggleCategorySection={toggleCategorySection}
              onTogglePriceSection={togglePriceSection}
              totalByCategory={totalByCategory}
            />
          </div>

          <div className="min-w-0 flex-1">
            {/* No celular a barra tem duas linhas: "Filtros" e a ordenação em
                cima, e as categorias embaixo numa fileira que rola de lado até
                a borda da tela. Numa linha só, os chips eram espremidos entre
                os dois controles e saíam cortados ("Volta às Aul"). */}
            <div className="mb-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={openSidebar}
                aria-controls="product-filters"
                aria-expanded={isSidebarOpen}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 shadow-sm hover:bg-slate-50 lg:hidden"
              >
                <i className="bi bi-sliders" aria-hidden="true" /> Filtros
              </button>

              <div className="no-scrollbar order-last -mx-4 flex w-[calc(100%+2rem)] flex-none gap-2 overflow-x-auto px-4 py-1 sm:order-none sm:mx-0 sm:w-auto sm:flex-1 sm:flex-wrap sm:gap-1.5 sm:px-0 sm:py-0">
                <CategoryChip
                  active={activeCategory === 'all'}
                  onClick={() => selectCategory('all')}
                >
                  Todos
                </CategoryChip>
                {featuredCategories.map((category) => (
                  <CategoryChip
                    key={category}
                    active={activeCategory === category}
                    onClick={() => selectCategory(category)}
                  >
                    {category}
                  </CategoryChip>
                ))}
              </div>

              <SortDropdown
                value={activeSort}
                onChange={(event) => setActiveSort(event.target.value)}
                className="ml-auto sm:ml-0"
              />
            </div>

            {/* LOJA-03/23: preset e busca vindos da URL ficam VISÍVEIS, com um
                jeito de tirar. Antes "?preset=novidades" filtrava sem nenhum
                indicador na tela. */}
            {activePreset || searchQuery ? (
              <div className="mb-3 flex flex-wrap gap-2">
                {activePreset ? (
                  <ActiveFilterTag label={PRESET_LABELS[activePreset]} onRemove={resetPreset} />
                ) : null}
                {searchQuery ? (
                  <ActiveFilterTag label={`Busca: “${searchQuery}”`} onRemove={clearSearch} />
                ) : null}
              </div>
            ) : null}

            {canShowResultsCount ? (
              <p className="mb-4 text-sm text-slate-500">
                {filteredProducts.length} produto{resultSuffix} encontrado{resultSuffix}
              </p>
            ) : null}

            <ProductGrid
              error={error}
              hasActiveFilters={hasActiveFilters}
              loading={loading}
              onAddToCart={onAddToCart}
              onClearFilters={clearFilters}
              onRetry={retry}
              products={filteredProducts}
            />
          </div>
        </div>
      </section>
    </Shell>
  );
}

function ActiveFilterTag({ label, onRemove }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-brand-50 py-1 pl-3 pr-1 text-xs font-semibold text-brand-700 ring-1 ring-brand-100">
      {label}
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Remover filtro: ${label}`}
        className="inline-flex h-9 w-9 items-center justify-center rounded-full hover:bg-brand-100 sm:h-6 sm:w-6"
      >
        <i className="bi bi-x-lg text-[10px]" aria-hidden="true" />
      </button>
    </span>
  );
}

ActiveFilterTag.propTypes = {
  label: PropTypes.string.isRequired,
  onRemove: PropTypes.func.isRequired,
};

function CategoryChip({ active, onClick, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`inline-flex min-h-[40px] shrink-0 items-center rounded-full px-4 text-sm font-semibold transition sm:min-h-0 sm:px-3 sm:py-1.5 ${
        active
          ? 'bg-brand-600 text-white shadow-sm'
          : 'bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50'
      }`}
    >
      {children}
    </button>
  );
}

// Regra C6: componente que RECEBE props declara `propTypes`.
CategoryChip.propTypes = {
  active: PropTypes.bool,
  onClick: PropTypes.func.isRequired,
  children: PropTypes.node,
};
