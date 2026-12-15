-- Label photo safeguards before outside testers (build plan step 6.1b): how long label photos are
-- kept and the daily job that deletes them, repeat photos, the lists shoppers' photos change for the
-- owner to see, and the daily AI budget across all shoppers. Run with `npx supabase test db`, which
-- needs a local database; CI runs it on every pull request. now() is fixed for the whole
-- transaction.
begin;

create extension if not exists pgtap with schema extensions;

select plan(94);

-- Two anonymous shoppers and the owner, set up as the database owner.

insert into auth.users (id, aud, role, is_anonymous) values
  ('00000000-0000-0000-0000-00000000000a', 'authenticated', 'authenticated', true),
  ('00000000-0000-0000-0000-00000000000b', 'authenticated', 'authenticated', true),
  ('00000000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', false);
insert into public.admins (user_id) values ('00000000-0000-0000-0000-000000000001');

-- 1. How long label photos are kept

-- A product for the photos, with a published list from an old photo and one from last month whose
-- reads are gone (lists from before step 4.6 have none).
insert into public.products (id, barcode, name)
  values ('10000000-0000-0000-0000-000000000009', '00012345678936', 'Old photos');
insert into public.ingredient_snapshots (product_id, source, source_date, raw_text, fingerprint, photo_path)
values
  ('10000000-0000-0000-0000-000000000009', 'label_photo', current_date - 730, 'Oats', 'oats',
   'go/legacy.jpg'),
  ('10000000-0000-0000-0000-000000000009', 'label_photo', current_date - 30, 'Oats', 'oats',
   'keep/legacy-recent.jpg');

insert into public.label_reads
  (id, user_id, barcode, outcome, prompt_version, attempts, cost_usd, raw_text, fingerprint,
   photo_path, photo_sha256, created_at, confirmed_at, published_at, dismissed_at)
values
  ('21000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', '00012345678936',
   'read', '2', '[]', 0, 'Oats', 'oats', 'keep/unconfirmed.jpg', repeat('1', 64),
   now() - interval '2 hours', null, null, null),
  ('21000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000a', '00012345678936',
   'read', '2', '[]', 0, 'Oats', 'oats', 'go/unconfirmed.jpg', repeat('2', 64),
   now() - interval '26 hours', null, null, null),
  ('21000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-00000000000a', '00012345678936',
   'read', '2', '[]', 0, 'Oats', 'oats', 'go/dismissed.jpg', repeat('3', 64),
   now() - interval '1 hour', null, null, now() - interval '1 minute'),
  ('21000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-00000000000a', '00012345678936',
   'read', '2', '[]', 0, 'Oats', 'oats', 'keep/waiting.jpg', repeat('4', 64),
   now() - interval '179 days', now() - interval '179 days', null, null),
  ('21000000-0000-0000-0000-000000000005', '00000000-0000-0000-0000-00000000000a', '00012345678936',
   'read', '2', '[]', 0, 'Oats', 'oats', 'go/waiting.jpg', repeat('5', 64),
   now() - interval '181 days', now() - interval '181 days', null, null),
  ('21000000-0000-0000-0000-000000000006', '00000000-0000-0000-0000-00000000000a', '00012345678936',
   'read', '2', '[]', 0, 'Oats', 'oats', 'keep/published.jpg', repeat('6', 64),
   now() - interval '300 days', now() - interval '300 days', now() - interval '300 days', null),
  ('21000000-0000-0000-0000-000000000007', '00000000-0000-0000-0000-00000000000a', '00012345678936',
   'read', '2', '[]', 0, 'Oats', 'oats', 'go/published.jpg', repeat('7', 64),
   now() - interval '400 days', now() - interval '400 days', now() - interval '400 days', null);
-- The old published read's list points to its photo too.
insert into public.ingredient_snapshots (product_id, source, source_date, raw_text, fingerprint, photo_path)
  values ('10000000-0000-0000-0000-000000000009', 'label_photo', current_date - 400, 'Oats', 'oats',
          'go/published.jpg');

-- The bucket. Three photos are gone from it already (their pointers aren't), one was stored a
-- moment ago by a read that's still logging, and one was left by a read whose log failed.
insert into storage.objects (bucket_id, name, created_at) values
  ('label-photos', 'keep/legacy-recent.jpg', now() - interval '30 days'),
  ('label-photos', 'keep/unconfirmed.jpg', now() - interval '2 hours'),
  ('label-photos', 'go/dismissed.jpg', now() - interval '1 hour'),
  ('label-photos', 'keep/waiting.jpg', now() - interval '179 days'),
  ('label-photos', 'go/waiting.jpg', now() - interval '181 days'),
  ('label-photos', 'keep/published.jpg', now() - interval '300 days'),
  ('label-photos', 'keep/just-stored.jpg', now() - interval '1 minute'),
  ('label-photos', 'go/orphan.jpg', now() - interval '2 days');

set local role service_role;
set local request.jwt.claims to '{"role": "service_role"}';

select results_eq(
  'select path, reason from public.label_photos_to_delete(100) order by path',
  $$values
    ('go/dismissed.jpg', 'dismissed'),
    ('go/legacy.jpg', 'published'),
    ('go/orphan.jpg', 'orphan'),
    ('go/published.jpg', 'published'),
    ('go/unconfirmed.jpg', 'unconfirmed'),
    ('go/waiting.jpg', 'waiting')$$,
  'each photo past its time is due, with why, and none that isn''t');
select is((select path from public.label_photos_to_delete(1)), 'go/legacy.jpg',
  'the longest past its time first, as many as asked for');

select is(
  public.label_photos_deleted(array['go/unconfirmed.jpg', 'go/published.jpg', 'go/legacy.jpg',
    'go/waiting.jpg']),
  4, 'the paths of photos gone from the bucket are forgotten: two reads and two lists');
select is(
  (select row(photo_path, photo_deleted_at is not null)::text from public.label_reads
   where id = '21000000-0000-0000-0000-000000000002'),
  row(null::text, true)::text, 'a read records when its photo went');
select is(
  (select count(*)::integer from public.ingredient_snapshots
   where photo_path in ('go/published.jpg', 'go/legacy.jpg')),
  0, 'and lists stop pointing to it');
select is(
  (select photo_path from public.label_reads where id = '21000000-0000-0000-0000-000000000005'),
  'go/waiting.jpg', 'a photo still in the bucket keeps its path, to be deleted next time');
select results_eq(
  'select path from public.label_photos_to_delete(100) order by path',
  $$values ('go/dismissed.jpg'), ('go/orphan.jpg'), ('go/waiting.jpg')$$,
  'and is still due');

reset role;
select is(public.label_photos_overdue(), 0, 'none is more than two days past its time now');
update public.label_reads set created_at = now() - interval '200 days'
where id = '21000000-0000-0000-0000-000000000005';
select is(public.label_photos_overdue(), 1, 'one that is shows the clean-up isn''t running');

-- Who can do what.
set local role authenticated;
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-00000000000a", "role": "authenticated", "is_anonymous": true}';
select throws_ok(call, '42501', null, 'a shopper can''t: ' || call)
from unnest(array[
  'select * from public.label_photos_to_delete(10)',
  'select public.label_photos_deleted(''{}'')',
  'select * from public.label_photo_expiry()',
  'select public.label_photos_overdue()',
  'select public.request_photo_cleanup()',
  $$select public.label_read_repeat('00000000-0000-0000-0000-00000000000a', '00012345678936', 'oats', 'Oats', repeat('1', 64))$$,
  $$select public.reserve_ai_budget('read_label')$$,
  $$select public.settle_ai_spend(gen_random_uuid(), 0)$$,
  $$select public.give_back_ai_use(gen_random_uuid())$$,
  'select * from public.label_list_changes',
  'select * from public.ai_budget',
  'select * from public.ai_spend']) call;

set local role service_role;
set local request.jwt.claims to '{"role": "service_role"}';
select throws_ok(call, '42501', null, 'nor can the service role: ' || call)
from unnest(array[
  'select * from public.label_photo_expiry()',
  'select public.label_photos_overdue()',
  'select public.request_photo_cleanup()',
  'update public.label_list_changes set seen_at = now()',
  'delete from public.label_list_changes',
  'delete from public.ai_budget',
  'insert into public.ai_budget (id, per_day_usd) values (false, 1)']) call;
reset role;

-- 2. The daily job

select results_eq(
  $$select schedule, command from cron.job where jobname = 'photo-cleanup'$$,
  $$values ('23 4 * * *'::text, 'select public.request_photo_cleanup()'::text)$$,
  'the clean-up is asked for once a day');
select is(public.request_photo_cleanup(), null::bigint,
  'without the project''s address and the secret in Vault, it does nothing');
do $$
begin
  perform vault.create_secret('http://project.example/', 'project_url');
  perform vault.create_secret('a-long-random-secret', 'photo_cleanup_secret');
end;
$$;
select isnt(public.request_photo_cleanup(), null::bigint, 'with them, it sends the request');
select results_eq(
  $$select url, headers ->> 'x-cleanup-secret' from net.http_request_queue
    where url like '%/functions/v1/photo-cleanup'$$,
  $$values ('http://project.example/functions/v1/photo-cleanup'::text, 'a-long-random-secret'::text)$$,
  'to the photo-cleanup function, with its secret');

-- 3. Repeat photos

insert into public.products (id, barcode, name)
  values ('10000000-0000-0000-0000-000000000003', '00012345678912', 'Millet puffs');
insert into public.ingredient_snapshots (id, product_id, source, source_date, raw_text, fingerprint, photo_path)
  values ('30000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000003',
          'label_photo', current_date - 3, 'Millet', 'millet', 'r/published.jpg');
insert into public.label_reads
  (id, user_id, barcode, outcome, prompt_version, attempts, cost_usd, raw_text, fingerprint,
   photo_path, photo_sha256, created_at, confirmed_at, published_at, dismissed_at, snapshot_id)
values
  -- Not confirmed yet: ten minutes ago, and two hours ago.
  ('22000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', '00012345678929',
   'read', '2', '[]', 0, 'Rice, salt', 'rice', 'r/fresh.jpg', repeat('e', 64),
   now() - interval '10 minutes', null, null, null, null),
  ('22000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000a', '00012345678929',
   'read', '2', '[]', 0, 'Oats', 'oats', 'r/older.jpg', repeat('f', 64),
   now() - interval '2 hours', null, null, null, null),
  -- Waiting for a second photo for a month, and one the owner turned down.
  ('22000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-00000000000a', '00012345678929',
   'read', '2', '[]', 0, 'Corn', 'corn', 'r/waiting.jpg', repeat('c', 64),
   now() - interval '30 days', now() - interval '30 days', null, null, null),
  ('22000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-00000000000a', '00012345678929',
   'read', '2', '[]', 0, 'Barley', 'barley', 'r/dismissed.jpg', repeat('d', 64),
   now() - interval '5 minutes', null, null, now(), null),
  ('22000000-0000-0000-0000-000000000006', '00000000-0000-0000-0000-00000000000a', '00012345678929',
   'read', '2', '[]', 0, 'Wheat', 'wheat', 'r/waiting-old.jpg', repeat('b', 64),
   now() - interval '181 days', now() - interval '181 days', null, null, null),
  -- Published three days ago: the millet puffs' list.
  ('22000000-0000-0000-0000-000000000005', '00000000-0000-0000-0000-00000000000a', '00012345678912',
   'read', '2', '[]', 0, 'Millet', 'millet', 'r/published.jpg', repeat('9', 64),
   now() - interval '3 days', now() - interval '3 days', now() - interval '3 days', null,
   '30000000-0000-0000-0000-000000000001');

create function pg_temp.repeat_of(
  barcode text, list text, print text, sha text,
  shopper uuid default '00000000-0000-0000-0000-00000000000a')
returns uuid language sql as $$
  select public.label_read_repeat(shopper, barcode, print, list, sha);
$$;

set local role service_role;
set local request.jwt.claims to '{"role": "service_role"}';
select is(pg_temp.repeat_of('00012345678929', 'Rice,  salt', 'rice', repeat('0', 64)),
  '22000000-0000-0000-0000-000000000001'::uuid,
  'the same list from the same shopper, a moment ago, ignoring spacing');
select is(pg_temp.repeat_of('00012345678929', 'Rice salt', 'other', repeat('e', 64)), null::uuid,
  'the same photo read as another list isn''t: the shopper confirms what they were shown');
select is(pg_temp.repeat_of('00012345678929', 'Rice salt', 'rice', repeat('0', 64)), null::uuid,
  'the same fingerprint read differently isn''t the same list');
select is(
  pg_temp.repeat_of('00012345678929', 'Rice, salt', 'rice', repeat('0', 64),
    '00000000-0000-0000-0000-00000000000b'),
  null::uuid, 'another shopper''s photo of the list isn''t a repeat');
select is(pg_temp.repeat_of('00012345678936', 'Rice, salt', 'rice', repeat('0', 64)), null::uuid,
  'nor one of another product');
select is(pg_temp.repeat_of('00012345678929', 'Oats', 'oats', repeat('0', 64)), null::uuid,
  'one not confirmed for over an hour isn''t, so the shopper has time to confirm what they get');
select is(pg_temp.repeat_of('00012345678929', 'Corn', 'corn', repeat('0', 64)),
  '22000000-0000-0000-0000-000000000003'::uuid,
  'a list waiting for a second photo is');
select is(pg_temp.repeat_of('00012345678929', 'Wheat', 'wheat', repeat('0', 64)), null::uuid,
  'but not past the 180 days it can count, when a new photo is new evidence');
select is(pg_temp.repeat_of('00012345678929', 'Barley', 'barley', repeat('d', 64)), null::uuid,
  'one the owner turned down isn''t, even the same photo');
select is(pg_temp.repeat_of('00012345678912', 'Millet', 'millet', repeat('9', 64)),
  '22000000-0000-0000-0000-000000000005'::uuid,
  'the same photo of a published list is, however long ago');
select is(pg_temp.repeat_of('00012345678912', 'Millet', 'millet', repeat('0', 64)), null::uuid,
  'a new photo of it days later isn''t: it shows the list is still current');
reset role;
update public.label_reads set created_at = now() - interval '2 hours'
where id = '22000000-0000-0000-0000-000000000005';
set local role service_role;
select is(pg_temp.repeat_of('00012345678912', 'Millet', 'millet', repeat('0', 64)),
  '22000000-0000-0000-0000-000000000005'::uuid, 'but the same day it is');
reset role;
insert into public.ingredient_snapshots (product_id, source, source_date, raw_text, fingerprint)
  values ('10000000-0000-0000-0000-000000000003', 'usda', current_date, 'Millet, salt', 'usda-millet');
set local role service_role;
select is(pg_temp.repeat_of('00012345678912', 'Millet', 'millet', repeat('9', 64)), null::uuid,
  'and once another list has replaced it, the photo is new evidence again');
reset role;

-- 4. Confirming, and the lists shoppers' photos change

insert into public.products (id, barcode, name)
  values ('10000000-0000-0000-0000-000000000001', '00012345678905', 'Crackers');
insert into public.ingredient_snapshots (product_id, source, source_date, raw_text, fingerprint)
  values ('10000000-0000-0000-0000-000000000001', 'usda', current_date - 200, 'Wheat flour, salt',
          'usda-print');
insert into public.label_reads
  (id, user_id, barcode, outcome, prompt_version, attempts, cost_usd, raw_text, fingerprint,
   photo_path, photo_sha256, created_at, confirmed_at)
values
  -- The crackers' changed list from two shoppers, and the same list again from the first.
  ('23000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', '00012345678905',
   'read', '2', '[]', 0, 'Wheat flour, salt, gelatin', 'new-print', 'c/a.jpg', repeat('a', 64), now(), null),
  ('23000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000b', '00012345678905',
   'read', '2', '[]', 0, 'Wheat flour, salt, gelatin', 'new-print', 'c/b.jpg', repeat('b', 64), now(), null),
  ('23000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-00000000000a', '00012345678905',
   'read', '2', '[]', 0, 'Wheat flour, salt, gelatin', 'new-print', 'c/c.jpg', repeat('c', 64), now(), null),
  -- A first list for a product we don't have, from two shoppers.
  ('23000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-00000000000a', '00012345678943',
   'read', '2', '[]', 0, 'Peas', 'peas', 'p/a.jpg', repeat('4', 64), now(), null),
  ('23000000-0000-0000-0000-000000000005', '00000000-0000-0000-0000-00000000000b', '00012345678943',
   'read', '2', '[]', 0, 'Peas', 'peas', 'p/b.jpg', repeat('5', 64), now(), null),
  -- Two days old, without a photo: too old says so first.
  ('23000000-0000-0000-0000-000000000006', '00000000-0000-0000-0000-00000000000a', '00012345678905',
   'read', '2', '[]', 0, null, null, null, null, now() - interval '2 days', null),
  -- Waiting for half a year, for the owner, and waiting a week.
  ('23000000-0000-0000-0000-000000000007', '00000000-0000-0000-0000-00000000000a', '00012345678950',
   'read', '2', '[]', 0, 'Beans', 'beans', 'w/old.jpg', repeat('7', 64),
   now() - interval '181 days', now() - interval '181 days'),
  ('23000000-0000-0000-0000-000000000008', '00000000-0000-0000-0000-00000000000a', '00012345678950',
   'read', '2', '[]', 0, 'Beans', 'beans', 'w/new.jpg', repeat('8', 64),
   now() - interval '7 days', now() - interval '7 days');
insert into storage.objects (bucket_id, name) values
  ('label-photos', 'c/a.jpg'), ('label-photos', 'c/b.jpg'), ('label-photos', 'w/old.jpg'),
  ('label-photos', 'w/new.jpg');

set local role service_role;
set local request.jwt.claims to '{"role": "service_role"}';
select is(
  public.confirm_label_read('23000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a') ->> 'status',
  'pending', 'a changed list waits for a second photo');
select is((select count(*)::integer from public.label_list_changes), 0, 'and changes nothing yet');
select is(
  public.confirm_label_read('23000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000b') ->> 'status',
  'published', 'another shopper''s photo of it publishes it');
select is(
  (select row(barcode, before_text, before_fingerprint, before_source, before_source_date,
     after_text, after_fingerprint, read_id, second_read_id, seen_at)::text
   from public.label_list_changes),
  row('00012345678905'::text, 'Wheat flour, salt'::text, 'usda-print'::text, 'usda'::text,
      current_date - 200, 'Wheat flour, salt, gelatin'::text, 'new-print'::text,
      '23000000-0000-0000-0000-000000000002'::uuid, '23000000-0000-0000-0000-000000000001'::uuid,
      null::timestamptz)::text,
  'and the owner is told, with the list shoppers saw before');
select is(
  public.confirm_label_read('23000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-00000000000a') ->> 'status',
  'published', 'a photo of the list shoppers see now is published at once');
select is((select count(*)::integer from public.label_list_changes), 1,
  'and isn''t a change for the owner');
select is(
  public.confirm_label_read('23000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-00000000000a') ->> 'status',
  'pending', 'a first list waits too');
select lives_ok(
  $$select public.confirm_label_read('23000000-0000-0000-0000-000000000005', '00000000-0000-0000-0000-00000000000b')$$,
  'until another shopper''s photo');
select is(
  (select row(before_text, before_fingerprint, before_source, after_text)::text
   from public.label_list_changes where barcode = '00012345678943'),
  row(null::text, null::text, null::text, 'Peas'::text)::text,
  'a product''s first list is a change too, from none');
select throws_ok(
  $$select public.confirm_label_read('23000000-0000-0000-0000-000000000006', '00000000-0000-0000-0000-00000000000a')$$,
  '22023', 'This read is too old to save. Take a new photo.',
  'a read too old to confirm says so first, as its photo may be gone');
reset role;

-- The owner sees them.
set local role authenticated;
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-000000000001", "role": "authenticated", "is_anonymous": false}';
select is(
  (select jsonb_agg(c ->> 'barcode' order by c ->> 'barcode')
   from jsonb_array_elements(public.admin_label_changes() -> 'list_changes') c),
  '["00012345678905", "00012345678943"]'::jsonb, 'the owner sees both changes');
select is(
  (select row(c #>> '{before,text}', c #>> '{before,source}', c ->> 'text', c -> 'photos',
     c #>> '{lookup,ingredients,text}', c ->> 'seen_at')::text
   from jsonb_array_elements(public.admin_label_changes() -> 'list_changes') c
   where c ->> 'barcode' = '00012345678905'),
  row('Wheat flour, salt'::text, 'usda'::text, 'Wheat flour, salt, gelatin'::text,
      '["c/a.jpg", "c/b.jpg"]'::jsonb, 'Wheat flour, salt, gelatin'::text, null::text)::text,
  'each with the list before, the list now, and both photos');
select is(
  (select c -> 'photos' from jsonb_array_elements(public.admin_label_changes() -> 'list_changes') c
   where c ->> 'barcode' = '00012345678943'),
  '[]'::jsonb, 'a photo that''s gone from the bucket isn''t offered');
select is(public.admin_label_changes() -> 'photos_overdue', '1'::jsonb,
  'and how many photos are overdue for deleting');

create temporary table crackers_change as
  select c ->> 'id' as id
  from jsonb_array_elements(public.admin_label_changes() -> 'list_changes') c
  where c ->> 'barcode' = '00012345678905';
select lives_ok(
  format('select public.admin_mark_list_change_seen(%L)', (select id from crackers_change)),
  'the owner marks one seen');
select lives_ok(
  format('select public.admin_mark_list_change_seen(%L)', (select id from crackers_change)),
  'marking it again does nothing');
select throws_ok($$select public.admin_mark_list_change_seen(gen_random_uuid())$$, 'P0002', null,
  'nor one that isn''t there');
select is(
  (select jsonb_agg(c ->> 'seen_at' is null order by c ->> 'barcode')
   from jsonb_array_elements(public.admin_label_changes() -> 'list_changes') c),
  '[false, true]'::jsonb, 'a seen change is still listed, as seen');
reset role;
select is(
  (select row(action, label_read_id, details ->> 'barcode')::text from public.admin_actions),
  row('seen_list_change'::text, '23000000-0000-0000-0000-000000000002'::uuid,
      '00012345678905'::text)::text,
  'marking one seen is logged once');
select is(
  (select seen_by from public.label_list_changes where barcode = '00012345678905'),
  '00000000-0000-0000-0000-000000000001'::uuid, 'with who saw it');

-- The owner's own publishing isn't a change to be told of, and a photo past its time can't be
-- published, so the clean-up never deletes one being published.
set local role authenticated;
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-000000000001", "role": "authenticated", "is_anonymous": false}';
select is(
  (select jsonb_agg(p ->> 'id' order by p ->> 'id')
   from jsonb_array_elements(public.admin_label_changes() -> 'photos') p
   where p ->> 'barcode' = '00012345678950'),
  '["23000000-0000-0000-0000-000000000008"]'::jsonb,
  'a waiting photo past its 180 days isn''t offered to publish');
select throws_ok(
  $$select public.admin_publish_label('23000000-0000-0000-0000-000000000007', null)$$,
  '22023', 'This label photo is too old to publish, and is being deleted.',
  'and can''t be published');
select is(
  public.admin_publish_label('23000000-0000-0000-0000-000000000008', null) ->> 'status',
  'published', 'one from last week can');
reset role;
select is((select count(*)::integer from public.label_list_changes), 2,
  'and isn''t a change for the owner to be told of');

-- 5. The daily AI budget across all shoppers

update public.ai_budget set per_day_usd = 1;
insert into public.ai_limits (action, label, per_hour, per_day, cost_usd)
  values ('test', 'test reads', 50, 100, 0.40);

-- Uses a test read as a shopper, and answers its id.
create function pg_temp.use_as(shopper text)
returns uuid language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims',
    format('{"sub": "%s", "role": "authenticated"}', shopper), true);
  return (public.use_ai_quota('test') ->> 'use_id')::uuid;
end;
$$;
-- Reserves a run as the service role, as the Edge Functions do.
create function pg_temp.reserve(give_back uuid default null)
returns jsonb language plpgsql as $$
begin
  perform set_config('role', 'service_role', true);
  perform set_config('request.jwt.claims', '{"role": "service_role"}', true);
  return public.reserve_ai_budget('test', give_back);
end;
$$;

create temporary table ids (name text, id uuid);
grant all on table ids to authenticated, service_role;

insert into ids values ('a1', pg_temp.use_as('00000000-0000-0000-0000-00000000000a'));
reset role;
select ok((select id from ids where name = 'a1') is not null, 'a shopper''s use says its id');
insert into ids values ('r1', (pg_temp.reserve((select id from ids where name = 'a1')) ->> 'spend_id')::uuid);
reset role;
select ok((select id from ids where name = 'r1') is not null, 'and its run is reserved from the budget');
-- Twenty hours ago.
update public.ai_spend set reserved_at = now() - interval '20 hours'
where id = (select id from ids where name = 'r1');

select is(pg_temp.reserve() ->> 'ok', 'true', 'another run fits in the budget');
reset role;
insert into ids values ('a2', pg_temp.use_as('00000000-0000-0000-0000-00000000000a'));
select is(
  pg_temp.reserve((select id from ids where name = 'a2')),
  jsonb_build_object(
    'ok', false,
    'message', 'We''ve reached today''s limit of test reads for everyone. Try again in 4 hours.',
    'details', jsonb_build_object('action', 'test', 'limit', null, 'window', 'day',
      'scope', 'everyone', 'retry_after_seconds', 14400)),
  'one past the budget is refused, with when the oldest run leaves the 24 hours');
reset role;
select is(
  (select count(*)::integer from public.ai_usage where id = (select id from ids where name = 'a2')),
  0, 'and the shopper''s use is given back');
select is((select count(*)::integer from public.ai_spend where action = 'test'), 2,
  'and nothing is reserved for it');

-- Settled at what it cost, a run counts that.
set local role service_role;
select is(public.settle_ai_spend((select id from ids where name = 'r1'), 0.01), true,
  'a run is settled at what it cost');
select is(public.settle_ai_spend((select id from ids where name = 'r1'), 0.05), false,
  'once');
reset role;
select is((select spent_usd from public.ai_spend where id = (select id from ids where name = 'r1')),
  0.01::numeric, 'which the budget counts instead of what it reserved');
select is(pg_temp.reserve() ->> 'ok', 'true', 'so it has room again');
reset role;

-- When the budget couldn't be checked at all, the function gives the shopper's use back.
insert into ids values ('a3', pg_temp.use_as('00000000-0000-0000-0000-00000000000a'));
reset role;
insert into public.ai_usage (user_id, action, request_id)
  values ('00000000-0000-0000-0000-00000000000a', 'test', '50000000-0000-0000-0000-000000000009');
set local role service_role;
select is(public.give_back_ai_use((select id from ids where name = 'a3')), true,
  'a use the budget couldn''t be checked for is given back');
select is(
  public.give_back_ai_use((select id from public.ai_usage
    where request_id = '50000000-0000-0000-0000-000000000009')),
  false, 'but not one a request''s tries share');
reset role;
select is(
  (select count(*)::integer from public.ai_usage
   where id = (select id from ids where name = 'a3')
      or request_id = '50000000-0000-0000-0000-000000000009'),
  1, 'which stays counted');

-- A shopper's own calls to use_ai_quota don't touch the budget: only the functions reserve it.
select lives_ok($$select pg_temp.use_as('00000000-0000-0000-0000-00000000000b')$$,
  'a shopper can still use their own limits directly');
reset role;
select is((select count(*)::integer from public.ai_spend where action = 'test'), 3,
  'without it reserving anything from everyone''s budget');

-- A wait that needs more than the oldest run to leave, and runs from days ago are cleared.
delete from public.ai_spend where action = 'test';
insert into public.ai_spend (action, reserved_at, reserved_usd, spent_usd) values
  ('test', now() - interval '3 days', 0.40, 0.40),
  ('test', now() - interval '20 hours', 0.40, 0.10),
  ('test', now() - interval '10 hours', 0.40, null),
  ('test', now() - interval '1 hour', 0.40, 0.30);
select is(pg_temp.reserve() -> 'details' -> 'retry_after_seconds', '50400'::jsonb,
  'the wait is until enough runs have left the 24 hours, not just the oldest');
reset role;
select is(
  (select count(*)::integer from public.ai_spend where reserved_at < now() - interval '2 days'), 0,
  'and runs from more than two days ago are cleared');

-- What refuses.
set local role service_role;
select throws_ok($$select public.reserve_ai_budget('nope')$$, '22023', null,
  'an unknown feature reserves nothing');
select throws_ok(
  format('select public.settle_ai_spend(%L, -1)', (select id from ids where name = 'r1')),
  '22023', null, 'a cost can''t be less than nothing');
select throws_ok(
  $$insert into public.ai_spend (action, reserved_usd) values ('test', 0.01)$$, '42501', null,
  'the service role can''t reserve without the budget''s check');
reset role;
select throws_ok('update public.ai_budget set per_day_usd = 0.30', '23514', null,
  'the budget can''t be less than one run of a feature');
select throws_ok(
  $$insert into public.ai_limits (action, label, per_hour, per_day, cost_usd) values ('big', 'big reads', 1, 1, 1.5)$$,
  '23514', null, 'nor can a feature cost more than the budget');
select throws_ok(
  $$insert into public.ai_limits (action, label, per_hour, per_day) values ('free', 'free reads', 1, 1)$$,
  '23502', null, 'every feature says what one run can cost');
select is((select count(*)::integer from public.ai_limits where cost_usd = 0.20
  and action in ('read_label', 'read_package_front', 'check_submission', 'check_again')), 4,
  'each feature there is reserves 20 cents');
select is((select per_day_usd from public.ai_budget), 1::numeric, 'as set here');

select * from finish();
rollback;
