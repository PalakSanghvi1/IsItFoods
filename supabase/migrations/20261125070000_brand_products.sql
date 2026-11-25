-- A brand's products, so the owner can use one rule's evidence for the others it's about (the admin
-- app's "Use it for more products"). Each still gets a rule of its own, checked against its own list,
-- through admin-review's add_rule: this only reads.

-- {"products": [...], "more": whether there are others past the limit}. Each is as lookup_product
-- answers, as far as the page uses it: its names, size, claims and current list. Those of exactly
-- this brand, whatever its case, from both tables. Open Food Facts can name several brands, and its
-- counts only where we don't have one of our own.
create function public.admin_brand_products(brand text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  most constant integer := 500;
  wanted constant text := lower(btrim(brand));
  -- Finds them by the search indexes, whose text has the brand in it. The brand is compared after.
  terms constant tsquery := plainto_tsquery('english', wanted);
begin
  perform public.require_admin();
  if wanted is null or numnode(terms) = 0 then
    raise exception using errcode = '22023', message = 'Say which brand.';
  end if;

  return (
    with found as (
      select p.barcode from public.products p
      where to_tsvector('english', coalesce(p.brand_name, p.brand_owner, '') || ' ' || coalesce(p.name, ''))
          @@ terms
        and lower(btrim(coalesce(p.brand_name, p.brand_owner))) = wanted
      union
      select o.barcode from public.off_products o
      where to_tsvector('english', coalesce(o.brands, '') || ' ' || coalesce(o.name, '')) @@ terms
        and exists (
          select from unnest(string_to_array(lower(o.brands), ',')) one where btrim(one) = wanted)
        and not exists (
          select from public.products p
          where p.barcode = o.barcode and coalesce(p.brand_name, p.brand_owner) is not null)
    ),
    shown as (select f.barcode from found f order by f.barcode limit most)
    select jsonb_build_object(
      'products', coalesce(jsonb_agg(
        jsonb_build_object(
          'barcode', s.barcode,
          'found', true,
          'product', jsonb_build_object(
            'name', coalesce(p.name, o.name),
            'brand', coalesce(p.brand_name, p.brand_owner, o.brands),
            'size', coalesce(p.size, o.size),
            'brand_id', p.brand_id,
            'product_line_id', p.product_line_id,
            'manufacturer_id', b.manufacturer_id,
            'claims', pc.claims),
          'ingredients', case when cur.source is not null then jsonb_build_object(
            'text', cur.raw_text,
            'source', cur.source,
            'source_date', cur.source_date,
            'fingerprint', cur.fingerprint) end,
          'attribution', null)
        order by coalesce(p.name, o.name), s.barcode), '[]'),
      'more', (select count(*) from found) > most)
    from shown s
    left join public.products p on p.barcode = s.barcode
    left join public.brands b on b.id = p.brand_id
    left join public.off_products o on o.barcode = s.barcode
    left join public.product_claims pc on pc.barcode = s.barcode
    left join lateral public.current_ingredient_list(s.barcode) cur on true);
end;
$$;

revoke execute on function public.admin_brand_products(text) from public, anon;
grant execute on function public.admin_brand_products(text) to authenticated;
