-- Label photos as private candidates until they're confirmed and, when they change a product's
-- list, seconded by another shopper's photo or approved (confirm_label_read, approve_label_read),
-- and lookup_product naming a photographed Open Food Facts product. Run with `npx supabase test
-- db`, which needs a local database; CI runs it on every pull request.
begin;

create extension if not exists pgtap with schema extensions;

select plan(24);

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
   'Wheat flour salt gelatin', 'new-print', '00012345678905/f.jpg', repeat('f', 64), now());

-- A read confirmed ten days ago, for the owner to approve after a newer list arrived.
insert into public.label_reads
  (id, user_id, barcode, outcome, prompt_version, attempts, cost_usd, raw_text, fingerprint, photo_path, photo_sha256, created_at, confirmed_at)
values
  ('20000000-0000-0000-0000-000000000009', '00000000-0000-0000-0000-00000000000c', '00012345678905', 'read', '2', '[]', 0,
   'Wheat flour', 'older-print', '00012345678905/old2.jpg', repeat('9', 64), now() - interval '10 days', now() - interval '10 days');

-- Only the read-label function (the service role) confirms, and only the owner approves.

set local role authenticated;
set local request.jwt.claims to '{"sub": "00000000-0000-0000-0000-00000000000a", "role": "authenticated"}';

select throws_ok(
  $$select public.confirm_label_read('20000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a')$$,
  '42501', null, 'a shopper can''t confirm a read directly');
select throws_ok($$select public.approve_label_read('20000000-0000-0000-0000-000000000001')$$,
  '42501', null, 'a shopper can''t approve a read');

reset role;

-- A changed list waits for a second photo.

select is(
  public.confirm_label_read('20000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a') ->> 'status',
  'pending', 'a changed list waits after the first photo');
select is((select count(*)::integer from public.ingredient_snapshots
   where product_id = '10000000-0000-0000-0000-000000000001'), 1, 'and isn''t stored as a list');
select isnt((select confirmed_at from public.label_reads where id = '20000000-0000-0000-0000-000000000001'), null,
  'the read is marked confirmed');
select is(
  public.confirm_label_read('20000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a') ->> 'repeat',
  'true', 'confirming again changes nothing');

select is(
  public.confirm_label_read('20000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000b') ->> 'status',
  'pending', 'the same photo from another shopper doesn''t count as a second photo');

select is(
  public.confirm_label_read('20000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-00000000000b') ->> 'status',
  'published', 'a different photo of the same list from another shopper publishes it');
select is(
  (select fingerprint from public.ingredient_snapshots s
   where s.product_id = '10000000-0000-0000-0000-000000000001'
   order by s.source_date desc, s.created_at desc, s.id desc limit 1),
  'new-print', 'as the product''s newest list');
select is(
  (select count(*)::integer from public.label_reads
   where id in ('20000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000003')
     and published_at is not null),
  2, 'both photos are marked published');
select is(
  public.confirm_label_read('20000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-00000000000b') ->> 'repeat',
  'true', 'confirming a published read again changes nothing');
select is((select count(*)::integer from public.ingredient_snapshots where source = 'label_photo'), 1,
  'and stores no second list');
select is(
  public.confirm_label_read('20000000-0000-0000-0000-000000000008', '00000000-0000-0000-0000-00000000000a') ->> 'status',
  'pending', 'a list with the same fingerprint but different text isn''t the list shoppers see');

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

-- The owner's approval.

select is(
  public.confirm_label_read('20000000-0000-0000-0000-000000000007', '00000000-0000-0000-0000-00000000000c') ->> 'status',
  'pending', 'a first photo nobody seconds waits');
select is(public.approve_label_read('20000000-0000-0000-0000-000000000007') ->> 'status', 'published',
  'the owner can approve it');
select throws_ok($$select public.approve_label_read('20000000-0000-0000-0000-000000000007')$$,
  '22023', null, 'but not twice');
select is(public.approve_label_read('20000000-0000-0000-0000-000000000009') ->> 'current', 'false',
  'approving an older photo says when a newer list is still the one shoppers see');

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
