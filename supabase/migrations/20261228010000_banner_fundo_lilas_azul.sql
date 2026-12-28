-- Fundo do banner da home: troca o degradê rosa pelo lilás → azul do modelo
-- escolhido pela dona da loja (28/12/2026). Só mexe nos três campos do fundo;
-- título, frase, botão e o resto da "Página da loja" ficam como estão.
--
-- `setting_value` é jsonb, mas versões antigas gravaram o JSON como texto
-- dentro do jsonb: o `case` abre esse caso antes de editar.
with atual as (
  select setting_key,
         case
           when jsonb_typeof(setting_value) = 'string' then (setting_value #>> '{}')::jsonb
           else setting_value
         end as valor
    from public.settings
   where setting_key = 'homeContent'
)
update public.settings s
   set setting_value = jsonb_set(
         jsonb_set(
           jsonb_set(a.valor, '{hero,backgroundStyle}', '"linear"'::jsonb, true),
           '{hero,backgroundStops}', '["#eadcff", "#cdeeff"]'::jsonb, true),
         '{hero,gradientAngle}', '145'::jsonb, true),
       updated_at = now()
  from atual a
 where s.setting_key = a.setting_key
   and jsonb_typeof(a.valor) = 'object'
   and jsonb_typeof(a.valor -> 'hero') = 'object';
