import { useState } from 'react';
import PropTypes from 'prop-types';
import { RefundForm } from './RefundForm';
import { requestRefund } from '../services/downloads';
import { useToast } from '../hooks/useToast';
import { ERROR_CODES } from '../constants/error-codes';

export const REFUND_STATUS_LABELS = {
  open: 'aberta',
  contacted: 'em conversa',
  accepted: 'aceita',
  declined: 'não aceita',
  resolved: 'resolvida',
};

/**
 * Devolução de UM pedido aprovado, dentro do pedido aberto em Meus produtos:
 * situação da solicitação existente, ou o botão (desistir / pedir suporte,
 * conforme o fluxo que o servidor decidiu) e o formulário. O recibo vem da
 * resposta do servidor (`flow`, `alreadyRequested`), não do que a tela achava.
 */
export function RefundSection({ orderCode, internalOrderId, refunds }) {
  const { pushToast } = useToast();
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState('');
  const [reason, setReason] = useState('');
  const [phone, setPhone] = useState('');
  const [pending, setPending] = useState(false);
  const [receipt, setReceipt] = useState('');
  // Conferindo a elegibilidade antes de abrir o formulário (M35).
  const [opening, setOpening] = useState(false);
  // O fluxo mudou com a tela aberta (baixou o arquivo, venceu o prazo).
  const [flowNotice, setFlowNotice] = useState('');

  const existing = refunds.requestFor(internalOrderId);
  const eligibility = refunds.eligibilityFor(orderCode);
  const support = eligibility?.flow === 'support';

  // A elegibilidade era lida só na montagem (M35): se ela baixasse o arquivo
  // na mesma tela, o botão continuava "Desistir". Relê antes de abrir.
  async function openForm() {
    setReceipt('');
    setCategory('');
    setReason('');
    setPhone('');
    setFlowNotice('');
    setOpening(true);
    const fresh = await refunds.reload();
    setOpening(false);
    if (fresh !== false) setOpen(true);
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setPending(true);
    try {
      const data = await requestRefund({
        orderId: orderCode,
        reasonCategory: support ? category : 'desistencia',
        reason,
        phone,
      });
      if (data.alreadyRequested) {
        setReceipt(`O pedido #${orderCode} já tem uma solicitação em andamento.`);
      } else if (data.flow === 'support') {
        setReceipt(
          `Pedido de suporte do pedido #${orderCode} recebido. A loja responde em até 5 dias úteis pelo e-mail da conta.`,
        );
      } else {
        setReceipt(
          `Desistência do pedido #${orderCode} registrada. A loja faz o reembolso pelo Mercado Pago e avisa pelo e-mail da conta.`,
        );
      }
      setOpen(false);
      setFlowNotice('');
      setCategory('');
      setReason('');
      setPhone('');
      refunds.reload();
    } catch (error) {
      // O servidor recalculou o fluxo para suporte (M35): repetir o envio daria
      // o mesmo erro até virar 429. Relê a elegibilidade e o formulário passa a
      // ser o de suporte, com o aviso.
      if (error?.code === ERROR_CODES.REFUND_FLOW_CHANGED) {
        setCategory('');
        const fresh = await refunds.reload();
        if (fresh === false) {
          setOpen(false);
          return;
        }
        setFlowNotice(
          'A situação deste pedido mudou. Agora é um pedido de suporte: confira abaixo.',
        );
        return;
      }
      pushToast(error?.message || 'Não foi possível registrar a solicitação.', 'error');
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mt-5 rounded-xl border border-slate-200 p-4">
      {existing ? (
        <p className="text-sm text-slate-700">
          <strong className="text-violet-700">
            Devolução {REFUND_STATUS_LABELS[existing.status] || existing.status}.
          </strong>
          {existing.admin_response
            ? ` Resposta da loja: ${existing.admin_response}`
            : ' A loja responde pelo e-mail da sua conta e aqui mesmo.'}
        </p>
      ) : receipt ? (
        <p role="status" className="text-sm text-emerald-800">
          {receipt}
        </p>
      ) : refunds.loadError ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p role="alert" className="text-sm text-rose-700">
            Não foi possível verificar o prazo de devolução deste pedido.
          </p>
          <button
            type="button"
            onClick={() => refunds.reload()}
            className="inline-flex min-h-[44px] items-center rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-sm font-semibold text-slate-700"
          >
            Tentar de novo
          </button>
        </div>
      ) : open ? null : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-slate-600">
            {support
              ? 'Problema com o arquivo? Peça suporte ou devolução.'
              : 'Mudou de ideia? Você pode desistir desta compra.'}
          </p>
          <button
            type="button"
            disabled={!refunds.loaded || opening}
            onClick={openForm}
            className="inline-flex min-h-[44px] items-center rounded-lg border border-rose-200 bg-white px-3.5 py-1.5 text-sm font-semibold text-rose-700 disabled:opacity-60"
          >
            {support ? 'Pedir suporte ou devolução' : 'Desistir da compra'}
          </button>
        </div>
      )}
      {open && flowNotice ? (
        <p role="status" className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          {flowNotice}
        </p>
      ) : null}
      {open ? (
        <RefundForm
          orderId={orderCode}
          eligibility={eligibility}
          category={category}
          reason={reason}
          phone={phone}
          pending={pending}
          onCategoryChange={setCategory}
          onReasonChange={setReason}
          onPhoneChange={setPhone}
          onSubmit={handleSubmit}
          onCancel={() => setOpen(false)}
        />
      ) : null}
    </div>
  );
}

RefundSection.propTypes = {
  orderCode: PropTypes.string.isRequired,
  internalOrderId: PropTypes.oneOfType([PropTypes.string, PropTypes.number]),
  refunds: PropTypes.shape({
    requestFor: PropTypes.func.isRequired,
    eligibilityFor: PropTypes.func.isRequired,
    reload: PropTypes.func.isRequired,
    loadError: PropTypes.string,
    loaded: PropTypes.bool,
  }).isRequired,
};
