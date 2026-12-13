const {
  getSupabaseConfig,
  serviceRoleHelpers: { getTableRow, listTableRows },
} = require('../lib/supabase');
const { getCustomerSessionFromRequest } = require('../lib/customer-session');
const { getAdminClient } = require('../services/supabase-auth');
const { recordSecurityEvent, extractClientIp } = require('../lib/security-logger');
const { enforceRateLimit, RATE_LIMITS } = require('../lib/rate-limit');
const { ERROR_CODES, fail, guardMethod, ok } = require('../lib/http');
const { createLogger } = require('../lib/logger');

const log = createLogger('me-export-data');

// ════════════════════════════════════════════════════════════════════
// LGPD art. 18, V — portabilidade/acesso aos próprios dados.
//
// O direito de exclusão já existia (`me-delete-account`); o de ACESSO não. A
// pessoa não tinha como ver o que a loja guarda sobre ela sem pedir por
// e-mail e alguém montar à mão — que é o processo que a lei chama de não
// facilitado.
//
// ── A ÂNCORA É `customer_id`, NUNCA O E-MAIL ────────────────────────
// Mesma disciplina de `customer-orders.js`, e pelo mesmo motivo medido lá: o
// e-mail é atributo autodeclarado, e com "Confirm email" OFF qualquer um se
// cadastra com o endereço da vítima. O escopo aqui é `orders.customer_id =
// uid da sessão`, com o uid confirmado contra `auth.users` — e o e-mail usado
// SOMENTE onde a tabela não tem outra chave (newsletter e carrinho
// abandonado), depois de conferido em `auth.users`.
//
// Como este handler usa `serviceRoleHelpers` (bypassa RLS por desenho), a
// policy corrigida do banco não o alcança: o escopo tem que ser correto AQUI.
// Um erro de filtro neste arquivo é vazamento em massa, não bug de tela.
//
// ── O QUE NÃO ENTRA, E POR QUÊ ──────────────────────────────────────
//   • O VALOR do token de download. Ele não é dado pessoal da titular — é
//     credencial que nós emitimos, de uso único, que abre o arquivo pago. Um
//     JSON exportado circula por e-mail e Drive; token vivo dentro dele vira
//     link de download vazado. Vão o produto, a validade e se já foi usado,
//     que é a informação. O link em si continua saindo por /downloads.
//   • `analytics_events` de NAVEGAÇÃO e `page_views`. São chaveados por
//     `session_id` do navegador, que não está ligado à identidade no servidor
//     — para devolver "os eventos dela" seria preciso primeiro CRIAR essa
//     ligação, ou seja, produzir dado pessoal novo para cumprir um pedido de
//     acesso. Os eventos ligados a um PEDIDO dela (`order_id`) entram, dentro
//     de cada pedido (achado M22: o texto antigo dizia que não havia ligação
//     nenhuma, e havia).
//   • O valor do token em `download_logs`. Os registros de download entram
//     (IP, navegador e data): são a prova que a loja usa numa devolução.
//   • `security_events`. Registram tentativa de ataque por IP; entregá-los sob
//     demanda a quem pede conta o que a detecção enxerga.
// ════════════════════════════════════════════════════════════════════

const VERSAO_DO_FORMATO = '1';

/**
 * Identidade autoritativa do titular, lida de `auth.users` pelo uid.
 *
 * O cookie é assinado por nós — não é forjável — mas carrega uma CÓPIA do
 * e-mail feita no login. Numa operação que devolve o dossiê da pessoa, o que
 * vale é o estado atual, e o e-mail confirmado é a única evidência que o
 * Supabase produz de que aquele endereço pertence a este uid.
 */
async function resolveIdentidade(uid) {
  const admin = getAdminClient();
  if (!admin) return null;

  const { data, error } = await admin.auth.admin.getUserById(uid);
  const user = data?.user;
  if (error || !user?.id || String(user.id) !== String(uid)) return null;
  if (!user.email_confirmed_at) return null;

  return {
    uid: String(user.id),
    email: String(user.email || '')
      .trim()
      .toLowerCase(),
    nome: user.user_metadata?.name || user.user_metadata?.full_name || null,
    contaCriadaEm: user.created_at || null,
  };
}

/**
 * Pedidos do titular, com tudo o que a loja guarda ligado a cada um.
 *
 * Achado M22: o select antigo trazia só códigos, status e valores. Faltavam
 * os dados do comprador gravados no pedido (nome, e-mail, CPF, telefone), a
 * atribuição de marketing, o aceite dos termos de download, os registros de
 * download (IP e navegador, usados contra a cliente numa devolução) e os
 * eventos de analytics ligados ao pedido.
 *
 * @returns {Promise<{ lista: object[], codigoPorId: Map<string, string> }>}
 */
async function montarPedidos(uid) {
  const pedidos = await listTableRows('orders', {
    select:
      'id,order_code,status,payment_status,total_amount,discount_amount,coupon_code,created_at,completed_at,customer_name,customer_email,customer_cpf,customer_phone,attribution_data,download_terms_accepted_at',
    filters: [{ column: 'customer_id', value: uid }],
    orderBy: 'created_at',
    ascending: false,
  });

  const codigoPorId = new Map(pedidos.map((pedido) => [String(pedido.id), pedido.order_code]));
  if (pedidos.length === 0) return { lista: [], codigoPorId };

  const ids = pedidos.map((pedido) => pedido.id);
  const doPedido = { column: 'order_id', operator: 'in', value: `(${ids.join(',')})` };
  const [itens, tokens, registrosDeDownload, eventos] = await Promise.all([
    listTableRows('order_items', {
      select: 'order_id,product_id,product_name,unit_price,quantity',
      filters: [doPedido],
    }),
    listTableRows('download_tokens', {
      select: 'order_id,product_id,product_name,used,used_at,expires_at,created_at',
      filters: [doPedido],
    }),
    // Sem a coluna `token` — ver a nota no topo.
    listTableRows('download_logs', {
      select: 'order_id,product_id,ip_address,user_agent,downloaded_at',
      filters: [doPedido],
      orderBy: 'downloaded_at',
      ascending: true,
    }),
    listTableRows('analytics_events', {
      select: 'order_id,event_name,properties,source,created_at',
      filters: [doPedido],
      orderBy: 'created_at',
      ascending: true,
    }),
  ]);

  const porPedido = (linhas, id) => linhas.filter((linha) => String(linha.order_id) === String(id));
  const nomeDoProduto = new Map(
    [...itens, ...tokens].map((linha) => [String(linha.product_id), linha.product_name]),
  );

  const lista = pedidos.map((pedido) => ({
    codigo: pedido.order_code,
    status: pedido.status,
    statusPagamento: pedido.payment_status,
    total: Number(pedido.total_amount || 0),
    desconto: Number(pedido.discount_amount || 0),
    cupom: pedido.coupon_code || null,
    criadoEm: pedido.created_at,
    concluidoEm: pedido.completed_at,
    comprador: {
      nome: pedido.customer_name || null,
      email: pedido.customer_email || null,
      cpf: pedido.customer_cpf || null,
      telefone: pedido.customer_phone || null,
    },
    atribuicao: pedido.attribution_data || {},
    termosDeDownloadAceitosEm: pedido.download_terms_accepted_at || null,
    itens: porPedido(itens, pedido.id).map((item) => ({
      produto: item.product_name,
      precoUnitario: Number(item.unit_price || 0),
      quantidade: item.quantity,
    })),
    // Sem o valor do token — ver a nota no topo.
    downloads: porPedido(tokens, pedido.id).map((token) => ({
      produto: token.product_name,
      emitidoEm: token.created_at,
      expiraEm: token.expires_at,
      jaUtilizado: token.used === true,
      utilizadoEm: token.used_at || null,
    })),
    registrosDeDownload: porPedido(registrosDeDownload, pedido.id).map((registro) => ({
      produto: nomeDoProduto.get(String(registro.product_id)) || null,
      ip: registro.ip_address || '',
      navegador: registro.user_agent || '',
      baixadoEm: registro.downloaded_at,
    })),
    eventos: porPedido(eventos, pedido.id).map((evento) => ({
      evento: evento.event_name,
      propriedades: evento.properties || {},
      origem: evento.source || '',
      em: evento.created_at,
    })),
  }));

  return { lista, codigoPorId };
}

async function montarNewsletter(email) {
  const inscricao = await getTableRow('email_subscribers', {
    select: 'email,confirmed,confirmed_at,unsubscribed_at,created_at,source,attribution_data',
    filters: [{ column: 'email', value: email }],
  });

  if (!inscricao) return null;

  return {
    email: inscricao.email,
    confirmada: inscricao.confirmed === true,
    confirmadaEm: inscricao.confirmed_at || null,
    descadastradaEm: inscricao.unsubscribed_at || null,
    inscritaEm: inscricao.created_at,
    origem: inscricao.source || null,
    atribuicao: inscricao.attribution_data || {},
  };
}

async function montarCarrinhos(email) {
  const carrinhos = await listTableRows('abandoned_carts', {
    select:
      'items,total_amount,recovered_at,reminder_sent_at,created_at,updated_at,attribution_data',
    filters: [{ column: 'email', value: email }],
    orderBy: 'updated_at',
    ascending: false,
  });

  return carrinhos.map((carrinho) => ({
    itens: Array.isArray(carrinho.items) ? carrinho.items : [],
    total: Number(carrinho.total_amount || 0),
    recuperadoEm: carrinho.recovered_at || null,
    lembreteEnviadoEm: carrinho.reminder_sent_at || null,
    criadoEm: carrinho.created_at,
    atualizadoEm: carrinho.updated_at,
    atribuicao: carrinho.attribution_data || {},
  }));
}

/** E-mails que a loja mandou para o endereço da conta: tipo, situação e data. */
async function montarEmailsEnviados(email) {
  const envios = await listTableRows('email_sent_log', {
    select: 'kind,status,sent_at,created_at',
    filters: [{ column: 'email', value: email }],
    orderBy: 'created_at',
    ascending: false,
  });

  return envios.map((envio) => ({
    tipo: envio.kind,
    situacao: envio.status,
    enviadoEm: envio.sent_at || null,
    registradoEm: envio.created_at,
  }));
}

async function montarPerfil(uid) {
  return getTableRow('profiles', {
    select: 'display_name,created_at,updated_at',
    filters: [{ column: 'id', value: uid }],
  });
}

async function montarDevolucoes(uid) {
  const solicitacoes = await listTableRows('refund_requests', {
    select:
      'order_id,reason,reason_category,flow,first_download_at,download_count,phone,status,admin_response,created_at,updated_at',
    filters: [{ column: 'customer_id', value: uid }],
    orderBy: 'created_at',
    ascending: false,
  });
  // Fluxo, categoria e a prova de download (quando baixou pela primeira vez e
  // quantas vezes) são dados DA PESSOA gravados no pedido de devolução: pesam
  // na decisão da loja, então a titular tem direito de vê-los.
  return solicitacoes.map((item) => ({
    // O id interno do pedido não diz nada à pessoa; quem chama troca pelo
    // código do pedido (achado M22).
    pedidoId: item.order_id,
    motivo: item.reason || '',
    motivoCategoria: item.reason_category || '',
    fluxo: item.flow || '',
    telefone: item.phone || '',
    situacao: item.status,
    respostaDaLoja: item.admin_response || '',
    primeiroDownloadEm: item.first_download_at || null,
    downloads: Number(item.download_count || 0),
    criadaEm: item.created_at,
    atualizadaEm: item.updated_at,
  }));
}

module.exports = async function meExportDataHandler(req, res) {
  // Ordem da regra A3: método → rate limit → autenticação → try.
  if (guardMethod(req, res, ['GET'])) return;

  const gate = await enforceRateLimit(req, res, RATE_LIMITS.meExportData);
  if (gate.blocked) return;

  // A resposta é o dossiê inteiro da pessoa: não pode ficar em cache de
  // proxy, de CDN nem do navegador de um computador compartilhado.
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Referrer-Policy', 'no-referrer');

  try {
    if (!getSupabaseConfig()) {
      return fail(res, {
        status: 500,
        code: ERROR_CODES.INTERNAL_ERROR,
        message: 'Supabase não configurado.',
      });
    }

    const sessao = getCustomerSessionFromRequest(req);
    if (!sessao?.uid) {
      return fail(res, {
        status: 401,
        code: ERROR_CODES.CUSTOMER_SESSION_INVALID,
        message: 'Faça login para exportar seus dados.',
      });
    }

    const identidade = await resolveIdentidade(sessao.uid);
    if (!identidade) {
      return fail(res, {
        status: 401,
        code: ERROR_CODES.CUSTOMER_SESSION_INVALID,
        message: 'Não foi possível confirmar sua identidade. Faça login novamente.',
      });
    }

    const [
      { lista: pedidos, codigoPorId },
      newsletter,
      carrinhos,
      perfil,
      devolucoesBrutas,
      emailsEnviados,
    ] = await Promise.all([
      montarPedidos(identidade.uid),
      montarNewsletter(identidade.email),
      montarCarrinhos(identidade.email),
      montarPerfil(identidade.uid),
      montarDevolucoes(identidade.uid),
      montarEmailsEnviados(identidade.email),
    ]);
    const devolucoes = devolucoesBrutas.map(({ pedidoId, ...item }) => ({
      pedido: codigoPorId.get(String(pedidoId)) || null,
      ...item,
    }));

    // Rastro de que o acesso aconteceu — sem PII no evento, só o fato.
    await recordSecurityEvent({
      eventName: 'customer_data_exported',
      severity: 'info',
      ip: extractClientIp(req),
      userAgent: req.headers?.['user-agent'],
      properties: { orders: pedidos.length, carts: carrinhos.length },
    }).catch(() => {});

    return ok(res, {
      formato: VERSAO_DO_FORMATO,
      geradoEm: new Date().toISOString(),
      titular: {
        email: identidade.email,
        nome: perfil?.display_name || identidade.nome,
        contaCriadaEm: identidade.contaCriadaEm,
      },
      pedidos,
      solicitacoesDeDevolucao: devolucoes,
      newsletter,
      carrinhosAbandonados: carrinhos,
      emailsEnviados,
      // O que fica de fora vai DENTRO do arquivo, não só no código: um export
      // silencioso sobre suas próprias omissões é pior que um export honesto
      // sobre elas.
      naoIncluido: {
        tokensDeDownload:
          'O valor do link é credencial de uso único, não dado pessoal. Produto, validade, uso e os registros de download (IP, navegador e data) aparecem em cada pedido; o link continua em /downloads.',
        analytics:
          'Os eventos ligados aos seus pedidos aparecem em cada pedido. Os demais eventos de navegação são guardados só pelo identificador de sessão do navegador, sem ligação com sua identidade no servidor.',
        seguranca: 'Registros de segurança são tratados por IP e não são ligados à sua conta.',
      },
    });
  } catch (error) {
    log.error('handler_failed', { reason: error.message });
    return fail(res, {
      status: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      message: 'Não foi possível exportar seus dados agora. Tente novamente.',
    });
  }
};
