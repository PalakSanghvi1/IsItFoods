-- What the admin page reads to write and look after brand rules (build plan step 5.6d): the brand
-- names that look like the one typed, with their makers; the brand rules with their evidence and
-- exceptions; a brand rule's products; and which brand rule each rule is in. Who may call them is in
-- admin.test.sql. Run with `npx supabase test db`, which needs a local database; CI runs it on every
-- pull request.
begin;

create extension if not exists pgtap with schema extensions;

select plan(27);

insert into auth.users (id, aud, role, is_anonymous) values
  ('00000000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', false);
insert into public.admins (user_id) values ('00000000-0000-0000-0000-000000000001');

insert into public.source_categories (id, label, position) values
  ('slaughter', 'Meat, fish & slaughter by-products', 0),
  ('fermentation_additive', 'Purified additives made by fermentation', 1);
insert into public.ingredient_groups (id, label, position) values ('dairy', 'Dairy', 0);
insert into public.ingredients (id, name, group_id, always_contains, may_come_from, position) values
  ('enzymes', 'Enzymes', 'dairy', '{}', '{slaughter,fermentation_additive}', 0);

-- A made-up brand, and others whose names or products have its word in them.
insert into public.products (id, barcode, name, brand_name, brand_owner) values
  ('10000000-0000-0000-0000-000000000001', '00099910000011', 'Mild Cheddar', 'Meadowlark', 'Meadowlark Dairy Inc'),
  ('10000000-0000-0000-0000-000000000002', '00099910000028', 'Aged Cheddar', 'MEADOWLARK ', 'Meadowlark Dairy Inc'),
  ('10000000-0000-0000-0000-000000000003', '00099910000035', 'Swiss', 'Meadowlark', 'Meadowlark Dairy Inc'),
  ('10000000-0000-0000-0000-000000000004', '00099910000042', 'Gouda', 'Meadowlark', 'Meadowlark Dairy Inc'),
  ('10000000-0000-0000-0000-000000000005', '00099910000059', 'Brie', 'Meadowlark', null),
  -- The same name, by another maker.
  ('10000000-0000-0000-0000-000000000006', '00099920000010', 'Beef Jerky', 'Meadowlark', 'Meadowlark Smokehouse'),
  -- A longer name.
  ('10000000-0000-0000-0000-000000000007', '00099930000019', 'Honey Ham', 'Meadowlark Farms', 'Farm Foods'),
  -- USDA prints only its maker.
  ('10000000-0000-0000-0000-000000000008', '00099910000066', 'Butter', null, 'Meadowlark Dairy Inc'),
  -- Another brand, whose product has the word in its name.
  ('10000000-0000-0000-0000-000000000009', '00099940000018', 'Meadowlark Cheddar Bagel', 'Corner Bakery', 'Corner Bakery'),
  -- No brand: Open Food Facts' counts.
  ('10000000-0000-0000-0000-000000000010', '00099910000073', null, null, null);
insert into public.ingredient_snapshots (product_id, source, source_date, raw_text, fingerprint)
select p.id, 'usda', '2026-04-01', 'MILK, SALT, ENZYMES.', 'print-' || right(p.barcode, 3)
from public.products p;
insert into public.off_products (barcode, code, name, brands, ingredients_text, fingerprint, last_modified) values
  ('00099910000073', '099910000073', 'Feta', 'Hill Co, Meadowlark', 'MILK, ENZYMES', 'off-073', now()),
  ('00099910000080', '099910000080', 'Havarti', 'Meadowlark', 'MILK, ENZYMES', 'off-080', now()),
  -- Its USDA entry names a brand, so Open Food Facts' doesn't count again.
  ('00099910000011', '099910000011', 'Cheddar', 'Meadowlark Cheese', 'MILK, ENZYMES', 'off-011', now());

-- A brand rule in use with four products, one that was retired, one that's being written, and one
-- that was dropped before it was approved. And a product rule in none.
insert into public.evidence (id, kind, link, note, evidence_date) values
  ('40000000-0000-0000-0000-000000000001', 'manufacturer_statement', 'https://example.com/a',
   'Every cheese.', '2026-12-01'),
  ('40000000-0000-0000-0000-000000000002', 'manufacturer_statement', null, 'Its own.', '2026-12-01');
insert into public.brand_rules
  (id, name, brand_texts, brand_owners, ingredient_id, comes_from, evidence_id, evidence_kind,
   evidence_date, status, approved_at, created_at)
values
  ('61000000-0000-0000-0000-000000000001', 'Meadowlark', '{meadowlark}', '{meadowlark dairy inc}',
   'enzymes', '{fermentation_additive}', '40000000-0000-0000-0000-000000000001',
   'manufacturer_statement', '2026-12-01', 'active', now(), now() - interval '3 days'),
  ('61000000-0000-0000-0000-000000000002', 'Old', '{old}', '{}',
   'enzymes', '{fermentation_additive}', '40000000-0000-0000-0000-000000000001',
   'manufacturer_statement', '2026-12-01', 'retired', now(), now() - interval '4 days'),
  ('61000000-0000-0000-0000-000000000003', 'Unfinished', '{unfinished}', '{}',
   'enzymes', '{fermentation_additive}', '40000000-0000-0000-0000-000000000001',
   'manufacturer_statement', '2026-12-01', 'draft', null, now() - interval '1 day'),
  ('61000000-0000-0000-0000-000000000004', 'Dropped', '{dropped}', '{}',
   'enzymes', '{fermentation_additive}', '40000000-0000-0000-0000-000000000001',
   'manufacturer_statement', '2026-12-01', 'retired', null, now() - interval '2 days');
insert into public.brand_rule_exceptions (id, brand_rule_id, barcode, words, why, note) values
  ('62000000-0000-0000-0000-000000000001', '61000000-0000-0000-0000-000000000001', null, 'Reserve',
   'evidence', 'The reply names it.'),
  ('62000000-0000-0000-0000-000000000002', '61000000-0000-0000-0000-000000000001', '00099910000059',
   null, 'left_out', 'Not ticked.');
insert into public.rules
  (id, scope, scope_id, ingredient_id, comes_from, evidence_kind, evidence_date, evidence_id, status,
   verified_at, brand_rule_id, added_by)
select ('30000000-0000-0000-0000-0000000000' || n)::uuid, 'product', code, 'enzymes',
  '{fermentation_additive}', 'manufacturer_statement', '2026-12-01',
  ('40000000-0000-0000-0000-00000000000' || proof)::uuid, status, now(),
  case when n <> '06' then '61000000-0000-0000-0000-000000000001'::uuid end,
  case when n <> '06' then joined end
from (values
  ('01', '00099910000011', 1, 'active', 'approved'),
  ('02', '00099910000028', 1, 'active', 'approved'),
  -- Folded in, so its evidence is its own.
  ('03', '00099910000035', 2, 'active', 'folded'),
  ('04', '00099910000042', 1, 'active', 'automatic'),
  ('05', '00099910000059', 1, 'retired', 'approved'),
  ('06', '00099930000019', 2, 'active', null)) as r (n, code, proof, status, joined);
insert into public.rule_labels (rule_id, barcode, fingerprint, list_text)
select r.id, r.scope_id, 'print-' || right(r.scope_id, 3), 'MILK, SALT, ENZYMES.' from public.rules r;
-- One member's list has changed since, and an import moved another to another brand.
update public.ingredient_snapshots s set raw_text = 'MILK, ENZYMES.', fingerprint = 'print-new'
from public.products p where p.id = s.product_id and p.barcode = '00099910000028';
update public.products set brand_name = 'Larkspur' where barcode = '00099910000042';

create temporary table answers (name text, answer jsonb);
grant all on table answers to authenticated;
set local role authenticated;
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-000000000001", "role": "authenticated", "is_anonymous": false}';

-- 1. The brand's names and makers

create function pg_temp.names(search text) returns jsonb language sql as $$
  select coalesce(jsonb_agg(jsonb_build_array(n ->> 'brand', n ->> 'maker', n -> 'products')), '[]')
  from jsonb_array_elements(public.admin_brand_names(search)) n;
$$;
select is(pg_temp.names('Meadowlark'),
  '[["meadowlark", "meadowlark dairy inc", 3], ["meadowlark", null, 3],
    ["meadowlark", "meadowlark smokehouse", 1], ["meadowlark dairy inc", "meadowlark dairy inc", 1],
    ["meadowlark farms", "farm foods", 1]]'::jsonb,
  'each name with the word in it, with each maker and how many products, the most first');
select is(pg_temp.names('  MEADOWL '), pg_temp.names('meadowlark'),
  'whatever its case, and the last word can be the start of one');
select is(pg_temp.names('meadowlark farm'), '[["meadowlark farms", "farm foods", 1]]'::jsonb,
  'every word typed is in the name');
select is(pg_temp.names('corner'), '[["corner bakery", "corner bakery", 1]]'::jsonb,
  'a word in a product''s name alone doesn''t make its brand look alike');
select is(pg_temp.names('hill'), '[["hill co", null, 1]]'::jsonb,
  'each of Open Food Facts'' brands is its own');
select is(
  (select n -> 'examples' from jsonb_array_elements(public.admin_brand_names('meadowlark')) n
   where n ->> 'maker' = 'meadowlark dairy inc' and n ->> 'brand' = 'meadowlark'),
  '["Aged Cheddar", "Mild Cheddar", "Swiss"]'::jsonb, 'with a few of the products'' names');
select is(pg_temp.names('zzz'), '[]'::jsonb, 'or none');
select throws_ok($$select public.admin_brand_names('')$$, '22023', 'Type the brand''s name.',
  'nothing typed finds nothing');
select throws_ok($$select public.admin_brand_names(null)$$, '22023', null, 'nor no text at all');
select throws_ok($$select public.admin_brand_names(' & | !')$$, '22023', null,
  'and punctuation is never a search''s syntax');
select throws_ok($$select public.admin_brand_names('the')$$, '22023', null,
  'nor is a word every name could have a search');

-- 2. The brand rules

insert into answers values ('rules', public.admin_brand_rules());
select is(
  (select jsonb_agg(jsonb_build_array(b ->> 'name', b ->> 'status')) from answers,
     jsonb_array_elements(answer) b where name = 'rules'),
  '[["Unfinished", "draft"], ["Meadowlark", "active"], ["Old", "retired"]]'::jsonb,
  'the newest first, without one that was dropped before it was approved');
select is(
  (select answer #> '{1,evidence}' from answers where name = 'rules'),
  '{"id": "40000000-0000-0000-0000-000000000001", "kind": "manufacturer_statement",
    "date": "2026-12-01", "file_path": null, "link": "https://example.com/a",
    "note": "Every cheese."}'::jsonb, 'with its evidence');
select is(
  (select jsonb_agg(x - 'added_at') from answers,
     jsonb_array_elements(answer #> '{1,exceptions}') x where name = 'rules'),
  '[{"id": "62000000-0000-0000-0000-000000000001", "barcode": null, "words": "Reserve",
     "why": "evidence", "note": "The reply names it.", "product": null},
    {"id": "62000000-0000-0000-0000-000000000002", "barcode": "00099910000059", "words": null,
     "why": "left_out", "note": "Not ticked.",
     "product": {"name": "Brie", "brand": "Meadowlark"}}]'::jsonb,
  'and its exceptions, each with its product''s name');
select is(
  (select (answer -> 1) - '{evidence,exceptions,approved_at,created_at,updated_at}'::text[]
   from answers where name = 'rules'),
  '{"id": "61000000-0000-0000-0000-000000000001", "name": "Meadowlark", "brand_texts": ["meadowlark"],
    "brand_owners": ["meadowlark dairy inc"], "market": "US", "ingredient_id": "enzymes",
    "within_ingredient_id": null, "comes_from": ["fermentation_additive"], "uses_all": false,
    "status": "active"}'::jsonb,
  'and what it says');
select is((select answer #> '{0,exceptions}' from answers where name = 'rules'), '[]'::jsonb,
  'or no exceptions');

-- 3. A brand rule's products

insert into answers values ('members',
  public.admin_brand_rule_members('61000000-0000-0000-0000-000000000001'));
select is(
  (select jsonb_agg(jsonb_build_array(m #>> '{facts,barcode}', m ->> 'added_by')) from answers,
     jsonb_array_elements(answer -> 'members') m where name = 'members'),
  '[["00099910000011", "approved"], ["00099910000028", "approved"], ["00099910000035", "folded"],
    ["00099910000042", "automatic"]]'::jsonb,
  'its active products in barcode order, with how each joined, one whose brand changed included');
select is((select answer -> 'next' from answers where name = 'members'), 'null'::jsonb, 'all of them');
select is(
  (select m - '{facts,checked_at}'::text[] from answers,
     jsonb_array_elements(answer -> 'members') m
   where name = 'members' and m #>> '{facts,barcode}' = '00099910000028'),
  '{"rule_id": "30000000-0000-0000-0000-000000000002", "added_by": "approved",
    "checked_fingerprint": "print-028", "checked_text": "MILK, SALT, ENZYMES."}'::jsonb,
  'each with the list it was checked against');
select is(
  (select m #> '{facts,ingredients}' from answers, jsonb_array_elements(answer -> 'members') m
   where name = 'members' and m #>> '{facts,barcode}' = '00099910000028'),
  '{"text": "MILK, ENZYMES.", "source": "usda", "source_date": "2026-04-01",
    "fingerprint": "print-new"}'::jsonb, 'beside the one it has now');
insert into answers values ('first',
  public.admin_brand_rule_members('61000000-0000-0000-0000-000000000001', null, 3));
select is((select answer ->> 'next' from answers where name = 'first'), '00099910000035',
  'a page at a time');
select is(
  (select jsonb_agg(m #>> '{facts,barcode}') from jsonb_array_elements(
     public.admin_brand_rule_members('61000000-0000-0000-0000-000000000001', '00099910000035', 3)
     -> 'members') m),
  '["00099910000042"]'::jsonb, 'then the rest');
select throws_ok(
  $$select public.admin_brand_rule_members('61000000-0000-0000-0000-000000000001', null, 501)$$,
  '22023', null, 'never more than 500');
select is(public.admin_brand_rule_members('61000000-0000-0000-0000-000000000003'),
  '{"members": [], "next": null}'::jsonb, 'one that''s being written has none yet');

-- 4. The rules, with the brand rule each is in

insert into answers values ('all', public.admin_rules());
select is(
  (select jsonb_object_agg(r ->> 'scope_id', jsonb_build_array(r ->> 'brand_rule_id', r ->> 'added_by'))
   from answers, jsonb_array_elements(answer) r
   where name = 'all' and r ->> 'scope_id' in ('00099910000035', '00099930000019')),
  '{"00099910000035": ["61000000-0000-0000-0000-000000000001", "folded"],
    "00099930000019": [null, null]}'::jsonb, 'each rule says which brand rule it''s in');
select is(
  (select jsonb_object_agg(r ->> 'scope_id', r #>> '{evidence,note}')
   from answers, jsonb_array_elements(answer) r where name = 'all'),
  '{"00099910000011": null, "00099910000028": null, "00099910000035": "Its own.",
    "00099910000042": null, "00099910000059": null, "00099930000019": "Its own."}'::jsonb,
  'and its evidence, unless it''s the brand rule''s own');
select is(
  (select r #>> '{labels,0,current_fingerprint}' from answers, jsonb_array_elements(answer) r
   where name = 'all' and r ->> 'scope_id' = '00099910000028'),
  'print-new', 'with the list it has now, as before');

select * from finish();
rollback;
