-- ════════════════════════════════════════════════════════════════════
-- Revisão de 12/12/2026 — B32: e-mails divergentes entre auth.users e
-- profiles, e a busca de conta por e-mail.
--
-- O trigger on_auth_user_email_changed (20261027000000) só vale para trocas
-- de e-mail DEPOIS dele, e se faltou privilégio para criá-lo a migration só
-- emitiu um NOTICE. Um perfil preso no e-mail antigo fazia
-- find_profile_id_by_email achar a conta errada (ou nenhuma) — e essa busca
-- agora decide se o cadastro do checkout pode abrir sessão provisória (G4).
--
-- 1. Recria o trigger se ele não existir (mesma tolerância a privilégio).
-- 2. Backfill único: copia auth.users.email para profiles.email onde diverge.
--    Não toca linha cujo e-mail novo já pertença a OUTRO perfil (o UNIQUE de
--    profiles.email abortaria a migration inteira); essas ficam para revisão
--    manual — a consulta do fim lista quantas sobraram.
-- 3. find_profile_id_by_email passa a procurar PRIMEIRO em auth.users, a
--    fonte da verdade do e-mail, e só depois no espelho em profiles. O id é
--    o mesmo nas duas tabelas (profiles.id = auth.users.id).
--
-- Idempotente: rodar de novo não muda nada.
-- ════════════════════════════════════════════════════════════════════


-- ─── 1. Trigger de sincronização ─────────────────────────────────────
do $$
begin
  if not exists (
    select 1
      from pg_trigger t
      join pg_class c on c.oid = t.tgrelid
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'auth'
       and c.relname = 'users'
       and t.tgname = 'on_auth_user_email_changed'
  ) then
    create trigger on_auth_user_email_changed
      after update of email on auth.users
      for each row execute function public.sync_profile_email();
    raise notice 'on_auth_user_email_changed criado.';
  end if;
exception when insufficient_privilege then
  raise notice 'Sem privilégio para criar trigger em auth.users; crie manualmente on_auth_user_email_changed.';
end;
$$;


-- ─── 2. Backfill ─────────────────────────────────────────────────────
do $$
declare
  v_updated integer := 0;
begin
  with d as (
    update public.profiles p
       set email = u.email,
           updated_at = now()
      from auth.users u
     where u.id = p.id
       and u.email is not null
       and btrim(u.email) <> ''
       and p.email is distinct from u.email
       and not exists (
         select 1
           from public.profiles o
          where o.id <> p.id
            and lower(o.email) = lower(u.email)
       )
    returning 1
  ) select count(*) into v_updated from d;
  raise notice 'B32: % perfil(is) com o e-mail alinhado a auth.users.', v_updated;
exception when insufficient_privilege then
  raise notice 'B32: sem privilégio para ler auth.users; rode o backfill pelo SQL Editor.';
end;
$$;


-- ─── 3. Busca por e-mail na fonte da verdade ─────────────────────────
create or replace function public.find_profile_id_by_email(p_email text)
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with alvo as (
    select lower(btrim(coalesce(p_email, ''))) as email
  )
  select coalesce(
    (
      select u.id
        from auth.users u, alvo
       where alvo.email <> ''
         and lower(u.email) = alvo.email
       order by u.created_at
       limit 1
    ),
    (
      select p.id
        from public.profiles p, alvo
       where alvo.email <> ''
         and lower(p.email) = alvo.email
       limit 1
    )
  );
$$;

comment on function public.find_profile_id_by_email(text) is
  'Id da conta (auth.users.id = profiles.id) dono do e-mail, sem diferenciar caixa. Procura em auth.users e, na falta, no espelho profiles.email. Service role only.';

revoke execute on function public.find_profile_id_by_email(text) from public, anon, authenticated;
grant  execute on function public.find_profile_id_by_email(text) to service_role;

notify pgrst, 'reload schema';

-- Conferência (só leitura): perfis que continuam divergentes por colisão.
--   select p.id, p.email as perfil, u.email as auth
--     from public.profiles p join auth.users u on u.id = p.id
--    where p.email is distinct from u.email;
