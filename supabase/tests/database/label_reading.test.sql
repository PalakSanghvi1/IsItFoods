-- What the label-reading function writes: the photo bucket, store_label_snapshot, the read log and
-- the rules to check again. Run with `npx supabase test db`, which needs a local database; CI runs
-- it on every pull request.
begin;

create extension if not exists pgtap with schema extensions;

select plan(22);

-- A shopper, a product with a USDA list, and an active rule checked against that list, set up as
-- the database owner.

insert into auth.users (id, aud, role)
  values ('00000000-0000-0000-0000-00000000000a', 'authenticated', 'authenticated');

insert into public.source_categories (id, label, position) values ('synthetic', 'Synthetic or mineral', 0);
insert into public.ingredient_groups (id, label, position) values ('basics', 'Basics', 0);
insert into public.ingredients (id, name, group_id, always_contains, position)
  values ('salt', 'Salt', 'basics', '{synthetic}', 0);

insert into public.products (id, barcode, name)
  values ('10000000-0000-0000-0000-000000000001', '00012345678905', 'Crackers');
insert into public.ingredient_snapshots (product_id, source, source_date, raw_text, fingerprint)
  values ('10000000-0000-0000-0000-000000000001', 'usda', current_date - interval '1 year',
          'Wheat flour, salt', 'usda-print');

insert into public.rules
  (id, scope, scope_id, ingredient_id, comes_from, evidence_kind, evidence_date, status, verified_at)
values
  ('30000000-0000-0000-0000-000000000001', 'product', '00012345678905', 'salt', '{synthetic}',
   'manufacturer_statement', '2026-10-01', 'active', now()),
  -- A draft rule never needs checking again.
  ('30000000-0000-0000-0000-000000000002', 'product', '00012345678905', 'salt', '{synthetic}',
   'manufacturer_statement', '2026-10-01', 'draft', null);
insert into public.rule_labels (rule_id, barcode, fingerprint) values
  ('30000000-0000-0000-0000-000000000001', '00012345678905', 'usda-print'),
  ('30000000-0000-0000-0000-000000000002', '00012345678905', 'usda-print');

-- The bucket.

select is((select public from storage.buckets where id = 'label-photos'), false,
  'label photos go in a private bucket');

-- A signed-in shopper can't write lists, read the log, or see the rules to check again.

set local role authenticated;
set local request.jwt.claims to '{"sub": "00000000-0000-0000-0000-00000000000a", "role": "authenticated"}';

select throws_ok(
  $$select public.store_label_snapshot('00012345678905', 'Salt', null, 'x', null, current_date)$$,
  '42501', null, 'a shopper can''t store an ingredient list');
select throws_ok($$select * from public.label_reads$$, '42501', null,
  'a shopper can''t read the label-read log');
select throws_ok(
  $$insert into public.label_reads (outcome, prompt_version, attempts, cost_usd)
    values ('read', '2', '[]', 0)$$,
  '42501', null, 'a shopper can''t write to the label-read log');
select throws_ok($$select * from public.rules_to_recheck$$, '42501', null,
  'a shopper can''t see the rules to check again');

reset role;

-- Without a session.

set local role anon;

select throws_ok(
  $$select public.store_label_snapshot('00012345678905', 'Salt', null, 'x', null, current_date)$$,
  '42501', null, 'without a session, nothing can be stored');

reset role;

-- The label-reading function, as the service role.

set local role service_role;

select is((select count(*) from public.rules_to_recheck), 0::bigint,
  'no rule needs checking while the label is the one it was checked against');

create temporary table stored on commit drop as
  select public.store_label_snapshot('00012345678905', 'Wheat flour, sea salt',
    '{"ingredients": []}', 'photo-print', '00012345678905/2026-11-06-a.jpg', current_date) as result;

select is((select result ->> 'product_id' from stored), '10000000-0000-0000-0000-000000000001',
  'a list for a product we have goes on that product');
select is((select result -> 'new_product' from stored), 'false'::jsonb,
  'and doesn''t create a new one');
select is((select result -> 'rules_to_recheck' from stored), '1'::jsonb,
  'it counts the active rule checked against the old label');

select is(
  (select source || ' ' || raw_text || ' ' || photo_path from public.ingredient_snapshots
   where id = (select (result ->> 'snapshot_id')::uuid from stored)),
  'label_photo Wheat flour, sea salt 00012345678905/2026-11-06-a.jpg',
  'the list is stored as a label photo, with its text and photo');
select is(
  (select parsed from public.ingredient_snapshots
   where id = (select (result ->> 'snapshot_id')::uuid from stored)),
  '{"ingredients": []}'::jsonb, 'with the parsed list');

select is((select ingredients ->> 'source' from (
    select public.lookup_product('00012345678905') -> 'ingredients' as ingredients) l),
  'label_photo', 'the barcode lookup now returns the label photo''s list');

select is(
  (select rule_id::text || ' ' || checked_fingerprint || ' ' || current_fingerprint
   from public.rules_to_recheck),
  '30000000-0000-0000-0000-000000000001 usda-print photo-print',
  'the active rule is listed to check again, with both fingerprints');

-- Every statement in this transaction shares one now(), so date the first photo a minute
-- earlier, as it would be in real use, or the two photos would tie for newest.
update public.ingredient_snapshots set created_at = now() - interval '1 minute'
where id = (select (result ->> 'snapshot_id')::uuid from stored);

select is(
  (select public.store_label_snapshot('00012345678905', 'Wheat flour, salt', null, 'usda-print',
    '00012345678905/2026-11-06-b.jpg', current_date) -> 'rules_to_recheck'),
  '0'::jsonb, 'a newer photo matching the checked label counts no rule to check again');
select is((select count(*) from public.rules_to_recheck), 0::bigint,
  'and the rule leaves the list');
select is(
  (select count(*) from public.ingredient_snapshots
   where product_id = '10000000-0000-0000-0000-000000000001' and source = 'label_photo'),
  2::bigint, 'label photos keep their history');

create temporary table created on commit drop as
  select public.store_label_snapshot('00012345678912', 'Tomatoes, salt', null, 'new-print',
    '00012345678912/2026-11-06-c.jpg', current_date) as result;

select is((select result -> 'new_product' from created), 'true'::jsonb,
  'a list for a barcode we don''t have creates the product');
select is((select barcode from public.products
  where id = (select (result ->> 'product_id')::uuid from created)), '00012345678912',
  'with that barcode');

select throws_ok(
  $$select public.store_label_snapshot('12345', 'Salt', null, 'x', null, current_date)$$,
  '22023', 'Store a barcode as the 14-digit form normalizeBarcode() gives.',
  'a barcode not in the 14-digit form is refused');

select lives_ok(
  $$insert into public.label_reads (user_id, barcode, outcome, prompt_version, attempts, cost_usd)
    values ('00000000-0000-0000-0000-00000000000a', '00012345678912', 'stored', '2', '[]', 0.0013)$$,
  'the function can log a read');
select is((select count(*) from public.label_reads), 1::bigint, 'and the log keeps it');

reset role;

select * from finish();
rollback;
