-- Label photo safeguards before outside testers (build plan step 6.1b), from the reviews of step 4.6.
-- The device check for "another shopper" (App Attest) waits for the Apple Developer account.
--
-- 1. How long label photos are kept. label_photo_expiry says when each photo in the label-photos
--    bucket may go, and why; a daily job (pg_cron, through pg_net) asks the photo-cleanup Edge
--    Function to delete those past their time through the Storage API, the only way to remove the
--    files themselves, and label_photos_deleted then forgets their paths. Nothing can bring a photo
--    past its time back into use: a read can be confirmed for a day, a waiting one counts as a second
--    photo (or the owner publishes it) for 180 days, and a turned-down one never again. The clean-up
--    waits an hour past each of those, so a confirmation that started just before can't lose its
--    photo.
-- 2. A shopper's repeat photo of a list isn't kept again (label_read_repeat).
-- 3. A daily budget for AI across all shoppers. Each run of calls to Claude reserves what it can
--    cost at most (reserve_ai_budget, with the service role), and is settled to what it really cost
--    once Claude has answered (settle_ai_spend). Label reads and the owner's repeat checks reserve
--    right after the shopper's own limits (use_ai_quota); a suggestion's pre-check reserves when its
--    run starts, so a spent budget skips the check rather than refusing the suggestion. A shopper
--    calling use_ai_quota directly only uses their own limits: only the Edge Functions reserve.
-- 4. The owner is told when shoppers' photos change a product's list (label_list_changes), on the
--    admin page, and marks each as seen.
--
-- The deployed functions keep working until the new ones are deployed: use_ai_quota answers as
-- before, with the use's id added. Until then the budget isn't reserved.

-- 1. How long label photos are kept

alter table public.label_reads
  -- When the photo was deleted; photo_path is then null.
  add column photo_deleted_at timestamptz,
  -- A repeat photo of a list keeps no candidate of its own: the earlier read it repeats.
  add column repeat_of uuid references public.label_reads (id) on delete set null;

create index label_reads_photo_path on public.label_reads (photo_path) where photo_path is not null;
create index label_reads_repeat_of on public.label_reads (repeat_of) where repeat_of is not null;
create index ingredient_snapshots_photo_path on public.ingredient_snapshots (photo_path)
  where photo_path is not null;

-- Every photo in the label-photos bucket, or that a read or a list points to, with when it may be
-- deleted and why. A photo two things point to goes when both are done with it.
--
-- - unconfirmed: a read nobody confirmed, a day and an hour after the photo (it can't be confirmed
--   after a day, and an hour lets a confirmation that started before then finish)
-- - dismissed: a read the owner turned down, at once
-- - waiting: a confirmed read, 180 days and an hour after the photo (the time it can count as a
--   second photo, or the owner can publish it)
-- - published: a year after the photo, both reads of a seconded list, and a published list's own
--   photo by its date (lists published before step 4.6 have no read)
-- - orphan: a photo nothing points to (its read's log failed to save), a day after it was stored
create function public.label_photo_expiry()
returns table (path text, reason text, expires_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  with refs as (
    select r.photo_path as path,
      case
        when r.dismissed_at is not null then 'dismissed'
        when r.published_at is not null then 'published'
        when r.confirmed_at is not null then 'waiting'
        else 'unconfirmed'
      end as reason,
      case
        when r.dismissed_at is not null then r.dismissed_at
        when r.published_at is not null then r.created_at + interval '1 year'
        when r.confirmed_at is not null then r.created_at + interval '180 days 1 hour'
        else r.created_at + interval '25 hours'
      end as expires_at
    from public.label_reads r
    where r.photo_path is not null
    union all
    select s.photo_path, 'published', (s.source_date + interval '1 year')::timestamptz
    from public.ingredient_snapshots s
    where s.photo_path is not null
  )
  select x.path, (array_agg(x.reason order by x.expires_at desc))[1], max(x.expires_at)
  from refs x
  group by x.path
  union all
  select o.name, 'orphan', o.created_at + interval '1 day'
  from storage.objects o
  where o.bucket_id = 'label-photos'
    and not exists (select from public.label_reads r where r.photo_path = o.name)
    and not exists (select from public.ingredient_snapshots s where s.photo_path = o.name);
$$;

-- The photos to delete now, the longest past their time first.
create function public.label_photos_to_delete(max_rows integer)
returns table (path text, reason text)
language sql
stable
security definer
set search_path = ''
as $$
  select e.path, e.reason
  from public.label_photo_expiry() e
  where e.expires_at <= now()
  order by e.expires_at, e.path
  limit greatest(1, least(coalesce(max_rows, 500), 1000));
$$;

-- Forgets the paths whose photos are gone from the bucket: reads and lists stop pointing to them,
-- and a read records when. A photo still there keeps its path, so it's tried again. Answers how
-- many reads and lists changed.
create function public.label_photos_deleted(paths text[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  gone text[];
  reads integer;
  lists integer;
begin
  select coalesce(array_agg(p), '{}') into gone
  from unnest(paths) p
  where not exists (
    select from storage.objects o where o.bucket_id = 'label-photos' and o.name = p);

  update public.label_reads r set photo_path = null, photo_deleted_at = now()
  where r.photo_path = any (gone);
  get diagnostics reads = row_count;
  update public.ingredient_snapshots s set photo_path = null
  where s.photo_path = any (gone);
  get diagnostics lists = row_count;
  return reads + lists;
end;
$$;

-- How many photos are more than two days past their time: the clean-up runs daily, so more than
-- that means it isn't running. For the admin page.
create function public.label_photos_overdue()
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer from public.label_photo_expiry() e
  where e.expires_at <= now() - interval '2 days';
$$;

revoke execute on function public.label_photo_expiry() from public, anon, authenticated, service_role;
revoke execute on function public.label_photos_overdue()
  from public, anon, authenticated, service_role;
revoke execute on function public.label_photos_to_delete(integer) from public, anon, authenticated;
revoke execute on function public.label_photos_deleted(text[]) from public, anon, authenticated;
grant execute on function public.label_photos_to_delete(integer) to service_role;
grant execute on function public.label_photos_deleted(text[]) to service_role;

-- The daily job. pg_net sends the request from the database, and Vault keeps where the project is
-- and the function's secret: the owner adds both (project_url and photo_cleanup_secret) when
-- rolling this out. Until then, and in a local database, the job does nothing.
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

-- Asks the photo-cleanup function to run, and answers pg_net's request id, or null without the
-- secrets.
create function public.request_photo_cleanup()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  base text;
  secret text;
begin
  select ds.decrypted_secret into base from vault.decrypted_secrets ds where ds.name = 'project_url';
  select ds.decrypted_secret into secret
  from vault.decrypted_secrets ds where ds.name = 'photo_cleanup_secret';
  if base is null or secret is null then
    return null;
  end if;
  return net.http_post(
    url := rtrim(base, '/') || '/functions/v1/photo-cleanup',
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cleanup-secret', secret),
    timeout_milliseconds := 120000);
end;
$$;

revoke execute on function public.request_photo_cleanup()
  from public, anon, authenticated, service_role;

-- 04:23 UTC every day (late evening in the US).
select cron.schedule('photo-cleanup', '23 4 * * *', 'select public.request_photo_cleanup()');

-- 2. Repeat photos from the same shopper

-- The shopper's earlier read of the same list that a new trusted read of this barcode repeats, or
-- null. The same list is the same text, ignoring spacing, as confirm_label_read compares them: the
-- shopper confirms the earlier read, so it must say what they were shown. Only a read that keeps its
-- photo and wasn't turned down, and that is:
-- - not confirmed yet, from the last hour (so most of the day is left to confirm it)
-- - waiting for a second photo or the owner, within the 180 days it can count (another photo from
--   the same shopper never counts)
-- - published and still the product's list, from the same photo, or from the last day (a later
--   photo of the same list shows it's still current, which redates it; the same photo sent again
--   doesn't)
create function public.label_read_repeat(
  shopper uuid,
  barcode text,
  fingerprint text,
  raw_text text,
  photo_sha256 text
)
returns uuid
language sql
stable
set search_path = ''
as $$
  select x.id
  from (
    select r.id, r.created_at, r.confirmed_at, r.published_at, r.snapshot_id,
      r.photo_sha256 = label_read_repeat.photo_sha256 as same_photo,
      r.fingerprint = label_read_repeat.fingerprint
        and public.label_text_key(r.raw_text) = public.label_text_key(label_read_repeat.raw_text)
        as same_list
    from public.label_reads r
    where r.user_id = label_read_repeat.shopper
      and r.barcode = label_read_repeat.barcode
      and r.photo_path is not null
      and r.dismissed_at is null
      and r.raw_text is not null
  ) x
  where x.same_list
    and ((x.confirmed_at is null and x.published_at is null
          and x.created_at > now() - interval '1 hour')
      or (x.confirmed_at is not null and x.published_at is null
          and x.created_at > now() - interval '180 days')
      or (x.published_at is not null and public.label_snapshot_is_current(x.snapshot_id)
          and (x.same_photo or x.created_at > now() - interval '1 day')))
  order by x.created_at desc
  limit 1;
$$;

revoke execute on function public.label_read_repeat(uuid, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.label_read_repeat(uuid, text, text, text, text) to service_role;

-- 4. (before confirm_label_read, which writes it) Lists changed by shoppers' photos

-- A product's list that two shoppers' photos changed, or gave it first: the list before, the one
-- published, and whether the owner has seen it. The owner's own publishing isn't here: they did it.
create table public.label_list_changes (
  id uuid primary key default gen_random_uuid(),
  barcode text not null check (barcode ~ '^[0-9]{14}$'),
  snapshot_id uuid references public.ingredient_snapshots (id) on delete set null,
  -- The read confirmed last, and the other shopper's read that seconded it.
  read_id uuid references public.label_reads (id) on delete set null,
  second_read_id uuid references public.label_reads (id) on delete set null,
  -- The list shoppers saw before, or nulls when the product had none.
  before_text text,
  before_fingerprint text,
  before_source text,
  before_source_date date,
  after_text text not null,
  after_fingerprint text not null,
  changed_at timestamptz not null default now(),
  seen_at timestamptz,
  seen_by uuid references auth.users (id) on delete set null
);

create index label_list_changes_unseen on public.label_list_changes (changed_at) where seen_at is null;
create index label_list_changes_seen_at on public.label_list_changes (seen_at) where seen_at is not null;
create index label_list_changes_snapshot_id on public.label_list_changes (snapshot_id);
create index label_list_changes_read_id on public.label_list_changes (read_id);
create index label_list_changes_second_read_id on public.label_list_changes (second_read_id);
create index label_list_changes_seen_by on public.label_list_changes (seen_by);

-- Written only by confirm_label_read (as the read-label function's service role), and read and
-- marked seen only through the owner's admin functions.
alter table public.label_list_changes enable row level security;
revoke all on table public.label_list_changes from public, anon, authenticated, service_role;
grant select, insert on table public.label_list_changes to service_role;

-- As in 20261123133434_current_ingredient_list.sql, and:
-- - a read the owner turned down can't be confirmed, and says so
-- - a read too old to confirm says so before anything else about it, since its photo may be gone
-- - a changed or first list two shoppers publish, which becomes the product's list, is recorded for
--   the owner in label_list_changes
create or replace function public.confirm_label_read(read_id uuid, shopper uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  read_barcode text;
  candidate public.label_reads;
  second public.label_reads;
  was record;
  stored jsonb;
  snapshot uuid;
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

  -- The list shoppers see now, as lookup_product shows it.
  select cur.raw_text, cur.fingerprint, cur.source, cur.source_date into was
  from public.current_ingredient_list(candidate.barcode) cur;

  if was.raw_text is null
    or public.label_text_key(was.raw_text) <> public.label_text_key(candidate.raw_text) then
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
  snapshot := (stored ->> 'snapshot_id')::uuid;
  update public.label_reads r
  set published_at = now(), snapshot_id = snapshot
  where r.id = candidate.id or r.id = second.id;

  -- Shoppers' photos changed what everyone sees: the owner hears of it.
  if second.id is not null and public.label_snapshot_is_current(snapshot) then
    insert into public.label_list_changes (
      barcode, snapshot_id, read_id, second_read_id,
      before_text, before_fingerprint, before_source, before_source_date,
      after_text, after_fingerprint)
    values (
      candidate.barcode, snapshot, candidate.id, second.id,
      was.raw_text, was.fingerprint, was.source, was.source_date,
      candidate.raw_text, candidate.fingerprint);
  end if;

  return stored || jsonb_build_object(
    'status', 'published',
    'current', public.label_snapshot_is_current(snapshot),
    'repeat', false);
end;
$$;

-- As in 20261125030000_admin.sql, and a read whose photo is past its time (waiting more than 180
-- days) can't be published, so the clean-up never deletes a photo the owner is publishing.
create or replace function public.admin_publish_label(read_id uuid, beside_fingerprint text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  reviewer constant uuid := public.require_admin();
  candidate public.label_reads;
  was record;
  stored jsonb;
begin
  -- The barcode's lock first, as in approve_label_read.
  select * into candidate from public.label_reads r where r.id = admin_publish_label.read_id;
  if not found or candidate.barcode is null then
    raise exception using errcode = 'P0002', message = 'That label photo isn''t there any more.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('label-photo:' || candidate.barcode, 0));
  select cur.raw_text, cur.fingerprint, cur.source, cur.source_date into was
  from public.current_ingredient_list(candidate.barcode) cur;
  if was.fingerprint is distinct from beside_fingerprint then
    raise exception using
      errcode = 'PT409',
      message = 'The product''s ingredient list has changed since you opened this. Look at it again.';
  end if;

  if candidate.created_at <= now() - interval '180 days' then
    raise exception using
      errcode = '22023', message = 'This label photo is too old to publish, and is being deleted.';
  end if;

  -- The owner can't have checked the words against a photo that isn't there.
  if not exists (
    select from storage.objects o
    where o.bucket_id = 'label-photos' and o.name = candidate.photo_path
  ) then
    raise exception using
      errcode = '22023', message = 'The label photo isn''t there any more, so it can''t be checked.';
  end if;

  stored := public.approve_label_read(admin_publish_label.read_id);
  insert into public.admin_actions (admin_id, action, label_read_id, details)
  values (reviewer, 'publish_label', candidate.id, jsonb_build_object(
    'barcode', candidate.barcode, 'text', candidate.raw_text,
    'fingerprint', candidate.fingerprint, 'photo_path', candidate.photo_path, 'stored', stored,
    'before', case when was.fingerprint is not null then jsonb_build_object('text', was.raw_text,
      'fingerprint', was.fingerprint, 'source', was.source, 'source_date', was.source_date) end));
  return stored;
end;
$$;

-- Marking a change seen is something the owner does, so it's logged.
alter table public.admin_actions drop constraint admin_actions_action_check;
alter table public.admin_actions add constraint admin_actions_action_check check (action in (
  'approve', 'reject', 'ask_for_info', 'close', 'reopen', 'check_again',
  'add_rule', 'retire_rule', 'recheck_rule', 'publish_label', 'dismiss_label',
  'review_word', 'unreview_word', 'publish_rules', 'seen_list_change'));

-- The owner has seen a change. Only the first time is recorded; marking it again does nothing.
create function public.admin_mark_list_change_seen(change uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  reviewer constant uuid := public.require_admin();
  item public.label_list_changes;
begin
  update public.label_list_changes c set seen_at = now(), seen_by = reviewer
  where c.id = admin_mark_list_change_seen.change and c.seen_at is null
  returning * into item;
  if not found then
    if exists (select from public.label_list_changes c where c.id = admin_mark_list_change_seen.change) then
      return;
    end if;
    raise exception using errcode = 'P0002', message = 'That change isn''t there any more.';
  end if;
  insert into public.admin_actions (admin_id, action, label_read_id, details)
  values (reviewer, 'seen_list_change', item.read_id, jsonb_build_object(
    'change_id', item.id, 'barcode', item.barcode, 'fingerprint', item.after_fingerprint,
    'changed_at', item.changed_at));
end;
$$;

-- As in 20261125030000_admin.sql, with the lists shoppers' photos changed (every one not seen yet,
-- and the 20 seen last), and how many photos are overdue for deleting. A waiting photo is offered
-- only while it can be published: for 180 days, as admin_publish_label allows.
create or replace function public.admin_label_changes()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.require_admin();
  return jsonb_build_object(
    'rechecks', coalesce((
      select jsonb_agg(jsonb_build_object(
        'rule_id', c.rule_id,
        'barcode', c.barcode,
        'checked_fingerprint', c.checked_fingerprint,
        'checked_at', c.checked_at,
        'checked_text', l.list_text,
        'lookup', public.lookup_product(c.barcode)) order by c.checked_at desc, c.rule_id, c.barcode)
      from public.rules_to_recheck c
      join public.rule_labels l on l.rule_id = c.rule_id and l.barcode = c.barcode
    ), '[]'::jsonb),
    'photos', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id,
        'barcode', p.barcode,
        'text', p.raw_text,
        'fingerprint', p.fingerprint,
        'photo_path', p.photo_path,
        'created_at', p.created_at,
        'confirmed_at', p.confirmed_at,
        'lookup', public.lookup_product(p.barcode),
        'rules', (select count(*) from public.rule_labels l
          join public.rules r on r.id = l.rule_id and r.status = 'active'
          where l.barcode = p.barcode and l.fingerprint <> p.fingerprint))
        order by p.confirmed_at desc, p.id)
      from public.label_reads p
      where p.confirmed_at is not null and p.published_at is null and p.raw_text is not null
        and p.photo_path is not null and p.fingerprint is not null
        and p.created_at > now() - interval '180 days'
    ), '[]'::jsonb),
    'list_changes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id,
        'barcode', c.barcode,
        'changed_at', c.changed_at,
        'seen_at', c.seen_at,
        'before', case when c.before_text is not null then jsonb_build_object(
          'text', c.before_text, 'fingerprint', c.before_fingerprint,
          'source', c.before_source, 'source_date', c.before_source_date) end,
        'text', c.after_text,
        'fingerprint', c.after_fingerprint,
        'photos', coalesce((
          select jsonb_agg(r.photo_path order by r.created_at, r.id)
          from public.label_reads r
          where r.id in (c.read_id, c.second_read_id)
            and exists (select from storage.objects o
              where o.bucket_id = 'label-photos' and o.name = r.photo_path)), '[]'::jsonb),
        'lookup', public.lookup_product(c.barcode),
        'rules', (select count(*) from public.rule_labels l
          join public.rules r on r.id = l.rule_id and r.status = 'active'
          where l.barcode = c.barcode and l.fingerprint <> c.after_fingerprint))
        order by c.seen_at desc nulls first, c.changed_at desc, c.id)
      from (
        (select * from public.label_list_changes u where u.seen_at is null)
        union all
        (select * from public.label_list_changes v where v.seen_at is not null
         order by v.seen_at desc limit 20)
      ) c
    ), '[]'::jsonb),
    'photos_overdue', public.label_photos_overdue());
end;
$$;

revoke execute on function public.admin_mark_list_change_seen(uuid) from public, anon;
grant execute on function public.admin_mark_list_change_seen(uuid) to authenticated;

-- 3. A daily budget for AI across all shoppers

-- What one run of each feature's calls to Claude can cost at most, which it reserves from the budget
-- until it's settled. Every new AI feature's row needs one.
alter table public.ai_limits add column cost_usd numeric(8, 4);
update public.ai_limits set cost_usd = 0.20;
alter table public.ai_limits
  alter column cost_usd set not null,
  add constraint ai_limits_cost_usd_check check (cost_usd > 0);

-- The most all shoppers' AI runs can cost in any 24 hours, in US dollars: one row. Change it in the
-- SQL editor; no deploy needed.
create table public.ai_budget (
  id boolean primary key default true check (id),
  per_day_usd numeric(10, 2) not null check (per_day_usd > 0)
);
insert into public.ai_budget (per_day_usd) values (5);

alter table public.ai_budget enable row level security;
revoke all on table public.ai_budget from public, anon, authenticated, service_role;
-- The backend's checks (scripts/check-*.ts) set it in a local database.
grant select, update on table public.ai_budget to service_role;

-- Each run of calls to Claude, across all shoppers: what it reserved and when, and what it cost once
-- settled. Only reserve_ai_budget and settle_ai_spend write it, and rows older than two days go.
create table public.ai_spend (
  id uuid primary key default gen_random_uuid(),
  action text not null references public.ai_limits (action) on update cascade on delete cascade,
  reserved_at timestamptz not null default now(),
  reserved_usd numeric(8, 4) not null check (reserved_usd > 0),
  spent_usd numeric(10, 6) check (spent_usd >= 0),
  settled_at timestamptz
);

create index ai_spend_reserved_at on public.ai_spend (reserved_at);
create index ai_spend_action on public.ai_spend (action);

alter table public.ai_spend enable row level security;
revoke all on table public.ai_spend from public, anon, authenticated, service_role;
grant select on table public.ai_spend to service_role;

-- A run can't cost more than the whole budget: it could never be made. One change to the budget or
-- the costs at a time, so two at once can't each pass against the other's old value.
create function public.ai_costs_fit_budget()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('ai-budget-settings', 0));
  if exists (
    select from public.ai_limits l cross join public.ai_budget b where l.cost_usd > b.per_day_usd
  ) then
    raise exception using
      errcode = '23514',
      message = 'One use of an AI feature can''t cost more than the whole daily budget.';
  end if;
  return null;
end;
$$;
revoke execute on function public.ai_costs_fit_budget() from public, anon, authenticated, service_role;

create trigger ai_limits_fit_budget after insert or update of cost_usd on public.ai_limits
  for each statement execute function public.ai_costs_fit_budget();
create trigger ai_budget_fits after update on public.ai_budget
  for each statement execute function public.ai_costs_fit_budget();

-- Each shopper's use has an id, so a use the budget then refuses can be given back.
alter table public.ai_usage
  add column id uuid not null default gen_random_uuid(),
  add primary key (id);

-- As in 20261124192000_submission_tries.sql, and it answers the use's id ("use_id"): the new one,
-- or the request's earlier one.
create or replace function public.use_ai_quota(action text, request_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  shopper uuid := auth.uid();
  lim public.ai_limits;
  used uuid;
  hour_count integer;
  day_count integer;
  wait interval;
begin
  if shopper is null then
    raise exception using errcode = '42501', message = 'Sign in first.';
  end if;

  select * into lim from public.ai_limits l where l.action = use_ai_quota.action;
  if not found then
    raise exception using errcode = '22023', message = format('Unknown AI action "%s".', action);
  end if;

  -- One request at a time per shopper and feature, so two at once can't both slip under a limit,
  -- or both record a use for the same request.
  perform pg_advisory_xact_lock(hashtextextended(shopper::text || ':' || lim.action, 0));

  delete from public.ai_usage u
  where u.user_id = shopper and u.action = lim.action and u.used_at <= now() - interval '1 day';

  update public.ai_usage u
  set tries = u.tries + 1
  where u.user_id = shopper and u.action = lim.action
    and u.request_id = use_ai_quota.request_id
    and u.tries < 10
  returning u.id into used;

  select count(*) filter (where u.used_at > now() - interval '1 hour'), count(*)
  into hour_count, day_count
  from public.ai_usage u
  where u.user_id = shopper and u.action = lim.action;

  if used is not null then
    return jsonb_build_object(
      'action', lim.action,
      'remaining_this_hour', greatest(0, lim.per_hour - hour_count),
      'remaining_today', greatest(0, lim.per_day - day_count),
      'use_id', used);
  end if;

  -- Uses are never recorded past a limit, so the oldest use in the window is the next to expire.
  if hour_count >= lim.per_hour then
    select min(u.used_at) + interval '1 hour' - now() into wait
    from public.ai_usage u
    where u.user_id = shopper and u.action = lim.action and u.used_at > now() - interval '1 hour';
    raise exception using
      errcode = 'PT429',
      message = format('You''ve reached the limit of %s %s an hour. Try again in %s.',
        lim.per_hour, lim.label, public.ai_wait_text(wait)),
      detail = jsonb_build_object(
        'action', lim.action, 'limit', lim.per_hour, 'window', 'hour',
        'retry_after_seconds', ceil(extract(epoch from wait))::integer)::text;
  end if;

  if day_count >= lim.per_day then
    select min(u.used_at) + interval '1 day' - now() into wait
    from public.ai_usage u
    where u.user_id = shopper and u.action = lim.action;
    raise exception using
      errcode = 'PT429',
      message = format('You''ve reached the limit of %s %s a day. Try again in %s.',
        lim.per_day, lim.label, public.ai_wait_text(wait)),
      detail = jsonb_build_object(
        'action', lim.action, 'limit', lim.per_day, 'window', 'day',
        'retry_after_seconds', ceil(extract(epoch from wait))::integer)::text;
  end if;

  insert into public.ai_usage (user_id, action, request_id)
  values (shopper, lim.action, use_ai_quota.request_id)
  returning id into used;

  return jsonb_build_object(
    'action', lim.action,
    'remaining_this_hour', lim.per_hour - hour_count - 1,
    'remaining_today', lim.per_day - day_count - 1,
    'use_id', used);
end;
$$;

-- Reserves from the budget what one run of a feature's calls to Claude can cost at most, right
-- before the run. Answers {"ok": true, "spend_id": ...}, or, when it doesn't fit, {"ok": false} with
-- a message the app can show as it is and the details of use_ai_quota's refusals; the Edge Functions
-- return that as HTTP 429, as they do use_ai_quota's. With a shopper's use (give_back), a refusal
-- deletes that use, so their own limits aren't charged for a read that never happened. It answers
-- rather than raising, since raising would undo that.
create function public.reserve_ai_budget(action text, give_back uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  lim public.ai_limits;
  budget numeric;
  spent numeric;
  wait interval;
  spend uuid;
begin
  -- One reservation or settlement at a time across everyone, so two can't both take the last of
  -- the budget, and the total can't change while it's worked out. use_ai_quota's lock for the
  -- shopper is never held when this is taken.
  perform pg_advisory_xact_lock(hashtextextended('ai-budget', 0));

  select * into lim from public.ai_limits l where l.action = reserve_ai_budget.action;
  if not found then
    raise exception using errcode = '22023', message = format('Unknown AI action "%s".', action);
  end if;
  select b.per_day_usd into budget from public.ai_budget b;
  if budget is null then
    raise exception using errcode = 'P0001', message = 'No AI budget is set.';
  end if;

  delete from public.ai_spend s where s.reserved_at <= now() - interval '2 days';

  -- A run counts what it cost once it's settled, and what it reserved until then.
  select coalesce(sum(coalesce(s.spent_usd, s.reserved_usd)), 0) into spent
  from public.ai_spend s
  where s.reserved_at > now() - interval '1 day';

  if spent + lim.cost_usd > budget then
    -- When enough of the oldest runs have left the 24 hours for this one to fit. There always is
    -- such a moment, since one run never costs more than the budget (ai_costs_fit_budget).
    select x.reserved_at + interval '1 day' - now() into wait
    from (
      select s.reserved_at,
        sum(coalesce(s.spent_usd, s.reserved_usd)) over (order by s.reserved_at, s.id) as freed
      from public.ai_spend s
      where s.reserved_at > now() - interval '1 day'
    ) x
    where x.freed >= spent + lim.cost_usd - budget
    order by x.reserved_at
    limit 1;
    if give_back is not null then
      delete from public.ai_usage u where u.id = give_back and u.action = lim.action;
    end if;
    return jsonb_build_object(
      'ok', false,
      'message', format('We''ve reached today''s limit of %s for everyone. Try again in %s.',
        lim.label, public.ai_wait_text(wait)),
      'details', jsonb_build_object(
        'action', lim.action, 'limit', null, 'window', 'day', 'scope', 'everyone',
        'retry_after_seconds', ceil(extract(epoch from wait))::integer));
  end if;

  insert into public.ai_spend (action, reserved_usd) values (lim.action, lim.cost_usd)
  returning id into spend;
  return jsonb_build_object('ok', true, 'spend_id', spend, 'reserved_usd', lim.cost_usd);
end;
$$;

-- Records what a run really cost once Claude has answered, so the budget counts that instead of
-- the reservation. A run is settled once; settling it again changes nothing.
create function public.settle_ai_spend(spend_id uuid, cost_usd numeric)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if cost_usd is null or cost_usd < 0 or cost_usd > 100 then
    raise exception using errcode = '22023', message = 'A cost is between 0 and 100 dollars.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ai-budget', 0));
  update public.ai_spend s
  set spent_usd = settle_ai_spend.cost_usd, settled_at = now()
  where s.id = settle_ai_spend.spend_id and s.settled_at is null;
  return found;
end;
$$;

-- Gives back a shopper's use when the budget couldn't be checked at all (the call failed rather
-- than refused), so their own limits aren't charged for a read that never happened. Only a use of
-- its own: one a request's tries share stays. Answers whether it gave one back.
create function public.give_back_ai_use(use_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.ai_usage u
  where u.id = give_back_ai_use.use_id and u.request_id is null;
  return found;
end;
$$;

revoke execute on function public.reserve_ai_budget(text, uuid) from public, anon, authenticated;
revoke execute on function public.settle_ai_spend(uuid, numeric) from public, anon, authenticated;
revoke execute on function public.give_back_ai_use(uuid) from public, anon, authenticated;
grant execute on function public.reserve_ai_budget(text, uuid) to service_role;
grant execute on function public.settle_ai_spend(uuid, numeric) to service_role;
grant execute on function public.give_back_ai_use(uuid) to service_role;
