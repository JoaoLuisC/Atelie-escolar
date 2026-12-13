-- ════════════════════════════════════════════════════════════════════
-- Prova de download que não some. Revisão de código de 12/12/2026, M6 e B34.
--
-- A prova "canônica" de download era `download_tokens.used_at`, e o
-- verify-payment a zerava ao reemitir um link gasto. Sobrava `download_logs`,
-- que é best-effort e é apagado depois de 12 meses (purge_old_logs). Com isso:
--   • um pedido já baixado podia cair no fluxo de devolução "simples", com
--     0 downloads (M6);
--   • o teto de 5 downloads por item virava "5 a cada 12 meses" (B34).
--
-- `first_used_at` e `download_count` moram na linha do token (uma por pedido e
-- produto) e só o handlers/download.js os altera: soma 1 a cada entrega e
-- desfaz só a entrega que falhou. A reemissão do link troca o token, mas não
-- mexe nesses dois campos.
--
-- Os tokens já existentes recebem a contagem que dá para provar hoje: o maior
-- entre as linhas de `download_logs` e o próprio token usado.
--
-- Idempotente.
-- ════════════════════════════════════════════════════════════════════

alter table public.download_tokens
  add column if not exists first_used_at timestamptz,
  add column if not exists download_count integer not null default 0;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'download_tokens_download_count_nonnegative'
       and conrelid = 'public.download_tokens'::regclass
  ) then
    alter table public.download_tokens
      add constraint download_tokens_download_count_nonnegative check (download_count >= 0);
  end if;
end$$;

comment on column public.download_tokens.first_used_at is
  'Primeira entrega do arquivo deste item. Nunca é zerado, nem na reemissão do link.';
comment on column public.download_tokens.download_count is
  'Entregas do arquivo deste item. Nunca é zerado; é o que vale para o teto de downloads e para a devolução.';

-- Contagem a partir dos logs que ainda existem.
update public.download_tokens t
   set download_count = greatest(t.download_count, l.n),
       first_used_at = least(coalesce(t.first_used_at, l.first_at), l.first_at)
  from (
    select order_id, product_id, count(*)::integer as n, min(downloaded_at) as first_at
      from public.download_logs
     where order_id is not null and product_id is not null
     group by order_id, product_id
  ) l
 where l.order_id = t.order_id
   and l.product_id = t.product_id
   and (t.download_count < l.n or t.first_used_at is null or t.first_used_at > l.first_at);

-- Token usado e sem log (o log é best-effort): ao menos 1 entrega.
-- `used_at` preenchido separa o download do token queimado por estorno.
update public.download_tokens
   set download_count = greatest(download_count, 1),
       first_used_at = coalesce(first_used_at, used_at)
 where used = true
   and used_at is not null
   and (download_count = 0 or first_used_at is null);
