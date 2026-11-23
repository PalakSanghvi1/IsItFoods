-- One rule for which of a product's ingredient lists is current: the list shoppers see, the one
-- verified rules are compared against, and the one a label photo is checked against before it's
-- published. A review by Codex (during build plan step 4.8f) found the database picking it in
-- different ways:
--
-- - rules_to_recheck joined products, so a rule on a barcode only Open Food Facts has never showed
--   up. It also broke a tie between two lists of the same date and time differently from
--   label_snapshot_is_current.
-- - search_products looked for a stored list only through a products row that matched the search,
--   so a product named only by Open Food Facts kept showing Open Food Facts' list after a label
--   photo had replaced it.
-- - store_label_snapshot counted the rules checked against a different label from the list it had
--   just stored, even when that list, from an older photo, isn't the current one.
--
-- The rule (docs/architecture.md, "Ingredient data is a dated cache"):
--
-- 1. Our own stored lists (ingredient_snapshots: USDA and label photos) come first. Of those, the
--    newest by source_date, then the one stored last (created_at), then the larger id, so two
--    lists never tie.
-- 2. Open Food Facts' list (off_products) counts only when the barcode has none of ours.
--
-- Not by date across the two, because:
-- - Open Food Facts' date is when its product page was last edited, for any reason, not when its
--   list was. A newer page doesn't mean a newer list.
-- - A published label photo was confirmed by a shopper holding the package, and checked against
--   the list shoppers saw then: a different list needed another shopper's photo or the owner.
-- - off_products keeps Open Food Facts' row for every product without a USDA list, label-photo
--   products included, so comparing dates would let any edit to an Open Food Facts page replace a
--   list a shopper confirmed.
--
-- current_ingredient_list(barcode) is the rule. lookup_product, search_products,
-- label_snapshot_is_current, confirm_label_read, store_label_snapshot and rules_to_recheck all use
-- it. lookup_product, label_snapshot_is_current and confirm_label_read already picked lists this
-- way, so their answers don't change.

-- 1. The rule

-- A barcode's current ingredient list, or no row when it has none. snapshot_id is the
-- ingredient_snapshots row, or null for Open Food Facts' list.
create function public.current_ingredient_list(barcode text)
returns table (
  source text,
  source_date date,
  raw_text text,
  fingerprint text,
  parsed jsonb,
  snapshot_id uuid
)
language sql
stable
set search_path = ''
as $$
  select l.source, l.source_date, l.raw_text, l.fingerprint, l.parsed, l.snapshot_id
  from (
    (
      select s.source, s.source_date, s.raw_text, s.fingerprint, s.parsed, s.id as snapshot_id,
        1 as preference
      from public.products p
      join public.ingredient_snapshots s on s.product_id = p.id
      where p.barcode = current_ingredient_list.barcode
      order by s.source_date desc, s.created_at desc, s.id desc
      limit 1
    )
    union all
    (
      select 'open_food_facts', o.last_modified::date, o.ingredients_text, o.fingerprint, null, null,
        2
      from public.off_products o
      where o.barcode = current_ingredient_list.barcode
    )
  ) l
  order by l.preference
  limit 1;
$$;

-- Signed-in users can read every list it reads, and lookup_product and search_products run with
-- their access. The service role uses it for label photos and rules_to_recheck.
revoke execute on function public.current_ingredient_list(text) from public, anon;
grant execute on function public.current_ingredient_list(text) to authenticated, service_role;

-- 2. Label photos

-- As in 20261121233900_label_photo_candidates.sql. create or replace keeps each function's grants:
-- only the service role can call these.

create or replace function public.label_snapshot_is_current(snapshot uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce((
    select cur.snapshot_id = label_snapshot_is_current.snapshot
    from public.ingredient_snapshots s
    join public.products p on p.id = s.product_id
    cross join lateral public.current_ingredient_list(p.barcode) cur
    where s.id = label_snapshot_is_current.snapshot
  ), false);
$$;

-- As in 20261106215636_label_reading.sql, with the rules counted against the product's current
-- list, as rules_to_recheck lists them, which the new list is unless the product has a newer one.
create or replace function public.store_label_snapshot(
  barcode text,
  raw_text text,
  parsed jsonb,
  fingerprint text,
  photo_path text,
  source_date date
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  wanted constant text := store_label_snapshot.barcode;
  new_fingerprint constant text := store_label_snapshot.fingerprint;
  product uuid;
  created boolean;
  snapshot uuid;
  stale integer;
begin
  if wanted is null or wanted !~ '^[0-9]{14}$' then
    raise exception using
      errcode = '22023',
      message = 'Store a barcode as the 14-digit form normalizeBarcode() gives.';
  end if;

  insert into public.products (barcode) values (wanted)
  on conflict on constraint products_barcode_key do nothing
  returning id into product;
  created := product is not null;

  if product is null then
    select p.id into product from public.products p where p.barcode = wanted;
  end if;

  insert into public.ingredient_snapshots
    (product_id, source, source_date, raw_text, parsed, fingerprint, photo_path)
  values
    (product, 'label_photo', store_label_snapshot.source_date, store_label_snapshot.raw_text,
     store_label_snapshot.parsed, new_fingerprint, store_label_snapshot.photo_path)
  returning id into snapshot;

  select count(*) into stale
  from public.rule_labels rl
  join public.rules r on r.id = rl.rule_id
  cross join public.current_ingredient_list(wanted) cur
  where rl.barcode = wanted and r.status = 'active' and rl.fingerprint <> cur.fingerprint;

  return jsonb_build_object(
    'snapshot_id', snapshot,
    'product_id', product,
    'new_product', created,
    'rules_to_recheck', stale);
end;
$$;

-- As in 20261121233900_label_photo_candidates.sql, with the list shoppers see now from
-- current_ingredient_list.
create or replace function public.confirm_label_read(read_id uuid, shopper uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  read_barcode text;
  candidate public.label_reads;
  second public.label_reads;
  current_text text;
  stored jsonb;
begin
  -- One decision at a time for each barcode, so two shoppers confirming at once can't miss each
  -- other and the list compared against can't change underneath. The barcode's lock comes before
  -- any read's row lock, as in approve_label_read, so the two can't deadlock.
  select r.barcode into read_barcode from public.label_reads r where r.id = confirm_label_read.read_id;
  if read_barcode is not null then
    perform pg_advisory_xact_lock(hashtextextended('label-photo:' || read_barcode, 0));
  end if;

  select * into candidate from public.label_reads r where r.id = confirm_label_read.read_id for update;
  if not found or candidate.user_id is distinct from shopper then
    raise exception using errcode = 'P0002', message = 'No such read.';
  end if;

  -- Confirming again changes nothing.
  if candidate.published_at is not null then
    return jsonb_build_object(
      'status', 'published',
      'snapshot_id', candidate.snapshot_id,
      'product_id', (select s.product_id from public.ingredient_snapshots s where s.id = candidate.snapshot_id),
      'current', public.label_snapshot_is_current(candidate.snapshot_id),
      'rules_to_recheck', 0,
      'repeat', true);
  end if;
  if candidate.confirmed_at is not null then
    return jsonb_build_object('status', 'pending', 'repeat', true);
  end if;

  if candidate.outcome <> 'read' or candidate.barcode is null or candidate.raw_text is null
    or candidate.fingerprint is null or candidate.photo_path is null then
    raise exception using
      errcode = '22023',
      message = 'This read can''t be saved. Photograph the label for a product, from its result.';
  end if;
  if candidate.created_at < now() - interval '1 day' then
    raise exception using errcode = '22023', message = 'This read is too old to save. Take a new photo.';
  end if;

  update public.label_reads r set confirmed_at = now() where r.id = candidate.id;

  -- The list shoppers see now, as lookup_product shows it.
  select cur.raw_text into current_text from public.current_ingredient_list(candidate.barcode) cur;

  if current_text is null
    or public.label_text_key(current_text) <> public.label_text_key(candidate.raw_text) then
    -- A changed or first list needs another shopper's confirmed photo of the same list, and a
    -- different photo, not the same one sent again.
    select * into second
    from public.label_reads r
    where r.barcode = candidate.barcode
      and r.fingerprint = candidate.fingerprint
      and public.label_text_key(r.raw_text) = public.label_text_key(candidate.raw_text)
      and r.id <> candidate.id
      and r.confirmed_at is not null
      and r.published_at is null
      and r.user_id is distinct from candidate.user_id
      and r.photo_sha256 is distinct from candidate.photo_sha256
      and r.created_at > now() - interval '180 days'
    order by r.confirmed_at desc
    limit 1
    for update;
    if not found then
      return jsonb_build_object('status', 'pending', 'repeat', false);
    end if;
  end if;

  stored := public.store_label_snapshot(
    candidate.barcode, candidate.raw_text, null, candidate.fingerprint, candidate.photo_path,
    candidate.created_at::date);
  update public.label_reads r
  set published_at = now(), snapshot_id = (stored ->> 'snapshot_id')::uuid
  where r.id = candidate.id or r.id = second.id;
  return stored || jsonb_build_object(
    'status', 'published',
    'current', public.label_snapshot_is_current((stored ->> 'snapshot_id')::uuid),
    'repeat', false);
end;
$$;

-- 3. Rules to check again

-- As in 20261106215636_label_reading.sql: active rules checked against a version of a product's
-- label that is no longer its current list, now including barcodes only Open Food Facts has.
-- snapshot_id is null when the current list is Open Food Facts'.
create or replace view public.rules_to_recheck
with (security_invoker = true)
as
select
  rl.rule_id,
  rl.barcode,
  rl.fingerprint as checked_fingerprint,
  rl.checked_at,
  cur.snapshot_id,
  cur.fingerprint as current_fingerprint,
  cur.source,
  cur.source_date
from public.rule_labels rl
join public.rules r on r.id = rl.rule_id and r.status = 'active'
cross join lateral public.current_ingredient_list(rl.barcode) as cur
where cur.fingerprint <> rl.fingerprint;

-- Still only the service role. create or replace keeps the view's grants; this restates them.
revoke all on table public.rules_to_recheck from anon, authenticated;

-- 4. The barcode lookup and the name search

-- As in 20261121233900_label_photo_candidates.sql, with the list from current_ingredient_list.
create or replace function public.lookup_product(barcode text)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  wanted constant text := lookup_product.barcode;
  item public.products;
  off_item public.off_products;
  manufacturer uuid;
  list_source text;
  list_date date;
  list_text text;
  list_fingerprint text;
  list_parsed jsonb;
  list_snapshot uuid;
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
    select b.manufacturer_id into manufacturer from public.brands b where b.id = item.brand_id;
  end if;

  select cur.source, cur.source_date, cur.raw_text, cur.fingerprint, cur.parsed, cur.snapshot_id
  into list_source, list_date, list_text, list_fingerprint, list_parsed, list_snapshot
  from public.current_ingredient_list(wanted) cur;

  -- Open Food Facts gives the list when we have none of our own, and also names a product whose
  -- row was created from a label photo, with only its barcode.
  if list_snapshot is null or item.name is null then
    select * into off_item from public.off_products o where o.barcode = wanted;
  end if;

  if item.id is not null or off_item.barcode is not null then
    select ph.path into photo from public.product_photos ph where ph.barcode = wanted;
    select pc.claims into claims from public.product_claims pc where pc.barcode = wanted;
  end if;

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
        'name', coalesce(item.name, off_item.name),
        'brand', coalesce(item.brand_name, item.brand_owner, off_item.brands),
        'brand_owner', item.brand_owner,
        'size', coalesce(item.size, off_item.size),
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
      when list_source is not null then jsonb_build_object(
        'text', list_text,
        'source', list_source,
        'source_date', list_date,
        'fingerprint', list_fingerprint,
        'parsed', list_parsed)
    end,
    'check_label', cardinality(reasons) > 0,
    'check_label_reasons', to_jsonb(reasons),
    -- Credit whenever data from Open Food Facts is shown: its list, its name, or its claims. Its
    -- product pages accept our 14-digit barcodes.
    'attribution', case
      when (list_source is not null and list_snapshot is null)
        or (item.id is not null and item.name is null and off_item.barcode is not null)
        or claims is not null then jsonb_build_object(
        'text', 'Contains data from Open Food Facts, available under the Open Database License.',
        'url', 'https://world.openfoodfacts.org/product/' || coalesce(off_item.code, wanted),
        'license_url', 'https://opendatacommons.org/licenses/odbl/1.0/')
    end,
    -- Where the product's photo is on images.openfoodfacts.org, as in product_photos, or null.
    'photo', photo);
end;
$$;

-- As in 20261117204825_product_sizes_and_claims.sql, with each result's list from
-- current_ingredient_list, by barcode, so a product found through its Open Food Facts name shows
-- a label photo that replaced Open Food Facts' list. Same columns:
--   barcode, name, brand, size, has_ingredients, source, source_date, photo, claims
create or replace function public.search_products(search text, max_results integer default 20)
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
      select p.barcode, p.name, coalesce(p.brand_name, p.brand_owner) as brand, p.size,
        ts_rank_cd(
          to_tsvector('english', coalesce(p.brand_name, p.brand_owner, '') || ' ' || coalesce(p.name, '')),
          terms, 2) as rank
      from public.products p
      where to_tsvector('english', coalesce(p.brand_name, p.brand_owner, '') || ' ' || coalesce(p.name, ''))
        @@ terms
      limit 2000
    )
    union all
    (
      select o.barcode, o.name, o.brands, o.size,
        ts_rank_cd(to_tsvector('english', coalesce(o.brands, '') || ' ' || coalesce(o.name, '')), terms, 2)
      from public.off_products o
      where to_tsvector('english', coalesce(o.brands, '') || ' ' || coalesce(o.name, '')) @@ terms
      limit 2000
    )
  ),
  best as (
    select c.* from candidates c order by c.rank desc, c.name limit wanted
  )
  -- Only the results are looked up for their list. Doing this for every candidate made a broad
  -- search slow.
  select b.barcode, b.name, b.brand, b.size,
    cur.source is not null,
    cur.source,
    cur.source_date,
    ph.path,
    pc.claims
  from best b
  left join lateral public.current_ingredient_list(b.barcode) cur on true
  left join public.product_photos ph on ph.barcode = b.barcode
  left join public.product_claims pc on pc.barcode = b.barcode
  order by b.rank desc, b.name;
end;
$$;
