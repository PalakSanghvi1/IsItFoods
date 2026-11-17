-- Name search (search_products). Run with `npx supabase test db`, which needs a local database; CI
-- runs it on every pull request.
begin;

create extension if not exists pgtap with schema extensions;

select plan(22);

-- A shopper and a few products, set up as the database owner.

insert into auth.users (id, aud, role)
  values ('00000000-0000-0000-0000-00000000000a', 'authenticated', 'authenticated');

insert into public.products (id, barcode, name, brand_name, brand_owner) values
  ('10000000-0000-0000-0000-000000000001', '00012345678905', 'CHEDDAR CRACKERS', 'TEST BRAND', 'Test Foods Inc.'),
  ('10000000-0000-0000-0000-000000000002', '00012345678912', 'WHEAT CRACKERS', null, 'Other Foods Co'),
  -- No ingredient list yet.
  ('10000000-0000-0000-0000-000000000003', '00012345678929', 'Sharp Cheddar Cheese', 'TEST BRAND', null),
  -- A long name that has the words far apart.
  ('10000000-0000-0000-0000-000000000004', '00012345678936',
   'CRACKER VARIETY PACK WITH CHEDDAR, WHEAT AND HONEY GRAHAM CRACKERS', 'BIG BRAND', null);

insert into public.ingredient_snapshots (product_id, source, source_date, raw_text, fingerprint) values
  ('10000000-0000-0000-0000-000000000001', 'usda', current_date, 'Wheat flour, cheese, salt', 'f1'),
  ('10000000-0000-0000-0000-000000000002', 'usda', current_date - interval '1 year', 'Wheat flour, oil, salt', 'f2'),
  ('10000000-0000-0000-0000-000000000002', 'label_photo', current_date, 'Wheat flour, oil, salt, yeast', 'f5'),
  ('10000000-0000-0000-0000-000000000004', 'usda', current_date, 'Wheat flour, cheese, honey', 'f4');

insert into public.off_products (barcode, code, name, brands, ingredients_text, fingerprint, last_modified)
  values ('00098765432109', '098765432109', 'Cheddar Crackers', 'Store Brand', 'Flour, cheese', 'f3', now());

update public.off_products set size = '7 oz' where barcode = '00098765432109';
insert into public.product_claims (barcode, claims) values ('00012345678905', '{gluten_free}');

insert into public.product_photos (barcode, path) values
  ('00012345678905', '001/234/567/8905/front_en.3'),
  ('00098765432109', '009/876/543/2109/front_en.12');

-- Without a session.

set local role anon;

select throws_ok($$select * from public.search_products('cheddar')$$, '42501', null,
  'without a session, products can''t be searched');

-- A signed-in (anonymous) shopper.

set local role authenticated;
set local request.jwt.claims to '{"sub": "00000000-0000-0000-0000-00000000000a", "role": "authenticated"}';

select set_eq($$select barcode from public.search_products('cheddar crackers')$$,
  array['00012345678905', '00098765432109', '00012345678936'],
  'a name finds the products with it, from USDA and Open Food Facts');
select set_eq($$select barcode from public.search_products('cheddar crack')$$,
  array['00012345678905', '00098765432109', '00012345678936'],
  'the last word matches as the start of a word, while it''s being typed');
select set_eq($$select barcode from public.search_products('Cracker')$$,
  array['00012345678905', '00012345678912', '00098765432109', '00012345678936'],
  'a singular finds the plural, whatever the capitals');
select set_eq($$select barcode from public.search_products('test brand cheese')$$,
  array['00012345678929'],
  'the brand counts too');

select is((select barcode from public.search_products('cheddar crackers') offset 2 limit 1),
  '00012345678936', 'the closest matches come first, and a long name with the words apart last');
select is((select has_ingredients from public.search_products('sharp cheddar')), false,
  'a product without an ingredient list says so');
select is((select brand from public.search_products('wheat crackers') where barcode = '00012345678912'),
  'Other Foods Co',
  'the brand falls back to the brand owner');

select is((select source || ' ' || source_date from public.search_products('cheddar crackers')
  where barcode = '00012345678905'), 'usda ' || current_date,
  'a result says where its ingredient list came from, and when');
select is((select source from public.search_products('cheddar crackers') where barcode = '00098765432109'),
  'open_food_facts', 'including Open Food Facts');
select is((select source from public.search_products('wheat crackers') where barcode = '00012345678912'),
  'label_photo', 'the newest list counts, so a label photo beats older USDA data');
select is((select source from public.search_products('sharp cheddar')), null::text,
  'a product without an ingredient list has no source');

select is((select photo from public.search_products('cheddar crackers') where barcode = '00012345678905'),
  '001/234/567/8905/front_en.3', 'a result carries its package photo');
select is((select photo from public.search_products('cheddar crackers') where barcode = '00098765432109'),
  '009/876/543/2109/front_en.12', 'so does one from Open Food Facts');
select is((select photo from public.search_products('sharp cheddar')), null::text,
  'a product without a photo has none');

select is((select claims from public.search_products('cheddar crackers') where barcode = '00012345678905'),
  '{gluten_free}'::text[], 'a result carries its claims');
select is((select size from public.search_products('cheddar crackers') where barcode = '00098765432109'),
  '7 oz', 'and an Open Food Facts result its size');

select is((select count(*)::integer from public.search_products('cheddar', 1)), 1,
  'the number of results can be limited');
select is((select count(*)::integer from public.search_products('ch')), 0,
  'a last word of two letters isn''t a prefix, so it matches only itself');
select is((select count(*)::integer from public.search_products('the')), 0,
  'a search of only common words finds nothing');
select is((select count(*)::integer from public.search_products('')), 0,
  'an empty search finds nothing');
select lives_ok($$select * from public.search_products($q$cheddar')) & !| :* <-> ( $q$)$$,
  'search operators and quotes are just text');

reset role;

select * from finish();
rollback;
