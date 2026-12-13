-- ════════════════════════════════════════════════════════════════════
-- Revisão de 12/12/2026 — M12 e M13: duas funções novas no contador.
--
-- 1. rate_limit_hit_distinct() — M12. O teto "anti-varredura" (distinctScope
--    em lib/rate-limit.js) era feito com DUAS chamadas a rate_limit_hit(): a
--    primeira contava (IP + recurso) e, só quando ela devolvia hit_count = 1,
--    a segunda contava o IP. A tentativa recusada pelo teto do IP já tinha
--    sido contada na primeira, então REPETIR o mesmo e-mail/pedido passava
--    (hit_count 2 não consulta o teto) — e duas requisições simultâneas
--    também. Aqui as duas contagens acontecem na MESMA transação: se o teto
--    do IP recusa, o primeiro toque é desfeito antes do commit, e a
--    requisição concorrente idêntica (que espera o lock da linha) já enxerga
--    o valor desfeito e cai de novo no teto.
--
-- 2. rate_limit_peek() — M13. O limite de login por CONTA conta só as
--    FALHAS de senha (o sucesso não pode gastar a cota de ninguém). Para
--    decidir o atraso ANTES de conferir a senha é preciso ler a contagem sem
--    incrementá-la.
--
-- As duas seguem o padrão de rate_limit_hit (20260813000000): SECURITY
-- DEFINER, search_path fixo, entrada saneada, EXECUTE só para service_role.
-- Idempotente. Sem a migration o código cai no caminho antigo (duas chamadas)
-- e trata a contagem de falhas como zero — nada quebra.
-- ════════════════════════════════════════════════════════════════════


-- ─── 1. Contagem com teto de recursos distintos, atômica ─────────────
drop function if exists public.rate_limit_hit_distinct(text, text, int, int, text, text, int, int);

create function public.rate_limit_hit_distinct(
  p_bucket              text,
  p_identifier          text,
  p_limit               int,
  p_window_seconds      int,
  p_scan_bucket         text,
  p_scan_identifier     text,
  p_scan_limit          int,
  p_scan_window_seconds int
)
returns table (
  allowed                  boolean,
  hit_count                integer,
  remaining                integer,
  limit_value              integer,
  reset_at                 timestamptz,
  retry_after_seconds      integer,
  scan_checked             boolean,
  scan_allowed             boolean,
  scan_hit_count           integer,
  scan_limit_value         integer,
  scan_retry_after_seconds integer
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_window      int  := greatest(1, coalesce(p_window_seconds, 60));
  v_limit       int  := greatest(1, coalesce(p_limit, 60));
  v_bucket      text := left(coalesce(nullif(btrim(p_bucket), ''), 'default'), 64);
  v_identifier  text := left(coalesce(nullif(btrim(p_identifier), ''), 'unknown'), 200);
  v_scan_window int  := greatest(1, coalesce(p_scan_window_seconds, p_window_seconds, 60));
  v_scan_limit  int  := greatest(1, coalesce(p_scan_limit, 30));
  v_scan_bucket text := left(coalesce(nullif(btrim(p_scan_bucket), ''), v_bucket || '-scan'), 64);
  v_scan_ident  text := left(coalesce(nullif(btrim(p_scan_identifier), ''), 'unknown'), 200);
  v_start       timestamptz;
  v_reset       timestamptz;
  v_count       int;
  v_scan_start  timestamptz;
  v_scan_reset  timestamptz;
  v_scan_count  int;
  v_checked     boolean := false;
  v_scan_ok     boolean := true;
begin
  v_start := to_timestamp(floor(extract(epoch from now()) / v_window)::double precision * v_window);
  v_reset := v_start + make_interval(secs => v_window);

  insert into public.rate_limit_hit as rl (bucket, identifier, window_start, count, updated_at)
  values (v_bucket, v_identifier, v_start, 1, now())
  on conflict (bucket, identifier, window_start)
  do update set count = rl.count + 1,
                updated_at = now()
  returning rl.count into v_count;

  -- Primeiro toque neste recurso, nesta janela: cobra um ponto do teto do IP.
  if v_count = 1 then
    v_checked := true;
    v_scan_start := to_timestamp(
      floor(extract(epoch from now()) / v_scan_window)::double precision * v_scan_window
    );
    v_scan_reset := v_scan_start + make_interval(secs => v_scan_window);

    insert into public.rate_limit_hit as rl (bucket, identifier, window_start, count, updated_at)
    values (v_scan_bucket, v_scan_ident, v_scan_start, 1, now())
    on conflict (bucket, identifier, window_start)
    do update set count = rl.count + 1,
                  updated_at = now()
    returning rl.count into v_scan_count;

    v_scan_ok := v_scan_count <= v_scan_limit;

    -- Recusado pelo teto: o toque não "existiu". A próxima tentativa com o
    -- mesmo valor volta a ser primeiro toque e volta a esbarrar no teto.
    if not v_scan_ok then
      update public.rate_limit_hit as rl
         set count = greatest(0, rl.count - 1),
             updated_at = now()
       where rl.bucket = v_bucket
         and rl.identifier = v_identifier
         and rl.window_start = v_start;
    end if;
  end if;

  return query
  select
    v_count <= v_limit,
    v_count,
    greatest(0, v_limit - v_count),
    v_limit,
    v_reset,
    greatest(1, ceil(extract(epoch from (v_reset - now())))::int),
    v_checked,
    v_scan_ok,
    v_scan_count,
    v_scan_limit,
    case
      when v_checked then greatest(1, ceil(extract(epoch from (v_scan_reset - now())))::int)
      else null
    end;
end;
$$;

comment on function public.rate_limit_hit_distinct(text, text, int, int, text, text, int, int) is
  'Conta (bucket, identifier) e, no primeiro toque da janela, o teto de recursos distintos (scan). Recusa do teto desfaz o primeiro toque na mesma transação. Service role only.';

revoke execute on function public.rate_limit_hit_distinct(text, text, int, int, text, text, int, int) from public, anon, authenticated;
grant  execute on function public.rate_limit_hit_distinct(text, text, int, int, text, text, int, int) to service_role;


-- ─── 2. Leitura da contagem da janela atual, sem incrementar ─────────
create or replace function public.rate_limit_peek(
  p_bucket         text,
  p_identifier     text,
  p_window_seconds int
)
returns integer
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_window     int  := greatest(1, coalesce(p_window_seconds, 60));
  v_bucket     text := left(coalesce(nullif(btrim(p_bucket), ''), 'default'), 64);
  v_identifier text := left(coalesce(nullif(btrim(p_identifier), ''), 'unknown'), 200);
  v_count      int;
begin
  select rl.count
    into v_count
    from public.rate_limit_hit as rl
   where rl.bucket = v_bucket
     and rl.identifier = v_identifier
     and rl.window_start = to_timestamp(
       floor(extract(epoch from now()) / v_window)::double precision * v_window
     );
  return coalesce(v_count, 0);
end;
$$;

comment on function public.rate_limit_peek(text, text, int) is
  'Contagem atual de (bucket, identifier) na janela fixa corrente, sem incrementar. Service role only.';

revoke execute on function public.rate_limit_peek(text, text, int) from public, anon, authenticated;
grant  execute on function public.rate_limit_peek(text, text, int) to service_role;

notify pgrst, 'reload schema';
