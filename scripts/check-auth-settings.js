/* Confere no projeto Supabase HOSPEDADO que "Confirm email" está ligado.
 *
 * O e-mail confirmado é a única prova de posse que a loja usa: adoção dos
 * pedidos de convidado, cupom restrito a e-mail, exportação e exclusão de
 * dados. Com a confirmação desligada, um cadastro com o e-mail de outra pessoa
 * nasce confirmado e herda tudo isso (B12 da revisão de 12/12). O
 * supabase/config.toml não vai para o projeto hospedado, e o painel pode ser
 * mudado à mão — por isso o release confere o estado real antes de publicar.
 *
 * Lê o endpoint PÚBLICO /auth/v1/settings com a chave anon (nenhum segredo).
 * Usa VITE_SUPABASE_URL/VITE_SUPABASE_ANON_KEY primeiro: no `vercel pull` as
 * variáveis "Sensitive" (SUPABASE_URL, SUPABASE_ANON_KEY) chegam como o texto
 * "[SENSITIVE]", e só as de configuração trazem o valor real.
 *
 * Uso: node --env-file=.vercel/.env.production.local scripts/check-auth-settings.js
 * Sai com código 1 se a confirmação estiver desligada ou se não der para ler.
 * Para corrigir: `node scripts/configure-auth.js` (grava mailer_autoconfirm =
 * false) ou Authentication → Sign In / Providers → Email → "Confirm email".
 */

const SENSITIVE_MARKER = '[SENSITIVE]';

function pickEnv(env, names) {
  for (const name of names) {
    const value = String(env[name] || '').trim();
    if (value && value !== SENSITIVE_MARKER) return value;
  }
  return '';
}

/** Regra pura: o que o /auth/v1/settings precisa dizer. */
function evaluateAuthSettings(settings) {
  if (!settings || typeof settings !== 'object') {
    return { ok: false, problems: ['Resposta do /auth/v1/settings sem JSON válido.'] };
  }
  const problems = [];
  if (settings.mailer_autoconfirm !== false) {
    problems.push(
      `"Confirm email" está DESLIGADO (mailer_autoconfirm = ${JSON.stringify(
        settings.mailer_autoconfirm,
      )}). Qualquer um cadastra o e-mail de outra pessoa já confirmado.`,
    );
  }
  return { ok: problems.length === 0, problems };
}

async function main(env = process.env) {
  const url = pickEnv(env, ['VITE_SUPABASE_URL', 'SUPABASE_URL']).replace(/\/+$/, '');
  const anonKey = pickEnv(env, ['VITE_SUPABASE_ANON_KEY', 'SUPABASE_ANON_KEY']);
  if (!url || !anonKey) {
    console.error('VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY (ou SUPABASE_*) são obrigatórios.');
    return 1;
  }

  const response = await fetch(`${url}/auth/v1/settings`, {
    headers: { apikey: anonKey },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    console.error('Não foi possível ler /auth/v1/settings: HTTP', response.status);
    return 1;
  }
  const result = evaluateAuthSettings(await response.json().catch(() => null));
  if (!result.ok) {
    for (const problem of result.problems) console.error(`✗ ${problem}`);
    console.error('Corrija com scripts/configure-auth.js ou no painel do Supabase.');
    return 1;
  }
  console.log('✓ Supabase Auth exige confirmação de e-mail.');
  return 0;
}

if (require.main === module) {
  main()
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error('Erro:', error.message);
      process.exit(1);
    });
}

module.exports = { evaluateAuthSettings, pickEnv };
