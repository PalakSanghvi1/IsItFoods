-- The owner approves every new or changed ingredient list (build plan step 6.1b; the owner's choice,
-- 2026-12-17).
--
-- Until now a changed list, or a product's first, was published when another shopper confirmed the
-- same list from a different photo. But "another shopper" is another anonymous install, so one person
-- with two installs could change what everyone sees. Apple's App Attest can't tell two installs on one
-- phone apart, and DeviceCheck would need a key, a new build and a way to reset it. With few testers,
-- the owner looks at each list instead, on the admin page's Label changes.
--
-- 1. confirm_label_read publishes only a photo of the list shoppers already see, which dates it again.
--    Any other list waits for the owner, however many shoppers' photos say the same.
-- 2. approve_label_read, the owner's approval, also settles the other waiting photos of the same list,
--    so the owner isn't asked about it again.
-- 3. label_list_changes keeps the changes made before this, for the owner to look at. Nothing adds to
--    it any more.

-- As in 20261126120000_label_photo_safeguards.sql, without looking for another shopper's photo.
create or replace function public.confirm_label_read(read_id uuid, shopper uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  read_barcode text;
  candidate public.label_reads;
  was record;
  stored jsonb;
  snapshot uuid;
begin
  -- One decision at a time for each barcode, so the list compared against can't change underneath.
  -- The barcode's lock comes before any read's row lock, as in approve_label_read, so the two can't
  -- deadlock.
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

  if candidate.created_at <= now() - interval '1 day' then
    raise exception using errcode = '22023', message = 'This read is too old to save. Take a new photo.';
  end if;
  if candidate.dismissed_at is not null then
    raise exception using errcode = '22023', message = 'This photo can''t be saved. Take a new photo.';
  end if;
  if candidate.outcome <> 'read' or candidate.barcode is null or candidate.raw_text is null
    or candidate.fingerprint is null or candidate.photo_path is null then
    raise exception using
      errcode = '22023',
      message = 'This read can''t be saved. Photograph the label for a product, from its result.';
  end if;

  update public.label_reads r set confirmed_at = now() where r.id = candidate.id;

  -- The list shoppers see now, as lookup_product shows it. A changed or first list waits for the
  -- owner (admin_publish_label).
  select cur.raw_text into was from public.current_ingredient_list(candidate.barcode) cur;
  if was.raw_text is null
    or public.label_text_key(was.raw_text) <> public.label_text_key(candidate.raw_text) then
    return jsonb_build_object('status', 'pending', 'repeat', false);
  end if;

  stored := public.store_label_snapshot(
    candidate.barcode, candidate.raw_text, null, candidate.fingerprint, candidate.photo_path,
    candidate.created_at::date);
  snapshot := (stored ->> 'snapshot_id')::uuid;
  update public.label_reads r
  set published_at = now(), snapshot_id = snapshot
  where r.id = candidate.id;

  return stored || jsonb_build_object(
    'status', 'published',
    'current', public.label_snapshot_is_current(snapshot),
    'repeat', false);
end;
$$;

-- As in 20261121233900_label_photo_candidates.sql, and the other photos of the same list are settled
-- with it: confirmed, not turned down, and from the 180 days a waiting photo is kept. The same list is
-- the same fingerprint and the same text, ignoring spacing. Their photos are then kept as a published
-- list's are. Only admin_publish_label calls it, as the owner.
create or replace function public.approve_label_read(read_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  read_barcode text;
  candidate public.label_reads;
  stored jsonb;
  snapshot uuid;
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
  snapshot := (stored ->> 'snapshot_id')::uuid;
  update public.label_reads r
  set published_at = now(), snapshot_id = snapshot
  where r.id = candidate.id
    or (r.barcode = candidate.barcode
      and r.fingerprint = candidate.fingerprint
      and public.label_text_key(r.raw_text) = public.label_text_key(candidate.raw_text)
      and r.confirmed_at is not null
      and r.published_at is null
      and r.dismissed_at is null
      and r.created_at > now() - interval '180 days');
  return stored || jsonb_build_object(
    'status', 'published',
    'current', public.label_snapshot_is_current(snapshot));
end;
$$;

-- confirm_label_read, as the service role, was all that wrote it.
revoke insert on table public.label_list_changes from service_role;
