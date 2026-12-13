-- ════════════════════════════════════════════════════════════════════
-- Teto de tamanho em analytics_events.properties — achado G2 (revisão 12/12).
--
-- /api/track-event é público. O sanitizador limitava valores (string 500,
-- array 50, profundidade 4), mas não o número nem o tamanho das CHAVES: um
-- evento com milhares de chaves longas passava inteiro e cada chamada gravava
-- centenas de KB no banco.
--
-- O código agora trunca chaves em 64 caracteres, descarta o evento cujo
-- `properties` sanitizado passa de 4 KB (lib/analytics-events.js) e recusa
-- corpo acima de 16 KB (handlers/track-event.js). Este CHECK é a última trava,
-- no banco, com folga de 2x sobre o teto do código. Mede o texto do JSON (e
-- não `pg_column_size`) para não depender de compressão: é a mesma medida do
-- código, só que com os espaços que o jsonb acrescenta ao virar texto.
--
-- NOT VALID: vale para toda linha NOVA sem varrer (nem travar) as antigas.
-- (Um UPDATE numa linha antiga acima do teto também é recusado; o único
-- UPDATE na tabela é a limpeza de e-mail da exclusão de conta, que é
-- best-effort e mexe em linhas de evento de pagamento, pequenas.)
-- Depois de conferir que não há linha grande antiga, valide à mão:
--   alter table public.analytics_events
--     validate constraint analytics_events_properties_size;
-- (Linhas antigas grandes saem sozinhas em 180 dias, por
-- cleanup_old_analytics_events.)
-- ════════════════════════════════════════════════════════════════════

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'analytics_events_properties_size'
      and conrelid = 'public.analytics_events'::regclass
  ) then
    alter table public.analytics_events
      add constraint analytics_events_properties_size
      check (octet_length(properties::text) <= 8192) not valid;
  end if;
end;
$$;
