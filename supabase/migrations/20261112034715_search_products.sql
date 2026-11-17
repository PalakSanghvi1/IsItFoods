-- Name search (build plan step 4.7): the fallback when there's no barcode to scan.
--
-- search_products(search) finds products by their name and brand, in `products` (USDA data and
-- label photos) and `off_products` (Open Food Facts). It's full-text search with English stemming,
-- so "crackers" finds "cracker", and the last word also matches as the start of a word, so results
-- appear while the shopper is still typing it. The closest matches come first: names where the
-- words are close together, and short names over long ones.
--
-- Returns at most `max_results` rows (20 by default, 50 at most):
--   barcode, name, brand, size, has_ingredients

-- The text each product is searched by. The index expressions must match the ones in the function
-- exactly, or the planner won't use them.
create index products_name_search on public.products using gin (
  to_tsvector('english', coalesce(brand_name, brand_owner, '') || ' ' || coalesce(name, ''))
);

create index off_products_name_search on public.off_products using gin (
  to_tsvector('english', coalesce(brands, '') || ' ' || coalesce(name, ''))
);

create function public.search_products(search text, max_results integer default 20)
returns table (barcode text, name text, brand text, size text, has_ingredients boolean)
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
        false as from_off
      from public.products p
      where to_tsvector('english', coalesce(p.brand_name, p.brand_owner, '') || ' ' || coalesce(p.name, ''))
        @@ terms
      limit 2000
    )
    union all
    (
      select null::uuid, o.barcode, o.name, o.brands, null::text,
        ts_rank_cd(to_tsvector('english', coalesce(o.brands, '') || ' ' || coalesce(o.name, '')), terms, 2),
        true
      from public.off_products o
      where to_tsvector('english', coalesce(o.brands, '') || ' ' || coalesce(o.name, '')) @@ terms
      limit 2000
    )
  ),
  best as (
    select c.* from candidates c order by c.rank desc, c.name limit wanted
  )
  -- Only the results are checked for a list: checking every candidate made a broad search slow.
  -- Every Open Food Facts product has a list; a USDA product almost always does.
  select b.barcode, b.name, b.brand, b.size,
    b.from_off or exists (select 1 from public.ingredient_snapshots s where s.product_id = b.id)
  from best b
  order by b.rank desc, b.name;
end;
$$;

-- Signed-in users only, like the tables it reads.
revoke execute on function public.search_products(text, integer) from public, anon;
grant execute on function public.search_products(text, integer) to authenticated;
