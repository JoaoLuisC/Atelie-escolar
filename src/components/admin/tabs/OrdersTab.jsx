import PropTypes from 'prop-types';
import { formatPrice } from '../../../utils/currency';
import { formatDateTime } from '../../../utils/date';
import { Card } from '../ui/Card';
import { Button } from '../ui/Button';
import { StatusChip } from '../ui/StatusChip';
import { EmptyState } from '../ui/EmptyState';
import { RefundRequestsCard } from './RefundRequestsCard';

const STATUS_OPTIONS = [
  { value: '', label: 'Todos os status' },
  { value: 'approved', label: 'Aprovado' },
  { value: 'pending', label: 'Pendente' },
  { value: 'rejected', label: 'Recusado' },
  { value: 'cancelled', label: 'Cancelado' },
  { value: 'failed', label: 'Falhou' },
];

export function OrdersTab({ orders, statusFilter, onStatusFilterChange, onOpenOrder }) {
  return (
    <div className="space-y-4">
      <RefundRequestsCard />
      <Card
        title="Pedidos"
        subtitle={`${orders.length} pedido(s) no filtro atual`}
        action={
          <select
            value={statusFilter}
            onChange={(event) => onStatusFilterChange(event.target.value)}
            aria-label="Filtrar pedidos por status"
            className="min-h-[44px] rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm sm:min-h-0"
          >
            {STATUS_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        }
      >
        {orders.length === 0 ? (
          <EmptyState
            icon="receipt"
            title="Nenhum pedido"
            description="Nenhum pedido corresponde ao filtro selecionado."
          />
        ) : (
          // overflow-x-auto: no celular o "Detalhes" ficava fora da tela (ADM-40).
          // table-stack: abaixo de 640 px cada pedido vira um cartão (styles.css).
          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="table-stack min-w-full divide-y divide-slate-200">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-3 py-2 text-left">Pedido / Cliente</th>
                  <th className="px-3 py-2 text-left">Status</th>
                  <th className="px-3 py-2 text-right">Total</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {orders.map((order) => (
                  <tr key={order.id} className="hover:bg-slate-50/60">
                    <td className="px-3 py-3 max-sm:order-1">
                      <div className="font-semibold text-slate-800">
                        {order.orderId || order.id}
                      </div>
                      <div className="truncate text-xs text-slate-500">
                        {order.customerEmail || order.customerName || 'Cliente não identificado'}
                      </div>
                    </td>
                    <td className="px-3 py-3 max-sm:order-3">
                      <StatusChip status={order.paymentStatus} />
                      <div className="mt-1 text-xs text-slate-500">
                        {formatDateTime(order.createdAt)}
                      </div>
                    </td>
                    <td className="px-3 py-3 text-right font-semibold text-slate-900 max-sm:order-2">
                      {formatPrice(order.totalAmount || 0)}
                    </td>
                    <td className="px-3 py-3 text-right max-sm:order-4">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => onOpenOrder(order)}
                        aria-label={`Detalhes do pedido ${order.orderId || order.id}`}
                      >
                        Detalhes
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

OrdersTab.propTypes = {
  orders: PropTypes.array.isRequired,
  statusFilter: PropTypes.string.isRequired,
  onStatusFilterChange: PropTypes.func.isRequired,
  onOpenOrder: PropTypes.func.isRequired,
};
