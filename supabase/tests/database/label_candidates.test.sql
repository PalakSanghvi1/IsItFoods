-- Label photos as private candidates until they're confirmed and, when they change a product's
-- list, approved by the owner, however many shoppers' photos agree (confirm_label_read,
-- approve_label_read),
-- and lookup_product naming a photographed Open Food Facts product. Run with `npx supabase test
-- db`, which needs a local database; CI runs it on every pull request.
begin;

create extension if not exists pgtap with schema extensions;

select plan(30);

-- Three shoppers, a product with a USDA list, and an Open Food Facts product, set up as the
-- database owner.

insert into auth.users (id, aud, role) values
  ('00000000-0000-0000-0000-00000000000a', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000b', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000c', 'authenticated', 'authenticated');

insert into public.products (id, barcode, name)
  values ('10000000-0000-0000-0000-000000000001', '00012345678905', 'Crackers');
insert into public.ingredient_snapshots (product_id, source, source_date, raw_text, fingerprint)
  values ('10000000-0000-0000-0000-000000000001', 'usda', current_date - interval '1 year',
          'Wheat flour, salt', 'usda-print');

insert into public.off_products (barcode, code, name, brands, size, ingredients_text, fingerprint, last_modified)
  values ('00098765432109', '098765432109', 'Store brand salsa', 'Store Brand', '16 oz',
          'Tomatoes, onion, salt', 'off-print', now() - interval '1 year');

-- Candidates: trusted reads with a barcode, as the read-label function logs them.
insert into public.label_reads
  (id, user_id, barcode, outcome, prompt_version, attempts, cost_usd, raw_text, fingerprint, photo_path, photo_sha256, created_at)
values
  -- A changed list for the crackers, from shopper A; shopper B sends the same photo, then a different one.
  ('20000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', '00012345678905', 'read', '2', '[]', 0,
   'Wheat flour, salt, gelatin', 'new-print', '00012345678905/a.jpg', repeat('a', 64), now()),
  ('20000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000b', '00012345678905', 'read', '2', '[]', 0,
   'Wheat flour, salt, gelatin', 'new-print', '00012345678905/a2.jpg', repeat('a', 64), now()),
  ('20000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-00000000000b', '00012345678905', 'read', '2', '[]', 0,
   'Wheat flour, salt, gelatin', 'new-print', '00012345678905/b.jpg', repeat('b', 64), now()),
  -- The salsa's Open Food Facts list, photographed by shopper C: the list shoppers already see.
  ('20000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-00000000000c', '00098765432109', 'read', '2', '[]', 0,
   'Tomatoes, onion, salt', 'off-print', '00098765432109/c.jpg', repeat('c', 64), now()),
  -- Too old to confirm, and one without a barcode.
  ('20000000-0000-0000-0000-000000000005', '00000000-0000-0000-0000-00000000000a', '00012345678905', 'read', '2', '[]', 0,
   'Wheat flour', 'old-print', '00012345678905/old.jpg', repeat('d', 64), now() - interval '2 days'),
  ('20000000-0000-0000-0000-000000000006', '00000000-0000-0000-0000-00000000000a', null, 'read', '2', '[]', 0,
   null, null, null, null, now()),
  -- A first photo nobody seconds, for the owner to approve.
  ('20000000-0000-0000-0000-000000000007', '00000000-0000-0000-0000-00000000000c', '00012345678912', 'read', '2', '[]', 0,
   'Rice, salt', 'rice-print', '00012345678912/r.jpg', repeat('e', 64), now()),
  -- The crackers' new list with its commas missing: the same fingerprint, read differently.
  ('20000000-0000-0000-0000-000000000008', '00000000-0000-0000-0000-00000000000a', '00012345678905', 'read', '2', '[]', 0,
   'Wheat flour salt gelatin', 'new-print', '00012345678905/f.jpg', repeat('f', 64), now()),
  -- The crackers' new list from shopper C too, and again, not confirmed yet. Spacing doesn't count.
  ('20000000-0000-0000-0000-000000000010', '00000000-0000-0000-0000-00000000000c', '00012345678905', 'read', '2', '[]', 0,
   'Wheat flour,  salt, gelatin', 'new-print', '00012345678905/c.jpg', repeat('1', 64), now()),
  ('20000000-0000-0000-0000-000000000013', '00000000-0000-0000-0000-00000000000c', '00012345678905', 'read', '2', '[]', 0,
   'Wheat flour, salt, gelatin', 'new-print', '00012345678905/c2.jpg', repeat('3', 64), now());

-- A read confirmed ten days ago, for the owner to approve after a newer list arrived.
insert into public.label_reads
  (id, user_id, barcode, outcome, prompt_version, attempts, cost_usd, raw_text, fingerprint, photo_path, photo_sha256, created_at, confirmed_at)
values
  ('20000000-0000-0000-0000-000000000009', '00000000-0000-0000-0000-00000000000c', '00012345678905', 'read', '2', '[]', 0,
   'Wheat flour', 'older-print', '00012345678905/old2.jpg', repeat('9', 64), now() - interval '10 days', now() - interval '10 days'),
  -- The crackers' new list, confirmed more than 180 days ago, and the same words on another product.
  ('20000000-0000-0000-0000-000000000011', '00000000-0000-0000-0000-00000000000c', '00012345678905', 'read', '2', '[]', 0,
   'Wheat flour, salt, gelatin', 'new-print', '00012345678905/c3.jpg', repeat('4', 64), now() - interval '181 days', now() - interval '181 days'),
  ('20000000-0000-0000-0000-000000000014', '00000000-0000-0000-0000-00000000000c', '00012345678929', 'read', '2', '[]', 0,
   'Wheat flour, salt, gelatin', 'new-print', '00012345678929/c.jpg', repeat('5', 64), now(), now());
-- And one the owner turned down.
insert into public.label_reads
  (id, user_id, barcode, outcome, prompt_version, attempts, cost_usd, raw_text, fingerprint, photo_path, photo_sha256, dismissed_at)
values
  ('20000000-0000-0000-0000-000000000012', '00000000-0000-0000-0000-00000000000c', '00012345678905', 'read', '2', '[]', 0,
   'Wheat flour, salt, gelatin', 'new-print', '00012345678905/c4.jpg', repeat('6', 64), now());

-- Only the read-label function (the service role) confirms, and only the owner approves.

set local role authenticated;
set local request.jwt.claims to '{"sub": "00000000-0000-0000-0000-00000000000a", "role": "authenticated"}';

select throws_ok(
  $$select public.confirm_label_read('20000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a')$$,
  '42501', null, 'a shopper can''t confirm a read directly');
select throws_ok($$select public.approve_label_read('20000000-0000-0000-0000-000000000001')$$,
  '42501', null, 'a shopper can''t approve a read');

reset role;

-- A changed list waits for the owner, however many shoppers' photos say the same.

select is(
  public.confirm_label_read('20000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a') ->> 'status',
  'pending', 'a changed list waits after the first photo');
select isnt((select confirmed_at from public.label_reads where id = '20000000-0000-0000-0000-000000000001'), null,
  'the read is marked confirmed');
select is(
  public.confirm_label_read('20000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a'),
  '{"status": "pending", "repeat": true}'::jsonb, 'confirming again changes nothing');
select is(
  public.confirm_label_read('20000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000b') ->> 'status',
  'pending', 'another shopper''s copy of the same photo doesn''t publish it');
select is(
  public.confirm_label_read('20000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-00000000000b') ->> 'status',
  'pending', 'nor does another shopper''s own photo of the same list');
select is(
  public.confirm_label_read('20000000-0000-0000-0000-000000000010', '00000000-0000-0000-0000-00000000000c') ->> 'status',
  'pending', 'nor a third shopper''s');
select is(
  (select jsonb_agg(jsonb_build_array(source, fingerprint)) from public.ingredient_snapshots
   where product_id = '10000000-0000-0000-0000-000000000001'),
  '[["usda", "usda-print"]]'::jsonb, 'so the product still has only its old list');
select is(
  public.confirm_label_read('20000000-0000-0000-0000-000000000008', '00000000-0000-0000-0000-00000000000a') ->> 'status',
  'pending', 'a list with the same fingerprint but different text waits too');

-- The list shoppers already see is published from one photo.

select is(
  public.confirm_label_read('20000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-00000000000c') ->> 'status',
  'published', 'a photo of the list shoppers already see publishes at once');

-- What can't be confirmed.

select throws_ok(
  $$select public.confirm_label_read('20000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-00000000000a')$$,
  'P0002', 'No such read.', 'a shopper can''t confirm another shopper''s read');
select throws_ok(
  $$select public.confirm_label_read('20000000-0000-0000-0000-000000000005', '00000000-0000-0000-0000-00000000000a')$$,
  '22023', null, 'a read over a day old can''t be confirmed');
select throws_ok(
  $$select public.confirm_label_read('20000000-0000-0000-0000-000000000006', '00000000-0000-0000-0000-00000000000a')$$,
  '22023', null, 'a read without a barcode can''t be confirmed');

-- The owner's approval publishes the list, and settles the other waiting photos of it.

create function pg_temp.published()
returns jsonb language sql as $$
  select jsonb_agg(right(r.id::text, 2) order by r.id) from public.label_reads r
  where r.barcode = '00012345678905' and r.published_at is not null;
$$;

select is(public.approve_label_read('20000000-0000-0000-0000-000000000001') ->> 'current', 'true',
  'the owner can approve a changed list, and shoppers see it');
select is(pg_temp.published(), '["01", "02", "03", "10"]'::jsonb,
  'the other shoppers'' photos of the same list are settled with it, and no others: not one read '
  'differently, turned down, not confirmed, or past its 180 days');
select is(
  (select count(distinct r.snapshot_id)::integer from public.label_reads r where r.published_at is not null
   and r.barcode = '00012345678905'), 1, 'all pointing to the one list that was stored');
select is(
  (select count(*)::integer from public.ingredient_snapshots
   where product_id = '10000000-0000-0000-0000-000000000001' and source = 'label_photo'), 1,
  'which is stored once');
select is(
  (select published_at from public.label_reads where id = '20000000-0000-0000-0000-000000000014'), null,
  'the same words for another product wait for their own approval');
select is(
  public.confirm_label_read('20000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-00000000000b')
    - 'snapshot_id' - 'product_id',
  '{"status": "published", "current": true, "rules_to_recheck": 0, "repeat": true}'::jsonb,
  'a shopper whose photo was settled hears it''s published');
select is(
  public.confirm_label_read('20000000-0000-0000-0000-000000000013', '00000000-0000-0000-0000-00000000000c') ->> 'status',
  'published', 'and a later photo of the approved list publishes at once');

select is(
  public.confirm_label_read('20000000-0000-0000-0000-000000000007', '00000000-0000-0000-0000-00000000000c') ->> 'status',
  'pending', 'a product''s first list waits too');
select is(public.approve_label_read('20000000-0000-0000-0000-000000000007') ->> 'status', 'published',
  'until the owner approves it');
select throws_ok($$select public.approve_label_read('20000000-0000-0000-0000-000000000007')$$,
  '22023', null, 'which works once');
select throws_ok($$select public.approve_label_read('20000000-0000-0000-0000-000000000002')$$,
  '22023', null, 'and not for a photo that was settled');
select is(public.approve_label_read('20000000-0000-0000-0000-000000000009') ->> 'current', 'false',
  'approving an older photo says when a newer list is still the one shoppers see');
select is((select count(*)::integer from public.label_list_changes), 0,
  'none of it is recorded as a change made without the owner');

-- The photographed Open Food Facts product keeps its name, size and credit.

set local role authenticated;
set local request.jwt.claims to '{"sub": "00000000-0000-0000-0000-00000000000c", "role": "authenticated"}';

select is(public.lookup_product('00098765432109') -> 'product' ->> 'name', 'Store brand salsa',
  'a product first stored from a photo takes its name from Open Food Facts');
select is(public.lookup_product('00098765432109') -> 'ingredients' ->> 'source', 'label_photo',
  'with the photo''s list');
select isnt(public.lookup_product('00098765432109') -> 'attribution', 'null'::jsonb,
  'and Open Food Facts'' credit');

reset role;

select * from finish();
rollback;
