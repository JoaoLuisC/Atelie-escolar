import { useContext, useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { OwlLogo } from './OwlLogo';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { CartContext } from '../providers/CartProvider';
import { useToast } from '../hooks/useToast';
import { CartDrawer } from './CartDrawer';
import { NewsletterSignup } from './NewsletterSignup';
import { ROUTES } from '../constants/routes';
import { SELLER } from '../constants/seller';
import { DEFAULT_HOME_CONTENT, mergeHomeContent, stripHighlights } from '../constants/home-content';
import { fetchStoreSettings } from '../services/store-settings';
import { EditableText } from './EditableText';

// Links da barra no computador. `size` vem de NAV_SIZES: barra alta, link
// maior. Ao passar o mouse o fundo fica lilás (era cinza).
const NAV_LINK_IDLE = 'text-slate-700 hover:bg-brand-100 hover:text-brand-800';
const NAV_LINK_ACTIVE = 'bg-brand-100 text-brand-800';

function navLinkClass(size) {
  return ({ isActive }) =>
    `inline-flex items-center gap-1.5 rounded-lg font-medium transition ${size} ${
      isActive ? NAV_LINK_ACTIVE : NAV_LINK_IDLE
    }`;
}

function staticLinkClass(size) {
  return `inline-flex items-center gap-1.5 rounded-lg font-medium transition ${size} ${NAV_LINK_IDLE}`;
}

// Menu mobile (regra B9): toque >= 44px (min-h-[44px]) e hierarquia visual
// reduzida — links primários em peso cheio, secundários (âncoras da home)
// atenuados sob um rótulo de seção.
function mobileNavLinkClass({ isActive }) {
  return `flex min-h-[44px] items-center gap-2 rounded-lg px-3 text-[15px] font-medium transition ${
    isActive
      ? 'bg-brand-50 text-brand-700'
      : 'text-slate-800 hover:bg-brand-100 hover:text-brand-800'
  }`;
}

function mobileSecondaryLinkClass() {
  return 'flex min-h-[44px] items-center gap-2 rounded-lg px-3 text-sm text-slate-500 transition hover:bg-slate-100 hover:text-slate-700';
}

// Rodapé no celular: cada link tem 44 px de altura de toque (antes eram 17 px
// de texto colados uns nos outros); do `sm` para cima volta à lista compacta.
const footerLinkClass =
  'flex min-h-[44px] items-center text-slate-400 transition hover:text-white sm:inline sm:min-h-0';
const legalLinkClass =
  'inline-flex min-h-[44px] items-center px-2 transition hover:text-white sm:min-h-0 sm:px-0';

// ── Contatos e redes do rodapé (LOJA-13) ─────────────────────────────
// Facebook e Pinterest apontavam para a página inicial genérica de cada rede,
// e o WhatsApp era o número fictício (11) 99999-9999. Endereço de contato é
// decisão da dona da loja — não se inventa. Valor VAZIO esconde o item; para
// exibir, basta preencher aqui com o endereço real.
// O mesmo canal dos Termos e da Política de Privacidade (src/constants/seller.js).
const CONTACT_EMAIL = SELLER.email;

const DESKTOP_MEDIA_QUERY = '(min-width: 1024px)';

// Três alturas de barra de verdade: a altura do logo e o tamanho do nome
// mudam junto com o espaçamento — só o padding não dava para notar.
// No celular a barra fica sempre contida (ela é fixa no topo e a tela é
// pequena); as três alturas se distinguem do tablet para cima.
// `link`, `button` e `icon`: os links, o carrinho e o menu crescem junto com
// a barra — numa barra alta, links de 14 px ficavam perdidos.
const NAV_SIZES = {
  small: {
    pad: 'py-1.5',
    logo: 'h-8',
    logoFull: '-my-1.5 h-14',
    text: 'text-base sm:text-lg',
    link: 'px-3 py-2 text-sm',
    button: 'h-11 w-11',
    iconSize: 'text-xl',
  },
  medium: {
    pad: 'py-2 sm:py-4',
    logo: 'h-9 sm:h-11',
    logoFull: '-my-2 h-[60px] sm:-my-4 sm:h-20',
    text: 'text-lg sm:text-2xl',
    link: 'px-3.5 py-2.5 text-base',
    button: 'h-11 w-11 sm:h-12 sm:w-12',
    iconSize: 'text-xl sm:text-2xl',
  },
  large: {
    pad: 'py-3 sm:py-8',
    logo: 'h-10 sm:h-14',
    logoFull: '-my-3 h-[68px] sm:-my-8 sm:h-[120px]',
    text: 'text-lg sm:text-3xl',
    link: 'px-3 py-2.5 text-base xl:px-4 xl:py-3 xl:text-lg',
    button: 'h-11 w-11 sm:h-14 sm:w-14',
    iconSize: 'text-xl sm:text-[1.75rem]',
  },
};

// Logo redondo da loja, à esquerda do nome na barra do topo. Uma imagem
// enviada no painel ("Página da loja") entra no lugar dele.
// O redondo ocupa a ALTURA INTEIRA da barra, encostando em cima e embaixo
// (`logoFull`: a altura do conteúdo mais o respiro, que a margem negativa
// devolve). A imagem enviada segue com a altura contida de `logo`.
const DEFAULT_NAV_LOGO = '/logo-redonda.png';

/**
 * Logo do rodapé: a imagem enviada no painel ou a coruja padrão. Na barra do
 * topo, sem imagem enviada, entra a logo redonda da loja (DEFAULT_NAV_LOGO) à
 * esquerda do nome.
 */
function BrandLogo({ url, size }) {
  if (url) {
    return (
      <img
        src={url}
        alt=""
        width={size}
        height={size}
        className="object-contain"
        style={{ width: size, height: size }}
      />
    );
  }
  return <OwlLogo size={size} />;
}

BrandLogo.propTypes = {
  url: PropTypes.string,
  size: PropTypes.number.isRequired,
};

// Cada página monta o seu Shell. Sem guardar a última configuração, toda troca
// de página mostraria o nome e a altura PADRÃO por um instante antes de a
// resposta chegar. Vale só enquanto a aba está aberta.
let lastStoreContent = null;

/**
 * @param {object} [props.storeContent] conteúdo vindo da prévia do painel; com
 *   ele o Shell não busca as configurações e mostra o rascunho.
 */
export function Shell({ children, storeContent: previewContent = null }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { customerSession, logoutCustomer } = useAuth();
  const cartContext = useContext(CartContext);
  const cartCount = Array.isArray(cartContext?.cart) ? cartContext.cart.length : 0;
  const { pushToast } = useToast();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [cartDrawerOpen, setCartDrawerOpen] = useState(false);
  const [fetchedContent, setFetchedContent] = useState(
    () => lastStoreContent || DEFAULT_HOME_CONTENT,
  );
  // Na primeira visita o nome da loja espera a configuração chegar (ou
  // falhar): mostrar o nome padrão e trocá-lo em seguida seria um pisca.
  const [settingsReady, setSettingsReady] = useState(() => Boolean(lastStoreContent));
  const navRef = useRef(null);

  useEffect(() => {
    if (previewContent) return undefined;
    let active = true;
    fetchStoreSettings()
      .then((content) => {
        lastStoreContent = mergeHomeContent(content);
        if (!active) return;
        setFetchedContent(lastStoreContent);
        setSettingsReady(true);
      })
      .catch(() => {
        if (active) setSettingsReady(true);
      });
    return () => {
      active = false;
    };
  }, [previewContent]);

  const storeContent = previewContent || fetchedContent;
  const { navigation, footer } = storeContent;
  const navSize = NAV_SIZES[navigation.size] || NAV_SIZES.medium;
  const desktopLinkClass = navLinkClass(navSize.link);
  const desktopStaticLinkClass = staticLinkClass(navSize.link);
  const footerLogoUrl = footer.logoUrl || navigation.logoUrl;
  // O nome pode vir com os *asteriscos* de destaque dos títulos; na barra ele
  // sai limpo. Sem imagem de logo o nome É o logo, então aparece sempre —
  // "Mostrar o nome" só vale ao lado de uma imagem enviada.
  const brandName =
    stripHighlights(navigation.title).trim() || DEFAULT_HOME_CONTENT.navigation.title;
  const showBrandName = !navigation.logoUrl || navigation.showTitle !== false;
  const brandReady = Boolean(previewContent) || settingsReady;
  const contactEmail = footer.contactEmail || CONTACT_EMAIL;
  const socialLinks = [
    { label: 'Instagram', icon: 'instagram', href: footer.instagramUrl },
    { label: 'Facebook', icon: 'facebook', href: footer.facebookUrl },
    { label: 'Pinterest', icon: 'pinterest', href: footer.pinterestUrl },
  ].filter((social) => social.href);
  const isAdminRole = ['admin', 'master'].includes(
    String(customerSession?.role || '').toLowerCase(),
  );

  // LOJA-09: as âncoras eram <a href="/#…">, que recarregam a SPA inteira; e
  // como a home é carregada sob demanda, a seção ainda não existia quando o
  // navegador procurava a âncora. Com <Link>, a navegação é interna e o
  // ScrollToTop (src/components/ScrollToTop.jsx) espera a seção aparecer.
  const comoFuncionaTo = { pathname: ROUTES.home, hash: '#como-funciona' };
  // "Contato" é o rodapé, que existe em TODA página: rola até ele sem sair de
  // onde a pessoa está (mantendo inclusive os filtros da URL).
  const contatoTo = { pathname: location.pathname, search: location.search, hash: '#contato' };

  // LOJA-28: Esc e clique fora fecham o menu mobile; e ele fecha sozinho ao
  // alargar a janela para o layout de desktop (antes, voltar a estreitar
  // reabria o menu que tinha ficado aberto "por baixo").
  useEffect(() => {
    if (!mobileMenuOpen) return undefined;

    const onKeyDown = (event) => {
      if (event.key === 'Escape') setMobileMenuOpen(false);
    };
    const onPointerDown = (event) => {
      if (navRef.current && !navRef.current.contains(event.target)) setMobileMenuOpen(false);
    };
    const desktop = globalThis.matchMedia?.(DESKTOP_MEDIA_QUERY);
    const onDesktopChange = (event) => {
      if (event.matches) setMobileMenuOpen(false);
    };

    globalThis.addEventListener?.('keydown', onKeyDown);
    globalThis.document?.addEventListener('pointerdown', onPointerDown);
    desktop?.addEventListener?.('change', onDesktopChange);
    return () => {
      globalThis.removeEventListener?.('keydown', onKeyDown);
      globalThis.document?.removeEventListener('pointerdown', onPointerDown);
      desktop?.removeEventListener?.('change', onDesktopChange);
    };
  }, [mobileMenuOpen]);

  // LOJA-39: `logoutCustomer` só limpa a sessão local depois que o servidor
  // confirma, e LANÇA se falhar. O toast de "Sessão encerrada." antes saía
  // mesmo quando o cookie de sessão continuava válido.
  async function handleCustomerLogout() {
    setMobileMenuOpen(false);
    try {
      await logoutCustomer();
      pushToast('Sessão encerrada.', 'info');
    } catch (error) {
      pushToast(error?.message || 'Não foi possível sair da conta. Tente novamente.', 'error');
    }
  }

  function openCart() {
    // LOJA-28: o menu não fica aberto por baixo do carrinho.
    setMobileMenuOpen(false);
    setCartDrawerOpen(true);
  }

  function closeCart() {
    setCartDrawerOpen(false);
  }

  function goToCheckout() {
    navigate(ROUTES.checkout);
  }

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900">
      {/* LOJA-30: atalho de teclado para pular o cabeçalho. Invisível até
          receber foco (primeiro Tab da página). */}
      <a
        href="#conteudo"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[60] focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-brand-700 focus:shadow-lg"
      >
        Pular para o conteúdo
      </a>
      <nav
        ref={navRef}
        className="sticky top-0 z-30 border-b border-slate-200 bg-white/85 backdrop-blur"
      >
        <div
          className={`mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 lg:px-6 ${navSize.pad}`}
        >
          <Link
            to={ROUTES.home}
            aria-label={showBrandName ? undefined : brandName}
            className="flex min-h-[44px] min-w-0 items-center gap-2.5"
          >
            <img
              src={navigation.logoUrl || DEFAULT_NAV_LOGO}
              alt=""
              className={`${navigation.logoUrl ? navSize.logo : navSize.logoFull} w-auto max-w-[45vw] shrink-0 object-contain sm:max-w-[16rem]`}
            />
            {showBrandName ? (
              <EditableText
                path="navigation.title"
                value={navigation.title}
                className={`min-w-0 bg-gradient-to-r from-brand-700 to-accent-pink bg-clip-text font-display ${navSize.text} font-extrabold leading-tight tracking-tight text-transparent ${brandReady ? '' : 'invisible'}`}
              >
                {brandName}
              </EditableText>
            ) : null}
          </Link>

          <ul className="hidden items-center gap-1 lg:flex">
            <li>
              <NavLink to={ROUTES.home} end className={desktopLinkClass}>
                Início
              </NavLink>
            </li>
            <li>
              <Link to={comoFuncionaTo} className={desktopStaticLinkClass}>
                Como Funciona
              </Link>
            </li>
            <li>
              <Link to={contatoTo} className={desktopStaticLinkClass}>
                Contato
              </Link>
            </li>
            <li>
              <NavLink to={ROUTES.produtos} className={desktopLinkClass}>
                Produtos
              </NavLink>
            </li>
            {customerSession?.email && !isAdminRole ? (
              <li>
                <NavLink to={ROUTES.downloads} className={desktopLinkClass}>
                  <i className="bi bi-bag-heart" /> Meus produtos
                </NavLink>
              </li>
            ) : null}
            {isAdminRole ? (
              <li>
                <NavLink
                  to={ROUTES.admin}
                  className={({ isActive }) =>
                    `inline-flex items-center gap-1.5 rounded-lg font-semibold transition ${navSize.link} ${
                      isActive
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-amber-50 text-amber-700 hover:bg-amber-100'
                    }`
                  }
                >
                  <i className="bi bi-shield-lock" /> Painel admin
                </NavLink>
              </li>
            ) : null}
          </ul>

          <div className="flex items-center gap-1">
            {/* CROSS-15: o carrinho ficava escondido para o perfil admin, mas o
                "Adicionar" dos cards continuava gravando itens — sem caminho
                para vê-los ou removê-los. O botão agora existe para todos. */}
            <button
              type="button"
              onClick={openCart}
              aria-label={
                cartCount > 0
                  ? `Abrir carrinho com ${cartCount} ${cartCount === 1 ? 'item' : 'itens'}`
                  : 'Abrir carrinho'
              }
              aria-haspopup="dialog"
              aria-expanded={cartDrawerOpen}
              className={`relative inline-flex items-center justify-center rounded-lg text-slate-700 transition hover:bg-brand-100 hover:text-brand-800 ${navSize.button}`}
            >
              <i className={`bi bi-cart3 ${navSize.iconSize}`} aria-hidden="true" />
              {cartCount > 0 ? (
                <span className="absolute -right-0.5 -top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-brand-600 px-1 text-[10px] font-bold text-white">
                  {cartCount}
                </span>
              ) : null}
            </button>

            <NavLink
              to={ROUTES.login}
              className={({ isActive }) =>
                `hidden lg:inline-flex items-center gap-1.5 rounded-lg font-medium transition ${navSize.link} ${
                  isActive ? NAV_LINK_ACTIVE : NAV_LINK_IDLE
                }`
              }
            >
              <i className="bi bi-person-circle" />{' '}
              {customerSession?.email
                ? customerSession.name?.trim().split(/\s+/)[0] || customerSession.email
                : 'Entrar'}
            </NavLink>

            {customerSession?.email ? (
              <button
                type="button"
                onClick={handleCustomerLogout}
                className={`hidden lg:inline-flex items-center gap-1.5 rounded-lg bg-rose-50 font-semibold text-rose-700 transition hover:bg-rose-100 ${navSize.link}`}
              >
                Sair
              </button>
            ) : null}

            <button
              type="button"
              aria-label={mobileMenuOpen ? 'Fechar menu' : 'Abrir menu'}
              aria-expanded={mobileMenuOpen}
              aria-controls="menu-mobile"
              onClick={() => setMobileMenuOpen((value) => !value)}
              className={`inline-flex items-center justify-center rounded-lg text-slate-700 hover:bg-brand-100 hover:text-brand-800 lg:hidden ${navSize.button}`}
            >
              <i
                className={`bi ${navSize.iconSize} ${mobileMenuOpen ? 'bi-x-lg' : 'bi-list'}`}
                aria-hidden="true"
              />
            </button>
          </div>
        </div>

        {mobileMenuOpen ? (
          <div id="menu-mobile" className="border-t border-slate-200 bg-white lg:hidden">
            <ul className="mx-auto flex max-w-6xl flex-col gap-1 px-4 py-3">
              <li>
                <NavLink
                  to={ROUTES.home}
                  end
                  onClick={() => setMobileMenuOpen(false)}
                  className={mobileNavLinkClass}
                >
                  Início
                </NavLink>
              </li>
              <li>
                <NavLink
                  to={ROUTES.produtos}
                  onClick={() => setMobileMenuOpen(false)}
                  className={mobileNavLinkClass}
                >
                  Produtos
                </NavLink>
              </li>
              {customerSession?.email && !isAdminRole ? (
                <li>
                  <NavLink
                    to={ROUTES.downloads}
                    onClick={() => setMobileMenuOpen(false)}
                    className={mobileNavLinkClass}
                  >
                    <i className="bi bi-bag-heart" aria-hidden="true" /> Meus produtos
                  </NavLink>
                </li>
              ) : null}
              {isAdminRole ? (
                <li>
                  <NavLink
                    to={ROUTES.admin}
                    onClick={() => setMobileMenuOpen(false)}
                    className={({ isActive }) =>
                      `flex min-h-[44px] w-full items-center gap-2 rounded-lg px-3 text-[15px] font-semibold transition ${
                        isActive
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-amber-50 text-amber-700 hover:bg-amber-100'
                      }`
                    }
                  >
                    <i className="bi bi-shield-lock" aria-hidden="true" /> Painel admin
                  </NavLink>
                </li>
              ) : null}

              <li className="px-3 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Navegar
              </li>
              <li>
                <Link
                  to={comoFuncionaTo}
                  onClick={() => setMobileMenuOpen(false)}
                  className={mobileSecondaryLinkClass()}
                >
                  Como Funciona
                </Link>
              </li>
              <li>
                <Link
                  to={contatoTo}
                  onClick={() => setMobileMenuOpen(false)}
                  className={mobileSecondaryLinkClass()}
                >
                  Contato
                </Link>
              </li>

              <li className="mt-2 border-t border-slate-100 pt-2">
                <NavLink
                  to={ROUTES.login}
                  onClick={() => setMobileMenuOpen(false)}
                  className={mobileNavLinkClass}
                >
                  <i className="bi bi-person-circle" aria-hidden="true" />{' '}
                  {customerSession?.email
                    ? customerSession.name?.trim().split(/\s+/)[0] || customerSession.email
                    : 'Entrar'}
                </NavLink>
              </li>
              {customerSession?.email ? (
                <li>
                  <button
                    type="button"
                    onClick={handleCustomerLogout}
                    className="flex min-h-[44px] w-full items-center rounded-lg bg-rose-50 px-3 text-left text-sm font-semibold text-rose-700 transition hover:bg-rose-100"
                  >
                    Sair
                  </button>
                </li>
              ) : null}
            </ul>
          </div>
        ) : null}
      </nav>

      <main id="conteudo" tabIndex={-1} className="flex-1 focus:outline-none">
        {children}
      </main>

      <footer id="contato" className="border-t border-slate-800 bg-slate-950 text-slate-300">
        <div className="mx-auto max-w-6xl px-4 py-14 lg:px-6">
          <div className="grid gap-10 md:grid-cols-4">
            <div className="md:col-span-2 md:pr-8">
              <Link to={ROUTES.home} className="inline-flex min-h-[44px] items-center gap-2.5">
                <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-white">
                  <BrandLogo url={footerLogoUrl} size={30} />
                </span>
                <EditableText
                  path="footer.title"
                  value={footer.title}
                  className="font-display text-sm font-semibold uppercase tracking-wider text-white"
                >
                  {footer.title}
                </EditableText>
              </Link>
              <EditableText
                path="footer.description"
                value={footer.description}
                as="p"
                className="mt-4 max-w-md text-sm leading-relaxed text-slate-400"
              >
                {footer.description}
              </EditableText>
              {socialLinks.length ? (
                <div className="mt-5 flex gap-2">
                  {socialLinks.map((social) => (
                    <a
                      key={social.label}
                      href={social.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={social.label}
                      className="flex h-11 w-11 items-center justify-center rounded-md border border-slate-800 text-lg text-slate-400 transition hover:border-slate-700 hover:bg-slate-900 hover:text-white"
                    >
                      <i className={`bi bi-${social.icon}`} aria-hidden="true" />
                    </a>
                  ))}
                </div>
              ) : null}
            </div>

            <div>
              <EditableText
                path="footer.navigationTitle"
                value={footer.navigationTitle}
                as="h4"
                className="text-xs font-semibold uppercase tracking-widest text-slate-400"
              >
                {footer.navigationTitle}
              </EditableText>
              <ul className="mt-2 grid grid-cols-2 gap-x-4 text-sm sm:mt-4 sm:block sm:space-y-2.5">
                <li>
                  <Link to={ROUTES.home} className={footerLinkClass}>
                    Início
                  </Link>
                </li>
                <li>
                  <Link to={ROUTES.produtos} className={footerLinkClass}>
                    Produtos
                  </Link>
                </li>
                <li>
                  <Link to={comoFuncionaTo} className={footerLinkClass}>
                    Como funciona
                  </Link>
                </li>
                <li>
                  <Link to={ROUTES.login} className={footerLinkClass}>
                    Minha conta
                  </Link>
                </li>
                <li>
                  <Link to={ROUTES.downloads} className={footerLinkClass}>
                    {/* LOJA-49: mesmo nome do cabeçalho e do h1 de /downloads. */}
                    Meus produtos
                  </Link>
                </li>
              </ul>
            </div>

            <div>
              <EditableText
                path="footer.contactTitle"
                value={footer.contactTitle}
                as="h4"
                className="text-xs font-semibold uppercase tracking-widest text-slate-400"
              >
                {footer.contactTitle}
              </EditableText>
              <ul className="mt-2 text-sm sm:mt-4 sm:space-y-2.5">
                <li>
                  <a
                    href={`mailto:${contactEmail}`}
                    className="flex min-h-[44px] items-center gap-2 text-slate-400 transition hover:text-white sm:min-h-0"
                  >
                    <i className="bi bi-envelope" aria-hidden="true" />
                    {/* break-all: a 768 px a coluna é estreita e o endereço vazava, criando rolagem horizontal. */}
                    <span className="min-w-0 break-all">{contactEmail}</span>
                  </a>
                </li>
                {footer.whatsappUrl ? (
                  <li>
                    <a
                      href={footer.whatsappUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex min-h-[44px] items-center gap-2 text-slate-400 transition hover:text-white sm:min-h-0"
                    >
                      <i className="bi bi-whatsapp" aria-hidden="true" />
                      {footer.whatsappLabel || 'WhatsApp'}
                    </a>
                  </li>
                ) : null}
              </ul>
            </div>
          </div>

          <div className="mt-12 border-t border-slate-800 pt-8">
            <NewsletterSignup source="footer" className="mx-auto max-w-md" />
          </div>

          {/* LOJA-36: slate-500 sobre slate-950 dava ~4,2:1 em texto de 12 px
              (abaixo dos 4,5:1 do WCAG AA); slate-400 passa com folga. */}
          <div className="mt-10 flex flex-col items-center justify-between gap-3 border-t border-slate-800 pt-6 text-xs text-slate-400 sm:flex-row">
            <div className="text-center sm:text-left">
              <EditableText path="footer.copyright" value={footer.copyright} as="p">
                {footer.copyright}
              </EditableText>
              {/* Decreto 7.962/2013: identificação de quem vende, visível em toda página. */}
              <p className="mt-1">
                {SELLER.name} · CNPJ {SELLER.cnpj} · {SELLER.city}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-x-1 sm:gap-x-4 sm:gap-y-1">
              <Link to={ROUTES.privacidade} className={legalLinkClass}>
                Privacidade
              </Link>
              <Link to={ROUTES.termos} className={legalLinkClass}>
                Termos
              </Link>
              <Link to={{ pathname: ROUTES.termos, hash: '#licenca' }} className={legalLinkClass}>
                Licença de uso
              </Link>
              {/* A revogação do consentimento (LGPD art. 8º §5º) só era
                  alcançável lendo a política até o meio. */}
              <Link
                to={{ pathname: ROUTES.privacidade, hash: '#cookies' }}
                className={legalLinkClass}
              >
                Cookies
              </Link>
            </div>
          </div>
        </div>
      </footer>

      <CartDrawer isOpen={cartDrawerOpen} onClose={closeCart} onCheckout={goToCheckout} />
    </div>
  );
}

Shell.propTypes = {
  children: PropTypes.node.isRequired,
  storeContent: PropTypes.object,
};
