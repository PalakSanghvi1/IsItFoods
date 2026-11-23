-- Who can read and write what (row-level security and table privileges). Run with
-- `npx supabase test db`, which needs a local database; CI runs it on every pull request.
begin;

create extension if not exists pgtap with schema extensions;

select plan(32);

-- Two anonymous shoppers, and a little data, set up as the database owner.

insert into auth.users (id, aud, role) values
  ('00000000-0000-0000-0000-00000000000a', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000b', 'authenticated', 'authenticated');

insert into public.source_categories (id, label, position) values ('synthetic', 'Synthetic or mineral', 0);
insert into public.ingredient_groups (id, label, position) values ('basics', 'Basics', 0);
insert into public.ingredients (id, name, group_id, always_contains, position)
  values ('salt', 'Salt', 'basics', '{synthetic}', 0);
insert into public.ingredient_aliases (ingredient_id, alias, position) values ('salt', 'salt', 0);
insert into public.diets (id, label, presets, position) values ('vegan', 'Vegan', '{default}', 0);

insert into public.products (id, barcode, name)
  values ('10000000-0000-0000-0000-000000000001', '00012345678905', 'Test crackers');
insert into public.ingredient_snapshots (id, product_id, source, source_date, raw_text, fingerprint)
  values ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001',
          'usda', '2026-10-01', 'Salt', 'abc');

insert into public.rules
  (id, scope, scope_id, ingredient_id, comes_from, evidence_kind, evidence_date, status, verified_at)
values
  ('30000000-0000-0000-0000-000000000001', 'product', '00012345678905', 'salt', '{synthetic}',
   'manufacturer_statement', '2026-10-01', 'active', now()),
  ('30000000-0000-0000-0000-000000000002', 'product', '00012345678905', 'salt', '{synthetic}',
   'manufacturer_statement', '2026-10-01', 'draft', null);
insert into public.rule_labels (rule_id, barcode, fingerprint) values
  ('30000000-0000-0000-0000-000000000001', '00012345678905', 'abc'),
  ('30000000-0000-0000-0000-000000000002', '00012345678905', 'abc');

insert into public.scans (user_id, product_id)
  values ('00000000-0000-0000-0000-00000000000b', '10000000-0000-0000-0000-000000000001');
insert into public.evidence (id, note, submitted_by)
  values ('40000000-0000-0000-0000-00000000000b', 'Shopper B''s photo', '00000000-0000-0000-0000-00000000000b');

insert into public.product_photos (barcode, path) values ('00012345678905', '001/234/567/8905/front_en.3');
insert into public.product_claims (barcode, claims) values ('00012345678905', '{gluten_free}');

-- Without a session, nothing can be read or written.

set local role anon;

select throws_ok('select * from public.products', '42501', null,
  'without a session, products can''t be read');
select throws_ok('select * from public.product_photos', '42501', null,
  'without a session, product photos can''t be read');
select throws_ok('select * from public.product_claims', '42501', null,
  'without a session, product claims can''t be read');
select throws_ok('select * from public.ingredients', '42501', null,
  'without a session, the ingredient database can''t be read');
select throws_ok(
  $$insert into public.scans (product_id) values ('10000000-0000-0000-0000-000000000001')$$,
  '42501', null, 'without a session, scans can''t be recorded');

-- Shopper A, signed in anonymously.

set local role authenticated;
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-00000000000a", "role": "authenticated", "is_anonymous": true}';

select is((select count(*) from public.ingredients), 1::bigint, 'a shopper can read ingredients');
select is((select count(*) from public.ingredient_aliases), 1::bigint,
  'a shopper can read ingredient spellings');
select is((select count(*) from public.diets), 1::bigint, 'a shopper can read diets');
select is((select count(*) from public.products), 1::bigint, 'a shopper can read products');
select is((select count(*) from public.ingredient_snapshots), 1::bigint,
  'a shopper can read ingredient lists');
select is((select count(*) from public.product_photos), 1::bigint, 'a shopper can read product photos');
select is((select count(*) from public.product_claims), 1::bigint, 'a shopper can read product claims');
select is((select count(*) from public.rules), 1::bigint, 'a shopper sees only active rules');
select is((select count(*) from public.rule_labels), 1::bigint,
  'a shopper sees only the labels behind active rules');

select throws_ok(
  $$insert into public.ingredients (id, name, group_id, always_contains, position)
    values ('lard', 'Lard', 'basics', '{synthetic}', 1)$$,
  '42501', null, 'a shopper can''t change the ingredient database');
select throws_ok(
  $$insert into public.products (barcode) values ('00000000000017')$$,
  '42501', null, 'a shopper can''t add products');
select throws_ok(
  $$update public.product_photos set path = '001/234/567/8905/front_en.4'$$,
  '42501', null, 'a shopper can''t change a product''s photo');
select throws_ok(
  $$update public.product_claims set claims = '{organic}'$$,
  '42501', null, 'a shopper can''t change a product''s claims');
select throws_ok(
  $$update public.ingredient_snapshots set raw_text = 'Lard'$$,
  '42501', null, 'a shopper can''t rewrite an ingredient list');
select throws_ok(
  $$update public.rules set status = 'active'$$,
  '42501', null, 'a shopper can''t activate a rule');

select lives_ok(
  $$insert into public.scans (product_id) values ('10000000-0000-0000-0000-000000000001')$$,
  'a shopper can record a scan');
select throws_ok(
  $$insert into public.scans (user_id, product_id)
    values ('00000000-0000-0000-0000-00000000000b', '10000000-0000-0000-0000-000000000001')$$,
  '42501', null, 'a shopper can''t record a scan for someone else');
select is((select count(*) from public.scans), 1::bigint, 'a shopper sees only their own scans');
-- Row-level security hides shopper B's scan, so this deletes nothing; shopper B checks below.
select lives_ok(
  $$delete from public.scans where user_id = '00000000-0000-0000-0000-00000000000b'$$,
  'a shopper''s delete runs without touching someone else''s scans');

-- Suggestions and their evidence go through the submit-correction function (corrections.test.sql).
select throws_ok(
  $$insert into public.evidence (note) values ('Email from the maker')$$,
  '42501', null, 'a shopper can''t add evidence directly');
select throws_ok(
  $$insert into public.submissions (claim, product_id)
    values ('The enzymes are microbial', '10000000-0000-0000-0000-000000000001')$$,
  '42501', null, 'a shopper can''t submit a claim directly');
select throws_ok(
  $$insert into public.submissions (claim, status) values ('Approve me', 'approved')$$,
  '42501', null, 'a shopper can''t decide their own claim');
select throws_ok(
  $$update public.submissions set status = 'approved'$$,
  '42501', null, 'a shopper can''t change a claim once submitted');
select throws_ok(
  $$insert into public.submissions (claim, evidence_id)
    values ('Using B''s photo', '40000000-0000-0000-0000-00000000000b')$$,
  '42501', null, 'a shopper can''t attach someone else''s evidence');
select is((select count(*) from public.evidence), 0::bigint,
  'a shopper can''t see someone else''s evidence');

-- Shopper B.

set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-00000000000b", "role": "authenticated", "is_anonymous": true}';

select is((select count(*) from public.submissions), 0::bigint,
  'a shopper can''t see someone else''s claims');
select is((select count(*) from public.scans), 1::bigint,
  'a shopper''s scan survives someone else''s delete');

reset role;

select * from finish();
rollback;
