-- ════════════════════════════════════════════════════════════════════
-- Revisão de 12/12/2026 — M11: a sessão da equipe passa a ser revogável.
--
-- O cookie `admin_session` (lib/admin-session.js) carrega papel e "dona da
-- loja" assinados no login e valia 8 h sem nenhuma conferência no banco:
-- professora revogada ou rebaixada seguia criando produtos, a dona trocada
-- mantinha o painel com dados de clientes, e "Sair" não invalidava um token
-- copiado. O único remédio era girar ADMIN_SESSION_SECRET (derruba todos).
--
-- Agora o cookie leva `sv` (esta coluna, lida no login) e o servidor confere
-- papel + versão a cada requisição de staff, com cache curto em memória
-- (lib/admin-session.js#loadStaffSessionState). Incrementar a versão derruba
-- todas as sessões daquela conta:
--   • "Sair" do painel (handlers/admin/logout.js);
--   • troca da dona da loja — a antiga e a nova (handlers/admin/store-owner.js).
-- Rebaixar ou revogar não precisa da versão: o papel lido do banco já deixa
-- de bater com o do cookie (ou o perfil some).
--
-- Idempotente e seguro com dados existentes: a coluna nasce 0 para todos, que
-- é o mesmo valor que os cookies emitidos antes desta migration representam.
-- ════════════════════════════════════════════════════════════════════

alter table public.profiles
  add column if not exists session_version integer not null default 0;

comment on column public.profiles.session_version is
  'Versão das sessões de staff (cookie admin_session, campo sv). Incrementada por bump_profile_session_version() no logout e na troca da dona da loja: sessões com versão antiga deixam de valer.';

-- Incremento atômico (o PostgREST não expressa `x = x + 1` num PATCH). Devolve
-- a versão nova, ou nada se o perfil não existe.
create or replace function public.bump_profile_session_version(p_user_id uuid)
returns integer
language sql
security definer
set search_path = public, pg_temp
as $$
  update public.profiles
     set session_version = session_version + 1
   where id = p_user_id
  returning session_version;
$$;

comment on function public.bump_profile_session_version(uuid) is
  'Derruba todas as sessões de staff da conta (incrementa profiles.session_version). Service role only.';

-- Só o backend: exposta, seria um jeito de qualquer um deslogar a equipe.
revoke execute on function public.bump_profile_session_version(uuid) from public, anon, authenticated;
grant  execute on function public.bump_profile_session_version(uuid) to service_role;

notify pgrst, 'reload schema';
