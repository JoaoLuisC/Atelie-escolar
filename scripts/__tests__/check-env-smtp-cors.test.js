import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

// Achados M44 e B5 (revisão 12/12):
//   • SMTP_FROM era só aviso. Com o Resend, SMTP_USER é o literal `resend`, e
//     sem SMTP_FROM o remetente virava `<resend>`: o provedor recusava todo
//     e-mail e o build ficava verde.
//   • CORS_ORIGINS era exigida só em produção, mas lib/express-app.js recusa
//     subir sem ela também em PREVIEW: o build passava e todo /api/* dava 500.
// O script roda num subprocesso, com ambiente controlado e diretório vazio
// (nenhum .env do desenvolvedor entra no teste).

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(HERE, '..', 'check-env.js');
const EMPTY_DIR = mkdtempSync(path.join(tmpdir(), 'check-env-smtp-'));

const SEGREDO = 'segredo-de-teste-com-mais-de-trinta-e-dois-caracteres-0123';

function run(appEnv, overrides = {}) {
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    APP_ENV: appEnv,
    SUPABASE_URL: 'https://projeto.supabase.co',
    SUPABASE_ANON_KEY: 'chave-anon-de-teste',
    SUPABASE_SERVICE_ROLE_KEY: 'chave-service-de-teste',
    VITE_SUPABASE_URL: 'https://projeto.supabase.co',
    VITE_SUPABASE_ANON_KEY: 'chave-anon-de-teste',
    ADMIN_SESSION_SECRET: SEGREDO,
    ADMIN_2FA_ENC_KEY: SEGREDO,
    CUSTOMER_SESSION_SECRET: SEGREDO,
    WEBHOOK_SECRET: SEGREDO,
    CRON_SECRET: SEGREDO,
    MERCADOPAGO_ACCESS_TOKEN: 'APP_USR-123456',
    APP_URL: 'https://loja.exemplo.com.br',
    CORS_ORIGINS: 'https://loja.exemplo.com.br',
    SMTP_HOST: 'smtp.resend.com',
    SMTP_USER: 'resend',
    SMTP_PASS: 'senha-de-teste',
    SMTP_FROM: '"Ateliê da Escola" <contato@loja.exemplo.com.br>',
    ...overrides,
  };
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete env[key];
  }
  const result = spawnSync(process.execPath, [SCRIPT], { cwd: EMPTY_DIR, env, encoding: 'utf8' });
  return { code: result.status, output: `${result.stdout}${result.stderr}` };
}

afterAll(() => {
  rmSync(EMPTY_DIR, { recursive: true, force: true });
});

describe('check-env · SMTP_FROM (M44)', () => {
  it('produção com tudo certo passa', () => {
    expect(run('production').code).toBe(0);
  });

  it('produção sem SMTP_FROM bloqueia', () => {
    const { code, output } = run('production', { SMTP_FROM: undefined });

    expect(code).toBe(1);
    expect(output).toMatch(/SMTP_FROM — ausente/);
  });

  it('produção com SMTP_FROM sem endereço de e-mail bloqueia', () => {
    const { code, output } = run('production', { SMTP_FROM: 'Ateliê da Escola' });

    expect(code).toBe(1);
    expect(output).toMatch(/SMTP_FROM — deve conter um endereço de e-mail/);
  });

  it('aceita o endereço puro, sem nome', () => {
    expect(run('production', { SMTP_FROM: 'contato@loja.exemplo.com.br' }).code).toBe(0);
  });
});

describe('check-env · CORS_ORIGINS em preview (B5)', () => {
  it('preview sem CORS_ORIGINS bloqueia, como o runtime', () => {
    const { code, output } = run('preview', { CORS_ORIGINS: undefined });

    expect(code).toBe(1);
    expect(output).toMatch(/CORS_ORIGINS — ausente/);
  });

  it('preview com CORS_ORIGINS passa', () => {
    expect(run('preview').code).toBe(0);
  });
});
