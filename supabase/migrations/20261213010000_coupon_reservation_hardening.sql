-- ════════════════════════════════════════════════════════════════════
-- Reserva de cupom: teto por cliente, datas, vínculo por id e pagamento tardio.
-- Revisão de código de 12/12/2026, itens G1, M4, B2 e B13.
--
-- 1. `orders.coupon_id` (FK). O cron achava o cupom pelo código ATUAL: renomear
--    um cupom com reserva pendente fazia o pedido ser marcado como devolvido
--    sem decrementar nada, e recriar o código antigo decrementava o cupom novo
--    (B13). A FK é RESTRICT: cupom com pedido não é apagado, o painel o
--    desativa (handlers/admin/coupons.js).
-- 2. O código do cupom fica imutável depois do primeiro pedido.
-- 3. `increment_coupon_usage`: público "primeira compra" vale como teto de 1
--    uso por cliente mesmo sem `max_uses_per_customer`, e "ainda sem compra
--    aprovada" é conferido sob o lock (G1, M4). A janela de datas e o `active`
--    também são conferidos aqui, no relógio do banco (B2).
-- 4. `release_coupon_reservation` e `release_stale_coupon_reservations` acham o
--    cupom pelo id. Sem cupom, o pedido NÃO é marcado como devolvido (B13).
-- 5. `reclaim_coupon_on_approval` continua recontando o uso de um pagamento
--    tardio (o dinheiro já entrou), mas grava um evento de erro em
--    `security_events` quando a recontagem passa do teto (M4).
--
-- Os contadores atuais NÃO são recalculados aqui: ver
-- supabase/recount-coupon-usage.sql (ação manual, com conferência antes).
--
-- Idempotente: pode rodar de novo sem efeito extra.
-- ════════════════════════════════════════════════════════════════════

-- ─── 1. Vínculo do pedido com o cupom ────────────────────────────
alter table public.orders
  add column if not exists coupon_id bigint;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'orders_coupon_id_fkey'
       and conrelid = 'public.orders'::regclass
  ) then
    alter table public.orders
      add constraint orders_coupon_id_fkey
      foreign key (coupon_id) references public.coupons(id) on delete restrict;
  end if;
end$$;

create index if not exists orders_coupon_id_idx
  on public.orders (coupon_id)
  where coupon_id is not null;

comment on column public.orders.coupon_id is
  'Cupom aplicado ao pedido. É por ele (e não por coupon_code) que reserva, devolução e recontagem acham o cupom.';

-- Pedidos já gravados: liga pelo código. Pedido de um cupom renomeado antes
-- desta migration fica sem vínculo (o cron também não o achava).
update public.orders o
   set coupon_id = c.id
  from public.coupons c
 where o.coupon_id is null
   and o.coupon_code is not null
   and c.code = o.coupon_code;


-- ─── 2. Código imutável depois do primeiro pedido ────────────────
create or replace function public.coupons_lock_code_after_use()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.code is distinct from old.code and exists (
    select 1 from public.orders o
     where o.coupon_id = old.id or o.coupon_code = old.code
  ) then
    raise exception 'O código de um cupom já usado em pedido não pode mudar.'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

revoke execute on function public.coupons_lock_code_after_use() from public, anon, authenticated;

drop trigger if exists coupons_lock_code_after_use on public.coupons;
create trigger coupons_lock_code_after_use
  before update of code on public.coupons
  for each row
  execute function public.coupons_lock_code_after_use();


-- ─── 3. Reserva (global + individual) ────────────────────────────
-- Mesma assinatura de 20261031010000: `create or replace` só troca o corpo.
create or replace function public.increment_coupon_usage(
  p_coupon_id bigint,
  p_customer_key text default null
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  coupon_row public.coupons%rowtype;
  per_customer_limit integer;
  individual_count integer;
  earned_count integer;
  customer_uuid uuid;
  v_email text;
  new_count integer;
begin
  select * into coupon_row from public.coupons where id = p_coupon_id for update;
  if not found
     or coupon_row.active is false
     or (coupon_row.valid_from is not null and coupon_row.valid_from > now())
     or (coupon_row.valid_until is not null and coupon_row.valid_until < now())
     or (coupon_row.max_uses is not null and coupon_row.used_count >= coupon_row.max_uses) then
    return null;
  end if;

  -- Primeira compra é, por definição, um uso por cliente — também para o
  -- cupom criado sem `max_uses_per_customer` (pela API ou antes do wizard).
  per_customer_limit := coalesce(
    coupon_row.max_uses_per_customer,
    case when coupon_row.audience = 'new_customers' then 1 end
  );

  if per_customer_limit is not null or coupon_row.audience = 'purchase_milestone' then
    if nullif(trim(p_customer_key), '') is null then return null; end if;
    insert into public.coupon_customer_usage(coupon_id, customer_key, used_count)
      values (p_coupon_id, p_customer_key, 0)
      on conflict (coupon_id, customer_key) do nothing;
    select used_count into individual_count
      from public.coupon_customer_usage
     where coupon_id = p_coupon_id and customer_key = p_customer_key
       for update;
    if per_customer_limit is not null and individual_count >= per_customer_limit then
      return null;
    end if;

    if coupon_row.audience in ('purchase_milestone', 'new_customers') then
      if p_customer_key !~ '^user:[0-9a-fA-F-]{36}$' then return null; end if;
      customer_uuid := substring(p_customer_key from 6)::uuid;
    end if;

    if coupon_row.audience = 'purchase_milestone' then
      select floor(count(*)::numeric / greatest(coupon_row.purchases_required, 1))::integer
        into earned_count
        from public.orders
       where customer_id = customer_uuid and payment_status = 'approved';
      if individual_count >= earned_count then return null; end if;
    elsif coupon_row.audience = 'new_customers' then
      -- A triagem de lib/coupons.js roda antes, fora desta transação. Aqui,
      -- com o lock do cupom e do contador da cliente, conferimos de novo:
      -- pela conta OU pelo e-mail dela, sem diferenciar maiúsculas.
      select lower(p.email) into v_email from public.profiles p where p.id = customer_uuid;
      if exists (
        select 1 from public.orders o
         where o.payment_status = 'approved'
           and (o.customer_id = customer_uuid
                or (v_email is not null and lower(o.customer_email) = v_email))
      ) then
        return null;
      end if;
    end if;

    update public.coupon_customer_usage
       set used_count = used_count + 1, updated_at = now()
     where coupon_id = p_coupon_id and customer_key = p_customer_key;
  end if;

  update public.coupons set used_count = used_count + 1 where id = p_coupon_id
    returning used_count into new_count;
  return new_count;
end;
$$;

revoke execute on function public.increment_coupon_usage(bigint, text) from public, anon, authenticated;
grant execute on function public.increment_coupon_usage(bigint, text) to service_role;


-- ─── 4. Devolução: o cupom é achado pelo id ──────────────────────
-- O `coalesce` com a busca por código cobre só o pedido gravado sem
-- `coupon_id` (código antigo em produção durante o deploy). Com o código
-- travado depois do uso (item 2), essa busca não erra mais de cupom.
create or replace function public.release_coupon_reservation(p_order_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  released_coupon_id bigint;
  released_customer_key text;
begin
  update public.orders o
     set coupon_released_at = now()
    from public.coupons c
   where o.id = p_order_id
     and o.coupon_code is not null
     and o.coupon_released_at is null
     and o.payment_status in ('pending', 'rejected', 'cancelled')
     and c.id = coalesce(
       o.coupon_id,
       (select c2.id from public.coupons c2 where c2.code = o.coupon_code)
     )
  returning c.id, o.coupon_customer_key into released_coupon_id, released_customer_key;
  if released_coupon_id is null then return false; end if;
  perform public.decrement_coupon_usage(released_coupon_id, released_customer_key);
  return true;
end;
$$;

revoke execute on function public.release_coupon_reservation(uuid) from public, anon, authenticated;
grant execute on function public.release_coupon_reservation(uuid) to service_role;

-- Pedido cujo cupom não existe mais NÃO é marcado: marcar sem decrementar era
-- o que esgotava o cupom renomeado.
create or replace function public.release_stale_coupon_reservations()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  released record;
  released_count integer := 0;
begin
  for released in
    update public.orders o
       set coupon_released_at = now()
      from public.coupons c
     where o.coupon_code is not null
       and o.coupon_released_at is null
       and o.payment_status in ('pending', 'rejected', 'cancelled')
       and o.created_at < now() - interval '2 hours'
       and c.id = coalesce(
         o.coupon_id,
         (select c2.id from public.coupons c2 where c2.code = o.coupon_code)
       )
    returning c.id as coupon_id, o.coupon_customer_key
  loop
    perform public.decrement_coupon_usage(released.coupon_id, released.coupon_customer_key);
    released_count := released_count + 1;
  end loop;
  return released_count;
end;
$$;

revoke execute on function public.release_stale_coupon_reservations() from public, anon, authenticated;
grant execute on function public.release_stale_coupon_reservations() to service_role;


-- ─── 5. Pagamento tardio: reconta e avisa quando passa do teto ───
-- A preferência do Mercado Pago agora expira antes das 2 h da devolução
-- (lib/mercadopago-config.js), mas Pix e boleto gerados dentro da validade
-- ainda podem ser aprovados depois. O dinheiro já entrou, então o uso volta a
-- contar mesmo acima do teto — e o caso vira evento de erro para a loja ver.
create or replace function public.reclaim_coupon_on_approval()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  coupon_row public.coupons%rowtype;
  per_customer_limit integer;
  new_count integer;
  individual_count integer;
begin
  if new.payment_status = 'approved'
     and old.payment_status is distinct from 'approved'
     and old.coupon_released_at is not null
     and new.coupon_code is not null then
    select * into coupon_row
      from public.coupons
     where id = coalesce(
       new.coupon_id,
       (select c2.id from public.coupons c2 where c2.code = new.coupon_code)
     )
       for update;
    if found then
      update public.coupons set used_count = used_count + 1 where id = coupon_row.id
        returning used_count into new_count;

      per_customer_limit := coalesce(
        coupon_row.max_uses_per_customer,
        case when coupon_row.audience = 'new_customers' then 1 end
      );
      -- A meta de compras também conta por cliente: sem recontar aqui, uma
      -- recompensa devolvida pelo cron e paga depois voltava ao saldo.
      if (per_customer_limit is not null or coupon_row.audience = 'purchase_milestone')
         and new.coupon_customer_key is not null then
        insert into public.coupon_customer_usage(coupon_id, customer_key, used_count)
          values (coupon_row.id, new.coupon_customer_key, 1)
          on conflict (coupon_id, customer_key) do update
            set used_count = public.coupon_customer_usage.used_count + 1, updated_at = now()
          returning used_count into individual_count;
      end if;

      if (coupon_row.max_uses is not null and new_count > coupon_row.max_uses)
         or (per_customer_limit is not null and individual_count > per_customer_limit) then
        -- Best-effort: falhar o registro não pode impedir a aprovação do pedido pago.
        begin
          insert into public.security_events (event_name, severity, properties)
          values (
            'coupon_limit_exceeded_late_payment',
            'error',
            jsonb_build_object(
              'order_code', new.order_code,
              'coupon_id', coupon_row.id,
              'coupon_code', coupon_row.code,
              'used_count', new_count,
              'max_uses', coupon_row.max_uses,
              'customer_used_count', individual_count,
              'max_uses_per_customer', per_customer_limit
            )
          );
        exception when others then
          raise notice 'coupon_limit_exceeded_late_payment não registrado: %', sqlerrm;
        end;
      end if;
    end if;
    new.coupon_released_at := null;
  end if;
  return new;
end;
$$;

revoke execute on function public.reclaim_coupon_on_approval() from public, anon, authenticated;
