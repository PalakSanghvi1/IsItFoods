-- Name search and the barcode lookup now help the shopper tell look-alike products apart. The
-- owner searched for a cookie and opened a look-alike whose Open Food Facts list was a different
-- recipe.
--
-- 1. product_photos: a small front-of-package photo for each product Open Food Facts has one for,
--    whether its list came from USDA or Open Food Facts. The import (scripts/off-import.ts)
--    writes it with the service role; the app only reads it.
-- 2. search_products(search) now also says where each product's ingredient list came from, and
--    when, so an old or crowd-sourced list stands out, and returns its photo:
--      barcode, name, brand, size, has_ingredients, source, source_date, photo
--    `source` and `source_date` are null when there's no list, `photo` when there's no photo. The
--    search and its ranking are unchanged.
-- 3. lookup_product(barcode) now also returns "photo".

-- 1. Photos

-- Open Food Facts' photos are under Creative Commons Attribution-ShareAlike 3.0, so the app
-- credits Open Food Facts wherever one appears. The phone loads them from images.openfoodfacts.org.
create table public.product_photos (
  -- The GTIN-14, as in products and off_products.
  barcode text primary key check (barcode ~ '^[0-9]{14}$'),
  -- Where the photo is on images.openfoodfacts.org, between "/images/products/" and the size
  -- (".200.jpg" or ".400.jpg"), such as "004/400/008/3779/front_en.9". Only digits, slashes and
  -- the photo's name, so a link built from it can only lead there.
  path text not null check (path ~ '^[0-9]+(/[0-9]+)*/front_[a-z]{2}\.[0-9]+$')
);

-- Access: read-only for signed-in users.

alter table public.product_photos enable row level security;
revoke all on table public.product_photos from anon, authenticated;
grant select on table public.product_photos to authenticated;
create policy "Signed-in users can read product photos"
  on public.product_photos for select to authenticated using (true);

-- 2. Name search

-- A function's columns can't change in place, so it's dropped and created again.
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
  photo text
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
      select null::uuid, o.barcode, o.name, o.brands, null::text,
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
    ph.path
  from best b
  left join lateral (
    select s.source, s.source_date
    from public.ingredient_snapshots s
    where s.product_id = b.id
    order by s.source_date desc, s.created_at desc
    limit 1
  ) latest on true
  left join public.product_photos ph on ph.barcode = b.barcode
  order by b.rank desc, b.name;
end;
$$;

-- Signed-in users only, like the tables it reads.
revoke execute on function public.search_products(text, integer) from public, anon;
grant execute on function public.search_products(text, integer) to authenticated;

-- 3. The barcode lookup, as in 20261101183826_lookup_product.sql, with "photo" added.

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
        'manufacturer_id', manufacturer)
      when off_item.barcode is not null then jsonb_build_object(
        'name', off_item.name,
        'brand', off_item.brands,
        'brand_owner', null,
        'size', null,
        'brand_id', null,
        'product_line_id', null,
        'manufacturer_id', null)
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
    'attribution', case
      when latest.id is null and off_item.barcode is not null then jsonb_build_object(
        'text', 'Contains data from Open Food Facts, available under the Open Database License.',
        'url', 'https://world.openfoodfacts.org/product/' || off_item.code,
        'license_url', 'https://opendatacommons.org/licenses/odbl/1.0/')
    end,
    -- Where the product's photo is on images.openfoodfacts.org, as in product_photos, or null.
    'photo', photo);
end;
$$;
