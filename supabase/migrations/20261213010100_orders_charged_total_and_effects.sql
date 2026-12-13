-- ════════════════════════════════════════════════════════════════════
-- Pedidos: valor cobrado por item e marca dos efeitos da aprovação.
-- Revisão de código de 12/12/2026, itens B7 e M5.
--
-- 1. `order_items.charged_total` — o valor COBRADO pelo item, com o desconto
--    do cupom já rateado (a soma dos itens é `orders.total_amount`). O painel
--    da professora somava `total_price`, o preço de tabela, e mostrava R$ 100
--    num item vendido por R$ 50 com cupom. Pedidos anteriores ficam com NULL e
--    o painel cai em `total_price` (sem cupom, os dois são iguais).
--
-- 2. `orders.first_approval_processed_at` — quando os efeitos da primeira
--    aprovação (conta, e-mail de confirmação, carrinho recuperado, evento
--    `payment_approved`) terminaram. Se a requisição que aprovou cair no meio,
--    o próximo webhook ou verify-payment vê a marca vazia e refaz os efeitos
--    (lib/order-approval.js). Os pedidos já aprovados, estornados ou com
--    chargeback recebem a marca agora, para nada ser reenviado a eles.
--
-- Idempotente.
-- ════════════════════════════════════════════════════════════════════

alter table public.order_items
  add column if not exists charged_total numeric(12,2);

comment on column public.order_items.charged_total is
  'Valor cobrado pelo item, com o desconto do cupom rateado (soma = orders.total_amount). NULL em pedidos anteriores a 13/12/2026: use total_price.';

alter table public.orders
  add column if not exists first_approval_processed_at timestamptz;

comment on column public.orders.first_approval_processed_at is
  'Quando os efeitos da primeira aprovação (conta, e-mail, carrinho, evento) terminaram. NULL em pedido aprovado = efeitos pendentes.';

update public.orders
   set first_approval_processed_at = coalesce(completed_at, updated_at, created_at, now())
 where first_approval_processed_at is null
   and payment_status in ('approved', 'refunded', 'charged_back');
