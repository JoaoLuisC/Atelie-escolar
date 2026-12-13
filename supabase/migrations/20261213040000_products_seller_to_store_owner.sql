-- ════════════════════════════════════════════════════════════════════
-- Produtos sem dona → dona da loja (M26 da revisão de 12/12/2026)
--
-- PROBLEMA: `products.seller_id` nasceu nullable (20261026000001) para o
-- catálogo legado, e o POST do admin criava produto sem dono. O painel da
-- loja recorta tudo pelo `seller_id` da dona (lib/seller-scope.js), então um
-- produto sem dono some dela — e com ele os pedidos e as DEVOLUÇÕES. Uma
-- cliente pede desistência dentro dos 7 dias e ninguém vê pela interface.
--
-- O QUE FAZ:
--   1. Lê a dona em `settings.storeOwner` ({"sellerId": "<uuid>"}, gravado
--      pelo admin em handlers/admin/store-owner.js). Só segue se o id for um
--      UUID de um perfil com papel SELLER — o mesmo critério do login
--      (lib/store-owner.js). Sem dona válida, NÃO mexe em nada: não há a quem
--      atribuir, e chutar um dono seria pior que deixar nulo.
--   2. Atribui a ela todo produto com `seller_id` nulo.
--   3. Torna `seller_id` NOT NULL — mas só se não sobrou nenhum nulo E havia
--      dona. Por que condicional: `set not null` FALHA se houver um nulo, e
--      num banco novo (sem dona, ex.: `supabase db reset` + seed de exemplo,
--      que insere produtos sem dono) a coluna obrigatória quebraria o seed e o
--      cadastro pelo admin. Nesses casos fica nullable e um NOTICE explica.
--
-- A tabela é travada para escrita (SHARE ROW EXCLUSIVE) do começo ao fim:
-- sem isso, um produto sem dono inserido entre o UPDATE e o ALTER faria o
-- `set not null` falhar e desfazer a atribuição inteira. Leituras seguem
-- normais; a trava dura o tempo da migration (catálogo de dezenas de linhas).
--
-- Idempotente: na segunda vez o UPDATE afeta 0 linhas e o `set not null` numa
-- coluna já NOT NULL não faz nada.
-- ════════════════════════════════════════════════════════════════════

do $$
declare
  v_setting jsonb;
  v_text text;
  v_owner uuid;
  v_assigned bigint := 0;
  v_remaining bigint := 0;
begin
  lock table public.products in share row exclusive mode;

  select s.setting_value into v_setting
  from public.settings s
  where s.setting_key = 'storeOwner';

  -- O painel grava um objeto; uma gravação antiga pode ter guardado o objeto
  -- como TEXTO JSON (lib/store-owner.js aceita os dois formatos).
  if v_setting is not null and jsonb_typeof(v_setting) = 'string' then
    begin
      v_setting := (v_setting #>> '{}')::jsonb;
    exception when others then
      v_setting := null;
    end;
  end if;

  if v_setting is not null and jsonb_typeof(v_setting) = 'object' then
    v_text := lower(btrim(coalesce(v_setting ->> 'sellerId', '')));
  end if;

  if v_text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select p.id into v_owner
    from public.profiles p
    where p.id = v_text::uuid
      and lower(p.role) = 'seller';
  end if;

  if v_owner is null then
    raise notice 'M26: settings.storeOwner não aponta para uma professora válida. Produtos sem dono ficaram como estavam e products.seller_id continua aceitando nulo. Defina a dona no painel da plataforma e rode esta migration de novo.';
    return;
  end if;

  update public.products
  set seller_id = v_owner
  where seller_id is null;
  get diagnostics v_assigned = row_count;
  raise notice 'M26: % produto(s) sem dono atribuído(s) à dona da loja (%).', v_assigned, v_owner;

  select count(*) into v_remaining from public.products where seller_id is null;
  if v_remaining > 0 then
    raise notice 'M26: ainda há % produto(s) sem dono; products.seller_id continua aceitando nulo.', v_remaining;
    return;
  end if;

  begin
    alter table public.products alter column seller_id set not null;
    raise notice 'M26: products.seller_id agora é obrigatório.';
  exception when others then
    -- Não desfaz a atribuição acima por causa da restrição: ela é o que
    -- devolve os produtos (e as devoluções) ao painel da dona.
    raise notice 'M26: não foi possível tornar products.seller_id obrigatório (%). A atribuição foi mantida.', sqlerrm;
  end;
end;
$$;

comment on column public.products.seller_id is
  'Professora dona do produto. O admin cria já com a dona da loja (settings.storeOwner); NOT NULL desde 20261213040000 quando havia dona e nenhum produto ficou sem dono.';
