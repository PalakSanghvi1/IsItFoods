-- The barcode lookup (lookup_product). Run with `npx supabase test db`, which needs a local
-- database; CI runs it on every pull request.
begin;

create extension if not exists pgtap with schema extensions;

select plan(28);

-- A shopper, a few products, and one Open Food Facts product, set up as the database owner.

insert into auth.users (id, aud, role)
  values ('00000000-0000-0000-0000-00000000000a', 'authenticated', 'authenticated');

insert into public.manufacturers (id, name)
  values ('50000000-0000-0000-0000-000000000001', 'Test Foods Inc.');
insert into public.brands (id, name, manufacturer_id)
  values ('60000000-0000-0000-0000-000000000001', 'Test Brand', '50000000-0000-0000-0000-000000000001');

insert into public.products (id, barcode, name, brand_name, brand_owner, brand_id, size) values
  -- USDA data from two years ago.
  ('10000000-0000-0000-0000-000000000001', '00012345678905', 'Old crackers', null, 'Owner Co', null, '7 oz'),
  -- USDA data from last month, and a label photo from last week.
  ('10000000-0000-0000-0000-000000000002', '00012345678912', 'Fresh bread', 'Bread Brand', 'Owner Co', null, null),
  -- Recent USDA data, from a brand with a manufacturer.
  ('10000000-0000-0000-0000-000000000003', '00012345678929', 'Recent cereal', 'Test Brand', 'Test Foods Inc.',
   '60000000-0000-0000-0000-000000000001', null),
  -- A product with no ingredient list yet.
  ('10000000-0000-0000-0000-000000000004', '00012345678936', 'Unknown soup', null, null, null, null);

insert into public.ingredient_snapshots (product_id, source, source_date, raw_text, fingerprint) values
  ('10000000-0000-0000-0000-000000000001', 'usda', current_date - interval '2 years', 'Wheat flour, salt', 'f1'),
  ('10000000-0000-0000-0000-000000000002', 'usda', current_date - interval '30 days', 'Flour, water', 'f2'),
  ('10000000-0000-0000-0000-000000000002', 'label_photo', current_date - interval '7 days',
   'Flour, water, yeast', 'f3'),
  ('10000000-0000-0000-0000-000000000003', 'usda', current_date - interval '10 days', 'Whole grain oats', 'f4');

insert into public.off_products (barcode, code, name, brands, ingredients_text, fingerprint, last_modified, size)
  values ('00098765432109', '098765432109', 'Store brand salsa', 'Store Brand', 'Tomatoes, onion, salt',
          'f5', now() - interval '1 year', '16 oz');

-- Claims from Open Food Facts for the recent USDA product and the Open Food Facts one.
insert into public.product_claims (barcode, claims) values
  ('00012345678929', '{gluten_free,organic}'),
  ('00098765432109', '{no_added_sugar}');

select throws_ok(
  $$insert into public.product_claims (barcode, claims) values ('00012345678936', '{vegan}')$$,
  '23514', null, 'only the claims that tell versions of a product apart can be stored');

-- Photos for the oldest USDA product and the Open Food Facts one, and a stray one for a barcode
-- with no product.
insert into public.product_photos (barcode, path) values
  ('00012345678905', '001/234/567/8905/front_en.7'),
  ('00098765432109', '009/876/543/2109/front_en.2'),
  ('00000000000000', '000/000/000/0000/front_en.1');

select throws_ok(
  $$insert into public.product_photos (barcode, path)
    values ('00012345678936', '../../example.com/front_en.1')$$,
  '23514', null, 'a photo''s path can only point to a photo on Open Food Facts');

-- Without a session.

set local role anon;

select throws_ok($$select public.lookup_product('00012345678905')$$, '42501', null,
  'without a session, products can''t be looked up');

-- A signed-in (anonymous) shopper.

set local role authenticated;
set local request.jwt.claims to '{"sub": "00000000-0000-0000-0000-00000000000a", "role": "authenticated"}';

select is(public.lookup_product('00012345678905') -> 'ingredients' ->> 'text', 'Wheat flour, salt',
  'a barcode returns its ingredient list');
select is(public.lookup_product('00012345678905') -> 'check_label_reasons', '["database", "old"]'::jsonb,
  'old USDA data suggests checking the label, for both reasons');
select is(public.lookup_product('00012345678905') -> 'product' ->> 'brand', 'Owner Co',
  'the brand falls back to the brand owner');

select is(public.lookup_product('00012345678912') -> 'ingredients' ->> 'source', 'label_photo',
  'a newer label photo beats older USDA data');
select is(public.lookup_product('00012345678912') -> 'check_label', 'false'::jsonb,
  'a recent label photo doesn''t suggest checking the label');

select is(public.lookup_product('00012345678929') -> 'check_label_reasons', '["database"]'::jsonb,
  'recent USDA data still suggests checking the label, because it came from a database');
select is(public.lookup_product('00012345678929') -> 'product' ->> 'manufacturer_id',
  '50000000-0000-0000-0000-000000000001', 'the product carries its manufacturer, for rules');

select is(public.lookup_product('00012345678936') -> 'found', 'true'::jsonb,
  'a product with no ingredient list is still found');
select is(public.lookup_product('00012345678936') -> 'check_label_reasons', '["missing"]'::jsonb,
  'and suggests photographing the label');

select is(public.lookup_product('00098765432109') -> 'ingredients' ->> 'source', 'open_food_facts',
  'a barcode only Open Food Facts has falls back to it');
select is(public.lookup_product('00098765432109') -> 'attribution' ->> 'url',
  'https://world.openfoodfacts.org/product/098765432109',
  'with the credit and link its license requires');
select is(public.lookup_product('00012345678905') -> 'attribution', 'null'::jsonb,
  'other results carry no Open Food Facts credit');

select is(public.lookup_product('00012345678905') ->> 'photo', '001/234/567/8905/front_en.7',
  'a product carries its photo');
select is(public.lookup_product('00098765432109') ->> 'photo', '009/876/543/2109/front_en.2',
  'so does one from Open Food Facts');
select is(public.lookup_product('00012345678929') -> 'photo', 'null'::jsonb,
  'a product without a photo has none');
select is(public.lookup_product('00000000000000') -> 'photo', 'null'::jsonb,
  'a photo alone isn''t a product');

select is(public.lookup_product('00012345678905') -> 'product' ->> 'size', '7 oz',
  'a product carries its package size');
select is(public.lookup_product('00098765432109') -> 'product' ->> 'size', '16 oz',
  'so does one from Open Food Facts');
select is(public.lookup_product('00012345678929') -> 'product' -> 'claims', '["gluten_free", "organic"]'::jsonb,
  'a USDA product carries its claims from Open Food Facts');
select is(public.lookup_product('00012345678929') -> 'attribution' ->> 'url',
  'https://world.openfoodfacts.org/product/00012345678929',
  'and credits Open Food Facts for them');
select is(public.lookup_product('00098765432109') -> 'product' -> 'claims', '["no_added_sugar"]'::jsonb,
  'an Open Food Facts product carries its claims');
select is(public.lookup_product('00012345678905') -> 'product' -> 'claims', 'null'::jsonb,
  'a product without claims has none');

select is(public.lookup_product('00000000000000') -> 'found', 'false'::jsonb,
  'an unknown barcode isn''t found');
select is(public.lookup_product('00000000000000') -> 'check_label_reasons', '["missing"]'::jsonb,
  'and suggests photographing the label');

select throws_ok($$select public.lookup_product('12345')$$, '22023',
  'Look up a barcode as the 14-digit form normalizeBarcode() gives.',
  'a barcode not in the 14-digit form is refused with a clear message');

reset role;

select * from finish();
rollback;
