import { createRequire } from 'node:module';

import { describe, expect, it } from 'vitest';

// B12 da revisão de 12/12: o release confere no projeto hospedado que
// "Confirm email" está ligado. Aqui só a regra pura — o script em si fala com
// o Supabase e não roda nos testes.

const requireCjs = createRequire(import.meta.url);
const { evaluateAuthSettings, pickEnv } = requireCjs('../check-auth-settings.js');

describe('check-auth-settings · confirmação de e-mail', () => {
  it('passa com mailer_autoconfirm = false (confirmação ligada)', () => {
    expect(evaluateAuthSettings({ mailer_autoconfirm: false, disable_signup: false })).toEqual({
      ok: true,
      problems: [],
    });
  });

  it('barra com a confirmação desligada', () => {
    const result = evaluateAuthSettings({ mailer_autoconfirm: true });
    expect(result.ok).toBe(false);
    expect(result.problems[0]).toMatch(/Confirm email.*DESLIGADO/);
  });

  it.each([[{}], [null], ['texto'], [{ mailer_autoconfirm: 'false' }]])(
    'falha fechada sem o campo booleano: %j',
    (settings) => {
      expect(evaluateAuthSettings(settings).ok).toBe(false);
    },
  );

  it('ignora o marcador "[SENSITIVE]" do vercel pull e usa a próxima variável', () => {
    const env = { VITE_SUPABASE_URL: '[SENSITIVE]', SUPABASE_URL: 'https://x.supabase.co' };
    expect(pickEnv(env, ['VITE_SUPABASE_URL', 'SUPABASE_URL'])).toBe('https://x.supabase.co');
    expect(pickEnv({}, ['VITE_SUPABASE_URL'])).toBe('');
  });
});
