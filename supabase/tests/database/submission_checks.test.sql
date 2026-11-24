-- The AI pre-check of suggestions (build plan step 5.3): who can read it, and claim_submission_check
-- and store_submission_check, which the submit-correction function runs with the service role. Run
-- with `npx supabase test db`, which needs a local database; CI runs it on every pull request.
begin;

create extension if not exists pgtap with schema extensions;

select plan(37);

-- A shopper, whey in the ingredient database, a product with a USDA list, and suggestions, set up
-- as the database owner.

insert into auth.users (id, aud, role) values
  ('00000000-0000-0000-0000-00000000000a', 'authenticated', 'authenticated');

insert into public.source_categories (id, label, position) values
  ('dairy', 'Milk & dairy', 0),
  ('rennet_byproduct', 'Whey/lactose from animal-rennet cheese', 1),
  ('fermentation_additive', 'Purified additives made by fermentation', 2);
insert into public.ingredient_groups (id, label, position) values ('dairy', 'Dairy', 0);
insert into public.ingredients (id, name, group_id, always_contains, may_come_from, position)
  values ('whey', 'Whey', 'dairy', '{dairy}', '{rennet_byproduct,fermentation_additive}', 0);

insert into public.products (id, barcode, name)
  values ('10000000-0000-0000-0000-000000000001', '00012345678905', 'Crackers');
insert into public.ingredient_snapshots (product_id, source, source_date, raw_text, fingerprint)
  values ('10000000-0000-0000-0000-000000000001', 'usda', '2026-04-01', 'Wheat flour, whey',
          'print-1');

insert into public.evidence (id, file_path, link, note, submitted_by) values
  ('40000000-0000-0000-0000-000000000001', 'a/b.jpg', 'https://example.com/reply', 'A reply.',
   '00000000-0000-0000-0000-00000000000a');
insert into public.submissions
  (id, submitted_by, claim, barcode, product_id, ingredient_id, comes_from, requested_scope,
   evidence_id, direction, label_fingerprint, status)
values
  ('50000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a',
   'Purified additives made by fermentation', '00012345678905',
   '10000000-0000-0000-0000-000000000001', 'whey', '{fermentation_additive}', 'brand',
   '40000000-0000-0000-0000-000000000001', 'mixed', 'print-1', 'pending'),
  ('50000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000a',
   'Whey/lactose from animal-rennet cheese', '00012345678905',
   '10000000-0000-0000-0000-000000000001', 'whey', '{rennet_byproduct}', 'product',
   null, 'stricter', 'print-1', 'pending'),
  ('50000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-00000000000a',
   'Whey/lactose from animal-rennet cheese', '00012345678905',
   '10000000-0000-0000-0000-000000000001', 'whey', '{rennet_byproduct}', 'product',
   null, 'stricter', 'print-1', 'rejected'),
  -- As from before step 5.2: no barcode.
  ('50000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-00000000000a',
   'Something else', null, null, null, null, null, null, null, null, 'pending');

create temporary table claimed (answer jsonb);
grant all on table claimed to service_role;

-- A shopper can't run a check, or read one.

set local role authenticated;
set local request.jwt.claims to '{"sub": "00000000-0000-0000-0000-00000000000a", "role": "authenticated"}';

select throws_ok(
  $$select public.claim_submission_check('50000000-0000-0000-0000-000000000001')$$,
  '42501', null, 'a shopper can''t take a suggestion to check it');
select throws_ok(
  $$select public.store_submission_check('50000000-0000-0000-0000-000000000001', 1, '{}', null)$$,
  '42501', null, 'a shopper can''t store a check');
select is(
  (select count(id) from public.submissions), 4::bigint, 'a shopper reads their own suggestions');
select lives_ok(
  $$select id, submitted_by, request_id, claim, barcode, product_id, ingredient_id, comes_from,
      requested_scope, requested_scope_id, evidence_id, label_fingerprint, label_source, label_date,
      direction, safer_for, stricter_for, status, reviewed_by, decision_notes, created_at, updated_at
    from public.submissions$$,
  'with everything they sent and how it was decided');
select throws_ok('select ai_check from public.submissions', '42501', null,
  'a shopper can''t read the pre-check of their own suggestion');
select throws_ok('select ai_checked_at from public.submissions', '42501', null,
  'or when it was checked');
select throws_ok('select ai_check_attempts from public.submissions', '42501', null,
  'or how often');
select throws_ok('select ai_check_claimed_at from public.submissions', '42501', null,
  'or when a run took it');
select throws_ok('select ai_check_error from public.submissions', '42501', null,
  'or why it failed');
select throws_ok('select * from public.submissions', '42501', null,
  'or every column at once');
select throws_ok($$update public.submissions set ai_check = '{}'$$, '42501', null,
  'a shopper can''t write a pre-check');

reset role;
set local role anon;
select throws_ok('select id from public.submissions', '42501', null,
  'without a session, suggestions can''t be read');
reset role;

-- The function, with the service role.

set local role service_role;

insert into claimed
  select public.claim_submission_check('50000000-0000-0000-0000-000000000001');

select is(
  (select answer - 'lookup' from claimed),
  '{"submission_id": "50000000-0000-0000-0000-000000000001", "attempt": 1,
    "claim": "Purified additives made by fermentation", "ingredient_id": "whey",
    "comes_from": ["fermentation_additive"], "requested_scope": "brand",
    "label_fingerprint": "print-1",
    "evidence": {"file_path": "a/b.jpg", "link": "https://example.com/reply", "note": "A reply."}
   }'::jsonb,
  'taking a suggestion answers with the claim and its evidence');
select is((select answer #>> '{lookup,product,name}' from claimed), 'Crackers',
  'and its product');
select is((select answer #>> '{lookup,ingredients,fingerprint}' from claimed), 'print-1',
  'with the product''s current list');
select is(public.claim_submission_check('50000000-0000-0000-0000-000000000001'), null,
  'a suggestion a run has just taken isn''t taken again');

select throws_ok(
  $$select public.store_submission_check('50000000-0000-0000-0000-000000000001', 1, null, null)$$,
  '22023', null, 'a run stores a result or why it failed');
select throws_ok(
  $$select public.store_submission_check('50000000-0000-0000-0000-000000000001', 1, '{}', 'Failed')$$,
  '22023', null, 'and not both');
select is(
  public.store_submission_check('50000000-0000-0000-0000-000000000001', 1, null, repeat('x', 900)),
  true, 'a failed run says why');
select is(
  (select row(length(ai_check_error), ai_check, ai_checked_at, ai_check_attempts)::text
   from public.submissions where id = '50000000-0000-0000-0000-000000000001'),
  row(500, null::jsonb, null::timestamptz, 1)::text, 'in 500 characters at most');
select is(public.claim_submission_check('50000000-0000-0000-0000-000000000001'), null,
  'a failed run isn''t tried again straight away');

update public.submissions set ai_check_claimed_at = now() - interval '6 minutes'
  where id = '50000000-0000-0000-0000-000000000001';
select is(
  public.claim_submission_check('50000000-0000-0000-0000-000000000001') -> 'attempt', '2'::jsonb,
  'it can be taken once more after five minutes');
select is(
  (select ai_check_error from public.submissions where id = '50000000-0000-0000-0000-000000000001'),
  null, 'which clears why the first failed');
select is(
  public.store_submission_check('50000000-0000-0000-0000-000000000001', 1, '{"version": 1}', null),
  false, 'the first run can''t store anything after that');
select is(
  public.store_submission_check('50000000-0000-0000-0000-000000000001', 2, '{"version": 1}', null),
  true, 'the second stores its result');
select is(
  (select row(ai_check, ai_checked_at is not null, status, ai_check_error)::text
   from public.submissions where id = '50000000-0000-0000-0000-000000000001'),
  row('{"version": 1}'::jsonb, true, 'pending', null::text)::text,
  'beside the suggestion, which still waits for the reviewer');
select is(
  public.store_submission_check('50000000-0000-0000-0000-000000000001', 2, '{"version": 2}', null),
  false, 'a check that''s done isn''t replaced');
update public.submissions set ai_check_claimed_at = now() - interval '6 minutes'
  where id = '50000000-0000-0000-0000-000000000001';
select is(public.claim_submission_check('50000000-0000-0000-0000-000000000001'), null,
  'or taken again');

select is(
  public.claim_submission_check('50000000-0000-0000-0000-000000000002') -> 'evidence',
  'null'::jsonb, 'a suggestion without evidence has none');
update public.submissions
  set ai_check_attempts = 2, ai_check_claimed_at = now() - interval '1 day'
  where id = '50000000-0000-0000-0000-000000000002';
select is(public.claim_submission_check('50000000-0000-0000-0000-000000000002'), null,
  'after two runs, a suggestion is left to the reviewer');
select is(public.claim_submission_check('50000000-0000-0000-0000-000000000003'), null,
  'a decided suggestion isn''t checked');
select is(
  public.store_submission_check('50000000-0000-0000-0000-000000000004', 0, '{"version": 1}', null),
  false, 'nothing is stored for a suggestion no run has taken');
select is(
  public.claim_submission_check('50000000-0000-0000-0000-000000000004') -> 'lookup',
  'null'::jsonb, 'a suggestion without a barcode has no product to look up');
update public.submissions set status = 'rejected'
  where id = '50000000-0000-0000-0000-000000000004';
select is(
  public.store_submission_check('50000000-0000-0000-0000-000000000004', 1, '{"version": 1}', null),
  false, 'or for one decided while the run was checking it');
select is(public.claim_submission_check('50000000-0000-0000-0000-000000000009'), null,
  'nor is one that isn''t there');

select throws_ok(
  $$update public.submissions set ai_check = '{"version": 1}'
    where id = '50000000-0000-0000-0000-000000000002'$$,
  '23514', null, 'a check always has its time');
select throws_ok(
  $$update public.submissions set ai_check = '[]', ai_checked_at = now()
    where id = '50000000-0000-0000-0000-000000000002'$$,
  '23514', null, 'a check is an object');

reset role;

select * from finish();
rollback;
