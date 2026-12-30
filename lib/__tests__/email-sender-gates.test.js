import { createHash } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  installModuleMock,
  loadHandler,
  resetModuleRegistry,
} from '../../handlers/__tests__/money-path-harness.js';

// ════════════════════════════════════════════════════════════════════
// Portões de `sendEmail` da revisão de 12/12/2026:
//   • G5  — lista de supressão: quem se descadastrou não recebe marketing nem
//           depois que a purga apaga a linha de email_subscribers. Falha de
//           leitura = não envia.
//   • M19 — endereço anonimizado pela exclusão de conta não é de ninguém.
//   • M44 — sem remetente com `@`, não tenta enviar (o provedor recusaria
//           tudo) e diz por quê.
// O SMTP e o Supabase são falsos; o que está sob teste é a decisão.
// ════════════════════════════════════════════════════════════════════

let suprimidos;
let falhaNaSupressao;
let sendMail;
let logs;

function hash(email) {
  return createHash('sha256').update(email.trim().toLowerCase(), 'utf8').digest('hex');
}

beforeEach(() => {
  resetModuleRegistry();
  vi.stubEnv('SMTP_HOST', 'smtp.exemplo.test');
  vi.stubEnv('SMTP_USER', 'resend');
  vi.stubEnv('SMTP_PASS', 'senha');
  vi.stubEnv('SMTP_FROM', '"Ateliê da Escola" <contato@loja.exemplo>');
  suprimidos = new Set();
  falhaNaSupressao = false;
  logs = [];

  installModuleMock('../../lib/supabase', {
    getSupabaseConfig: () => ({
      url: 'https://projeto-teste.supabase.co',
      anonKey: 'anon',
      serviceRoleKey: 'service',
    }),
    serviceRoleHelpers: {
      getTableRow: vi.fn(async (tabela, options) => {
        if (tabela === 'email_suppressions') {
          if (falhaNaSupressao) throw new Error('falha simulada');
          const valor = options.filters[0].value;
          return suprimidos.has(valor) ? { email_hash: valor } : null;
        }
        return null;
      }),
      insertIntoTable: vi.fn(async (tabela, linha) => {
        logs.push(linha);
        return [{ id: logs.length, ...linha }];
      }),
      updateTable: vi.fn(async () => []),
      deleteFromTable: vi.fn(async () => []),
      upsertIntoTable: vi.fn(async () => []),
    },
  });

  sendMail = vi.fn(async () => ({}));
  installModuleMock('nodemailer', {
    createTransport: (options) => ({ options, sendMail, close: () => {} }),
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetModuleRegistry();
  vi.restoreAllMocks();
});

const carregar = () => loadHandler('../../lib/email-sender.js');

const marketing = (to) => ({
  to,
  subject: 'Seu carrinho',
  html: '<p>Oi</p>',
  kind: 'abandoned_cart_1h',
  entityId: 'cart-1',
  unsubscribeToken: 'tok',
});

describe('lista de supressão (G5)', () => {
  it('endereço na lista não recebe marketing', async () => {
    suprimidos.add(hash('saiu@exemplo.com'));

    const resultado = await carregar().sendEmail(marketing(' Saiu@Exemplo.com '));

    expect(resultado).toMatchObject({ sent: false, reason: 'suppressed' });
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('não conseguir consultar a lista = não envia (falha fechada)', async () => {
    falhaNaSupressao = true;

    const resultado = await carregar().sendEmail(marketing('alguem@exemplo.com'));

    expect(resultado).toMatchObject({ sent: false, reason: 'suppression_lookup_failed' });
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('e-mail transacional não passa pela lista (confirmação de pedido sempre sai)', async () => {
    suprimidos.add(hash('saiu@exemplo.com'));

    const resultado = await carregar().sendEmail({
      to: 'saiu@exemplo.com',
      subject: 'Pedido aprovado',
      html: '<p>Baixe</p>',
      kind: 'order_confirmation',
      entityId: 'ord-1',
    });

    expect(resultado).toEqual({ sent: true });
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it('fora da lista, o marketing sai', async () => {
    expect(await carregar().sendEmail(marketing('fica@exemplo.com'))).toEqual({ sent: true });
  });
});

describe('endereço anonimizado (M19)', () => {
  it('não envia para deleted-…@anonimizado.local, nem transacional', async () => {
    const resultado = await carregar().sendEmail({
      to: 'deleted-abc@anonimizado.local',
      subject: 'x',
      html: '<p>x</p>',
      kind: 'order_confirmation',
    });

    expect(resultado).toMatchObject({ sent: false, reason: 'anonymized_recipient' });
    expect(sendMail).not.toHaveBeenCalled();
  });
});

describe('remetente (M44)', () => {
  it('usa SMTP_FROM', async () => {
    await carregar().sendEmail(marketing('a@exemplo.com'));

    expect(sendMail.mock.calls[0][0].from).toBe('"Ateliê da Escola" <contato@loja.exemplo>');
  });

  it('SMTP_USER entra como reserva só se for um e-mail', () => {
    vi.stubEnv('SMTP_FROM', '');
    vi.stubEnv('SMTP_USER', 'envios@loja.exemplo');
    expect(carregar().getFromAddress()).toBe('"Profª Marcia Cardoso" <envios@loja.exemplo>');

    vi.stubEnv('SMTP_USER', 'resend');
    expect(carregar().getFromAddress()).toBeNull();
  });

  it('sem remetente utilizável, não tenta enviar e registra o motivo', async () => {
    // Com o Resend, SMTP_USER é o literal `resend`: o remetente virava
    // `<resend>` e o provedor recusava tudo, em silêncio.
    vi.stubEnv('SMTP_FROM', '');

    const resultado = await carregar().sendEmail({
      to: 'cliente@exemplo.com',
      subject: 'Pedido aprovado',
      html: '<p>Baixe</p>',
      kind: 'order_confirmation',
      entityId: 'ord-1',
    });

    expect(resultado).toMatchObject({ sent: false, reason: 'smtp_from_invalid' });
    expect(sendMail).not.toHaveBeenCalled();
    expect(logs).toEqual([
      expect.objectContaining({ status: 'skipped', error: 'smtp_from_invalid' }),
    ]);
  });
});
