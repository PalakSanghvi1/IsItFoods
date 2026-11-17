-- Name search results now say where each product's ingredient list came from and when, so the
-- shopper can tell an old or crowd-sourced list from a recent one, and pick the right product
-- among look-alikes by the barcode number the app shows next to it. The owner searched for a
-- cookie and opened a look-alike whose Open Food Facts list was a different recipe.
--
-- search_products(search) now returns:
--   barcode, name, brand, size, has_ingredients, source, source_date
-- `source` and `source_date` are null when there's no list. The search and its ranking are
-- unchanged.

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
  source_date date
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
    coalesce(latest.source_date, b.off_date)
  from best b
  left join lateral (
    select s.source, s.source_date
    from public.ingredient_snapshots s
    where s.product_id = b.id
    order by s.source_date desc, s.created_at desc
    limit 1
  ) latest on true
  order by b.rank desc, b.name;
end;
$$;

-- Signed-in users only, like the tables it reads.
revoke execute on function public.search_products(text, integer) from public, anon;
grant execute on function public.search_products(text, integer) to authenticated;
