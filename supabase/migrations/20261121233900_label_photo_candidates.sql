-- Label photos now wait for the shopper and, when they change a product's list, for a second
-- photo or the owner, before other shoppers see them. A review found that a trusted read was
-- stored for everyone at once, so a photo of the wrong package, or a read that silently stopped
-- early, would give every shopper a wrong answer. It also found that photographing an Open Food
-- Facts product left it nameless.
--
-- 1. label_reads keeps a trusted read with a barcode as a private candidate: its text,
--    fingerprint, photo and the photo's SHA-256. Only the service role can read it, as before.
-- 2. confirm_label_read(read_id, shopper), called by the read-label function when the shopper
--    taps "This matches the package", publishes the candidate as the product's newest list when
--    it's the list shoppers already see (the photo only shows it's current), or when another
--    shopper confirmed the same list from a different photo. Otherwise it waits: a changed or
--    first list needs a second photo, or the owner. Lists are compared by their text, ignoring
--    only spacing. Its answer says whether the list is now the one shoppers see.
--    "Another shopper" is another anonymous install, so this stops honest mistakes, not someone
--    who sets out to publish a list alone; device checks come before launch.
-- 3. approve_label_read(read_id) publishes a confirmed candidate on the owner's say-so, until the
--    admin app's review queue exists (build plan step 5.4).
-- 4. lookup_product takes the name, brand and size from Open Food Facts when a product's row was
--    created from a photo with only its barcode, and keeps Open Food Facts' credit.

-- 1. Candidates

alter table public.label_reads
  -- The list as read, for a trusted read with a barcode, kept until it's published or forgotten.
  add column raw_text text,
  -- labelFingerprint(raw_text), as in ingredient_snapshots: two photos of one list match on it.
  add column fingerprint text,
  -- Where the photo is in the label-photos bucket.
  add column photo_path text,
  -- The photo's SHA-256, so the same photo sent twice doesn't count as a second photo.
  add column photo_sha256 text check (photo_sha256 ~ '^[0-9a-f]{64}$'),
  -- When the shopper said the list matches the package.
  add column confirmed_at timestamptz,
  -- When it became the product's list for everyone (snapshot_id then points to it).
  add column published_at timestamptz;

create index label_reads_candidates on public.label_reads (barcode, fingerprint)
  where confirmed_at is not null and published_at is null;

-- 2. Confirming a candidate

-- Two lists are the same when their text is, ignoring only spacing. Not only their fingerprint: it
-- ignores punctuation that changes how a list is read ("Salt. Gelatin" against "Salt gelatin"),
-- and capitals matter too ("CONTAINS MILK" in capitals starts an allergen statement).
create function public.label_text_key(list text)
returns text
language sql
immutable
set search_path = ''
as $$
  select regexp_replace(btrim(coalesce(list, '')), '\s+', ' ', 'g');
$$;

-- Whether a list is the one lookup_product shows for its product: the newest. A published list
-- dated by an older photo can be outdated by a newer list.
create function public.label_snapshot_is_current(snapshot uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce((
    select newest.id = label_snapshot_is_current.snapshot
    from public.ingredient_snapshots s
    cross join lateral (
      select n.id
      from public.ingredient_snapshots n
      where n.product_id = s.product_id
      order by n.source_date desc, n.created_at desc, n.id desc
      limit 1
    ) newest
    where s.id = label_snapshot_is_current.snapshot
  ), false);
$$;

revoke execute on function public.label_text_key(text) from public, anon, authenticated;
grant execute on function public.label_text_key(text) to service_role;
revoke execute on function public.label_snapshot_is_current(uuid) from public, anon, authenticated;
grant execute on function public.label_snapshot_is_current(uuid) to service_role;

create function public.confirm_label_read(read_id uuid, shopper uuid)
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

  -- The list shoppers see now, as lookup_product picks it: the newest stored list, or else Open
  -- Food Facts'.
  select s.raw_text into current_text
  from public.ingredient_snapshots s
  join public.products p on p.id = s.product_id
  where p.barcode = candidate.barcode
  order by s.source_date desc, s.created_at desc, s.id desc
  limit 1;
  if not found then
    select o.ingredients_text into current_text
    from public.off_products o
    where o.barcode = candidate.barcode;
  end if;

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

revoke execute on function public.confirm_label_read(uuid, uuid) from public, anon, authenticated;
grant execute on function public.confirm_label_read(uuid, uuid) to service_role;

-- 3. The owner's approval

create function public.approve_label_read(read_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  read_barcode text;
  candidate public.label_reads;
  stored jsonb;
begin
  -- The barcode's lock first, as in confirm_label_read.
  select r.barcode into read_barcode from public.label_reads r where r.id = approve_label_read.read_id;
  if read_barcode is not null then
    perform pg_advisory_xact_lock(hashtextextended('label-photo:' || read_barcode, 0));
  end if;

  select * into candidate from public.label_reads r where r.id = approve_label_read.read_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'No such read.';
  end if;
  if candidate.published_at is not null then
    raise exception using errcode = '22023', message = 'This read is already published.';
  end if;
  if candidate.confirmed_at is null or candidate.barcode is null or candidate.raw_text is null
    or candidate.fingerprint is null or candidate.photo_path is null then
    raise exception using errcode = '22023', message = 'Only a confirmed read can be approved.';
  end if;

  stored := public.store_label_snapshot(
    candidate.barcode, candidate.raw_text, null, candidate.fingerprint, candidate.photo_path,
    candidate.created_at::date);
  update public.label_reads r
  set published_at = now(), snapshot_id = (stored ->> 'snapshot_id')::uuid
  where r.id = candidate.id;
  return stored || jsonb_build_object(
    'status', 'published',
    'current', public.label_snapshot_is_current((stored ->> 'snapshot_id')::uuid));
end;
$$;

revoke execute on function public.approve_label_read(uuid) from public, anon, authenticated;
grant execute on function public.approve_label_read(uuid) to service_role;

-- 4. The barcode lookup, as in 20261117204825_product_sizes_and_claims.sql, with Open Food Facts
-- naming a product whose row has no name.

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
    order by s.source_date desc, s.created_at desc, s.id desc
    limit 1;
    select b.manufacturer_id into manufacturer from public.brands b where b.id = item.brand_id;
  end if;

  -- Open Food Facts also names a product whose row was created from a label photo, with only its
  -- barcode.
  if latest.id is null or (item.id is not null and item.name is null) then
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
      when latest.id is not null then jsonb_build_object(
        'text', latest.raw_text,
        'source', latest.source,
        'source_date', latest.source_date,
        'fingerprint', latest.fingerprint,
        'parsed', latest.parsed)
      when off_item.barcode is not null and latest.id is null then jsonb_build_object(
        'text', off_item.ingredients_text,
        'source', 'open_food_facts',
        'source_date', off_item.last_modified::date,
        'fingerprint', off_item.fingerprint,
        'parsed', null)
    end,
    'check_label', cardinality(reasons) > 0,
    'check_label_reasons', to_jsonb(reasons),
    -- Credit whenever data from Open Food Facts is shown: its list, its name, or its claims. Its
    -- product pages accept our 14-digit barcodes.
    'attribution', case
      when (latest.id is null and off_item.barcode is not null)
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
