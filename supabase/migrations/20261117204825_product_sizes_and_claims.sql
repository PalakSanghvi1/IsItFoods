-- Products now say what sets them apart from look-alikes: their package size, and claims such as
-- "gluten free" that usually mean a different recipe. The owner opened a cookie whose name didn't
-- say it was the gluten-free one, and a pancake mix whose name didn't say which version it was.
--
-- 1. Sizes. products.size, empty until now, gets USDA's package weight from the USDA import, and
--    off_products gains a size from Open Food Facts' quantity. Both are kept as the package prints
--    them, shortened to their first part: "19 oz/538 g" is kept as "19 oz".
-- 2. product_claims: claims from Open Food Facts' labels, for each product we have, whether its
--    list came from USDA or Open Food Facts. The import (scripts/off-import.ts) writes it with the
--    service role; the app only reads it. Only claims that tell versions of a product apart are
--    kept, as fixed keys the app words itself. Diet claims such as "vegan" are left out, so a
--    package's claim never sits next to a different verdict from the rules.
-- 3. search_products and lookup_product return both. lookup_product credits Open Food Facts when
--    a product's claims came from there, as its license asks.

-- 1. Sizes

alter table public.off_products add column size text;

-- 2. Claims

create table public.product_claims (
  -- The GTIN-14, as in products and off_products.
  barcode text primary key check (barcode ~ '^[0-9]{14}$'),
  claims text[] not null check (
    cardinality(claims) > 0
    and claims <@ array['gluten_free', 'organic', 'no_added_sugar', 'sugar_free', 'lactose_free']
  )
);

-- Access: read-only for signed-in users.

alter table public.product_claims enable row level security;
revoke all on table public.product_claims from anon, authenticated;
grant select on table public.product_claims to authenticated;
create policy "Signed-in users can read product claims"
  on public.product_claims for select to authenticated using (true);

-- 3. Name search, as in 20261117180049_search_sources_and_photos.sql, with Open Food Facts sizes
-- and `claims` (null when there are none) added:
--   barcode, name, brand, size, has_ingredients, source, source_date, photo, claims

drop function public.search_products(text, integer);

create function public.search_products(search text, max_results integer default 20)
returns table (
  barcode text,
  name text,
  brand text,
  size text,
  has_ingredients boolean,
  source text,
  source_date date,
  photo text,
  claims text[]
)
language plpgsql
stable
set search_path = ''
as $$
declare
  wanted constant integer := least(greatest(coalesce(max_results, 20), 1), 50);
  -- Only letters and digits are kept, so nothing typed can change the query's syntax. At most
  -- eight words.
  words text[] := (array_remove(regexp_split_to_array(lower(coalesce(search, '')), '[^[:alnum:]]+'), ''))[1:8];
  final_word text;
  terms tsquery;
begin
  if cardinality(words) = 0 then
    return;
  end if;
  -- The last word matches as a prefix once it has three letters, so "cheddar crack" finds
  -- "cheddar crackers". A shorter one would match far too much to rank quickly.
  final_word := words[cardinality(words)];
  if length(final_word) >= 3 then
    words[cardinality(words)] := final_word || ':*';
  end if;
  terms := to_tsquery('english', array_to_string(words, ' & '));
  -- A search of only common words, like "the", leaves nothing to search for.
  if numnode(terms) = 0 then
    return;
  end if;

  return query
  with candidates as (
    -- Each table gives at most 2,000 matches to rank, which keeps a broad search like "cheese"
    -- fast. More words narrow it. The rank is how close together the words are, divided by the
    -- name's length.
    (
      select p.id, p.barcode, p.name, coalesce(p.brand_name, p.brand_owner) as brand, p.size,
        ts_rank_cd(
          to_tsvector('english', coalesce(p.brand_name, p.brand_owner, '') || ' ' || coalesce(p.name, '')),
          terms, 2) as rank,
        null::date as off_date
      from public.products p
      where to_tsvector('english', coalesce(p.brand_name, p.brand_owner, '') || ' ' || coalesce(p.name, ''))
        @@ terms
      limit 2000
    )
    union all
    (
      select null::uuid, o.barcode, o.name, o.brands, o.size,
        ts_rank_cd(to_tsvector('english', coalesce(o.brands, '') || ' ' || coalesce(o.name, '')), terms, 2),
        o.last_modified::date
      from public.off_products o
      where to_tsvector('english', coalesce(o.brands, '') || ' ' || coalesce(o.name, '')) @@ terms
      limit 2000
    )
  ),
  best as (
    select c.* from candidates c order by c.rank desc, c.name limit wanted
  )
  -- Only the results are looked up for their list, as lookup_product does: the newest one, so a
  -- label photo beats older USDA data. Doing this for every candidate made a broad search slow.
  select b.barcode, b.name, b.brand, b.size,
    b.off_date is not null or latest.source is not null,
    coalesce(latest.source, case when b.off_date is not null then 'open_food_facts' end),
    coalesce(latest.source_date, b.off_date),
    ph.path,
    pc.claims
  from best b
  left join lateral (
    select s.source, s.source_date
    from public.ingredient_snapshots s
    where s.product_id = b.id
    order by s.source_date desc, s.created_at desc
    limit 1
  ) latest on true
  left join public.product_photos ph on ph.barcode = b.barcode
  left join public.product_claims pc on pc.barcode = b.barcode
  order by b.rank desc, b.name;
end;
$$;

-- Signed-in users only, like the tables it reads.
revoke execute on function public.search_products(text, integer) from public, anon;
grant execute on function public.search_products(text, integer) to authenticated;

-- The barcode lookup, as in 20261117180049_search_sources_and_photos.sql, with the Open Food Facts
-- size and "claims" in "product", and the credit when the claims came from Open Food Facts.

create or replace function public.lookup_product(barcode text)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  wanted constant text := lookup_product.barcode;
  item public.products;
  latest public.ingredient_snapshots;
  off_item public.off_products;
  manufacturer uuid;
  list_source text;
  list_date date;
  reasons text[] := '{}';
  photo text;
  claims text[];
begin
  if wanted is null or wanted !~ '^[0-9]{14}$' then
    raise exception using
      errcode = '22023',
      message = 'Look up a barcode as the 14-digit form normalizeBarcode() gives.';
  end if;

  select * into item from public.products p where p.barcode = wanted;
  if found then
    select * into latest
    from public.ingredient_snapshots s
    where s.product_id = item.id
    order by s.source_date desc, s.created_at desc
    limit 1;
    select b.manufacturer_id into manufacturer from public.brands b where b.id = item.brand_id;
  end if;

  if latest.id is null then
    select * into off_item from public.off_products o where o.barcode = wanted;
  end if;

  if item.id is not null or off_item.barcode is not null then
    select ph.path into photo from public.product_photos ph where ph.barcode = wanted;
    select pc.claims into claims from public.product_claims pc where pc.barcode = wanted;
  end if;

  list_source := coalesce(latest.source, case when off_item.barcode is not null then 'open_food_facts' end);
  list_date := coalesce(latest.source_date, off_item.last_modified::date);
  if list_source is null then
    reasons := array['missing'];
  else
    if list_source in ('usda', 'open_food_facts') then reasons := array_append(reasons, 'database'); end if;
    if list_date < current_date - interval '6 months' then reasons := array_append(reasons, 'old'); end if;
  end if;

  return jsonb_build_object(
    'barcode', wanted,
    'found', item.id is not null or off_item.barcode is not null,
    'product', case
      when item.id is not null then jsonb_build_object(
        'name', item.name,
        'brand', coalesce(item.brand_name, item.brand_owner),
        'brand_owner', item.brand_owner,
        'size', item.size,
        'brand_id', item.brand_id,
        'product_line_id', item.product_line_id,
        'manufacturer_id', manufacturer,
        'claims', claims)
      when off_item.barcode is not null then jsonb_build_object(
        'name', off_item.name,
        'brand', off_item.brands,
        'brand_owner', null,
        'size', off_item.size,
        'brand_id', null,
        'product_line_id', null,
        'manufacturer_id', null,
        'claims', claims)
    end,
    'ingredients', case
      when latest.id is not null then jsonb_build_object(
        'text', latest.raw_text,
        'source', latest.source,
        'source_date', latest.source_date,
        'fingerprint', latest.fingerprint,
        'parsed', latest.parsed)
      when off_item.barcode is not null then jsonb_build_object(
        'text', off_item.ingredients_text,
        'source', 'open_food_facts',
        'source_date', off_item.last_modified::date,
        'fingerprint', off_item.fingerprint,
        'parsed', null)
    end,
    'check_label', cardinality(reasons) > 0,
    'check_label_reasons', to_jsonb(reasons),
    -- Credit whenever data from Open Food Facts is shown: its list, or its claims. Its product
    -- pages accept our 14-digit barcodes.
    'attribution', case
      when (latest.id is null and off_item.barcode is not null) or claims is not null then jsonb_build_object(
        'text', 'Contains data from Open Food Facts, available under the Open Database License.',
        'url', 'https://world.openfoodfacts.org/product/' || coalesce(off_item.code, wanted),
        'license_url', 'https://opendatacommons.org/licenses/odbl/1.0/')
    end,
    -- Where the product's photo is on images.openfoodfacts.org, as in product_photos, or null.
    'photo', photo);
end;
$$;
