-- Which of a product's ingredient lists is current (current_ingredient_list), and that the barcode
-- lookup, the name search, label photos and the rules to check again all pick the same one. Run
-- with `npx supabase test db`, which needs a local database; CI runs it on every pull request.
begin;

create extension if not exists pgtap with schema extensions;

select plan(33);

-- Two shoppers, and as the database owner:
-- - Tied crackers: two lists with the same date and the same time stored.
-- - Store brand salsa: a barcode only Open Food Facts has.
-- - Fresh salsa: created from an older label photo, with a newer list on Open Food Facts.
-- - Oat cereal: a USDA list from today, for storing an older photo.
-- - Plain wafers: a product of ours with no list, and a list on Open Food Facts under another name.
-- - Rye bread: two lists with the same date, the one stored later with the smaller id.

insert into auth.users (id, aud, role) values
  ('00000000-0000-0000-0000-00000000000a', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000b', 'authenticated', 'authenticated');

insert into public.products (id, barcode, name) values
  ('10000000-0000-0000-0000-000000000001', '00012345678905', 'Tied crackers'),
  ('10000000-0000-0000-0000-000000000003', '00012345678912', null),
  ('10000000-0000-0000-0000-000000000004', '00012345678929', 'Oat cereal'),
  ('10000000-0000-0000-0000-000000000005', '00012345678936', 'Plain wafers'),
  ('10000000-0000-0000-0000-000000000006', '00012345678943', 'Rye bread');

insert into public.ingredient_snapshots (id, product_id, source, source_date, raw_text, fingerprint, created_at) values
  ('40000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'usda',
   current_date - interval '1 year', 'Wheat flour, salt', 'tie-low', '2026-01-01 12:00:00+00'),
  ('40000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', 'label_photo',
   current_date - interval '1 year', 'Wheat flour, sea salt', 'tie-high', '2026-01-01 12:00:00+00'),
  ('40000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000003', 'label_photo',
   current_date - interval '30 days', 'Tomatoes, salt', 'photo-print', now() - interval '30 days'),
  ('40000000-0000-0000-0000-000000000004', '10000000-0000-0000-0000-000000000004', 'usda',
   current_date, 'Whole grain oats', 'usda-print', now() - interval '1 day'),
  ('40000000-0000-0000-0000-000000000005', '10000000-0000-0000-0000-000000000006', 'label_photo',
   current_date - interval '1 year', 'Rye flour, water, salt', 'stored-later', '2026-01-02 12:00:00+00'),
  ('40000000-0000-0000-0000-000000000006', '10000000-0000-0000-0000-000000000006', 'usda',
   current_date - interval '1 year', 'Rye flour, water', 'stored-earlier', '2026-01-01 12:00:00+00');

insert into public.off_products (barcode, code, name, brands, ingredients_text, fingerprint, last_modified) values
  ('00098765432109', '098765432109', 'Store brand salsa', 'Store Brand', 'Tomatoes, onion, salt',
   'off-print', now() - interval '1 year'),
  ('00012345678912', '012345678912', 'Fresh salsa', 'Store Brand', 'Tomatoes, onion, garlic',
   'off-newer', now()),
  ('00012345678936', '012345678936', 'Butter biscuits', 'Store Brand', 'Wheat flour, butter',
   'off-wafers', now() - interval '1 year');

-- Active rules, each checked against one of those lists.
insert into public.source_categories (id, label, position) values ('synthetic', 'Synthetic or mineral', 0);
insert into public.ingredient_groups (id, label, position) values ('basics', 'Basics', 0);
insert into public.ingredients (id, name, group_id, always_contains, position)
  values ('salt', 'Salt', 'basics', '{synthetic}', 0), ('water', 'Water', 'basics', '{synthetic}', 1);

-- A product has one active rule for an ingredient, so its second rule is about another.
insert into public.rules
  (id, scope, scope_id, ingredient_id, comes_from, evidence_kind, evidence_date, status, verified_at)
select r.id::uuid, 'product', r.barcode, r.ingredient, '{synthetic}'::text[],
  'manufacturer_statement', '2026-10-01'::date, 'active', now()
from (values
  ('30000000-0000-0000-0000-000000000001', '00098765432109', 'salt'),
  ('30000000-0000-0000-0000-000000000002', '00098765432109', 'water'),
  ('30000000-0000-0000-0000-000000000003', '00012345678905', 'salt'),
  ('30000000-0000-0000-0000-000000000004', '00012345678905', 'water'),
  ('30000000-0000-0000-0000-000000000005', '00012345678912', 'salt'),
  ('30000000-0000-0000-0000-000000000006', '00012345678912', 'water'),
  ('30000000-0000-0000-0000-000000000007', '00012345678929', 'salt'),
  ('30000000-0000-0000-0000-000000000008', '00012345678936', 'salt')
) as r (id, barcode, ingredient);

insert into public.rule_labels (rule_id, barcode, fingerprint) values
  -- Open Food Facts' list has changed since this one was checked; the other matches it.
  ('30000000-0000-0000-0000-000000000001', '00098765432109', 'off-older'),
  ('30000000-0000-0000-0000-000000000002', '00098765432109', 'off-print'),
  -- Checked against the tied list with the smaller id, and the larger.
  ('30000000-0000-0000-0000-000000000003', '00012345678905', 'tie-low'),
  ('30000000-0000-0000-0000-000000000004', '00012345678905', 'tie-high'),
  -- Checked against Open Food Facts' newer list, and against the photo.
  ('30000000-0000-0000-0000-000000000005', '00012345678912', 'off-newer'),
  ('30000000-0000-0000-0000-000000000006', '00012345678912', 'photo-print'),
  ('30000000-0000-0000-0000-000000000007', '00012345678929', 'usda-print'),
  -- Open Food Facts' list for the wafers has changed since this one was checked.
  ('30000000-0000-0000-0000-000000000008', '00012345678936', 'off-wafers-older');

-- Label photos waiting to be confirmed: for the crackers, the two tied lists; for the fresh salsa,
-- Open Food Facts' newer list and the photo's.
insert into public.label_reads
  (id, user_id, barcode, outcome, prompt_version, attempts, cost_usd, raw_text, fingerprint, photo_path, photo_sha256, created_at)
values
  ('20000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', '00012345678905', 'read', '2', '[]', 0,
   'Wheat flour, salt', 'tie-low', '00012345678905/a.jpg', repeat('a', 64), now()),
  ('20000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000a', '00012345678905', 'read', '2', '[]', 0,
   'Wheat flour, sea salt', 'tie-high', '00012345678905/b.jpg', repeat('b', 64), now()),
  ('20000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-00000000000b', '00012345678912', 'read', '2', '[]', 0,
   'Tomatoes, onion, garlic', 'off-newer', '00012345678912/c.jpg', repeat('c', 64), now()),
  ('20000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-00000000000b', '00012345678912', 'read', '2', '[]', 0,
   'Tomatoes, salt', 'photo-print', '00012345678912/d.jpg', repeat('d', 64), now());

-- Without a session.

set local role anon;

select throws_ok($$select * from public.current_ingredient_list('00012345678905')$$, '42501', null,
  'without a session, nobody can ask for a product''s current list');

-- A signed-in (anonymous) shopper: the rule, the barcode lookup and the name search.

set local role authenticated;
set local request.jwt.claims to '{"sub": "00000000-0000-0000-0000-00000000000a", "role": "authenticated"}';

select is((select snapshot_id from public.current_ingredient_list('00012345678905')),
  '40000000-0000-0000-0000-000000000002'::uuid,
  'of two lists with the same date and time, the one with the larger id is current');
select is((select snapshot_id from public.current_ingredient_list('00012345678943')),
  '40000000-0000-0000-0000-000000000005'::uuid,
  'of two lists with the same date, the one stored later is current, whatever their ids');
select is((select source || ' ' || fingerprint from public.current_ingredient_list('00098765432109')),
  'open_food_facts off-print', 'a barcode only Open Food Facts has gets its list');
select is((select snapshot_id from public.current_ingredient_list('00098765432109')), null,
  'which isn''t a stored list');
select is((select snapshot_id from public.current_ingredient_list('00012345678912')),
  '40000000-0000-0000-0000-000000000003'::uuid,
  'our own list, from an older label photo, comes before a newer one from Open Food Facts');
select is((select count(*)::integer from public.current_ingredient_list('00000000000000')), 0,
  'an unknown barcode has no list');

select is(public.lookup_product('00012345678905') -> 'ingredients' ->> 'fingerprint', 'tie-high',
  'the barcode lookup shows the tied list with the larger id');
select is(public.lookup_product('00012345678912') -> 'ingredients' ->> 'fingerprint', 'photo-print',
  'and the older label photo''s list, not Open Food Facts'' newer one');
select is(public.lookup_product('00012345678912') -> 'product' ->> 'name', 'Fresh salsa',
  'still named by Open Food Facts');
select is(public.lookup_product('00012345678943') -> 'ingredients' ->> 'fingerprint', 'stored-later',
  'and the list stored later of two with the same date');
select is(public.lookup_product('00012345678936') -> 'ingredients' ->> 'fingerprint', 'off-wafers',
  'a product of ours with no list gets Open Food Facts''');
select isnt(public.lookup_product('00012345678936') -> 'attribution', 'null'::jsonb,
  'with Open Food Facts'' credit');

select is(
  (select source from public.search_products('tied crackers') where barcode = '00012345678905'),
  'label_photo', 'the name search shows the source of the tied list with the larger id');
select is(
  (select source || ' ' || source_date from public.search_products('fresh salsa') where barcode = '00012345678912'),
  'label_photo ' || (current_date - 30),
  'and of the photo''s list for a product found by its Open Food Facts name');
select is(
  (select has_ingredients || ' ' || source from public.search_products('plain wafers') where barcode = '00012345678936'),
  'true open_food_facts', 'and of Open Food Facts'' list for a product of ours found by our name');

reset role;

-- The service role: label photos and the rules to check again.

set local role service_role;

select is(public.label_snapshot_is_current('40000000-0000-0000-0000-000000000002'), true,
  'the tied list with the larger id is the current one for label photos');
select is(public.label_snapshot_is_current('40000000-0000-0000-0000-000000000001'), false,
  'and the other isn''t');
select is(public.label_snapshot_is_current('40000000-0000-0000-0000-000000000003'), true,
  'an older label photo is current against a newer Open Food Facts list');

select set_eq($$select rule_id from public.rules_to_recheck$$,
  array['30000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000003',
        '30000000-0000-0000-0000-000000000005', '30000000-0000-0000-0000-000000000008']::uuid[],
  'the rules to check again are those checked against a list that isn''t current');
select is(
  (select source || ' ' || current_fingerprint || ' ' || coalesce(snapshot_id::text, 'no snapshot')
   from public.rules_to_recheck where rule_id = '30000000-0000-0000-0000-000000000001'),
  'open_food_facts off-print no snapshot',
  'including a rule on a barcode only Open Food Facts has');
select is(
  (select source || ' ' || current_fingerprint || ' ' || coalesce(snapshot_id::text, 'no snapshot')
   from public.rules_to_recheck where rule_id = '30000000-0000-0000-0000-000000000008'),
  'open_food_facts off-wafers no snapshot',
  'and on a product of ours whose only list is Open Food Facts''');
select is(
  (select snapshot_id from public.rules_to_recheck where rule_id = '30000000-0000-0000-0000-000000000003'),
  '40000000-0000-0000-0000-000000000002'::uuid,
  'a rule checked against the tied list with the smaller id is compared with the larger');
select is(
  (select current_fingerprint from public.rules_to_recheck where rule_id = '30000000-0000-0000-0000-000000000005'),
  'photo-print', 'a rule checked against Open Food Facts'' newer list is compared with the photo''s');

-- Storing an older photo leaves the product's current list, and its rules, as they were.

select is(
  public.store_label_snapshot('00012345678929', 'Oats', null, 'old-photo', '00012345678929/old.jpg',
    current_date - 365) -> 'rules_to_recheck',
  '0'::jsonb, 'storing an older photo counts no rule to check again');
select is(
  (select count(*)::integer from public.rules_to_recheck where barcode = '00012345678929'), 0,
  'and lists none');
select is(public.lookup_product('00012345678929') -> 'ingredients' ->> 'fingerprint', 'usda-print',
  'the newer USDA list stays the one shoppers see');

-- Confirming a label photo compares it with the same list.

select is(
  public.confirm_label_read('20000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a') ->> 'status',
  'pending', 'a photo of the tied list with the smaller id is a changed list, and waits');
select is(
  public.confirm_label_read('20000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000a') ->> 'status',
  'published', 'a photo of the tied list with the larger id is the list shoppers see, and publishes');
select is(
  public.confirm_label_read('20000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-00000000000b') ->> 'status',
  'pending', 'a photo of Open Food Facts'' newer list isn''t the list shoppers see, and waits');

create temporary table confirmed on commit drop as
  select public.confirm_label_read('20000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-00000000000b')
    as result;

select is((select result ->> 'status' from confirmed), 'published',
  'a new photo of the older photo''s list publishes at once');
select is((select result ->> 'current' from confirmed), 'true', 'as the current list');
select is((select result -> 'rules_to_recheck' from confirmed), '1'::jsonb,
  'counting the rule checked against Open Food Facts'' list, as rules_to_recheck lists it');

reset role;

select * from finish();
rollback;
