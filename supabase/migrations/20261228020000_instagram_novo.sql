-- Instagram da loja: troca o perfil antigo pelo novo (@prof.marciacardoso),
-- pedido pela dona da loja em 28/12/2026. Mexe só no link do rodapé e no
-- link e no @ da seção de redes; o resto da "Página da loja" fica como está.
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
),
rodape as (
  select setting_key,
         case
           when jsonb_typeof(valor -> 'footer') = 'object'
             then jsonb_set(valor, '{footer,instagramUrl}',
                            '"https://www.instagram.com/prof.marciacardoso"'::jsonb, true)
           else valor
         end as valor
    from atual
   where jsonb_typeof(valor) = 'object'
),
redes as (
  select setting_key,
         case
           when jsonb_typeof(valor -> 'socialProof') = 'object'
             then jsonb_set(
                    jsonb_set(valor, '{socialProof,instagramUrl}',
                              '"https://www.instagram.com/prof.marciacardoso"'::jsonb, true),
                    '{socialProof,instagramLabel}', '"@prof.marciacardoso"'::jsonb, true)
           else valor
         end as valor
    from rodape
)
update public.settings s
   set setting_value = r.valor,
       updated_at = now()
  from redes r
 where s.setting_key = r.setting_key;
