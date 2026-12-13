import PropTypes from 'prop-types';
import { useState } from 'react';
import { subscribeToNewsletter } from '../services/newsletter';
import { getAttributionPayload } from '../utils/analytics';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Form de inscrição na newsletter (Fase 3 / regra D1 — double opt-in).
 *
 * UI minimalista para footer do Shell. Após submit, exibe mensagem
 * inline pedindo para confirmar o email — não navega.
 *
 * O backend (/api/subscribe) só responde sucesso quando o e-mail de
 * confirmação saiu (ou já tinha saído há pouco, `alreadySent`); se o envio
 * falhar, devolve erro e a tela mostra a mensagem dele.
 */
export function NewsletterSignup({ source = 'footer', className = '' }) {
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState({ type: 'idle', message: '' });

  async function onSubmit(event) {
    event.preventDefault();
    const trimmed = email.trim().toLowerCase();
    if (!EMAIL_REGEX.test(trimmed)) {
      setStatus({ type: 'error', message: 'Informe um email válido.' });
      return;
    }

    setStatus({ type: 'loading', message: 'Enviando…' });

    try {
      // Regra C2 — ver src/services/newsletter.js.
      const data = await subscribeToNewsletter({
        email: trimmed,
        source,
        attribution: getAttributionPayload(),
      });

      if (!data.ok) {
        setStatus({ type: 'error', message: data.message });
        return;
      }

      let message = 'Confirmação enviada — verifique sua caixa de entrada e clique no link.';
      if (data.alreadyConfirmed) message = 'Você já está inscrito. Obrigada!';
      else if (data.alreadySent) {
        message = 'Já enviamos o link há pouco — confira a caixa de entrada e o spam.';
      }
      setStatus({ type: 'success', message });
      setEmail('');
    } catch (err) {
      setStatus({ type: 'error', message: err.message || 'Erro de conexão.' });
    }
  }

  return (
    <form
      onSubmit={onSubmit}
      aria-label="Inscrever-se na newsletter"
      className={`flex flex-col gap-2 ${className}`}
    >
      <label htmlFor={`newsletter-email-${source}`} className="text-sm font-semibold text-white/80">
        <i className="bi bi-envelope-heart mr-1 text-accent-yellow" aria-hidden="true" />
        Receba dicas + materiais novos no email
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          id={`newsletter-email-${source}`}
          type="email"
          required
          placeholder="seu@email.com"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          disabled={status.type === 'loading' || status.type === 'success'}
          className="min-h-[44px] min-w-0 flex-1 rounded-lg border border-white/20 bg-white/10 px-3 py-2 text-sm text-white placeholder:text-white/50 focus:border-accent-yellow focus:outline-none focus:ring-2 focus:ring-accent-yellow/30"
        />
        <button
          type="submit"
          disabled={status.type === 'loading' || status.type === 'success'}
          className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg bg-accent-yellow px-4 py-2 text-sm font-semibold text-brand-900 transition hover:scale-105 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {status.type === 'loading' ? 'Enviando…' : 'Inscrever'}
        </button>
      </div>
      {status.message ? (
        <p
          role={status.type === 'error' ? 'alert' : 'status'}
          className={`text-xs ${
            status.type === 'error'
              ? 'text-rose-200'
              : status.type === 'success'
                ? 'text-emerald-200'
                : 'text-white/70'
          }`}
        >
          {status.message}
        </p>
      ) : null}
      <p className="text-xs text-white/60">
        Você pode cancelar a qualquer momento — link no rodapé de todos os emails.
      </p>
    </form>
  );
}

NewsletterSignup.propTypes = {
  source: PropTypes.string,
  className: PropTypes.string,
};
