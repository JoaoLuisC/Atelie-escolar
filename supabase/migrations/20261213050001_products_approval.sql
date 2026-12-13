-- Revisão de 12/12/2026 — B6: moderação do material de professora.
--
-- O material cadastrado pela área do professor nascia ativo e ia direto para
-- a loja, sem o administrador ver. Agora ele nasce com active = false e só
-- entra na loja quando o admin ativa pelo painel. A coluna approved_at marca
-- essa aprovação e separa "aguardando aprovação" (approved_at nulo) de
-- "pausado pela professora" (approved_at preenchido, active = false): a
-- professora só consegue reativar o que o admin já aprovou.
--
-- Quem grava approved_at é o servidor (handlers/admin/products.js) quando o
-- admin ativa um produto ou cria um produto já ativo.
--
-- Backfill: tudo o que já existe foi aceito pelas regras antigas (estava ou
-- esteve na loja), então recebe approved_at — nada some da loja nem trava a
-- professora que tinha pausado o próprio material. O backfill roda SÓ na
-- execução que cria a coluna: rodar de novo não aprova material novo que
-- esteja esperando o admin.

do $$
begin
  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'products'
      and column_name = 'approved_at'
  ) then
    alter table public.products add column approved_at timestamptz;

    update public.products
    set approved_at = coalesce(updated_at, created_at, now())
    where approved_at is null;
  end if;
end
$$;

comment on column public.products.approved_at is
  'Quando o admin aprovou o produto para a loja. Nulo = material de professora aguardando aprovação.';
