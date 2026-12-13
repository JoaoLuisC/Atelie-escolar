-- ════════════════════════════════════════════════════════════════════
-- Trilha de auditoria do painel: 18 meses e menos dados pessoais — achado M21
-- (revisão 12/12/2026).
--
-- O QUE ESTAVA ERRADO
-- A migration 20261104000000 tornou `admin_audit_log` PERMANENTE (o trigger
-- append-only fazia a purga de 18 meses abortar). E a trilha gravava o corpo
-- da requisição como veio: a lista de e-mails de um cupom de "Pessoas
-- específicas", a resposta escrita para a cliente na devolução. Quem excluía a
-- conta continuava com o e-mail na trilha para sempre. A documentação e a
-- política prometem 18 meses.
--
-- O QUE ESTA MIGRATION FAZ
-- 1. O trigger append-only continua barrando UPDATE e DELETE, com UMA
--    exceção: DELETE de linha com mais de 18 meses quando a sessão marcou
--    `app.admin_audit_purge = on`. Só `purge_old_admin_audit_log()` marca.
--    (O REVOKE de delete para anon/authenticated/service_role continua: pela
--    API ninguém apaga nada.)
-- 2. `purge_old_admin_audit_log()`, agendada todo mês no pg_cron.
--    `purge_old_logs()` não muda: é outra função, para não misturar a trilha
--    com a limpeza diária.
-- 3. Limpeza única do que já foi gravado, com as mesmas regras do código
--    (lib/admin-audit.js#sanitizeForAudit):
--      • lista de e-mails (eligibleEmails / eligible_emails) → quantidade +
--        impressão digital;
--      • response / admin_response / adminResponse → só o tamanho;
--      • telefone, CPF e segredos → "[redacted]";
--      • qualquer outro texto com forma de e-mail → "sha256:" + 16 hex.
--    O trigger de UPDATE é desligado SÓ durante esse comando, dentro do mesmo
--    bloco: se algo falhar, tudo volta, inclusive o trigger.
--
-- Idempotente: create or replace, drop if exists, e a minimização aplicada
-- duas vezes dá o mesmo resultado (hash e "[redacted]" não mudam de novo).
-- ════════════════════════════════════════════════════════════════════

-- ─── 1. Trigger: DELETE liberado só para a purga ───────────────────
create or replace function public.prevent_admin_audit_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE'
     and coalesce(current_setting('app.admin_audit_purge', true), '') = 'on'
     and old.created_at < now() - interval '18 months' then
    return old;
  end if;
  raise exception 'admin_audit_log e append-only: UPDATE/DELETE nao sao permitidos';
end;
$$;

comment on function public.prevent_admin_audit_mutation() is
  'Impõe append-only em admin_audit_log (regra I1). Única exceção: DELETE de linha com mais de 18 meses feito por purge_old_admin_audit_log().';

-- ─── 2. Purga de 18 meses ──────────────────────────────────────────
create or replace function public.purge_old_admin_audit_log()
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_deleted bigint := 0;
begin
  -- `true` = vale só até o fim da transação.
  perform set_config('app.admin_audit_purge', 'on', true);
  with d as (
    delete from public.admin_audit_log
    where created_at < now() - interval '18 months'
    returning 1
  ) select count(*) into v_deleted from d;
  perform set_config('app.admin_audit_purge', 'off', true);
  return v_deleted;
end;
$$;

revoke execute on function public.purge_old_admin_audit_log() from public, anon, authenticated;
comment on function public.purge_old_admin_audit_log() is
  'Retenção da trilha do painel: apaga admin_audit_log com mais de 18 meses. Agendada em pg_cron (purge-admin-audit-log-monthly).';

-- O comentário de purge_old_logs() dizia que a trilha era permanente.
comment on function public.purge_old_logs() is
  'Retenção: download_logs 12 meses, security_events e page_views 6 meses. admin_audit_log tem purga própria (purge_old_admin_audit_log, 18 meses).';

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job
      where jobname = 'purge-admin-audit-log-monthly';
    -- Dia 1 às 03:40 UTC, depois das outras purgas mensais (03:15 a 03:30).
    perform cron.schedule(
      'purge-admin-audit-log-monthly',
      '40 3 1 * *',
      $cmd$ select public.purge_old_admin_audit_log(); $cmd$
    );
    raise notice 'pg_cron: purge-admin-audit-log-monthly agendado.';
  else
    raise notice 'pg_cron indisponível; agende purge_old_admin_audit_log() por fora.';
  end if;
exception when others then
  raise notice 'pg_cron schedule falhou (%); agende por fora.', sqlerrm;
end;
$$;

-- ─── 3. Minimização do que já foi gravado ──────────────────────────
-- Função auxiliar só desta migration (removida no fim).
create or replace function public.tmp_minimize_admin_audit_json(p_value jsonb, p_depth integer default 0)
returns jsonb
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  v_out jsonb;
  v_key text;
  v_val jsonb;
  v_text text;
  v_list text;
  v_count integer;
begin
  if p_value is null then
    return null;
  end if;

  if jsonb_typeof(p_value) = 'string' then
    v_text := p_value #>> '{}';
    if char_length(v_text) <= 254 and v_text ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then
      return to_jsonb(
        'sha256:' || left(encode(sha256(convert_to(lower(btrim(v_text)), 'UTF8')), 'hex'), 16)
      );
    end if;
    return p_value;
  end if;

  if jsonb_typeof(p_value) not in ('object', 'array') then
    return p_value;
  end if;

  if p_depth >= 6 then
    return to_jsonb('[truncated]'::text);
  end if;

  if jsonb_typeof(p_value) = 'array' then
    select coalesce(jsonb_agg(public.tmp_minimize_admin_audit_json(e.value, p_depth + 1) order by e.ord), '[]'::jsonb)
      into v_out
      from jsonb_array_elements(p_value) with ordinality as e(value, ord);
    return v_out;
  end if;

  v_out := '{}'::jsonb;
  for v_key, v_val in select key, value from jsonb_each(p_value) loop
    if v_key in ('password', 'factorCode', 'challengeToken', 'token', 'accessToken', 'secret',
                 'phone', 'telefone', 'cpf', 'customer_phone', 'customer_cpf') then
      v_out := v_out || jsonb_build_object(v_key, '[redacted]');
    elsif v_key in ('eligibleEmails', 'eligible_emails') and jsonb_typeof(v_val) = 'array' then
      select count(*), string_agg(lower(btrim(x)), ',' order by lower(btrim(x)) collate "C")
        into v_count, v_list
        from jsonb_array_elements_text(v_val) as t(x);
      v_out := v_out || jsonb_build_object(
        v_key,
        jsonb_build_object(
          'quantidade', v_count,
          'impressao', case when v_count > 0
            then left(encode(sha256(convert_to(v_list, 'UTF8')), 'hex'), 16)
            else null end
        )
      );
    elsif v_key in ('response', 'admin_response', 'adminResponse') and jsonb_typeof(v_val) = 'string' then
      v_out := v_out || jsonb_build_object(v_key, jsonb_build_object('tamanho', char_length(v_val #>> '{}')));
    else
      v_out := v_out || jsonb_build_object(v_key, public.tmp_minimize_admin_audit_json(v_val, p_depth + 1));
    end if;
  end loop;
  return v_out;
end;
$$;

do $$
begin
  alter table public.admin_audit_log disable trigger admin_audit_log_no_update;

  update public.admin_audit_log
     set before = public.tmp_minimize_admin_audit_json(before),
         after  = public.tmp_minimize_admin_audit_json(after)
   where before is not null or after is not null;

  alter table public.admin_audit_log enable trigger admin_audit_log_no_update;
end;
$$;

drop function if exists public.tmp_minimize_admin_audit_json(jsonb, integer);

-- A apuração anterior dizia "permanente"; a de agora é esta.
comment on table public.admin_audit_log is
  'Trilha das ações de escrita do painel (regra I1). Append-only; retenção de 18 meses (purge_old_admin_audit_log). Dados pessoais minimizados em lib/admin-audit.js.';
