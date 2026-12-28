import { useEffect, useMemo, useState } from 'react';
import { productImageProps } from '../utils/optimized-image';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { CrossSellSection } from '../components/CrossSellSection';
import { ProductBenefits } from '../components/ProductBenefits';
import { ProductFaq } from '../components/ProductFaq';
import { ProductReviews } from '../components/ProductReviews';
import { SEO } from '../components/SEO';
import { Shell } from '../components/Shell';
import { useCart } from '../hooks/useCart';
import { useToast } from '../hooks/useToast';
import { fetchProductByIdentifier } from '../services/products';
import { formatPrice } from '../utils/currency';
import { formatMachinePrice } from '../utils/currency';
import { buildItemPayload, trackEvent } from '../utils/analytics';
import { ROUTES } from '../constants/routes';

function buildProductJsonLd(product) {
  if (!product) return null;
  return {
    '@context': 'https://schema.org/',
    '@type': 'Product',
    name: product.name,
    description: product.description || '',
    image: (product.images || []).filter(Boolean).slice(0, 5),
    sku: String(product.id),
    category: product.category || undefined,
    brand: { '@type': 'Brand', name: 'Profa. Marciar Cardoso' },
    offers: {
      '@type': 'Offer',
      url:
        typeof window !== 'undefined'
          ? `${window.location.origin}/produtos/${product.slug || product.id}`
          : undefined,
      priceCurrency: 'BRL',
      price: formatMachinePrice(product.price),
      availability:
        product.active === false ? 'https://schema.org/OutOfStock' : 'https://schema.org/InStock',
      itemCondition: 'https://schema.org/NewCondition',
    },
  };
}

function buildProductSeoDescription(product) {
  if (!product) return undefined;
  const base = (product.description || '').replace(/\s+/g, ' ').trim();
  if (base.length > 30) return base.slice(0, 200);
  const fallback = `${product.name} · material educativo em PDF, pronto para imprimir.`;
  return fallback.slice(0, 200);
}

// Sempre no domínio youtube-nocookie.com (sem cookie de rastreio para quem só
// visita) — é o que a CSP do vercel.json libera em frame-src.
const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'www.youtube-nocookie.com',
]);
const YOUTUBE_ID = /^[\w-]{6,20}$/;
function toNocookieEmbed(id) {
  return YOUTUBE_ID.test(id) ? `https://www.youtube-nocookie.com/embed/${id}` : null;
}
function getYoutubeEmbedUrl(url) {
  try {
    const u = new URL(url);
    if (u.hostname === 'youtu.be') return toNocookieEmbed(u.pathname.slice(1));
    if (YOUTUBE_HOSTS.has(u.hostname)) {
      const id = u.searchParams.get('v');
      if (id) return toNocookieEmbed(id);
      const m = u.pathname.match(/^\/(?:embed|shorts)\/([^/]+)/);
      if (m) return toNocookieEmbed(m[1]);
    }
    return null;
  } catch {
    return null;
  }
}

export function ProductDetailsPage() {
  const { slug } = useParams();
  const navigate = useNavigate();
  const { addToCart } = useCart();
  const { pushToast } = useToast();
  const [product, setProduct] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notFound, setNotFound] = useState(false);
  // LOJA-15: "Tentar novamente" refaz a busca sem recarregar a página.
  const [attempt, setAttempt] = useState(0);
  const [activeMediaIndex, setActiveMediaIndex] = useState(0);
  // M29: vídeo que o navegador não conseguiu carregar (CSP, arquivo removido,
  // formato) vira aviso — antes o player ficava vazio, sem explicação.
  const [brokenVideoUrl, setBrokenVideoUrl] = useState('');

  useEffect(() => {
    let isMounted = true;

    async function loadProduct() {
      try {
        setLoading(true);
        setError('');
        setNotFound(false);
        const data = await fetchProductByIdentifier(slug);
        // LOJA-05: "não existe" é um estado próprio (com saída para o
        // catálogo), não uma falha com botão de tentar de novo.
        if (!data) {
          if (isMounted) {
            setProduct(null);
            setNotFound(true);
          }
          return;
        }
        if (isMounted) {
          setProduct(data);
          setActiveMediaIndex(0);
          trackEvent('view_item', buildItemPayload(data));

          // Soft redirect: usuário chegou por /produtos/<id>?
          // Reescreve a URL para o slug canônico sem recarregar a página.
          // Garante que canonical, share e SEO usem a URL nova.
          const canonicalSlug = data.slug || String(data.id);
          if (canonicalSlug && canonicalSlug !== slug) {
            navigate(`/produtos/${canonicalSlug}`, { replace: true });
          }
        }
      } catch (requestError) {
        if (isMounted) setError(requestError.message);
      } finally {
        if (isMounted) setLoading(false);
      }
    }

    loadProduct();
    return () => {
      isMounted = false;
    };
  }, [slug, navigate, attempt]);

  const mediaList = useMemo(() => {
    if (!product) return [];
    const images = (product.images || []).filter(Boolean);
    const fallbackImages = images.length === 0 && product.image ? [product.image] : images;
    const videos = (product.videos || []).filter(Boolean);
    return [
      ...fallbackImages.map((url) => ({ type: 'image', url })),
      ...videos.map((url) => ({ type: 'video', url })),
    ];
  }, [product]);

  function onBuyNow() {
    if (!product) return;
    const result = addToCart(product);
    pushToast(result.message, result.ok ? 'success' : 'warning');
    navigate(ROUTES.checkout);
  }

  function onAddToCart() {
    if (!product) return;
    const result = addToCart(product);
    pushToast(result.message, result.ok ? 'success' : 'warning');
  }

  const hasCustomBenefits = Array.isArray(product?.benefits) && product.benefits.length > 0;
  // LOJA-22: os kits não listavam o próprio conteúdo. `kit_items` aceita texto
  // solto ou objeto ({ name | label | title }) — o que vier legível aparece.
  const kitItems = useMemo(
    () =>
      (Array.isArray(product?.kitItems) ? product.kitItems : [])
        .map((item) =>
          typeof item === 'string' ? item : item?.name || item?.label || item?.title || '',
        )
        .map((text) => String(text).trim())
        .filter(Boolean),
    [product],
  );

  const activeMedia = mediaList[activeMediaIndex];
  const youtubeEmbed = activeMedia?.type === 'video' ? getYoutubeEmbedUrl(activeMedia.url) : null;

  return (
    <Shell>
      {product ? (
        <SEO
          title={product.name}
          description={buildProductSeoDescription(product)}
          image={(product.images || [])[0] || product.image || undefined}
          type="product"
          pathname={`/produtos/${product.slug || product.id}`}
          jsonLd={buildProductJsonLd(product)}
        />
      ) : (
        <SEO
          title={notFound ? 'Produto não encontrado' : 'Carregando produto'}
          pathname={`/produtos/${slug || ''}`}
          noindex
        />
      )}
      <section className="mx-auto max-w-6xl px-4 pb-8 pt-2 sm:pt-6 lg:px-6">
        <Link
          to={ROUTES.produtos}
          className="mb-1 inline-flex min-h-[44px] items-center gap-1.5 text-sm font-semibold text-brand-700 hover:underline sm:mb-2"
        >
          <i className="bi bi-arrow-left" aria-hidden="true" /> Voltar ao catálogo
        </Link>

        {loading ? (
          <article className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-slate-500 shadow-sm">
            <i className="bi bi-arrow-clockwise mr-2 animate-spin" />
            Carregando produto…
          </article>
        ) : null}

        {!loading && notFound ? (
          <article className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
            <h1 className="font-display text-2xl font-bold text-slate-900">
              Produto não encontrado
            </h1>
            <p className="mt-2 text-sm text-slate-600">
              Este material não existe mais ou o endereço está incorreto.
            </p>
            <Link
              to={ROUTES.produtos}
              className="mt-4 inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-brand-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-brand-700"
            >
              Ver o catálogo
            </Link>
          </article>
        ) : null}

        {error ? (
          <article
            role="alert"
            className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-center shadow-sm"
          >
            <h1 className="text-lg font-bold text-rose-800">Não foi possível carregar o produto</h1>
            <p className="mt-1 text-sm text-rose-700/80">{error}</p>
            <button
              type="button"
              onClick={() => setAttempt((value) => value + 1)}
              className="mt-4 inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-rose-200 bg-white px-5 py-2.5 text-sm font-semibold text-rose-800 transition hover:bg-rose-100"
            >
              <i className="bi bi-arrow-clockwise" aria-hidden="true" /> Tentar novamente
            </button>
          </article>
        ) : null}

        {!loading && !error && product ? (
          <article className="grid gap-5 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm md:grid-cols-2 md:gap-6 md:p-6">
            {/* GALERIA — `min-w-0`: sem isso a fileira de miniaturas (5 × 64 px) vira a
                largura mínima da coluna e a página rola de lado no celular. */}
            <div className="min-w-0">
              {/* Imagem INTEIRA (object-contain): a foto que a professora sobe
                  não é cortada para caber no quadro quadrado. */}
              <div
                className={`aspect-square overflow-hidden rounded-xl ${
                  activeMedia ? 'bg-slate-50' : 'bg-gradient-to-br from-brand-100 to-brand-200'
                }`}
              >
                {!activeMedia ? (
                  <div className="flex h-full w-full items-center justify-center text-white/70">
                    <i className="bi bi-image text-5xl" />
                  </div>
                ) : activeMedia.type === 'image' ? (
                  <img
                    key={activeMedia.url}
                    {...productImageProps(activeMedia.url, 828, 1200)}
                    alt={product.name}
                    className="h-full w-full object-contain"
                  />
                ) : youtubeEmbed ? (
                  <iframe
                    src={youtubeEmbed}
                    title="Vídeo do produto"
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                    allowFullScreen
                    className="h-full w-full"
                  />
                ) : brokenVideoUrl === activeMedia.url ? (
                  <div
                    role="status"
                    className="flex h-full w-full flex-col items-center justify-center gap-2 p-6 text-center text-sm text-slate-600"
                  >
                    <i
                      className="bi bi-exclamation-triangle text-4xl text-slate-400"
                      aria-hidden="true"
                    />
                    <p>Não foi possível carregar este vídeo. Tente de novo mais tarde.</p>
                  </div>
                ) : (
                  <video
                    key={activeMedia.url}
                    src={activeMedia.url}
                    controls
                    onError={() => setBrokenVideoUrl(activeMedia.url)}
                    className="h-full w-full object-contain"
                  />
                )}
              </div>

              {mediaList.length > 1 ? (
                <div className="no-scrollbar -mx-4 mt-3 flex gap-2 overflow-x-auto px-4 pb-1 md:mx-0 md:px-0">
                  {mediaList.map((m, i) => {
                    const isActive = i === activeMediaIndex;
                    return (
                      <button
                        type="button"
                        key={`${m.type}-${i}`}
                        onClick={() => setActiveMediaIndex(i)}
                        aria-label={`${m.type === 'image' ? 'Ver foto' : 'Ver vídeo'} ${i + 1} de ${mediaList.length}`}
                        aria-pressed={isActive}
                        className={`relative h-16 w-16 shrink-0 overflow-hidden rounded-lg border-2 transition ${
                          isActive
                            ? 'border-brand-600 ring-2 ring-brand-200'
                            : 'border-slate-200 hover:border-brand-400'
                        }`}
                      >
                        {m.type === 'image' ? (
                          <img
                            {...productImageProps(m.url, 96, 256)}
                            alt=""
                            loading="lazy"
                            decoding="async"
                            className="h-full w-full bg-slate-50 object-contain"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center bg-slate-900 text-white">
                            <i className="bi bi-play-circle-fill text-2xl" aria-hidden="true" />
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>

            {/* DETALHES */}
            <div className="flex min-w-0 flex-col">
              <div className="flex flex-wrap items-center gap-2">
                {product.category ? (
                  <span className="inline-flex rounded-full bg-brand-50 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-brand-700">
                    {product.category}
                  </span>
                ) : null}
                {product.featured ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700 ring-1 ring-amber-200">
                    <i className="bi bi-star-fill" /> Destaque
                  </span>
                ) : null}
                {product.isKit ? (
                  <span className="inline-flex rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 ring-1 ring-emerald-200">
                    KIT
                  </span>
                ) : null}
              </div>

              {/* LOJA-20: o nome do produto é o título da página. */}
              <h1 className="mt-2 font-display text-2xl font-bold leading-tight text-slate-900 sm:mt-3 sm:text-3xl">
                {product.name}
              </h1>
              {/* whitespace-pre-line: as quebras de linha digitadas no painel
                  (parágrafos, listas) aparecem como a professora escreveu. */}
              <div
                className="flex flex-col"
                style={{ textAlign: product.descriptionLayout?.descriptionAlign || 'left' }}
              >
                <p
                  className={`mt-3 whitespace-pre-line leading-relaxed text-slate-600 ${product.descriptionLayout?.descriptionOrder === 'shared-first' ? 'order-2' : ''} ${{ small: 'text-xs', medium: 'text-sm', large: 'text-base' }[product.descriptionLayout?.descriptionSize] || 'text-sm'}`}
                >
                  {product.description || 'Sem descrição disponível.'}
                </p>

                {/* Descrição comum a todos os produtos (aba Produtos do painel). */}
                {product.sharedDescription?.text ? (
                  <section
                    aria-label={product.sharedDescription.title || 'Sobre os materiais'}
                    className={`mt-4 rounded-xl border border-brand-100 bg-brand-50/50 p-4 ${product.descriptionLayout?.descriptionOrder === 'shared-first' ? 'order-1' : ''}`}
                  >
                    {product.sharedDescription.title ? (
                      <h2 className="mb-1 font-heading text-sm font-bold text-slate-800">
                        {product.sharedDescription.title}
                      </h2>
                    ) : null}
                    <p
                      className={`whitespace-pre-line leading-relaxed text-slate-600 ${{ small: 'text-xs', medium: 'text-sm', large: 'text-base' }[product.descriptionLayout?.descriptionSize] || 'text-sm'}`}
                    >
                      {product.sharedDescription.text}
                    </p>
                  </section>
                ) : null}
              </div>

              <div className="mt-6 rounded-xl bg-slate-50 p-4">
                <div className="flex items-baseline gap-3">
                  <span className="font-display text-3xl font-bold text-brand-700">
                    {formatPrice(product.price)}
                  </span>
                  {product.originalPrice && product.originalPrice > product.price ? (
                    <span className="text-sm text-slate-500 line-through">
                      {formatPrice(product.originalPrice)}
                    </span>
                  ) : null}
                </div>
                {/* LOJA-22: sem benefícios próprios, a loja mostra os 4 padrão
                    logo abaixo — que já dizem isto. Repetir aqui punha "PDF em
                    alta resolução" duas vezes na mesma coluna. */}
                {hasCustomBenefits ? (
                  <p className="mt-1 text-xs text-slate-500">
                    PDF em alta resolução · acesso permanente · download imediato após a aprovação
                    do pagamento
                  </p>
                ) : null}
              </div>

              {kitItems.length ? (
                <div className="mt-4">
                  <h2 className="text-xs font-bold uppercase tracking-wide text-slate-500">
                    O que vem no kit
                  </h2>
                  <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-700">
                    {kitItems.map((item, index) => (
                      <li key={`${item}-${index}`}>{item}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {product.pageSize || product.paperType ? (
                <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
                  {product.pageSize ? (
                    <div>
                      <dt className="text-xs uppercase tracking-wide text-slate-500">Tamanho</dt>
                      <dd className="font-semibold text-slate-800">{product.pageSize}</dd>
                    </div>
                  ) : null}
                  {product.paperType ? (
                    <div>
                      <dt className="text-xs uppercase tracking-wide text-slate-500">Formato</dt>
                      <dd className="font-semibold text-slate-800">{product.paperType}</dd>
                    </div>
                  ) : null}
                </dl>
              ) : null}

              <ProductBenefits items={product.benefits} className="mt-5" />

              {/* Do `md` para cima os botões ficam aqui, ao lado da galeria. No
                  celular quem compra é a barra presa ao rodapé (logo abaixo). */}
              <div className="mt-6 hidden gap-2 md:flex">
                <button
                  type="button"
                  onClick={onBuyNow}
                  className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-brand-600 px-5 py-3 text-base font-semibold text-white shadow-sm transition hover:bg-brand-700"
                >
                  <i className="bi bi-lightning-charge-fill" aria-hidden="true" /> Comprar agora
                </button>
                <button
                  type="button"
                  onClick={onAddToCart}
                  className="inline-flex min-h-[48px] items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-slate-200 bg-white px-4 py-3 text-base font-semibold text-slate-700 transition hover:bg-slate-50"
                >
                  <i className="bi bi-cart-plus" aria-hidden="true" /> Adicionar
                </button>
              </div>
            </div>
          </article>
        ) : null}

        {!loading && !error && product ? (
          <>
            <ProductReviews items={product.reviews} />
            <ProductFaq items={product.faq} />
            <CrossSellSection productId={product.id} />

            {/* ── COMPRA NO CELULAR ────────────────────────────────────
                Em tela estreita a página é uma coluna só: foto, nome, a
                descrição inteira (mais de uma tela de texto) e só então o
                preço e os botões. Quem chegava pelo Instagram precisava rolar
                ~1.500 px para achar "Comprar agora".

                Esta barra fica presa ao rodapé da tela enquanto a pessoa lê.
                É `sticky`, não `fixed`: por ser o último item da seção, ela
                para de acompanhar quando a seção acaba e NÃO cobre o rodapé do
                site (contato, termos). `-mx-4` desfaz o respiro lateral da
                seção para a barra ir de borda a borda. z-20 fica abaixo do
                cabeçalho (z-30), do banner de cookies (z-40) e do carrinho. */}
            <div className="pb-safe sticky bottom-0 z-20 -mx-4 mt-6 flex items-center gap-2 border-t border-slate-200 bg-white/95 px-4 pt-3 shadow-[0_-8px_24px_-12px_rgba(15,23,42,0.25)] backdrop-blur md:hidden">
              <div className="min-w-0 flex-1">
                <span className="block font-display text-xl font-bold leading-tight text-brand-700">
                  {formatPrice(product.price)}
                </span>
                {product.originalPrice && product.originalPrice > product.price ? (
                  <span className="block text-xs text-slate-500 line-through">
                    <span className="sr-only">Preço anterior: </span>
                    {formatPrice(product.originalPrice)}
                  </span>
                ) : (
                  <span className="block truncate text-xs text-slate-500">PDF digital</span>
                )}
              </div>
              <button
                type="button"
                onClick={onAddToCart}
                aria-label="Adicionar ao carrinho"
                className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-xl text-slate-700 transition active:bg-slate-100"
              >
                <i className="bi bi-cart-plus" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={onBuyNow}
                className="inline-flex h-12 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-brand-600 px-5 text-base font-semibold text-white shadow-sm transition active:bg-brand-800"
              >
                <i className="bi bi-lightning-charge-fill" aria-hidden="true" /> Comprar agora
              </button>
            </div>
          </>
        ) : null}
      </section>
    </Shell>
  );
}
