-- The barcode lookup: a barcode in; out, the product, its newest ingredient list with the list's
-- source and date, and whether to suggest "Check the label?".
--
-- The app normalizes the scanned barcode first with normalizeBarcode() from the engine, so this
-- takes the zero-padded GTIN-14 the tables use. It looks in products (USDA data and label photos)
-- first, then in off_products (Open Food Facts), whose results carry the credit its license
-- requires. It reads only what the signed-in user can read, so it runs with their access.
--
-- "Check the label?" is suggested when there's no list, when the list came from a database (USDA
-- or Open Food Facts) rather than a label photo, or when it's more than about six months old
-- (docs/architecture.md, "Ingredient data is a dated cache").
--
-- Returns, for example:
--   {"barcode": "00664164101852", "found": true,
--    "product": {"name": ..., "brand": ..., "brand_owner": ..., "size": null,
--                "brand_id": null, "product_line_id": null, "manufacturer_id": null},
--    "ingredients": {"text": ..., "source": "usda", "source_date": "2018-03-11",
--                    "fingerprint": ..., "parsed": null},
--    "check_label": true, "check_label_reasons": ["database", "old"], "attribution": null}
create function public.lookup_product(barcode text)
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
    end);
end;
$$;

-- Signed-in users only, like the tables it reads.
revoke execute on function public.lookup_product(text) from public, anon;
grant execute on function public.lookup_product(text) to authenticated;
