-- ════════════════════════════════════════════════════════════════════
-- RECONTAGEM DOS USOS DE CUPOM — ação MANUAL, no SQL Editor do Supabase.
-- Revisão de código de 12/12/2026, item G1.
--
-- Por que existe: até a correção do G1, o checkout tratava a recusa da
-- reserva (a RPC devolvia null) como "reservado" e aplicava o desconto. Esses
-- pedidos não somaram uso, mas o cron depois os "devolveu" e decrementou o
-- contador. Resultado: `coupons.used_count` e `coupon_customer_usage` podem
-- estar ABAIXO do real.
--
-- Por que não é migration: a conta só é exata se `orders.coupon_id` apontar o
-- cupom certo em todo pedido. Pedido de cupom renomeado antes de 13/12/2026
-- ficou sem vínculo (ou ligado a um cupom novo com o mesmo código), e um ajuste
-- manual antigo de `used_count` seria desfeito. Por isso: confira, e só então
-- aplique.
--
-- Regra da conta (a mesma do modelo de reserva): um pedido com cupom conta um
-- uso enquanto `coupon_released_at` for NULL — pendente dentro das 2 h,
-- aprovado, estornado ou com chargeback.
-- ════════════════════════════════════════════════════════════════════

-- ─── 1. CONFERIR (só leitura) ────────────────────────────────────
-- Cupons cujo contador diverge dos pedidos.
select c.id, c.code, c.used_count as contador_atual, coalesce(p.n, 0) as pelos_pedidos,
       c.max_uses
  from public.coupons c
  left join (
    select coupon_id, count(*)::integer as n
      from public.orders
     where coupon_id is not null and coupon_released_at is null
     group by coupon_id
  ) p on p.coupon_id = c.id
 where c.used_count is distinct from coalesce(p.n, 0)
 order by c.id;

-- Pedidos com cupom e sem vínculo (ficam FORA da recontagem — confira à mão).
select id, order_code, coupon_code, payment_status, created_at
  from public.orders
 where coupon_code is not null and coupon_id is null
 order by created_at desc;

-- Contador por cliente divergente.
select u.coupon_id, u.customer_key, u.used_count as contador_atual, coalesce(p.n, 0) as pelos_pedidos
  from public.coupon_customer_usage u
  left join (
    select coupon_id, coupon_customer_key, count(*)::integer as n
      from public.orders
     where coupon_id is not null and coupon_customer_key is not null and coupon_released_at is null
     group by coupon_id, coupon_customer_key
  ) p on p.coupon_id = u.coupon_id and p.coupon_customer_key = u.customer_key
 where u.used_count is distinct from coalesce(p.n, 0);

-- ─── 2. APLICAR (depois de conferir) ─────────────────────────────
-- Rode o bloco inteiro. Se algo parecer errado no resultado, troque o
-- `commit` por `rollback`.
begin;

with counts as (
  select c.id, count(o.id)::integer as n
    from public.coupons c
    left join public.orders o on o.coupon_id = c.id and o.coupon_released_at is null
   group by c.id
)
update public.coupons c
   set used_count = counts.n
  from counts
 where counts.id = c.id
   and c.used_count is distinct from counts.n;

-- Contador por cliente: só para os cupons que o controlam (limite por
-- cliente, primeira compra ou recompensa por compras).
insert into public.coupon_customer_usage (coupon_id, customer_key, used_count)
select o.coupon_id, o.coupon_customer_key, count(*)::integer
  from public.orders o
  join public.coupons c on c.id = o.coupon_id
 where o.coupon_customer_key is not null
   and o.coupon_released_at is null
   and (c.max_uses_per_customer is not null or c.audience in ('new_customers', 'purchase_milestone'))
 group by o.coupon_id, o.coupon_customer_key
on conflict (coupon_id, customer_key) do update
  set used_count = excluded.used_count, updated_at = now();

update public.coupon_customer_usage u
   set used_count = 0, updated_at = now()
 where u.used_count > 0
   and not exists (
     select 1 from public.orders o
      where o.coupon_id = u.coupon_id
        and o.coupon_customer_key = u.customer_key
        and o.coupon_released_at is null
   );

commit;
