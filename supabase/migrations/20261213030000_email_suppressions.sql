-- ════════════════════════════════════════════════════════════════════
-- Lista de supressão permanente de marketing — achado G5 (revisão 12/12/2026).
--
-- O QUE ESTAVA ERRADO
-- A saída da lista só existia na própria linha de `email_subscribers`
-- (`unsubscribed_at`). `purge_stale_email_subscribers()` apaga essa linha 90
-- dias depois do descadastro e, a partir daí, o cron de e-mails tratava a
-- pessoa como contato novo: recriava o registro e voltava a mandar pós-compra,
-- reativação e lembrete de carrinho. Quem pediu para sair voltava a receber
-- marketing três meses depois.
--
-- O QUE ESTA MIGRATION FAZ
-- 1. `email_suppressions`: só o SHA-256 (hex) do e-mail normalizado
--    (trim + minúsculas), nunca o endereço. É a mesma conta de
--    `lib/email-suppression.js#hashEmail`.
-- 2. Trigger em `email_subscribers`: preencher `unsubscribed_at` grava o hash,
--    mesmo que o descadastro venha por outro caminho que não o handler.
-- 3. Backfill: quem já está descadastrado hoje entra na lista.
-- 4. A purga mensal grava o hash ANTES de apagar a linha do descadastrado.
--
-- Quem consulta: `lib/email-sender.js` antes de todo envio não transacional e
-- os portões do cron, com falha fechada. Quem tira da lista: só a confirmação
-- de um NOVO double opt-in (`handlers/confirm-subscription.js`).
--
-- Limite conhecido: quem foi purgado ANTES desta migration já não tem linha
-- nenhuma, então não há o que copiar para a lista.
--
-- Idempotente: create if not exists / create or replace / on conflict.
-- ════════════════════════════════════════════════════════════════════

-- ─── 1. Tabela ─────────────────────────────────────────────────────
create table if not exists public.email_suppressions (
  email_hash text primary key,
  reason text not null default 'unsubscribed',
  created_at timestamptz not null default now(),
  constraint email_suppressions_hash_format check (email_hash ~ '^[0-9a-f]{64}$')
);

-- Só a service_role (que ignora RLS) lê e escreve. Sem policies de propósito.
alter table public.email_suppressions enable row level security;
revoke all on public.email_suppressions from anon, authenticated;

comment on table public.email_suppressions is
  'Lista de supressão permanente de marketing (LGPD art. 18, §2º): SHA-256 do e-mail normalizado de quem se descadastrou. Sobrevive à purga de email_subscribers. Ver lib/email-suppression.js.';

-- ─── 2. Hash no mesmo formato do Node ─────────────────────────────
create or replace function public.email_suppression_hash(p_email text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
    when btrim(coalesce(p_email, '')) = '' then null
    else encode(sha256(convert_to(lower(btrim(p_email)), 'UTF8')), 'hex')
  end
$$;

-- ─── 3. Trigger: descadastro grava o hash ──────────────────────────
create or replace function public.record_email_suppression()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_hash text := public.email_suppression_hash(new.email);
begin
  if v_hash is not null then
    insert into public.email_suppressions (email_hash, reason)
    values (v_hash, 'unsubscribed')
    on conflict (email_hash) do nothing;
  end if;
  return new;
end;
$$;

revoke execute on function public.record_email_suppression() from public, anon, authenticated;

drop trigger if exists email_subscribers_record_suppression on public.email_subscribers;
create trigger email_subscribers_record_suppression
  after insert or update of unsubscribed_at on public.email_subscribers
  for each row
  when (new.unsubscribed_at is not null)
  execute function public.record_email_suppression();

-- ─── 4. Backfill dos descadastrados atuais ─────────────────────────
insert into public.email_suppressions (email_hash, reason)
select distinct public.email_suppression_hash(email), 'unsubscribed'
from public.email_subscribers
where unsubscribed_at is not null
  and public.email_suppression_hash(email) is not null
on conflict (email_hash) do nothing;

-- ─── 5. Purga mantém o hash ────────────────────────────────────────
-- Mesmos critérios de antes (phase6): não confirmado há 30 dias, descadastrado
-- há 90. A diferença: o hash de quem tinha descadastro vai para a lista no
-- mesmo comando que apaga a linha.
create or replace function public.purge_stale_email_subscribers()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  deleted_count integer := 0;
begin
  with d as (
    delete from public.email_subscribers
    where (confirmed = false and confirmation_sent_at < now() - interval '30 days')
       or (unsubscribed_at is not null and unsubscribed_at < now() - interval '90 days')
    returning email, unsubscribed_at
  ), kept as (
    insert into public.email_suppressions (email_hash, reason)
    select distinct public.email_suppression_hash(email), 'unsubscribed'
    from d
    where unsubscribed_at is not null
      and public.email_suppression_hash(email) is not null
    on conflict (email_hash) do nothing
    returning 1
  )
  select count(*) into deleted_count from d;
  return deleted_count;
end;
$$;

revoke execute on function public.purge_stale_email_subscribers() from public, anon, authenticated;
comment on function public.purge_stale_email_subscribers() is
  'Apaga inscrito não confirmado há 30 dias e descadastrado há 90. O hash do descadastrado fica em email_suppressions.';
