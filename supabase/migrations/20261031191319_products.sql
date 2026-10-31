-- Products, the brand hierarchy that rule scopes use, and the ingredient lists we have for each
-- product.
--
-- Imports (USDA, Open Food Facts) and the label-reading function write these with the service
-- role. The app only reads them, so nobody can rewrite a shared ingredient list directly.

create table public.manufacturers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);

create table public.brands (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  manufacturer_id uuid references public.manufacturers (id) on delete set null,
  created_at timestamptz not null default now()
);

create index brands_manufacturer_id on public.brands (manufacturer_id);

create table public.product_lines (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  brand_id uuid not null references public.brands (id) on delete cascade,
  created_at timestamptz not null default now()
);

create index product_lines_brand_id on public.product_lines (brand_id);

create table public.products (
  id uuid primary key default gen_random_uuid(),
  -- The GTIN-14, zero-padded: a 12-digit UPC-A gets two leading zeros and an EAN-13 one, so the
  -- same product matches however its barcode was printed.
  barcode text not null unique check (barcode ~ '^[0-9]{14}$'),
  name text,
  brand_id uuid references public.brands (id) on delete set null,
  product_line_id uuid references public.product_lines (id) on delete set null,
  size text,
  market text not null default 'US',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index products_brand_id on public.products (brand_id);
create index products_product_line_id on public.products (product_line_id);

create trigger products_set_updated_at
  before update on public.products
  for each row execute function public.set_updated_at();

-- A product's ingredient list from one source on one date: a dated cache. The newest one is the
-- product's current list, and a newer label photo with different text replaces it for everyone.
create table public.ingredient_snapshots (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products (id) on delete cascade,
  source text not null check (source in ('label_photo', 'usda', 'open_food_facts', 'manual')),
  -- When the data is from: the photo's date, or the source's publication date.
  source_date date not null,
  raw_text text not null,
  -- The parser's output, so the app doesn't have to parse it again.
  parsed jsonb,
  -- labelFingerprint(raw_text). Rules record the fingerprint of the label they were checked
  -- against, and stop applying when it changes.
  fingerprint text not null,
  -- The label photo in storage, for label_photo snapshots.
  photo_path text,
  created_at timestamptz not null default now()
);

create index ingredient_snapshots_newest
  on public.ingredient_snapshots (product_id, source_date desc, created_at desc);

-- Access: read-only for signed-in users.

alter table public.manufacturers enable row level security;
revoke all on table public.manufacturers from anon, authenticated;
grant select on table public.manufacturers to authenticated;
create policy "Signed-in users can read manufacturers"
  on public.manufacturers for select to authenticated using (true);

alter table public.brands enable row level security;
revoke all on table public.brands from anon, authenticated;
grant select on table public.brands to authenticated;
create policy "Signed-in users can read brands"
  on public.brands for select to authenticated using (true);

alter table public.product_lines enable row level security;
revoke all on table public.product_lines from anon, authenticated;
grant select on table public.product_lines to authenticated;
create policy "Signed-in users can read product lines"
  on public.product_lines for select to authenticated using (true);

alter table public.products enable row level security;
revoke all on table public.products from anon, authenticated;
grant select on table public.products to authenticated;
create policy "Signed-in users can read products"
  on public.products for select to authenticated using (true);

alter table public.ingredient_snapshots enable row level security;
revoke all on table public.ingredient_snapshots from anon, authenticated;
grant select on table public.ingredient_snapshots to authenticated;
create policy "Signed-in users can read ingredient lists"
  on public.ingredient_snapshots for select to authenticated using (true);
