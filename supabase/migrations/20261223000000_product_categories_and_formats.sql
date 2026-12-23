-- 23/12/2026 — produto em VÁRIAS categorias e formatos por produto.
--
-- 1) product_categories (muitos para muitos)
--
-- Até aqui cada produto tinha uma categoria só (products.category_id). A dona
-- da loja precisa do mesmo material em mais de uma: um painel de "Volta às
-- Aulas" que também é "Atividades Festivas". Esta tabela liga produto e
-- categoria sem limite dos dois lados.
--
-- products.category_id CONTINUA existindo e passa a ser a categoria PRINCIPAL
-- (a primeira marcada no cadastro): é ela que aparece na etiqueta do card e
-- que alimenta relatórios e sugestões de compra. O servidor trata como
-- categorias do produto a principal MAIS as linhas daqui, então um produto
-- sem linha nesta tabela continua na categoria de sempre.
--
-- Backfill: cada produto entra aqui com a categoria que já tinha. Nada muda
-- na loja ao aplicar a migration.
--
-- Só a service_role lê e escreve (RLS ligado, sem policy): quem consulta é o
-- servidor (lib/product-categories.js).
--
-- 2) products.formats
--
-- A linha "PDF · Canva · Imprimível" do card era fixa no código e valia para
-- todos os produtos — e a loja não entrega arquivo editável no Canva. Agora
-- cada produto diz os seus formatos (cadastro do produto, no painel). O
-- padrão é PDF + Imprimível. Valores aceitos pelo servidor: pdf, imprimivel,
-- canva.

create table if not exists public.product_categories (
  product_id uuid not null references public.products (id) on delete cascade,
  category_id uuid not null references public.categories (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (product_id, category_id)
);

create index if not exists product_categories_category_id_idx
  on public.product_categories (category_id);

alter table public.product_categories enable row level security;

insert into public.product_categories (product_id, category_id)
select id, category_id
from public.products
where category_id is not null
on conflict do nothing;

alter table public.products
  add column if not exists formats jsonb not null default '["pdf","imprimivel"]'::jsonb;
