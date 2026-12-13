const { createAdminResourceHandler } = require('../../lib/admin-resource-handler');
const {
  serviceRoleHelpers: { getTableRow, listTableRows, updateTable },
} = require('../../lib/supabase');
const { ERROR_CODES } = require('../../lib/http');
const { getSellerScope, scopeOrderRows } = require('../../lib/seller-scope');
const { loadDownloadEvidence } = require('../../lib/refund-policy');
const { parse } = require('../../validation');
const { refundRequestUpdateSchema } = require('../../validation/admin.schemas');

// Cada solicitação vai com o fluxo (simple/support), a categoria do motivo e a
// prova de download: o que foi gravado no momento do pedido
// (first_download_at, download_count) e o IP do primeiro download, lido de
// download_logs — a dona da loja decide o reembolso com isso na tela.

// `unique_violation` do Postgres. O índice `refund_requests_one_open_per_order`
// (migration 20261031000000) só admite UMA solicitação fora de
// declined/resolved por pedido: reabrir uma quando já existe outra ativa bate
// nele. O código chega em `error.details.code`, que é o corpo que o PostgREST
// devolve e lib/supabase.js preserva.
const UNIQUE_VIOLATION = '23505';

module.exports = createAdminResourceHandler({
  storeResource: true,
  targetType: 'refund_request',
  errorMessage: {
    GET: 'Erro ao buscar solicitações de devolução.',
    PUT: 'Erro ao salvar a solicitação.',
    default: 'Erro ao buscar solicitações de devolução.',
  },
  loggerName: 'admin-refund-requests',
  handlerName: 'adminRefundRequestsHandler',
  operations: {
    GET: async (req) => {
      const requests = await listTableRows('refund_requests', {
        select:
          'id,order_id,reason,reason_category,flow,first_download_at,download_count,phone,status,admin_response,created_at,updated_at',
        orderBy: 'created_at',
        ascending: false,
      });
      if (!requests.length) return { status: 200, body: { requests: [] } };
      const ids = [...new Set(requests.map((item) => String(item.order_id)))];
      const orders = await listTableRows('orders', {
        select: 'id,order_code,customer_name,customer_email',
        filters: [{ column: 'id', operator: 'in', value: `(${ids.join(',')})` }],
      });
      const scoped = await scopeOrderRows(orders, getSellerScope(req));
      const byId = new Map(scoped.orders.map((order) => [String(order.id), order]));
      const visible = requests.filter((item) => byId.has(String(item.order_id)));
      const evidence = await loadDownloadEvidence(visible.map((item) => item.order_id));
      return {
        status: 200,
        body: {
          requests: visible.map((item) => ({
            ...item,
            order: byId.get(String(item.order_id)),
            firstDownloadIp: evidence[String(item.order_id)]?.firstIp || '',
          })),
        },
      };
    },
    PUT: async (req) => {
      // Regra B1: a forma do `id` é validada ANTES de ir para `id=eq.<valor>`.
      const parsed = parse(refundRequestUpdateSchema, req.body || {});
      if (!parsed.ok) {
        return {
          error: { status: 400, code: ERROR_CODES.VALIDATION_FAILED, message: parsed.message },
        };
      }
      const { id, status, response } = parsed.data;
      // status e admin_response também: são o "antes" da auditoria (achado B4).
      const request = await getTableRow('refund_requests', {
        select: 'id,order_id,status,admin_response',
        filters: [{ column: 'id', value: id }],
      });
      if (!request)
        return {
          error: {
            status: 404,
            code: ERROR_CODES.NOT_FOUND,
            message: 'Solicitação não encontrada.',
          },
        };
      const order = await getTableRow('orders', {
        select: 'id,order_code,customer_name,customer_email',
        filters: [{ column: 'id', value: request.order_id }],
      });
      const scoped = await scopeOrderRows(order ? [order] : [], getSellerScope(req));
      if (!scoped.orders.length)
        return {
          error: { status: 403, code: ERROR_CODES.FORBIDDEN, message: 'Sem acesso a este pedido.' },
        };
      const changes = { status, admin_response: response };
      try {
        await updateTable(
          'refund_requests',
          { id: `eq.${id}` },
          { ...changes, updated_at: new Date().toISOString() },
        );
      } catch (error) {
        if (error?.details?.code === UNIQUE_VIOLATION) {
          return {
            error: {
              status: 409,
              code: ERROR_CODES.CONFLICT,
              message:
                'Este pedido já tem outra solicitação em andamento. Conclua ou recuse a outra antes de reabrir esta.',
            },
          };
        }
        throw error;
      }
      // A resposta à cliente vai para a trilha só como tamanho (achado M21).
      return { status: 200, body: {}, audit: { before: request, after: changes } };
    },
  },
});
