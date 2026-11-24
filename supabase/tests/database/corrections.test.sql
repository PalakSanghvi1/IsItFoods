-- What the submit-correction function writes (build plan step 5.2): the evidence-photos bucket,
-- store_submission, stored_submission, and who can read and write suggestions. Run with `npx supabase test db`, which
-- needs a local database; CI runs it on every pull request.
begin;

create extension if not exists pgtap with schema extensions;

select plan(49);

-- Two shoppers, whey in the ingredient database, a product with a USDA list, and evidence photos,
-- set up as the database owner.

insert into auth.users (id, aud, role) values
  ('00000000-0000-0000-0000-00000000000a', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000b', 'authenticated', 'authenticated');

insert into public.source_categories (id, label, position) values
  ('dairy', 'Milk & dairy', 0),
  ('rennet_byproduct', 'Whey/lactose from animal-rennet cheese', 1),
  ('fermentation_additive', 'Purified additives made by fermentation', 2),
  ('slaughter', 'Meat, fish & slaughter by-products', 3);
insert into public.ingredient_groups (id, label, position) values ('dairy', 'Dairy', 0);
insert into public.ingredients (id, name, group_id, always_contains, may_come_from, position)
  values ('whey', 'Whey', 'dairy', '{dairy}', '{rennet_byproduct,fermentation_additive}', 0);

insert into public.products (id, barcode, name)
  values ('10000000-0000-0000-0000-000000000001', '00012345678905', 'Crackers');
insert into public.ingredient_snapshots (product_id, source, source_date, raw_text, fingerprint)
  values ('10000000-0000-0000-0000-000000000001', 'usda', '2026-04-01', 'Wheat flour, whey',
          'print-1');

insert into storage.objects (bucket_id, name) values
  ('evidence-photos', '00000000-0000-0000-0000-00000000000b/x.jpg'),
  -- Three tries' photos for one request: two of their own, and one from the function before
  -- 20261124192000_submission_tries.sql.
  ('evidence-photos', '00000000-0000-0000-0000-00000000000a/50000000-0000-0000-0000-000000000002/60000000-0000-4000-8000-000000000001.jpg'),
  ('evidence-photos', '00000000-0000-0000-0000-00000000000a/50000000-0000-0000-0000-000000000002/60000000-0000-4000-8000-000000000002.jpg'),
  ('evidence-photos', '00000000-0000-0000-0000-00000000000a/50000000-0000-0000-0000-000000000002.png'),
  -- Another request's, the same request id from another shopper, and another bucket's.
  ('evidence-photos', '00000000-0000-0000-0000-00000000000a/50000000-0000-0000-0000-000000000005.jpg'),
  ('evidence-photos', '00000000-0000-0000-0000-00000000000b/50000000-0000-0000-0000-000000000002/60000000-0000-4000-8000-000000000003.jpg'),
  ('label-photos', '00000000-0000-0000-0000-00000000000a/50000000-0000-0000-0000-000000000002/60000000-0000-4000-8000-000000000004.jpg');

-- The bucket.

select is((select public from storage.buckets where id = 'evidence-photos'), false,
  'evidence photos go in a private bucket');
select is((select file_size_limit from storage.buckets where id = 'evidence-photos'), 3932160::bigint,
  'evidence photos are at most 3.75 MB');
select is(
  (select allowed_mime_types from storage.buckets where id = 'evidence-photos'),
  array['image/jpeg', 'image/png', 'image/webp'],
  'evidence photos are JPEG, PNG or WebP');

-- A signed-in shopper writes nothing directly: suggestions go through the function.

set local role authenticated;
set local request.jwt.claims to '{"sub": "00000000-0000-0000-0000-00000000000a", "role": "authenticated"}';

select throws_ok($$insert into public.evidence (note) values ('Email from the maker')$$,
  '42501', null, 'a shopper can''t add evidence directly');
select throws_ok(
  $$insert into public.submissions (claim, product_id)
    values ('Microbial', '10000000-0000-0000-0000-000000000001')$$,
  '42501', null, 'a shopper can''t add a suggestion directly');
select throws_ok(
  $$select public.store_submission('00000000-0000-0000-0000-00000000000a',
      gen_random_uuid(), '00012345678905', 'whey', '{rennet_byproduct}', 'stricter',
      '{}', '{vegetarian}', 'product', null, null, null, 'print-1')$$,
  '42501', null, 'a shopper can''t store a suggestion themselves');
select throws_ok(
  $$select public.stored_submission('00000000-0000-0000-0000-00000000000a', gen_random_uuid())$$,
  '42501', null, 'or ask for a request''s');
select throws_ok(
  $$insert into storage.objects (bucket_id, name)
    values ('evidence-photos', '00000000-0000-0000-0000-00000000000a/y.jpg')$$,
  '42501', null, 'a shopper can''t upload an evidence photo');
select is(
  (select count(*) from storage.objects where bucket_id = 'evidence-photos'), 0::bigint,
  'a shopper can''t list or read evidence photos');

-- The function, with the service role.

reset role;
set local role service_role;

select is(
  public.stored_submission('00000000-0000-0000-0000-00000000000a',
    '50000000-0000-0000-0000-000000000001'),
  null, 'a request has no suggestion before it''s stored');
select lives_ok(
  $$select public.store_submission('00000000-0000-0000-0000-00000000000a',
      '50000000-0000-0000-0000-000000000001', '00012345678905', 'whey', '{rennet_byproduct}',
      'stricter', '{}', '{vegetarian}', 'product', null, null, null, 'print-1')$$,
  'a claim that can only be stricter needs no evidence');
select is(
  (select row(claim, barcode, product_id, direction, requested_scope_id, label_fingerprint,
              label_source, label_date, status, evidence_id)::text
   from public.submissions where request_id = '50000000-0000-0000-0000-000000000001'),
  row('Whey/lactose from animal-rennet cheese', '00012345678905',
      '10000000-0000-0000-0000-000000000001'::uuid, 'stricter', '00012345678905', 'print-1',
      'usda', '2026-04-01'::date, 'pending', null::uuid)::text,
  'it stores the claim in the database''s words, the product, and the list the shopper was shown');
select is(
  public.store_submission('00000000-0000-0000-0000-00000000000a',
    '50000000-0000-0000-0000-000000000001', '00012345678905', 'whey', '{rennet_byproduct}',
    'stricter', '{}', '{vegetarian}', 'product', null, null, null, 'print-1') -> 'repeat',
  'true'::jsonb,
  'the same request again answers with the first');
select is(
  (select count(*) from public.submissions where request_id = '50000000-0000-0000-0000-000000000001'),
  1::bigint, 'and stores it once');

select throws_ok(
  $$select public.store_submission('00000000-0000-0000-0000-00000000000a', gen_random_uuid(),
      '00012345678905', 'whey', '{fermentation_additive}', 'mixed', '{vegetarian,jain}',
      '{jain}', 'product', null, null, '   ', 'print-1')$$,
  '22023', 'Add evidence first: a screenshot, photo, link, or a note about what you found.',
  'a claim that could make a verdict less strict needs evidence');
select throws_ok(
  $$select public.store_submission('00000000-0000-0000-0000-00000000000a', gen_random_uuid(),
      '00012345678905', 'whey', '{fermentation_additive}', null, null, null, 'product', null,
      null, null, 'print-1')$$,
  '22023', 'A claim about a source needs its direction.',
  'a source claim without a direction is refused');
select is(
  public.store_submission('00000000-0000-0000-0000-00000000000a',
    '50000000-0000-0000-0000-000000000002', '00012345678905', 'whey',
    '{fermentation_additive}', 'mixed', '{vegetarian,jain}', '{jain}', 'brand',
    '00000000-0000-0000-0000-00000000000a/50000000-0000-0000-0000-000000000002/60000000-0000-4000-8000-000000000001.jpg',
    ' https://example.com/reply ', ' The maker said microbial rennet. ', 'print-1') - 'submission_id',
  '{"status": "pending", "direction": "mixed", "repeat": false, "unused_photos": [
    "00000000-0000-0000-0000-00000000000a/50000000-0000-0000-0000-000000000002.png",
    "00000000-0000-0000-0000-00000000000a/50000000-0000-0000-0000-000000000002/60000000-0000-4000-8000-000000000002.jpg"
  ]}'::jsonb,
  'a safer claim with evidence is stored, naming its request''s other photos');
select is(
  (select row(e.file_path, e.link, e.note, e.submitted_by, s.requested_scope, s.requested_scope_id,
              s.safer_for, s.stricter_for)::text
   from public.submissions s join public.evidence e on e.id = s.evidence_id
   where s.request_id = '50000000-0000-0000-0000-000000000002'),
  row('00000000-0000-0000-0000-00000000000a/50000000-0000-0000-0000-000000000002/60000000-0000-4000-8000-000000000001.jpg',
      'https://example.com/reply', 'The maker said microbial rennet.',
      '00000000-0000-0000-0000-00000000000a'::uuid, 'brand', null::text,
      '{vegetarian,jain}'::text[], '{jain}'::text[])::text,
  'with its evidence, trimmed, under the shopper; a brand we haven''t matched has no id yet');

-- Another try of the same request, which got there second with a photo of its own.

select is(
  public.store_submission('00000000-0000-0000-0000-00000000000a',
    '50000000-0000-0000-0000-000000000002', '00012345678905', 'whey',
    '{fermentation_additive}', 'mixed', '{vegetarian,jain}', '{jain}', 'brand',
    '00000000-0000-0000-0000-00000000000a/50000000-0000-0000-0000-000000000002/60000000-0000-4000-8000-000000000002.jpg',
    null, null, 'print-1'),
  (select jsonb_build_object('submission_id', s.id) from public.submissions s
   where s.request_id = '50000000-0000-0000-0000-000000000002')
  || '{"status": "pending", "direction": "mixed", "repeat": true, "unused_photos": [
    "00000000-0000-0000-0000-00000000000a/50000000-0000-0000-0000-000000000002.png",
    "00000000-0000-0000-0000-00000000000a/50000000-0000-0000-0000-000000000002/60000000-0000-4000-8000-000000000002.jpg"
  ]}'::jsonb,
  'another try of it is answered with the first, and told its own photo isn''t used');
select is(
  (select e.file_path from public.submissions s join public.evidence e on e.id = s.evidence_id
   where s.request_id = '50000000-0000-0000-0000-000000000002'),
  '00000000-0000-0000-0000-00000000000a/50000000-0000-0000-0000-000000000002/60000000-0000-4000-8000-000000000001.jpg',
  'which keeps the photo it was stored with');
select is(
  public.stored_submission('00000000-0000-0000-0000-00000000000a',
    '50000000-0000-0000-0000-000000000002'),
  public.store_submission('00000000-0000-0000-0000-00000000000a',
    '50000000-0000-0000-0000-000000000002', '00012345678905', 'whey', '{rennet_byproduct}',
    'stricter', '{}', '{vegetarian}', 'product', null, null, null, 'print-1'),
  'asking for a stored suggestion answers as storing it again does');
select is(
  public.stored_submission('00000000-0000-0000-0000-00000000000b',
    '50000000-0000-0000-0000-000000000002'),
  null, 'another shopper''s request with the same id is their own');
select throws_ok(
  $$select public.store_submission('00000000-0000-0000-0000-00000000000a',
      '50000000-0000-0000-0000-000000000004', '00012345678905', 'whey', '{rennet_byproduct}',
      'stricter', '{}', '{vegan}', 'product',
      '00000000-0000-0000-0000-00000000000a/50000000-0000-0000-0000-000000000004/60000000-0000-4000-8000-000000000009.jpg',
      null, null, 'print-1')$$,
  '22023', 'Your photo didn''t arrive. Send it again.',
  'a photo must be in the bucket, so a call after its try gave up and removed it stores nothing');
select throws_ok(
  $$select public.store_submission('00000000-0000-0000-0000-00000000000a',
      '50000000-0000-0000-0000-000000000004', '00012345678905', 'whey', '{rennet_byproduct}',
      'stricter', '{}', '{vegan}', 'product',
      '00000000-0000-0000-0000-00000000000a/50000000-0000-0000-0000-000000000004/x.jpg',
      null, null, 'print-1')$$,
  '22023', 'That photo isn''t this suggestion''s.', 'a photo is named by its try');
select throws_ok(
  $$select public.store_submission('00000000-0000-0000-0000-00000000000a',
      '50000000-0000-0000-0000-000000000004', '00012345678905', 'whey', '{rennet_byproduct}',
      'stricter', '{}', '{vegan}', 'product',
      '00000000-0000-0000-0000-00000000000a/50000000-0000-0000-0000-000000000002/60000000-0000-4000-8000-000000000002.jpg',
      null, null, 'print-1')$$,
  '22023', 'That photo isn''t this suggestion''s.', 'and is this request''s');
select lives_ok(
  $$select public.store_submission('00000000-0000-0000-0000-00000000000a',
      '50000000-0000-0000-0000-000000000005', '00012345678905', 'whey', '{rennet_byproduct}',
      'stricter', '{}', '{vegan}', 'product',
      '00000000-0000-0000-0000-00000000000a/50000000-0000-0000-0000-000000000005.jpg',
      null, null, 'print-1')$$,
  'a photo named by its request, as the function before put it, is still taken');
select is(
  public.stored_submission('00000000-0000-0000-0000-00000000000a',
    '50000000-0000-0000-0000-000000000005') -> 'unused_photos',
  '[]'::jsonb, 'and is used, so it isn''t named for removing');

select throws_ok(
  $$select public.store_submission('00000000-0000-0000-0000-00000000000a', gen_random_uuid(),
      '00012345678905', 'whey', '{slaughter}', 'stricter', '{}', '{vegan}', 'product', null,
      null, null, 'print-1')$$,
  '22023', 'Pick one of the places the ingredient can come from.',
  'a claim must name one of the ingredient''s own sources');
select throws_ok(
  $$select public.store_submission('00000000-0000-0000-0000-00000000000a', gen_random_uuid(),
      '00012345678905', 'whey', '{rennet_byproduct,fermentation_additive}', 'mixed', '{jain}',
      '{jain}', 'product', null, null, 'Both?', 'print-1')$$,
  '22023', 'Pick one of the places the ingredient can come from.',
  'and only one of them');
select throws_ok(
  $$select public.store_submission('00000000-0000-0000-0000-00000000000a', gen_random_uuid(),
      '00012345678905', 'gelatin', '{slaughter}', 'stricter', '{}', '{vegan}', 'product', null,
      null, null, 'print-1')$$,
  '22023', 'That ingredient isn''t in our database.',
  'an ingredient must be in the database');
select throws_ok(
  $$select public.store_submission('00000000-0000-0000-0000-00000000000a', gen_random_uuid(),
      '00012345678905', null, '{rennet_byproduct}', 'stricter', '{}', '{vegan}', 'product', null,
      null, null, 'print-1')$$,
  '22023', 'Say which ingredient the claim is about.',
  'a source claim names its ingredient');
select throws_ok(
  $$select public.store_submission('00000000-0000-0000-0000-00000000000a', gen_random_uuid(),
      '00012345678905', 'whey', null, null, null, null, 'product',
      '00000000-0000-0000-0000-00000000000a/50000000-0000-0000-0000-000000000009.jpg', null,
      null, 'print-1')$$,
  '22023', 'Explain what you found first.',
  'something else needs the shopper''s explanation, even with a photo');
select lives_ok(
  $$select public.store_submission('00000000-0000-0000-0000-00000000000a',
      '50000000-0000-0000-0000-000000000003', '00012345678905', null, null, null, null, null,
      'product', null, null, 'The list on the package has changed.', 'print-1')$$,
  'something else about the product, with an explanation, is stored');
select is(
  (select row(claim, ingredient_id, comes_from, direction)::text
   from public.submissions where request_id = '50000000-0000-0000-0000-000000000003'),
  row('Something else', null::text, null::text[], null::text)::text,
  'as something else, with no source or direction');
select throws_ok(
  $$select public.store_submission('00000000-0000-0000-0000-00000000000a', gen_random_uuid(),
      '00012345678905', null, null, 'stricter', null, null, 'product', null, null, 'Meat!', 'print-1')$$,
  '22023', 'Only a claim about a source has a direction.',
  'something else can''t claim to be stricter to skip the evidence');

select throws_ok(
  $$select public.store_submission('00000000-0000-0000-0000-00000000000a', gen_random_uuid(),
      '00012345678905', 'whey', '{rennet_byproduct}', 'stricter', '{}', '{vegan}', 'product',
      null, null, null, 'print-0')$$,
  '22023',
  'This product''s ingredient list has changed since you opened it. Go back to the result to see the new list.',
  'a claim about a list that has been replaced since is refused');
select throws_ok(
  $$select public.store_submission('00000000-0000-0000-0000-00000000000a', gen_random_uuid(),
      '00012345678905', 'whey', '{rennet_byproduct}', 'stricter', '{}', '{vegan}', 'product',
      null, null, null, null)$$,
  '22023', 'Send the fingerprint of the ingredient list the shopper was shown.',
  'a suggestion says which list the shopper was shown');
select throws_ok(
  $$select public.store_submission('00000000-0000-0000-0000-00000000000a', gen_random_uuid(),
      '00099999999997', 'whey', '{rennet_byproduct}', 'stricter', '{}', '{vegan}', 'product',
      null, null, null, 'print-1')$$,
  'P0002', 'We don''t have that product.', 'the product must be one we have');
select throws_ok(
  $$select public.store_submission('00000000-0000-0000-0000-00000000000a', gen_random_uuid(),
      'abc', 'whey', '{rennet_byproduct}', 'stricter', '{}', '{vegan}', 'product', null, null,
      null, 'print-1')$$,
  '22023', null, 'a barcode must be a barcode');
select throws_ok(
  $$select public.store_submission('00000000-0000-0000-0000-00000000000a',
      '50000000-0000-0000-0000-000000000004', '00012345678905', 'whey', '{rennet_byproduct}',
      'stricter', '{}', '{vegan}', 'product',
      '00000000-0000-0000-0000-00000000000b/50000000-0000-0000-0000-000000000004.jpg', null,
      null, 'print-1')$$,
  '22023', 'That photo isn''t this suggestion''s.', 'a photo must be this suggestion''s own');
select throws_ok(
  $$select public.store_submission('00000000-0000-0000-0000-00000000000a', gen_random_uuid(),
      '00012345678905', 'whey', '{rennet_byproduct}', 'stricter', '{}', '{vegan}', 'everything',
      null, null, null, 'print-1')$$,
  '22023', 'Say which products the claim covers.', 'the scope must be one the form offers');
select throws_ok(
  $$select public.store_submission('00000000-0000-0000-0000-00000000000a', gen_random_uuid(),
      '00012345678905', 'whey', '{fermentation_additive}', 'mixed', '{jain}', '{jain}',
      'product', null, 'javascript:alert(1)', null, 'print-1')$$,
  '23514', null, 'a link must be a web address');
select throws_ok(
  $$select public.store_submission(null, gen_random_uuid(), '00012345678905', 'whey',
      '{rennet_byproduct}', 'stricter', '{}', '{vegan}', 'product', null, null, null, 'print-1')$$,
  '22023', 'Say who sent the suggestion.', 'a suggestion has a shopper');
select throws_ok(
  $$select public.store_submission('00000000-0000-0000-0000-00000000000a', null,
      '00012345678905', 'whey', '{rennet_byproduct}', 'stricter', '{}', '{vegan}', 'product',
      null, null, null, 'print-1')$$,
  '22023', 'Send a request_id with each suggestion.', 'a suggestion has a request id');

-- Shoppers read only their own suggestions, and can't change them.

reset role;
set local role authenticated;
set local request.jwt.claims to '{"sub": "00000000-0000-0000-0000-00000000000a", "role": "authenticated"}';

select is((select count(*) from public.submissions), 4::bigint,
  'a shopper reads their own suggestions');
select is((select count(*) from public.evidence), 3::bigint,
  'and their own evidence');
select throws_ok($$update public.submissions set status = 'approved'$$, '42501', null,
  'a shopper can''t decide their own suggestion');

set local request.jwt.claims to '{"sub": "00000000-0000-0000-0000-00000000000b", "role": "authenticated"}';

select is((select count(*) from public.submissions), 0::bigint,
  'a shopper can''t see someone else''s suggestions');

-- The limit the function uses, as the shopper reads it.

select is((select label from public.ai_limits where action = 'check_submission'), 'suggestions',
  'the limit counts suggestions');

reset role;

select * from finish();
rollback;
