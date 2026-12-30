import { useContext, useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { StoreLogo } from './StoreLogo';
import { StoreContentContext, StoreContentReadyContext } from './store-content-context';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { CartContext } from '../providers/CartProvider';
import { useToast } from '../hooks/useToast';
import { CartDrawer } from './CartDrawer';
import { ROUTES } from '../constants/routes';
import { SELLER } from '../constants/seller';
import { DEFAULT_HOME_CONTENT, mergeHomeContent, stripHighlights } from '../constants/home-content';
import { fetchStoreSettings } from '../services/store-settings';
import { EditableText } from './EditableText';

// Links da barra no computador: botões roxos arredondados, com ícone (o ícone
// só aparece do `xl` para cima, onde há largura). `size` vem de NAV_SIZES. A
// página atual fica num roxo mais escuro; a "sombra" de baixo dá o relevo.
const NAV_PILL =
  'inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl font-rounded font-bold text-white transition';
const NAV_LINK_IDLE = 'bg-brand-700 shadow-[0_2px_0_#5e2da0] hover:bg-brand-800';
const NAV_LINK_ACTIVE = 'bg-brand-900 shadow-[0_2px_0_#2e1065]';
// "Entrar" (ou o nome de quem entrou): texto roxo, sem fundo, como no modelo.
const NAV_ACCOUNT_IDLE = 'text-brand-800 hover:bg-brand-100';
const NAV_ACCOUNT_ACTIVE = 'bg-brand-100 text-brand-900';
const NAV_ICON = 'hidden xl:inline';

function navLinkClass(size) {
  return ({ isActive }) => `${NAV_PILL} ${size} ${isActive ? NAV_LINK_ACTIVE : NAV_LINK_IDLE}`;
}

function staticLinkClass(size) {
  return `${NAV_PILL} ${size} ${NAV_LINK_IDLE}`;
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

/** "@perfil" a partir do link do Instagram; vazio quando não dá para ler. */
function instagramHandleFromUrl(url) {
  const match = /instagram\.com\/([A-Za-z0-9._]+)/i.exec(String(url || ''));
  return match ? `@${match[1]}` : '';
}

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
    vars: '[--nav-h:56px] lg:[--nav-h:60px]',
    top: 'pt-2',
    bar: 'h-12 lg:h-[52px]',
    logo: 'h-7 lg:h-9',
    logoFull: 'h-9 lg:h-10',
    text: 'text-sm lg:text-base',
    link: 'min-h-[34px] px-2.5 text-[13px]',
    button: 'h-10 w-10',
    iconSize: 'text-lg',
    divider: 'h-7',
  },
  medium: {
    vars: '[--nav-h:60px] lg:[--nav-h:70px]',
    top: 'pt-2 lg:pt-2.5',
    bar: 'h-[52px] lg:h-[60px]',
    logo: 'h-8 lg:h-10',
    logoFull: 'h-10 lg:h-12',
    text: 'text-base',
    link: 'min-h-[36px] px-2.5 text-[13px] xl:px-3',
    button: 'h-11 w-11',
    iconSize: 'text-xl',
    divider: 'h-8',
  },
  large: {
    vars: '[--nav-h:64px] lg:[--nav-h:80px]',
    top: 'pt-2 lg:pt-3',
    bar: 'h-14 lg:h-[68px]',
    logo: 'h-9 lg:h-11',
    logoFull: 'h-11 lg:h-14',
    text: 'text-base xl:text-lg',
    link: 'min-h-[36px] px-2.5 text-[13px] xl:min-h-[38px] xl:px-3.5 xl:text-sm',
    button: 'h-11 w-11',
    iconSize: 'text-xl',
    divider: 'h-9',
  },
};

// Logo redondo da loja, à esquerda do nome na barra do topo. Uma imagem
// enviada no painel ("Página da loja") entra no lugar dele.
// A barra é um cartão branco arredondado que flutua sobre a página; o redondo
// fica inteiro dentro dele (`logoFull`). A imagem enviada usa `logo`.
// `vars` publica a altura total da barra em `--nav-h`: o banner da home sobe
// esse tanto para o fundo dele aparecer por trás do cartão.
const DEFAULT_NAV_LOGO = '/logo-loja.webp';

/**
 * Logo do rodapé: a imagem enviada no painel ou a logo redonda da loja. Na barra do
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
  return <StoreLogo size={size} />;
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
  // "Profª Marcia Cardoso" sai em duas linhas (título em cima, nome embaixo);
  // um nome de uma ou duas palavras fica numa linha só.
  const brandWords = brandName.split(/\s+/);
  const brandFirstLine = brandWords.length >= 3 ? brandWords[0] : '';
  const brandSecondLine = brandFirstLine ? brandWords.slice(1).join(' ') : brandName;
  const brandReady = Boolean(previewContent) || settingsReady;
  const contactEmail = footer.contactEmail || CONTACT_EMAIL;
  const instagramHandle = instagramHandleFromUrl(footer.instagramUrl);
  const socialLinks = [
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
    <div className={`flex min-h-screen flex-col bg-slate-50 text-slate-900 ${navSize.vars}`}>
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
        className={`pointer-events-none sticky top-0 z-30 px-3 lg:px-6 ${navSize.top}`}
      >
        <div className="pointer-events-auto mx-auto max-w-6xl overflow-hidden rounded-2xl bg-white/80 shadow-[0_12px_28px_-14px_rgba(70,33,122,0.5)] backdrop-blur-md lg:rounded-3xl">
          <div
            className={`flex items-center justify-between gap-2 pl-2 pr-1.5 lg:gap-3 lg:pl-2.5 lg:pr-4 ${navSize.bar}`}
          >
            <Link
              to={ROUTES.home}
              aria-label={showBrandName ? undefined : brandName}
              className="flex min-h-[44px] min-w-0 items-center gap-2 lg:gap-2.5"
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
                  className={`min-w-0 font-rounded ${navSize.text} font-extrabold leading-[1.12] text-brand-800 ${brandReady ? '' : 'invisible'}`}
                >
                  {brandFirstLine ? <>{brandFirstLine} </> : null}
                  <span className={brandFirstLine ? 'block' : undefined}>{brandSecondLine}</span>
                </EditableText>
              ) : null}
            </Link>

            <span
              aria-hidden="true"
              className={`hidden w-0.5 shrink-0 rounded-full bg-brand-800 xl:block ${navSize.divider}`}
            />

            <ul className="hidden min-w-0 flex-1 items-center justify-center gap-1.5 lg:flex xl:gap-2">
              <li>
                <NavLink to={ROUTES.home} end className={desktopLinkClass}>
                  <i className={`bi bi-house-fill ${NAV_ICON}`} aria-hidden="true" /> Início
                </NavLink>
              </li>
              <li>
                <Link to={comoFuncionaTo} className={desktopStaticLinkClass}>
                  <i className={`bi bi-gear-fill ${NAV_ICON}`} aria-hidden="true" /> Como Funciona
                </Link>
              </li>
              <li>
                <Link to={contatoTo} className={desktopStaticLinkClass}>
                  <i className={`bi bi-envelope-fill ${NAV_ICON}`} aria-hidden="true" /> Contato
                </Link>
              </li>
              <li>
                <NavLink to={ROUTES.produtos} className={desktopLinkClass}>
                  <i className={`bi bi-cart-fill ${NAV_ICON}`} aria-hidden="true" /> Produtos
                </NavLink>
              </li>
              {customerSession?.email && !isAdminRole ? (
                <li>
                  <NavLink to={ROUTES.downloads} className={desktopLinkClass}>
                    <i className={`bi bi-bag-heart ${NAV_ICON}`} aria-hidden="true" /> Meus produtos
                  </NavLink>
                </li>
              ) : null}
              {isAdminRole ? (
                <li>
                  <NavLink
                    to={ROUTES.admin}
                    className={({ isActive }) =>
                      `inline-flex items-center gap-1.5 whitespace-nowrap rounded-2xl font-rounded font-bold transition ${navSize.link} ${
                        isActive
                          ? 'bg-amber-200 text-amber-900'
                          : 'bg-amber-100 text-amber-800 hover:bg-amber-200'
                      }`
                    }
                  >
                    <i className="bi bi-shield-lock" /> Painel admin
                  </NavLink>
                </li>
              ) : null}
            </ul>

            <span
              aria-hidden="true"
              className={`hidden w-0.5 shrink-0 rounded-full bg-brand-800 xl:block ${navSize.divider}`}
            />

            <div className="flex items-center gap-1">
              {/* CROSS-15: o carrinho ficava escondido para o perfil admin, mas o
                "Adicionar" dos cards continuava gravando itens — sem caminho
                para vê-los ou removê-los. O botão agora existe para todos. */}
              {/* Segunda chamada, para quem já comprou e ainda não entrou: leva
                  direto aos arquivos. Logada, a cliente já tem "Meus produtos"
                  entre os links do meio. */}
              {customerSession?.email ? null : (
                <Link
                  to={ROUTES.downloads}
                  aria-label="Já comprei: baixar meus produtos"
                  className={`hidden items-center gap-1.5 whitespace-nowrap rounded-2xl border-2 border-brand-600 bg-white font-rounded font-extrabold text-brand-800 transition hover:bg-brand-50 lg:inline-flex ${navSize.link}`}
                >
                  <i className="bi bi-download" aria-hidden="true" />
                  <span className="hidden xl:inline">Meus produtos</span>
                </Link>
              )}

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
                className={`relative inline-flex items-center justify-center rounded-2xl text-brand-800 transition hover:bg-brand-100 ${navSize.button}`}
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
                  `hidden lg:inline-flex items-center gap-2 whitespace-nowrap rounded-2xl font-rounded font-extrabold transition ${navSize.link} ${
                    isActive ? NAV_ACCOUNT_ACTIVE : NAV_ACCOUNT_IDLE
                  }`
                }
              >
                <i className="bi bi-person-fill text-[1.4em]" aria-hidden="true" />{' '}
                {customerSession?.email
                  ? customerSession.name?.trim().split(/\s+/)[0] || customerSession.email
                  : 'Entrar'}
              </NavLink>

              {customerSession?.email ? (
                <button
                  type="button"
                  onClick={handleCustomerLogout}
                  className={`hidden lg:inline-flex items-center gap-1.5 whitespace-nowrap rounded-2xl bg-rose-50 font-rounded font-bold text-rose-700 transition hover:bg-rose-100 ${navSize.link}`}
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
                className={`inline-flex items-center justify-center rounded-2xl text-brand-800 hover:bg-brand-100 lg:hidden ${navSize.button}`}
              >
                <i
                  className={`bi ${navSize.iconSize} ${mobileMenuOpen ? 'bi-x-lg' : 'bi-list'}`}
                  aria-hidden="true"
                />
              </button>
            </div>
          </div>

          {mobileMenuOpen ? (
            <div id="menu-mobile" className="border-t border-slate-200/70 lg:hidden">
              <ul className="flex flex-col gap-1 px-4 py-3">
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
                {customerSession?.email ? null : (
                  <li>
                    <NavLink
                      to={ROUTES.downloads}
                      onClick={() => setMobileMenuOpen(false)}
                      className={mobileNavLinkClass}
                    >
                      <i className="bi bi-download" aria-hidden="true" /> Já comprei: baixar meus
                      produtos
                    </NavLink>
                  </li>
                )}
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
        </div>
      </nav>

      <main id="conteudo" tabIndex={-1} className="flex-1 focus:outline-none">
        <StoreContentContext.Provider value={storeContent}>
          <StoreContentReadyContext.Provider value={brandReady}>
            {children}
          </StoreContentReadyContext.Provider>
        </StoreContentContext.Provider>
      </main>

      <footer id="contato" className="border-t border-slate-800 bg-slate-950 text-slate-300">
        <div className="mx-auto max-w-6xl px-4 pb-6 pt-7 sm:py-9 lg:px-6">
          <div className="grid grid-cols-2 gap-x-6 gap-y-5 md:grid-cols-4 md:gap-8">
            <div className="col-span-2 md:pr-8">
              <Link to={ROUTES.home} className="inline-flex min-h-[44px] items-center gap-2.5">
                {footerLogoUrl ? (
                  <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-white">
                    <BrandLogo url={footerLogoUrl} size={30} />
                  </span>
                ) : (
                  <BrandLogo size={44} />
                )}
                {/* O mesmo nome da barra do topo, na mesma letra e quebra de linha. */}
                <EditableText
                  path="navigation.title"
                  value={navigation.title}
                  className={`min-w-0 font-rounded text-base font-extrabold leading-[1.12] text-white lg:text-lg ${brandReady ? '' : 'invisible'}`}
                >
                  {brandFirstLine ? <>{brandFirstLine} </> : null}
                  <span className={brandFirstLine ? 'block' : undefined}>{brandSecondLine}</span>
                </EditableText>
              </Link>
              <EditableText
                path="footer.description"
                value={footer.description}
                as="p"
                className="mt-2 max-w-md text-[13px] leading-relaxed text-slate-400 sm:mt-3 sm:text-sm"
              >
                {footer.description}
              </EditableText>
              {socialLinks.length ? (
                <div className="mt-3 flex gap-2">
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

            <div className="col-span-2 md:col-span-1">
              <EditableText
                path="footer.navigationTitle"
                value={footer.navigationTitle}
                as="h4"
                className="text-xs font-semibold uppercase tracking-widest text-slate-400"
              >
                {footer.navigationTitle}
              </EditableText>
              <ul className="mt-1 grid grid-cols-2 gap-x-4 text-sm sm:mt-3 sm:block sm:space-y-2">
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

            <div className="col-span-2 md:col-span-1">
              <EditableText
                path="footer.contactTitle"
                value={footer.contactTitle}
                as="h4"
                className="text-xs font-semibold uppercase tracking-widest text-slate-400"
              >
                {footer.contactTitle}
              </EditableText>
              <ul className="mt-2 flex flex-wrap items-center gap-x-5 text-sm sm:mt-3 sm:block sm:space-y-2">
                {footer.instagramUrl ? (
                  <li className="sm:mb-3">
                    <a
                      href={footer.instagramUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Instagram ${instagramHandle}`.trim()}
                      className="inline-flex min-h-[44px] max-w-full items-center gap-2 rounded-full bg-gradient-to-r from-[#f9ce34] via-[#ee2a7b] to-[#6228d7] px-4 text-sm font-semibold text-white shadow-[0_6px_16px_-8px_rgba(238,42,123,0.9)] transition hover:brightness-110"
                    >
                      <i className="bi bi-instagram text-lg" aria-hidden="true" />
                      <span className="min-w-0 truncate">{instagramHandle || 'Instagram'}</span>
                    </a>
                  </li>
                ) : null}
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

          {/* LOJA-36: slate-500 sobre slate-950 dava ~4,2:1 em texto de 12 px
              (abaixo dos 4,5:1 do WCAG AA); slate-400 passa com folga. */}
          <div className="mt-5 flex flex-col items-center justify-between gap-1 border-t border-slate-800 pt-4 text-xs text-slate-400 sm:mt-7 sm:flex-row sm:gap-3 sm:pt-5">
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
