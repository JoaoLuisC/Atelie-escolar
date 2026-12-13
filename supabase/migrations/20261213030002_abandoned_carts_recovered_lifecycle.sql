-- ════════════════════════════════════════════════════════════════════
-- Carrinho recuperado: novo ciclo e prazo de retenção — achado M20
-- (revisão 12/12/2026).
--
-- O QUE ESTAVA ERRADO
-- 1. `handlers/abandoned-cart.js` regravava o carrinho na linha já
--    "recuperada" (a cliente comprou) sem zerar `recovered_at`. Como o
--    `session_id` do navegador não expira, o próximo carrinho abandonado da
--    mesma cliente nunca recebia lembrete.
-- 2. `cleanup_old_abandoned_carts()` só apagava `recovered_at is null`: a
--    linha recuperada, com itens e atribuição, ficava para sempre, contra a
--    política publicada ("Carrinhos não concluídos: 90 dias").
--
-- O QUE ESTA MIGRATION FAZ
-- 1. O índice único (e-mail, sessão) passa a valer só para carrinhos EM
--    ABERTO. O carrinho recuperado fica como registro da recuperação, e o
--    próximo carrinho da mesma sessão ganha linha nova (o handler já busca só
--    `recovered_at is null`). Os dados atuais já são únicos no índice antigo,
--    então o novo índice parcial é criado sem conflito.
-- 2. A purga apaga também o recuperado há mais de 90 dias.
--
-- Idempotente: create ... if not exists / drop ... if exists / create or replace.
-- ════════════════════════════════════════════════════════════════════

-- ─── 1. Índice único só entre carrinhos em aberto ──────────────────
create unique index if not exists abandoned_carts_open_email_session_idx
  on public.abandoned_carts (lower(email), coalesce(session_id, ''))
  where recovered_at is null;

drop index if exists public.abandoned_carts_email_session_idx;

-- ─── 2. Purga inclui os recuperados ────────────────────────────────
-- Mesma assinatura, mesmo agendamento (cleanup-abandoned-carts-monthly chama
-- a função pelo nome e pega a nova definição).
create or replace function public.cleanup_old_abandoned_carts()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  deleted_count integer := 0;
begin
  with deleted as (
    delete from public.abandoned_carts
    where (recovered_at is null and updated_at < now() - interval '90 days')
       or (recovered_at is not null and recovered_at < now() - interval '90 days')
    returning 1
  )
  select count(*) into deleted_count from deleted;
  return deleted_count;
end;
$$;

revoke execute on function public.cleanup_old_abandoned_carts() from public;
revoke execute on function public.cleanup_old_abandoned_carts() from anon;
revoke execute on function public.cleanup_old_abandoned_carts() from authenticated;

comment on function public.cleanup_old_abandoned_carts() is
  'Apaga carrinho em aberto sem atualização há 90 dias e carrinho recuperado há 90 dias (política: 90 dias).';
