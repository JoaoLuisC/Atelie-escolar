-- ════════════════════════════════════════════════════════════════════
-- Revisão de 12/12/2026 — M21 (parte da exclusão de conta).
--
-- Cupom para "Pessoas específicas" guarda os e-mails em
-- coupons.eligible_emails (text[], em minúsculas — ver
-- validation/admin.schemas.js). Quem excluía a conta pela loja
-- (handlers/me-delete-account.js) continuava com o e-mail nessa lista para
-- sempre. Esta função tira o endereço de todos os cupons de uma vez.
--
-- Função e não PATCH pelo PostgREST: o PostgREST não remove um item de array
-- sem reescrever a lista inteira, e reescrever a partir de uma leitura feita
-- antes correria com um "Salvar" do painel no meio. Aqui é uma instrução só.
--
-- Cupom que fica sem nenhum e-mail continua `audience = 'emails'` e passa a
-- não valer para ninguém — o certo, já que a única pessoa elegível saiu.
-- Idempotente.
-- ════════════════════════════════════════════════════════════════════

create or replace function public.remove_email_from_coupons(p_email text)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_email   text := lower(btrim(coalesce(p_email, '')));
  v_updated integer := 0;
begin
  if v_email = '' then
    return 0;
  end if;

  with d as (
    update public.coupons c
       set eligible_emails = array(
             select e from unnest(c.eligible_emails) as e where lower(e) <> v_email
           )
     where exists (select 1 from unnest(c.eligible_emails) as e where lower(e) = v_email)
    returning 1
  ) select count(*) into v_updated from d;

  return v_updated;
end;
$$;

comment on function public.remove_email_from_coupons(text) is
  'Remove o e-mail (sem diferenciar caixa) de coupons.eligible_emails. Usada na exclusão de conta (LGPD). Service role only.';

revoke execute on function public.remove_email_from_coupons(text) from public, anon, authenticated;
grant  execute on function public.remove_email_from_coupons(text) to service_role;

notify pgrst, 'reload schema';
