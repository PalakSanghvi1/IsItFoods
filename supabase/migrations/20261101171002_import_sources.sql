-- What the USDA and Open Food Facts imports need: the brand as the source printed it, the
-- source's own id for each ingredient list, and one list per product from each source.

-- The brand and its owner as printed by the source, before they're matched to rows in brands and
-- manufacturers (which brand rules need).
alter table public.products
  add column brand_name text,
  add column brand_owner text;

-- The source's own id for the list, like USDA's FDC id, so the next import finds it again.
alter table public.ingredient_snapshots
  add column source_ref text;

-- An import keeps one list per product and source, and updates it in place when the source's text
-- changes. Label photos keep their history.
create unique index ingredient_snapshots_one_per_import
  on public.ingredient_snapshots (product_id, source)
  where source in ('usda', 'open_food_facts');
