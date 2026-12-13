-- ════════════════════════════════════════════════════════════════════
-- Produto à venda precisa de nome e de preço. Revisão de 12/12/2026, B15.
--
-- O PUT do painel gravava `price: 0` (ou negativo) e nome em branco, e o
-- produto continuava à venda. A validação agora está no handler
-- (productUpdateSchema); estes CHECKs são a garantia no banco.
--
-- Cada CHECK nasce NOT VALID (vale para toda escrita nova) e em seguida é
-- validado contra as linhas existentes. Se algum produto antigo violar a
-- regra, a validação é adiada com um NOTICE em vez de derrubar a migration:
-- corrija o produto (preço maior que zero e nome preenchido) e rode
--   alter table public.products validate constraint <nome>;
-- Enquanto isso, esse produto só pode ser salvo já corrigido.
--
-- Idempotente.
-- ════════════════════════════════════════════════════════════════════

do $$
declare
  rule record;
begin
  for rule in
    select * from (values
      ('products_price_positive', 'check (price > 0)'),
      ('products_name_not_blank', 'check (btrim(name) <> '''')')
    ) as r(conname, definition)
  loop
    if not exists (
      select 1 from pg_constraint
       where conname = rule.conname and conrelid = 'public.products'::regclass
    ) then
      execute format('alter table public.products add constraint %I %s not valid',
                     rule.conname, rule.definition);
    end if;

    if exists (
      select 1 from pg_constraint
       where conname = rule.conname
         and conrelid = 'public.products'::regclass
         and not convalidated
    ) then
      begin
        execute format('alter table public.products validate constraint %I', rule.conname);
      exception when check_violation then
        raise notice '% ficou NOT VALID: há produto que viola a regra. Corrija e valide à mão.',
          rule.conname;
      end;
    end if;
  end loop;
end$$;
