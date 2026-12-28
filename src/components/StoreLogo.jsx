import PropTypes from 'prop-types';

// A logo redonda da loja (public/logo-loja.webp). A coruja roxa continua só nos
// ícones da aba, do celular e da barra de tarefas (public/favicon-*.png,
// apple-touch-icon.png e icon-192/512.png, ligados no index.html e no
// site.webmanifest). Decorativa: o nome da loja vem escrito ao lado.
export function StoreLogo({ size }) {
  return (
    <img
      src="/logo-loja.webp"
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      className="shrink-0 rounded-full"
      style={{ width: size, height: size }}
    />
  );
}

StoreLogo.propTypes = {
  size: PropTypes.number.isRequired,
};
