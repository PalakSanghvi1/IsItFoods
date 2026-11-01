-- US products from Open Food Facts that USDA lacks, with their ingredient lists.
--
-- Open Food Facts is licensed under the Open Database License (ODbL), whose share-alike applies
-- to databases built from it. So its data stays in this table, apart from our own, and the app
-- credits it wherever this data appears: "Contains data from Open Food Facts, available under the
-- Open Database License."
--
-- A barcode lookup checks products first and falls back to this table. The import
-- (scripts/off-import.ts) writes it with the service role; the app only reads it.

create table public.off_products (
  -- The GTIN-14, as in products.
  barcode text primary key check (barcode ~ '^[0-9]{14}$'),
  -- The barcode as Open Food Facts lists it, for linking back to its page.
  code text not null,
  name text,
  brands text,
  ingredients_text text not null,
  -- labelFingerprint(ingredients_text), as in ingredient_snapshots.
  fingerprint text not null,
  -- When the product was last edited on Open Food Facts: the date the data is from.
  last_modified timestamptz not null,
  imported_at timestamptz not null default now()
);

-- Access: read-only for signed-in users.

alter table public.off_products enable row level security;
revoke all on table public.off_products from anon, authenticated;
grant select on table public.off_products to authenticated;
create policy "Signed-in users can read Open Food Facts products"
  on public.off_products for select to authenticated using (true);
