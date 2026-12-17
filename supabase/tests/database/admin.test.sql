-- The admin web app (build plan step 5.4): nobody but the owner can read or do anything with it, what
-- each action writes, and what refuses. Run with `npx supabase test db`, which needs a local
-- database; CI runs it on every pull request.
begin;

create extension if not exists pgtap with schema extensions;

select plan(504);

-- The owner, someone else with a real account, an anonymous shopper, and an anonymous account that
-- is in admins by mistake.

insert into auth.users (id, aud, role, is_anonymous) values
  ('00000000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', false),
  ('00000000-0000-0000-0000-000000000002', 'authenticated', 'authenticated', false),
  ('00000000-0000-0000-0000-00000000000a', 'authenticated', 'authenticated', true),
  ('00000000-0000-0000-0000-00000000000b', 'authenticated', 'authenticated', true);
insert into public.admins (user_id) values
  ('00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-00000000000b');

-- Whey and the cheese it can be in, a product with a USDA list, a published release, and suggestions.

insert into public.source_categories (id, label, position) values
  ('dairy', 'Milk & dairy', 0),
  ('rennet_byproduct', 'Whey/lactose from animal-rennet cheese', 1),
  ('fermentation_additive', 'Purified additives made by fermentation', 2);
insert into public.ingredient_groups (id, label, position) values ('dairy', 'Dairy', 0);
insert into public.ingredients (id, name, group_id, always_contains, may_come_from, position) values
  ('whey', 'Whey', 'dairy', '{dairy}', '{rennet_byproduct,fermentation_additive}', 0),
  ('enzymes', 'Enzymes', 'dairy', '{}', '{rennet_byproduct,fermentation_additive}', 1),
  ('cheese', 'Cheese', 'dairy', '{dairy}', '{rennet_byproduct,fermentation_additive}', 2);

insert into public.products (id, barcode, name, brand_name)
  values ('10000000-0000-0000-0000-000000000001', '00012345678905', 'Crackers', 'Test brand');
insert into public.ingredient_snapshots (product_id, source, source_date, raw_text, fingerprint)
  values ('10000000-0000-0000-0000-000000000001', 'usda', '2026-04-01', 'Wheat flour, whey',
          'print-1');
insert into public.off_products (barcode, code, name, brands, ingredients_text, fingerprint, last_modified)
  values ('00098765432109', '098765432109', 'Salsa', 'Store Brand', 'Tomatoes', 'off-1', now());
insert into public.knowledge_base_releases (version, format, release, ingredients, rules)
  values ('release-1', 1, '{}', 3, 0);

insert into public.evidence (id, file_path, link, note, submitted_by) values
  ('40000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a/one/a.jpg', null,
   'A reply.', '00000000-0000-0000-0000-00000000000a');
insert into public.submissions
  (id, submitted_by, claim, barcode, product_id, ingredient_id, comes_from, requested_scope,
   evidence_id, direction, label_fingerprint, status, created_at)
values
  ('50000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a',
   'Purified additives made by fermentation', '00012345678905',
   '10000000-0000-0000-0000-000000000001', 'whey', '{fermentation_additive}', 'brand',
   '40000000-0000-0000-0000-000000000001', 'mixed', 'print-1', 'pending', now() - interval '1 hour'),
  ('50000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000a',
   'Whey/lactose from animal-rennet cheese', '00012345678905',
   '10000000-0000-0000-0000-000000000001', 'whey', '{rennet_byproduct}', 'product',
   null, 'stricter', 'print-1', 'pending', now() - interval '2 hours'),
  ('50000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-00000000000a',
   'Something else', '00098765432109', null, null, null, 'product',
   null, null, 'off-1', 'rejected', now() - interval '3 hours'),
  -- As from before step 5.2: no barcode.
  ('50000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-00000000000a',
   'Something else', null, null, null, null, null, null, null, null, 'pending',
   now() - interval '4 hours');

insert into public.label_reads
  (id, user_id, barcode, outcome, prompt_version, attempts, cost_usd, raw_text, fingerprint,
   photo_path, photo_sha256, confirmed_at, created_at)
values
  ('20000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', '00012345678905',
   'read', '2', '[]', 0, 'Wheat flour, whey, salt', 'print-2', '00012345678905/a.jpg',
   repeat('a', 64), now(), now()),
  ('20000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000a', '00098765432109',
   'read', '2', '[]', 0, 'Tomatoes, onion', 'off-2', '00098765432109/b.jpg',
   repeat('b', 64), now(), now()),
  -- Read, but not confirmed by the shopper.
  ('20000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-00000000000a', '00012345678905',
   'read', '2', '[]', 0, 'Wheat', 'print-3', '00012345678905/c.jpg', repeat('c', 64), null, now());

insert into storage.buckets (id, name, public) values ('other', 'other', false);
insert into storage.objects (bucket_id, name) values
  ('evidence-photos', '00000000-0000-0000-0000-00000000000a/one/a.jpg'),
  ('label-photos', '00012345678905/a.jpg'),
  ('other', 'private.jpg');
-- A label photo that was read and confirmed, and is gone from the bucket.
insert into public.label_reads
  (id, user_id, barcode, outcome, prompt_version, attempts, cost_usd, raw_text, fingerprint,
   photo_path, photo_sha256, confirmed_at, created_at)
values
  ('20000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-00000000000a', '00098765432109',
   'read', '2', '[]', 0, 'Tomatoes, garlic', 'off-4', '00098765432109/gone.jpg',
   repeat('d', 64), now(), now());

create temporary table answers (name text, answer jsonb);
grant all on table answers to service_role, authenticated;

-- What the page calls, with an argument of each kind.
create temporary table calls (call text);
insert into calls values
  ($$select public.admin_queue()$$),
  ($$select public.admin_submission('50000000-0000-0000-0000-000000000001')$$),
  ($$select public.admin_rules()$$),
  ($$select public.admin_label_changes()$$),
  ($$select public.admin_lists()$$),
  ($$select public.admin_brand_products('Test brand')$$),
  ($$select public.admin_decide('50000000-0000-0000-0000-000000000001', 'rejected', 'No.')$$),
  ($$select public.admin_reopen('50000000-0000-0000-0000-000000000003')$$),
  ($$select public.admin_retire_rule('30000000-0000-0000-0000-000000000001', 'Wrong.')$$),
  ($$select public.admin_publish_label('20000000-0000-0000-0000-000000000001', 'print-1')$$),
  ($$select public.admin_dismiss_label('20000000-0000-0000-0000-000000000001', 'Blurred.')$$),
  ($$select public.admin_mark_list_change_seen('80000000-0000-0000-0000-000000000001')$$),
  ($$select public.admin_review_word('zorblin', 'Zorblin', 'A misread.')$$),
  ($$select public.admin_unreview_word('70000000-0000-0000-0000-000000000001')$$),
  ($$select public.admin_reviewed_words()$$),
  ($$select public.admin_brand_rule_products('{test brand}')$$),
  ($$select public.admin_brand_names('Test')$$),
  ($$select public.admin_brand_rules()$$),
  ($$select public.admin_brand_rule_members('61000000-0000-0000-0000-000000000001')$$),
  ($$select public.admin_retire_member('30000000-0000-0000-0000-000000000001', 'No.')$$),
  ($$select public.admin_retire_brand_rule('61000000-0000-0000-0000-000000000001', 'No.')$$),
  ($$select public.admin_remove_brand_rule_exception('62000000-0000-0000-0000-000000000001', 'No.')$$),
  ($$select public.admin_brand_rule_drafts('61000000-0000-0000-0000-000000000001', 1)$$),
  ($$select public.admin_drop_brand_rule_drafts('61000000-0000-0000-0000-000000000001')$$),
  ($$select public.admin_brand_rule_news('61000000-0000-0000-0000-000000000001')$$),
  ($$select public.admin_note_not_at_spot('61000000-0000-0000-0000-000000000001', 'kb-1', '[]')$$),
  ($$select public.admin_put_away_products('61000000-0000-0000-0000-000000000001', '[]')$$),
  ($$select public.admin_show_products_again('61000000-0000-0000-0000-000000000001')$$),
  ($$select public.admin_keep_member('30000000-0000-0000-0000-000000000001', 'key')$$);
grant select on table calls to anon, authenticated, service_role;

-- And what only the Edge Function may call.
create temporary table service_calls (call text);
insert into service_calls values
  ($$select public.claim_submission_recheck('50000000-0000-0000-0000-000000000001',
     '00000000-0000-0000-0000-000000000001')$$),
  ($$select public.store_submission_recheck('50000000-0000-0000-0000-000000000001', 1, '{}', null)$$),
  ($$select public.rules_state('{whey}')$$),
  ($$select public.approve_submission('00000000-0000-0000-0000-000000000001',
     '50000000-0000-0000-0000-000000000001', gen_random_uuid(), '[]', '{}', '{}', null, '{}')$$),
  ($$select public.recheck_rule('00000000-0000-0000-0000-000000000001',
     '30000000-0000-0000-0000-000000000001', '00012345678905', gen_random_uuid(), '{}', '{}', null,
     '{}')$$),
  ($$select public.add_rule('00000000-0000-0000-0000-000000000001', '00012345678905',
     gen_random_uuid(), '[]', '{}', '{}', null, '{}')$$),
  ($$select public.store_rules('00000000-0000-0000-0000-000000000001', '00012345678905', null,
     '[{"ingredient": "whey", "within": null, "comes_from": ["fermentation_additive"]}]',
     '{"kind": "manufacturer_statement", "date": "2026-10-20"}', null, 'print-1', 'Wheat flour, whey')$$),
  ($$select public.publish_rules('00000000-0000-0000-0000-000000000001', gen_random_uuid(),
     'release-1', 1, 'aaaaaaaaaaaaaaaa', '[]')$$),
  ($$select public.release_rules()$$),
  ($$select public.is_admin_user('00000000-0000-0000-0000-000000000001')$$),
  ($$select public.require_admin()$$),
  ($$select * from public.unchanged_list('00012345678905', '{}')$$),
  ($$select public.reviewed_evidence('00000000-0000-0000-0000-000000000001', null, '{}')$$),
  ($$select public.admin_note('a', 'b')$$),
  ($$select public.product_names('00012345678905')$$),
  ($$select public.store_brand_rule('00000000-0000-0000-0000-000000000001', gen_random_uuid(), '{}',
     '{}', '[]')$$),
  ($$select public.store_brand_rule_members('00000000-0000-0000-0000-000000000001',
     '61000000-0000-0000-0000-000000000001', '{}', '[]', '[]', '[]', '[]')$$),
  ($$select public.activate_brand_rule_members('00000000-0000-0000-0000-000000000001',
     '61000000-0000-0000-0000-000000000001', gen_random_uuid(), 1, '[]', '[]', '[]', null, '{}')$$),
  ($$select public.add_brand_rule_exception('00000000-0000-0000-0000-000000000001',
     '61000000-0000-0000-0000-000000000001', gen_random_uuid(), '{}', '[]', '[]', null)$$),
  ($$select public.recheck_member('00000000-0000-0000-0000-000000000001',
     '30000000-0000-0000-0000-000000000001', gen_random_uuid(), '{}', null, '{}')$$),
  ($$select public.brand_product_facts('{00012345678905}')$$),
  ($$select public.brand_rule_said('61000000-0000-0000-0000-000000000001')$$),
  ($$select public.rules_states('{whey}')$$),
  ($$select public.add_exception_row('61000000-0000-0000-0000-000000000001', '{}',
     '00000000-0000-0000-0000-000000000001')$$),
  ($$select public.same_exceptions('61000000-0000-0000-0000-000000000001', '[]')$$),
  ($$select public.brand_text(' Sargento ')$$),
  ($$select * from public.product_scope_ids('00012345678905')$$),
  ($$select public.brand_rule_news('61000000-0000-0000-0000-000000000001')$$),
  ($$select public.brand_barcodes('{sargento}', null)$$),
  ($$select public.brand_rule_refuses(null, '00012345678905')$$),
  ($$select public.may_have_words('00012345678905', 'reserve')$$),
  ($$select public.brand_facts_key('00012345678905')$$);
grant select on table service_calls to anon, authenticated, service_role;

-- 1. Nobody else

-- Without a session.
set local role anon;
select throws_ok(call, '42501', null, 'without a session: ' || call) from calls;
select throws_ok(call, '42501', null, 'without a session: ' || call) from service_calls;
select throws_ok('select public.is_admin()', '42501', null, 'without a session, nobody is an admin');
select throws_ok('select * from public.admins', '42501', null, 'without a session: the admins');
select throws_ok('select * from public.admin_actions', '42501', null, 'without a session: the log');
select is((select count(*) from storage.objects), 0::bigint, 'without a session, no photo is seen');

-- An anonymous shopper, whose own suggestion it is.
set local role authenticated;
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-00000000000a", "role": "authenticated", "is_anonymous": true}';
select is(public.is_admin(), false, 'a shopper isn''t an admin');
select throws_ok(call, '42501', 'Only the owner can do this.', 'a shopper: ' || call) from calls;
select throws_ok(call, '42501', null, 'a shopper: ' || call) from service_calls;
select throws_ok('select * from public.admins', '42501', null, 'a shopper can''t read the admins');
select throws_ok(
  $$insert into public.admins (user_id) values ('00000000-0000-0000-0000-00000000000a')$$,
  '42501', null, 'a shopper can''t make themselves an admin');
select throws_ok('select * from public.admin_actions', '42501', null, 'a shopper can''t read the log');
select throws_ok('select * from public.reviewed_words', '42501', null,
  'a shopper can''t read the owner''s notes on words');
select is((select count(*) from storage.objects), 0::bigint,
  'a shopper sees no photo in either bucket, their own evidence included');
select throws_ok('select ai_check from public.submissions', '42501', null,
  'a shopper still can''t read a pre-check');

-- Someone else with a real account.
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-000000000002", "role": "authenticated", "is_anonymous": false, "aal": "aal2"}';
select is(public.is_admin(), false, 'a real account that isn''t in admins isn''t an admin');
select throws_ok(call, '42501', 'Only the owner can do this.', 'another account: ' || call) from calls;
select throws_ok(call, '42501', null, 'another account: ' || call) from service_calls;
select is((select count(*) from storage.objects), 0::bigint, 'another account sees no photo');

-- An anonymous account in admins, whatever its session says.
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-00000000000b", "role": "authenticated", "is_anonymous": false}';
select is(public.is_admin(), false, 'an anonymous account is never an admin');
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-00000000000b", "role": "authenticated", "is_anonymous": true}';
select is(public.is_admin(), false, 'nor with an anonymous session');

-- The owner's account, with a session that doesn't say it isn't anonymous.
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-000000000001", "role": "authenticated"}';
select is(public.is_admin(), false, 'a session that doesn''t say isn''t an admin''s');
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-000000000001", "role": "authenticated", "is_anonymous": true}';
select is(public.is_admin(), false, 'nor is an anonymous one');

-- The backend's own key can't make an admin, or touch the log.
reset role;
set local role service_role;
set local request.jwt.claims to '{"role": "service_role"}';
select throws_ok(
  $$insert into public.admins (user_id) values ('00000000-0000-0000-0000-00000000000a')$$,
  '42501', null, 'the service role can''t make an admin');
select throws_ok('update public.admins set added_at = now()', '42501', null, 'or change one');
select throws_ok('delete from public.admins', '42501', null, 'or remove one');
select throws_ok($$insert into public.admin_actions (action) values ('approve')$$, '42501', null,
  'the service role can''t write the log');
select throws_ok($$update public.admin_actions set note = ''$$, '42501', null, 'or change it');
select throws_ok('delete from public.admin_actions', '42501', null, 'or delete from it');
select throws_ok('select public.admin_queue()', '42501', 'Only the owner can do this.',
  'the service role isn''t the owner');
select throws_ok($$select public.admin_review_word('zorblin', 'Zorblin')$$, '42501',
  'Only the owner can do this.', 'nor can it review a word');
select throws_ok('select * from public.reviewed_words', '42501', null, 'or read the reviews');
select throws_ok('delete from public.reviewed_words', '42501', null, 'or remove one');
select throws_ok(
  $$insert into public.knowledge_base_releases (version, format, release, ingredients, rules)
    values ('mine', 1, '{}', 0, 0)$$,
  '42501', null, 'the service role can''t publish a release by itself');
select throws_ok($$update public.knowledge_base_releases set release = '{}'$$, '42501', null,
  'or change one');
select throws_ok('delete from public.knowledge_base_releases', '42501', null, 'or remove one');
select throws_ok('truncate public.knowledge_base_releases', '42501', null, 'or all of them');
select lives_ok('select release from public.knowledge_base_releases', 'it can read them');

-- With the service role, a reviewer who isn't an admin can't act.
select throws_ok(
  $$select public.claim_submission_recheck('50000000-0000-0000-0000-000000000001',
    '00000000-0000-0000-0000-000000000002')$$,
  '42501', 'Only the owner can do this.', 'nobody else checks a suggestion again');
select throws_ok(
  $$select public.approve_submission('00000000-0000-0000-0000-000000000002',
    '50000000-0000-0000-0000-000000000001', gen_random_uuid(), '[]', '{}', '{}', null, '{}')$$,
  '42501', 'Only the owner can do this.', 'nobody else approves');
select throws_ok(
  $$select public.approve_submission('00000000-0000-0000-0000-00000000000b',
    '50000000-0000-0000-0000-000000000001', gen_random_uuid(), '[]', '{}', '{}', null, '{}')$$,
  '42501', 'Only the owner can do this.', 'an anonymous account in admins included');
select throws_ok(
  $$select public.recheck_rule('00000000-0000-0000-0000-000000000002',
    '30000000-0000-0000-0000-000000000001', '00012345678905', gen_random_uuid(), '{}', '{}', null,
    '{}')$$,
  '42501', 'Only the owner can do this.', 'nobody else checks a rule again');
select throws_ok(
  $$select public.add_rule('00000000-0000-0000-0000-000000000002', '00012345678905',
    gen_random_uuid(), '[]', '{}', '{}', null, '{}')$$,
  '42501', 'Only the owner can do this.', 'nobody else writes one');
select throws_ok(
  $$select public.add_rule('00000000-0000-0000-0000-00000000000b', '00012345678905',
    gen_random_uuid(), '[]', '{}', '{}', null, '{}')$$,
  '42501', 'Only the owner can do this.', 'an anonymous account in admins included');
select throws_ok(
  $$select public.add_rule(null, '00012345678905', gen_random_uuid(), '[]', '{}', '{}', null, '{}')$$,
  '42501', 'Only the owner can do this.', 'or nobody');
-- The brand rules' functions (step 5.6b) too.
select throws_ok(call, '42501', 'Only the owner can do this.', 'nobody else does this: ' || call)
from (values
  ($$select public.store_brand_rule('00000000-0000-0000-0000-000000000002', gen_random_uuid(), '{}',
     '{}', '[]')$$),
  ($$select public.store_brand_rule_members('00000000-0000-0000-0000-000000000002',
     '61000000-0000-0000-0000-000000000001', '{}', '[]', '[]', '[]', '[]')$$),
  ($$select public.activate_brand_rule_members('00000000-0000-0000-0000-00000000000b',
     '61000000-0000-0000-0000-000000000001', gen_random_uuid(), 1, '[]', '[]', '[]', null, '{}')$$),
  ($$select public.add_brand_rule_exception('00000000-0000-0000-0000-000000000002',
     '61000000-0000-0000-0000-000000000001', gen_random_uuid(), '{}', '[]', '[]', null)$$),
  ($$select public.recheck_member(null, '30000000-0000-0000-0000-000000000001', gen_random_uuid(),
     '{}', null, '{}')$$)
) v (call);
select throws_ok(call, '42501', null, 'the service role can''t skip those checks: ' || call)
  from service_calls where call like '%store_rules%' or call like '%brand_rule_said%'
    or call like '%rules_states%' or call like '%exception_row%' or call like '%same_exceptions%'
    or call like '%brand_text%' or call like '%product_scope_ids%';
reset role;
select is(
  has_function_privilege(role,
    'public.store_rules(uuid, text, uuid, jsonb, jsonb, uuid, text, text, uuid, boolean, text)',
    'execute'),
  false, 'nor can ' || role || ' run what they share, whatever it can write')
  from unnest('{anon,authenticated,service_role}'::text[]) role;

-- 2. The owner reads

set local role authenticated;
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-000000000001", "role": "authenticated", "is_anonymous": false}';
select is(public.is_admin(), true, 'the owner is an admin');
select throws_ok('select * from public.admins', '42501', null,
  'the owner''s session can''t read the admins either');
select throws_ok(
  $$insert into public.admins (user_id) values ('00000000-0000-0000-0000-000000000002')$$,
  '42501', null, 'or add one');
select throws_ok('select ai_check from public.submissions', '42501', null,
  'or read a pre-check, but through the functions');
select throws_ok($$update public.submissions set status = 'approved'$$, '42501', null,
  'or decide a suggestion, but through the functions');
select throws_ok(
  $$insert into public.rules (scope, scope_id, ingredient_id, comes_from, evidence_kind,
      evidence_date, status, verified_at)
    values ('product', '00012345678905', 'whey', '{fermentation_additive}',
      'manufacturer_statement', '2026-10-20', 'active', now())$$,
  '42501', null, 'or write a rule');
select throws_ok(call, '42501', null, 'the owner''s session can''t run what the engine checks first: ' || call)
  from service_calls where call like '%approve_submission%' or call like '%recheck%'
    or call like '%add_rule%' or call like '%store_rules%' or call like '%publish_rules%'
    or call like '%release_rules%' or call like '%brand_rule%' or call like '%brand_product%'
    or call like '%rules_states%' or call like '%exception_row%' or call like '%same_exceptions%'
    or call like '%brand_text%' or call like '%product_scope_ids%';
select results_eq('select bucket_id from storage.objects order by 1',
  array['evidence-photos', 'label-photos'], 'the owner sees evidence and label photos, and no others');
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('evidence-photos', 'x.jpg')$$,
  '42501', null, 'the owner''s session can''t add a photo');
select is(
  (select count(*) from pg_catalog.pg_policies
   where schemaname = 'storage' and tablename = 'objects' and cmd <> 'SELECT'), 0::bigint,
  'or change or delete one: nothing lets anyone but the service role');

insert into answers values ('queue', public.admin_queue());
select is(
  (select jsonb_agg(q ->> 'status') from answers, jsonb_array_elements(answer) q where name = 'queue'),
  '["pending", "pending", "rejected", "pending"]', 'the queue has every suggestion, newest first');
select is(
  (select answer -> 0 from answers where name = 'queue')
    - '{created_at,updated_at}'::text[],
  '{"id": "50000000-0000-0000-0000-000000000001", "status": "pending", "barcode": "00012345678905",
    "product": {"name": "Crackers", "brand": "Test brand"}, "ingredient_id": "whey",
    "comes_from": ["fermentation_additive"], "direction": "mixed"}'::jsonb,
  'with the product and the claim');
select is((select answer #>> '{2,product,brand}' from answers where name = 'queue'), 'Store Brand',
  'a product from Open Food Facts has its name too');

insert into answers
  values ('one', public.admin_submission('50000000-0000-0000-0000-000000000001'));
select is((select answer #> '{evidence}' from answers where name = 'one'),
  '{"id": "40000000-0000-0000-0000-000000000001", "kind": null, "link": null, "note": "A reply.",
    "file_path": "00000000-0000-0000-0000-00000000000a/one/a.jpg", "evidence_date": null}'::jsonb,
  'one suggestion comes with its evidence');
select is((select answer #>> '{lookup,ingredients,fingerprint}' from answers where name = 'one'),
  'print-1', 'the product''s list now');
select is((select answer -> 'shopper' from answers where name = 'one'),
  '{"id": "00000000", "earlier": 3, "accepted": 0}'::jsonb, 'and how the shopper''s earlier ones went');
select is(public.admin_submission('50000000-0000-0000-0000-000000000009'), null,
  'one that isn''t there is null');

select is(
  (select jsonb_agg(p ->> 'id') from jsonb_array_elements(public.admin_label_changes() -> 'photos') p),
  '["20000000-0000-0000-0000-000000000001", "20000000-0000-0000-0000-000000000002",
    "20000000-0000-0000-0000-000000000004"]',
  'the label photos that wait are those the shopper confirmed');
select is(jsonb_array_length(public.admin_lists()), 6,
  'the lists to look through are the label photos'' and the suggestions'' products''');

-- 3. Checking again

reset role;
set local role service_role;
set local request.jwt.claims to '{"role": "service_role"}';

insert into answers values ('claimed', public.claim_submission_recheck(
  '50000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000001'));
select is(
  (select answer - 'lookup' from answers where name = 'claimed'),
  '{"submission_id": "50000000-0000-0000-0000-000000000001", "attempt": 1,
    "claim": "Purified additives made by fermentation", "ingredient_id": "whey",
    "comes_from": ["fermentation_additive"], "requested_scope": "brand",
    "label_fingerprint": "print-1",
    "evidence": {"file_path": "00000000-0000-0000-0000-00000000000a/one/a.jpg", "link": null,
      "note": "A reply."}}'::jsonb,
  'checking again answers with the claim and its evidence');
select is((select answer #>> '{lookup,ingredients,fingerprint}' from answers where name = 'claimed'),
  'print-1', 'and the product');
select is(public.claim_submission_recheck('50000000-0000-0000-0000-000000000001',
  '00000000-0000-0000-0000-000000000001'), null, 'a run that''s going isn''t started again');
select is(public.claim_submission_check('50000000-0000-0000-0000-000000000001'), null,
  'nor by the shopper sending it again');
select throws_ok(
  $$select public.store_submission_recheck('50000000-0000-0000-0000-000000000001', 1, null, null)$$,
  '22023', null, 'a run stores a result or why it failed');
select is(public.store_submission_recheck('50000000-0000-0000-0000-000000000001', 2, '{"version": 3}', null),
  false, 'a run that isn''t the latest stores nothing');
select is(public.store_submission_recheck('50000000-0000-0000-0000-000000000001', 1, '{"version": 3}', null),
  true, 'the latest stores its result');
select is(public.store_submission_recheck('50000000-0000-0000-0000-000000000001', 1, '{"version": 4}', null),
  false, 'once');
select is(
  public.claim_submission_recheck('50000000-0000-0000-0000-000000000001',
    '00000000-0000-0000-0000-000000000001') -> 'attempt', '2'::jsonb,
  'a finished one can be checked again straight away');
select is(
  public.store_submission_recheck('50000000-0000-0000-0000-000000000001', 2, null, 'Claude is down'),
  true, 'a run that fails says why');
select is(
  (select row(ai_check, ai_checked_at is not null, ai_check_error, status)::text
   from public.submissions where id = '50000000-0000-0000-0000-000000000001'),
  row('{"version": 3}'::jsonb, true, 'Claude is down', 'pending')::text,
  'and the check it had stays');
select is(
  public.claim_submission_recheck('50000000-0000-0000-0000-000000000001',
    '00000000-0000-0000-0000-000000000001') -> 'attempt', '3'::jsonb,
  'a failed run can be tried again straight away');
select is(public.store_submission_recheck('50000000-0000-0000-0000-000000000001', 3, '{"version": 5}', null),
  true, 'and stores its result in place of the old one');
select is((select row(ai_check, ai_check_error)::text from public.submissions
  where id = '50000000-0000-0000-0000-000000000001'),
  row('{"version": 5}'::jsonb, null::text)::text, 'with nothing left of the failure');
select is(public.claim_submission_recheck('50000000-0000-0000-0000-000000000003',
  '00000000-0000-0000-0000-000000000001'), null, 'a decided suggestion isn''t checked');
select is(public.claim_submission_recheck('50000000-0000-0000-0000-000000000004',
  '00000000-0000-0000-0000-000000000001') -> 'lookup', 'null'::jsonb,
  'a suggestion without a barcode has no product to look up');
select is((select count(*) from public.admin_actions where action = 'check_again'), 4::bigint,
  'each is logged');

-- 4. Approving

-- The arguments of a good approval, changed one at a time.
create function pg_temp.approve(
  which uuid default '50000000-0000-0000-0000-000000000001',
  request uuid default '60000000-0000-0000-0000-000000000001',
  approved jsonb default '[{"ingredient": "whey", "within": null, "comes_from": ["fermentation_additive"]}]',
  evidence jsonb default '{"kind": "manufacturer_statement", "date": "2026-10-20", "own": null}',
  checked jsonb default '{}',
  note text default ' Opened the email. ')
returns jsonb language sql as $$
  select public.approve_submission('00000000-0000-0000-0000-000000000001', which, request, approved,
    evidence,
    jsonb_build_object('fingerprint', 'print-1', 'format', 1, 'release', 'release-1',
      'ingredients', '["whey"]'::jsonb, 'rules_state', public.rules_state('{whey}'),
      'evidence_id', '40000000-0000-0000-0000-000000000001',
      'evidence', '{"file_path": "00000000-0000-0000-0000-00000000000a/one/a.jpg", "link": null,
        "note": "A reply."}'::jsonb) || checked,
    note, '{"statements": ["The whey comes only from fermentation."]}');
$$;

select throws_ok($$select pg_temp.approve(checked => '{"fingerprint": "print-0"}')$$, 'PT409', null,
  'approving refuses when the list has changed since');
select throws_ok($$select pg_temp.approve(checked => '{"release": "release-0"}')$$, 'PT409', null,
  'or the ingredient database was published again');
select throws_ok($$select pg_temp.approve(checked => '{"rules_state": "x"}')$$, 'PT409', null,
  'or a rule has changed');
select throws_ok($$select pg_temp.approve(checked => '{"evidence_id": null}')$$, 'PT409', null,
  'or the evidence has');
select throws_ok($$select pg_temp.approve(checked => '{"evidence": null}')$$, 'PT409', null,
  'or what''s in it');
select throws_ok($$select pg_temp.approve(checked => '{"fingerprint": null}')$$, 'PT409', null,
  'or it doesn''t say which list');
select throws_ok($$select pg_temp.approve(request => null)$$, '22023', null, 'it needs a request id');
select throws_ok($$select pg_temp.approve('50000000-0000-0000-0000-000000000009')$$, 'P0002', null,
  'a suggestion that isn''t there can''t be approved');
select throws_ok($$select pg_temp.approve('50000000-0000-0000-0000-000000000003')$$, 'PT409', null,
  'or one that''s decided');
select throws_ok($$select pg_temp.approve('50000000-0000-0000-0000-000000000004')$$, '22023', null,
  'or one without a product');
select throws_ok($$select pg_temp.approve(approved => '[]')$$, '22023', null, 'or with no rule');
select throws_ok($$select pg_temp.approve(approved => '{}')$$, '22023', null, 'or with something else');
select throws_ok(
  $$select pg_temp.approve(approved => '[{"ingredient": "gold", "comes_from": ["dairy"]}]')$$,
  '22023', null, 'or a rule for an ingredient we don''t have');
select throws_ok(
  $$select pg_temp.approve(approved => '[{"ingredient": "whey", "comes_from": ["dairy"]}]')$$,
  '22023', null, 'or a place it can''t come from');
select throws_ok(
  $$select pg_temp.approve(approved => '[{"ingredient": "whey", "comes_from": []}]')$$,
  '22023', null, 'or no place');
select throws_ok(
  $$select pg_temp.approve(approved => '[{"ingredient": "whey", "within": "gold", "comes_from": ["fermentation_additive"]}]')$$,
  '23503', null, 'or inside something we don''t have');
select throws_ok(
  $$select pg_temp.approve(evidence => '{"kind": "manufacturer_statement", "date": null}')$$,
  '22023', null, 'the evidence needs a date');
select throws_ok(
  $$select pg_temp.approve(evidence => jsonb_build_object('kind', 'manufacturer_statement', 'date', current_date + 1))$$,
  '22023', null, 'one that isn''t in the future');
select throws_ok(
  $$select pg_temp.approve(evidence => '{"date": "2026-10-20"}')$$, '22023', null, 'and a kind');
select throws_ok(
  $$select pg_temp.approve(evidence => '{"kind": "rumor", "date": "2026-10-20"}')$$, '23514', null,
  'that we know');
select is((select count(*) from public.rules), 0::bigint, 'none of those wrote a rule');
select is((select kind from public.evidence where id = '40000000-0000-0000-0000-000000000001'), null,
  'or touched the evidence');

-- Rules only through these.
select throws_ok(
  $$insert into public.rules (scope, scope_id, ingredient_id, comes_from, evidence_kind,
      evidence_date, status, verified_at)
    values ('product', '00012345678905', 'whey', '{fermentation_additive}',
      'manufacturer_statement', '2026-10-20', 'active', now())$$,
  '42501', null, 'the service role can''t write a rule itself');
select throws_ok($$update public.rules set status = 'active'$$, '42501', null, 'or change one');
select throws_ok($$delete from public.rules$$, '42501', null, 'or delete one');
select throws_ok(
  $$insert into public.rule_labels (rule_id, barcode, fingerprint)
    values ('30000000-0000-0000-0000-000000000001', '00012345678905', 'x')$$,
  '42501', null, 'or say which list one was checked against');

-- Evidence whose photo has gone.
reset role;
update storage.objects set name = 'moved.jpg' where name like '%/one/a.jpg';
set local role service_role;
select throws_ok('select pg_temp.approve()', '22023',
  'The shopper''s photo isn''t there any more. Add what you found.',
  'a rule can''t rest on a photo that''s gone');
reset role;
update storage.objects set name = '00000000-0000-0000-0000-00000000000a/one/a.jpg'
  where name = 'moved.jpg';
set local role service_role;

insert into answers values ('approved', pg_temp.approve());
select is((select answer - 'rule_ids' from answers where name = 'approved'),
  '{"status": "approved", "repeat": false}'::jsonb, 'a good one is approved');
select is(
  (select (to_jsonb(r) - '{id,created_at,updated_at,verified_at}'::text[]) from public.rules r),
  '{"scope": "product", "scope_id": "00012345678905", "market": "US", "ingredient_id": "whey",
    "within_ingredient_id": null, "comes_from": ["fermentation_additive"], "uses_all": false,
    "evidence_kind": "manufacturer_statement", "evidence_date": "2026-10-20",
    "evidence_id": "40000000-0000-0000-0000-000000000001", "status": "active",
    "verified_by": "00000000-0000-0000-0000-000000000001",
    "submission_id": "50000000-0000-0000-0000-000000000001", "brand_rule_id": null,
    "added_by": null}'::jsonb,
  'the rule is for this product alone, with its evidence, its reviewer and its suggestion, in no brand rule');
select is(
  (select row(barcode, fingerprint, list_text)::text from public.rule_labels),
  row('00012345678905'::text, 'print-1'::text, 'Wheat flour, whey'::text)::text,
  'checked against the list it was approved for, which is kept');
select is(
  (select row(kind, evidence_date)::text from public.evidence
   where id = '40000000-0000-0000-0000-000000000001'),
  row('manufacturer_statement'::text, '2026-10-20'::date)::text, 'the evidence has its kind and date');
select is(
  (select row(status, reviewed_by, decision_notes)::text from public.submissions
   where id = '50000000-0000-0000-0000-000000000001'),
  row('approved'::text, '00000000-0000-0000-0000-000000000001'::uuid, null::text)::text,
  'the suggestion is approved, with nothing internal where the shopper can read');
select is(
  (select row(admin_id, note, details ->> 'statements', details #>> '{list,text}',
     details #>> '{checked,release}')::text
   from public.admin_actions where action = 'approve'),
  row('00000000-0000-0000-0000-000000000001'::uuid, 'Opened the email.'::text,
    '["The whey comes only from fermentation."]'::text, 'Wheat flour, whey'::text,
    'release-1'::text)::text,
  'the log has who, why, what was confirmed, the list and the release');
select is(pg_temp.approve() -> 'repeat', 'true'::jsonb, 'the same request again does nothing');
select is(pg_temp.approve() -> 'rule_ids', (select answer -> 'rule_ids' from answers where name = 'approved'),
  'and answers the same');
select throws_ok($$select pg_temp.approve('50000000-0000-0000-0000-000000000002')$$, '22023', null,
  'a request id counts for one suggestion');
select is((select count(*) from public.rules), 1::bigint, 'one rule, however often');
select throws_ok(
  $$select pg_temp.approve(request => '60000000-0000-0000-0000-000000000002')$$, 'PT409', null,
  'a decided suggestion can''t be approved again');
select throws_ok(
  $$select pg_temp.approve('50000000-0000-0000-0000-000000000002',
      '60000000-0000-0000-0000-000000000003', checked => '{"evidence_id": null, "evidence": null}',
      approved => '[{"ingredient": "whey", "within": null, "comes_from": ["rennet_byproduct"]}]')$$,
  '22023', 'A rule needs evidence. Add what you found.', 'a rule needs evidence');
select throws_ok(
  $$select pg_temp.approve('50000000-0000-0000-0000-000000000002',
      '60000000-0000-0000-0000-000000000003', checked => '{"evidence_id": null, "evidence": null}',
      approved => '[{"ingredient": "whey", "within": null, "comes_from": ["rennet_byproduct"]}]',
      evidence => '{"kind": "community_report", "date": "2026-10-20", "own": {"note": "Asked."}}')$$,
  'PT409', 'There''s already an active rule for that ingredient in this product. Retire it first.',
  'two rules can''t be active for one spot');
select lives_ok(
  $$select pg_temp.approve('50000000-0000-0000-0000-000000000002',
      '60000000-0000-0000-0000-000000000003', checked => '{"evidence_id": null, "evidence": null}',
      approved => '[{"ingredient": "whey", "within": "cheese", "comes_from": ["rennet_byproduct"]},
        {"ingredient": "enzymes", "within": null, "comes_from": ["rennet_byproduct"]}]',
      evidence => '{"kind": "community_report", "date": "2026-10-20",
        "own": {"link": "https://example.com/reply", "note": "Asked them."}}')$$,
  'another spot is fine, and so are several rules');
select is(
  (select row(e.kind, e.link, e.note, e.submitted_by, count(*))::text
   from public.rules r join public.evidence e on e.id = r.evidence_id
   where r.submission_id = '50000000-0000-0000-0000-000000000002'
   group by e.id),
  row('community_report'::text, 'https://example.com/reply'::text, 'Asked them.'::text,
    '00000000-0000-0000-0000-000000000001'::uuid, 2::bigint)::text,
  'with the evidence the owner added');
reset role;

-- 5. Deciding, undoing, retiring

set local role authenticated;
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-000000000001", "role": "authenticated", "is_anonymous": false}';

insert into answers values ('reopened', public.admin_reopen('50000000-0000-0000-0000-000000000002'));
select is((select jsonb_array_length(answer -> 'retired') from answers where name = 'reopened'), 2,
  'undoing an approval retires the rules it made');
select is(
  (select jsonb_object_agg(r ->> 'ingredient_id' || coalesce('/' || (r ->> 'within_ingredient_id'), ''), r ->> 'status')
   from jsonb_array_elements(public.admin_rules()) r),
  '{"whey": "active", "whey/cheese": "retired", "enzymes": "retired"}'::jsonb, 'and no others');
select is(public.admin_submission('50000000-0000-0000-0000-000000000002') ->> 'status', 'pending',
  'and the suggestion waits again');
select throws_ok($$select public.admin_reopen('50000000-0000-0000-0000-000000000002')$$, 'PT409', null,
  'one that waits can''t be reopened');
select throws_ok($$select public.admin_reopen('50000000-0000-0000-0000-000000000009')$$, 'P0002', null,
  'nor one that isn''t there');

select throws_ok(
  $$select public.admin_decide('50000000-0000-0000-0000-000000000002', 'approved', 'Yes')$$,
  '22023', null, 'the page can''t approve without the engine');
select throws_ok(
  $$select public.admin_decide('50000000-0000-0000-0000-000000000002', 'rejected', '  ')$$,
  '22023', 'Say why it''s rejected.', 'a decision has its reason');
select throws_ok(
  $$select public.admin_decide('50000000-0000-0000-0000-000000000002', 'rejected', repeat('x', 2001))$$,
  '22023', null, 'of a sensible length');
select lives_ok(
  $$select public.admin_decide('50000000-0000-0000-0000-000000000002', 'needs_info', ' Which one? ')$$,
  'asking for more information');
select is(
  (select row(s ->> 'status', s ->> 'decision_notes', s #>> '{actions,0,action}')::text
   from public.admin_submission('50000000-0000-0000-0000-000000000002') s),
  row('needs_info'::text, 'Which one?'::text, 'ask_for_info'::text)::text,
  'is stored, and logged');
select lives_ok(
  $$select public.admin_decide('50000000-0000-0000-0000-000000000002', 'done', 'Updated the list.')$$,
  'one that waits for information can be closed without a rule');
select throws_ok(
  $$select public.admin_decide('50000000-0000-0000-0000-000000000002', 'rejected', 'No.')$$,
  'PT409', null, 'a decided one can''t be decided again');
select lives_ok($$select public.admin_reopen('50000000-0000-0000-0000-000000000002')$$, 'but reopened');
select lives_ok(
  $$select public.admin_decide('50000000-0000-0000-0000-000000000002', 'rejected', 'No.')$$,
  'and rejected');

-- 6. Label photos, and rules to check again

select throws_ok(
  $$select public.admin_publish_label('20000000-0000-0000-0000-000000000001', 'print-0')$$,
  'PT409', null, 'a label photo isn''t published beside a list that has changed');
select throws_ok(
  $$select public.admin_publish_label('20000000-0000-0000-0000-000000000003', 'print-1')$$,
  '22023', null, 'or before the shopper confirmed it');
select throws_ok(
  $$select public.admin_publish_label('20000000-0000-0000-0000-000000000009', null)$$,
  'P0002', null, 'or when it isn''t there');
select throws_ok(
  $$select public.admin_publish_label('20000000-0000-0000-0000-000000000004', 'off-1')$$,
  '22023', 'The label photo isn''t there any more, so it can''t be checked.',
  'or when its photo has gone');
select is(
  public.admin_publish_label('20000000-0000-0000-0000-000000000001', 'print-1') -> 'rules_to_recheck',
  '1'::jsonb, 'publishing one says which rules it leaves to check again');
select is(
  (select row(c ->> 'checked_text', c #>> '{lookup,ingredients,text}')::text
   from jsonb_array_elements(public.admin_label_changes() -> 'rechecks') c),
  row('Wheat flour, whey'::text, 'Wheat flour, whey, salt'::text)::text,
  'each with the list it was checked against and the list now');

select throws_ok(
  $$select public.admin_dismiss_label('20000000-0000-0000-0000-000000000001', 'Blurred.')$$,
  'PT409', null, 'a published photo can''t be turned down');
select throws_ok(
  $$select public.admin_dismiss_label('20000000-0000-0000-0000-000000000002', '')$$,
  '22023', null, 'turning one down says why');
select lives_ok(
  $$select public.admin_dismiss_label('20000000-0000-0000-0000-000000000002', 'Blurred.')$$,
  'a waiting one can be');
select lives_ok(
  $$select public.admin_dismiss_label('20000000-0000-0000-0000-000000000004', 'No photo.')$$,
  'and one whose photo has gone');
select is(jsonb_array_length(public.admin_label_changes() -> 'photos'), 0, 'none is left waiting');

reset role;
set local role service_role;
set local request.jwt.claims to '{"role": "service_role"}';

select throws_ok(
  $$select public.confirm_label_read('20000000-0000-0000-0000-000000000002',
    '00000000-0000-0000-0000-00000000000a')$$,
  '22023', 'This photo can''t be saved. Take a new photo.',
  'a photo that was turned down can''t be confirmed again');
select throws_ok($$select public.approve_label_read('20000000-0000-0000-0000-000000000002')$$,
  '42501', null, 'and the service role can''t publish one for the owner');

create function pg_temp.recheck(
  request uuid default '60000000-0000-0000-0000-000000000011',
  evidence jsonb default '{"kind": "manufacturer_statement", "date": "2026-11-20",
    "own": {"note": "They wrote again."}}',
  checked jsonb default '{}',
  barcode text default '00012345678905')
returns jsonb language sql as $$
  select public.recheck_rule('00000000-0000-0000-0000-000000000001',
    (select id from public.rules where status = 'active'), barcode, request, evidence,
    jsonb_build_object('fingerprint', 'print-2', 'format', 1, 'release', 'release-1',
      'ingredients', '["whey"]'::jsonb, 'rules_state', public.rules_state('{whey}')) || checked,
    'Same recipe.', '{}');
$$;

select throws_ok($$select pg_temp.recheck(checked => '{"fingerprint": "print-1"}')$$, 'PT409', null,
  'a rule is checked again only against the list now');
select throws_ok($$select pg_temp.recheck(checked => '{"rules_state": "x"}')$$, 'PT409', null,
  'with the rules as they are');
select throws_ok($$select pg_temp.recheck(barcode => '00098765432109')$$, 'P0002', null,
  'for a product it was checked against');
reset role;
update public.rules set scope = 'brand' where status = 'active';
set local role service_role;
select throws_ok('select pg_temp.recheck()', '22023', null,
  'a broader rule isn''t, whose evidence is about more than this product');
reset role;
update public.rules set scope = 'product' where status = 'active';
set local role service_role;
select throws_ok(
  $$select pg_temp.recheck(evidence => '{"kind": "manufacturer_statement", "date": "2026-11-20", "own": null}')$$,
  '22023', 'A rule needs evidence. Add what you found.', 'and on new evidence');
select is(pg_temp.recheck(), '{"status": "active", "repeat": false}'::jsonb, 'then it holds again');
select is(pg_temp.recheck() -> 'repeat', 'true'::jsonb, 'once for a request');
select is((select count(*) from public.rules_to_recheck), 0::bigint, 'nothing is left to check');
select is(
  (select row(l.fingerprint, l.list_text, e.note, r.evidence_date)::text
   from public.rules r join public.rule_labels l on l.rule_id = r.id
   join public.evidence e on e.id = r.evidence_id where r.status = 'active'),
  row('print-2'::text, 'Wheat flour, whey, salt'::text, 'They wrote again.'::text, '2026-11-20'::date)::text,
  'with the new list and evidence');
select is(
  (select row(details #>> '{before,fingerprint}', details #>> '{before,evidence_id}')::text
   from public.admin_actions where action = 'recheck_rule'),
  row('print-1'::text, '40000000-0000-0000-0000-000000000001'::text)::text, 'and the old in the log');
select throws_ok($$select pg_temp.recheck('60000000-0000-0000-0000-000000000012')$$, '22023', null,
  'a rule that''s up to date isn''t checked again');
reset role;

set local role authenticated;
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-000000000001", "role": "authenticated", "is_anonymous": false}';
select throws_ok(
  $$select public.admin_retire_rule(
    (select (r ->> 'id')::uuid from jsonb_array_elements(public.admin_rules()) r
     where r ->> 'status' = 'active'), ' ')$$,
  '22023', null, 'retiring a rule says why');
select lives_ok(
  $$select public.admin_retire_rule(
    (select (r ->> 'id')::uuid from jsonb_array_elements(public.admin_rules()) r
     where r ->> 'status' = 'active'), 'The maker changed suppliers.')$$,
  'a rule can be retired');
select throws_ok(
  $$select public.admin_retire_rule('30000000-0000-0000-0000-000000000009', 'Gone.')$$,
  'PT409', null, 'one that isn''t active can''t');
reset role;

-- 7. A rule without a suggestion. The product's list is the label photo's now.

set local role service_role;
set local request.jwt.claims to '{"role": "service_role"}';

-- The arguments of a good one, changed one at a time.
create function pg_temp.add(
  barcode text default '00012345678905',
  request uuid default '60000000-0000-0000-0000-000000000021',
  approved jsonb default '[{"ingredient": "whey", "within": null, "comes_from": ["fermentation_additive"]}]',
  evidence jsonb default '{"kind": "manufacturer_statement", "date": "2026-10-20",
    "own": {"link": "https://example.com/faq", "note": " Their site says so. "}}',
  checked jsonb default '{}',
  note text default ' Read their page. ',
  reviewer uuid default '00000000-0000-0000-0000-000000000001')
returns jsonb language sql as $$
  select public.add_rule(reviewer, barcode, request, approved, evidence,
    jsonb_build_object('fingerprint', 'print-2', 'format', 1, 'release', 'release-1',
      'ingredients', '["whey", "enzymes"]'::jsonb,
      'rules_state', public.rules_state('{whey,enzymes}')) || checked,
    note, '{"statements": ["The whey comes only from fermentation."]}');
$$;

-- What writing a rule must leave alone when it refuses.
create function pg_temp.everything() returns jsonb language sql as $$
  select jsonb_build_object(
    'rules', (select count(*) from public.rules),
    'labels', (select count(*) from public.rule_labels),
    'evidence', (select count(*) from public.evidence),
    'actions', (select count(*) from public.admin_actions),
    'submissions', (select jsonb_agg(jsonb_build_array(s.id, s.status, s.reviewed_by, s.decision_notes)
      order by s.id) from public.submissions s));
$$;
insert into answers values ('before', pg_temp.everything());

select throws_ok(
  $$select pg_temp.add(reviewer => '00000000-0000-0000-0000-000000000002')$$,
  '42501', 'Only the owner can do this.', 'a good rule isn''t stored for anyone else');
select throws_ok($$select pg_temp.add(reviewer => null)$$, '42501', 'Only the owner can do this.',
  'or for nobody');
select throws_ok($$select pg_temp.add(checked => '{"fingerprint": "print-1"}')$$, 'PT409',
  'The product''s ingredient list has changed since you opened this. Look at it again.',
  'writing a rule refuses when the list has changed since');
select throws_ok($$select pg_temp.add(checked => '{"release": "release-0"}')$$, 'PT409',
  'The ingredient database was published again since you opened this. Look at it again.',
  'or the ingredient database was published again');
select throws_ok($$select pg_temp.add(checked => '{"rules_state": "x"}')$$, 'PT409',
  'A rule for this product has changed since you opened this. Look at it again.',
  'or a rule has changed');
select throws_ok($$select pg_temp.add(checked => '{"fingerprint": null}')$$, 'PT409', null,
  'or it doesn''t say which list');
select throws_ok($$select pg_temp.add('00011111111119')$$, 'PT409', null,
  'or the product has no list');
select throws_ok($$select pg_temp.add('00011111111119', checked => '{"fingerprint": null}')$$, 'PT409',
  null, 'whatever it says');
select throws_ok($$select pg_temp.add('00098765432109')$$, 'PT409', null,
  'or the list is another product''s');
select throws_ok($$select pg_temp.add('12345678905')$$, '22023', 'Say which product.',
  'it needs a product''s barcode');
select throws_ok($$select pg_temp.add(null)$$, '22023', 'Say which product.', 'not none');
select throws_ok($$select pg_temp.add(request => null)$$, '22023', null, 'it needs a request id');
select throws_ok($$select pg_temp.add(approved => '[]')$$, '22023', null, 'and a rule');
select throws_ok($$select pg_temp.add(approved => '{}')$$, '22023', null, 'not something else');
select throws_ok($$select pg_temp.add(approved => null)$$, '22023', null, 'nor nothing');
select throws_ok(
  $$select pg_temp.add(approved => (select jsonb_agg(
      '{"ingredient": "whey", "within": null, "comes_from": ["dairy"]}'::jsonb) from generate_series(1, 11)))$$,
  '22023', 'Approve one rule or a few.', 'nor eleven');
select throws_ok(
  $$select pg_temp.add(approved => '[{"ingredient": "gold", "comes_from": ["dairy"]}]')$$,
  '22023', null, 'for an ingredient we have');
select throws_ok(
  $$select pg_temp.add(approved => '[{"ingredient": "whey", "comes_from": ["dairy"]}]')$$,
  '22023', null, 'from a place it can come from');
select throws_ok(
  $$select pg_temp.add(approved => '[{"ingredient": "whey", "comes_from": []}]')$$,
  '22023', null, 'and at least one');
select throws_ok(
  $$select pg_temp.add(approved => '[{"ingredient": "whey", "within": "gold", "comes_from": ["fermentation_additive"]}]')$$,
  '23503', null, 'inside something we have');
select throws_ok(
  $$select pg_temp.add(evidence => '{"kind": "manufacturer_statement", "date": "2026-10-20", "own": null}')$$,
  '22023', 'A rule needs evidence. Add what you found.', 'it needs the owner''s own evidence');
select throws_ok(
  $$select pg_temp.add(evidence => '{"kind": "manufacturer_statement", "date": "2026-10-20",
      "own": {"link": " ", "note": ""}}')$$,
  '22023', 'A rule needs evidence. Add what you found.', 'with something in it');
select throws_ok(
  $$select pg_temp.add(evidence => '{"kind": "manufacturer_statement", "date": "2026-10-20",
      "own": {"link": "javascript:alert(1)", "note": ""}}')$$,
  '23514', null, 'a link has to be a web address');
select throws_ok(
  $$select pg_temp.add(evidence => '{"kind": "manufacturer_statement", "date": null, "own": {"note": "Asked."}}')$$,
  '22023', null, 'the evidence needs a date');
select throws_ok(
  $$select pg_temp.add(evidence => jsonb_build_object('kind', 'manufacturer_statement',
      'date', current_date + 1, 'own', '{"note": "Asked."}'::jsonb))$$,
  '22023', null, 'one that isn''t in the future');
select throws_ok(
  $$select pg_temp.add(evidence => '{"date": "2026-10-20", "own": {"note": "Asked."}}')$$,
  '22023', null, 'and a kind');
select throws_ok(
  $$select pg_temp.add(evidence => '{"kind": "rumor", "date": "2026-10-20", "own": {"note": "Asked."}}')$$,
  '23514', null, 'that we know');
select throws_ok(
  $$select pg_temp.add(approved => '[{"ingredient": "enzymes", "within": null, "comes_from": ["rennet_byproduct"]},
      {"ingredient": "enzymes", "within": null, "comes_from": ["fermentation_additive"]}]')$$,
  'PT409', 'There''s already an active rule for that ingredient in this product. Retire it first.',
  'two in one request can''t be for one spot');
select is(pg_temp.everything(), (select answer from answers where name = 'before'),
  'none of those left a rule, a label, evidence or a line in the log');

insert into answers values ('added', pg_temp.add());
select is((select answer - 'rule_ids' from answers where name = 'added'),
  '{"status": "active", "repeat": false}'::jsonb, 'a good one is stored');
select is(
  (select (to_jsonb(r) - '{id,created_at,updated_at,verified_at,evidence_id}'::text[])
   from public.rules r, answers a where a.name = 'added' and a.answer -> 'rule_ids' ? r.id::text),
  '{"scope": "product", "scope_id": "00012345678905", "market": "US", "ingredient_id": "whey",
    "within_ingredient_id": null, "comes_from": ["fermentation_additive"], "uses_all": false,
    "evidence_kind": "manufacturer_statement", "evidence_date": "2026-10-20", "status": "active",
    "verified_by": "00000000-0000-0000-0000-000000000001", "submission_id": null,
    "brand_rule_id": null, "added_by": null}'::jsonb,
  'active, for this product alone, with its reviewer and no suggestion, in no brand rule');
select is(
  (select row(l.barcode, l.fingerprint, l.list_text)::text
   from public.rule_labels l, answers a
   where a.name = 'added' and a.answer -> 'rule_ids' ? l.rule_id::text),
  row('00012345678905'::text, 'print-2'::text, 'Wheat flour, whey, salt'::text)::text,
  'checked against the list it was written for, which is kept');
select is(
  (select row(e.kind, e.link, e.note, e.file_path, e.evidence_date, e.submitted_by)::text
   from public.evidence e join public.rules r on r.evidence_id = e.id, answers a
   where a.name = 'added' and a.answer -> 'rule_ids' ? r.id::text),
  row('manufacturer_statement'::text, 'https://example.com/faq'::text, 'Their site says so.'::text,
    null::text, '2026-10-20'::date, '00000000-0000-0000-0000-000000000001'::uuid)::text,
  'on the owner''s own evidence');
select is(
  (select row(l.admin_id, l.submission_id, l.note, l.details -> 'statements',
     l.details #>> '{list,text}', l.details #>> '{list,source}', l.details #>> '{checked,release}',
     l.details #>> '{product,name}', (l.details #>> '{evidence,id}')::uuid = r.evidence_id)::text
   from public.admin_actions l join public.rules r on r.id = l.rule_id where l.action = 'add_rule'),
  row('00000000-0000-0000-0000-000000000001'::uuid, null::uuid, 'Read their page.'::text,
    '["The whey comes only from fermentation."]'::jsonb, 'Wheat flour, whey, salt'::text,
    'label_photo'::text, 'release-1'::text, 'Crackers'::text, true)::text,
  'the log has who, why, what was confirmed, the product, the list, the evidence and the release');
select is(pg_temp.everything() -> 'submissions',
  (select answer -> 'submissions' from answers where name = 'before'),
  'and no suggestion is settled by it');

-- The same request again.
select is(pg_temp.add() - 'rule_ids', '{"status": "active", "repeat": true}'::jsonb,
  'the same request again does nothing');
select is(pg_temp.add(checked => '{"fingerprint": "print-1", "release": "x"}') -> 'rule_ids',
  (select answer -> 'rule_ids' from answers where name = 'added'),
  'and answers the same, whatever has changed since');
select throws_ok(
  $$select pg_temp.add(approved => '[{"ingredient": "whey", "within": null, "comes_from": ["rennet_byproduct"]}]')$$,
  'PT409', 'This was stored already, before you changed it. Look at it again.',
  'with another rule it isn''t the same');
select throws_ok(
  $$select pg_temp.add(evidence => '{"kind": "manufacturer_statement", "date": "2026-10-21",
      "own": {"link": "https://example.com/faq", "note": " Their site says so. "}}')$$,
  'PT409', 'This was stored already, before you changed it. Look at it again.', 'nor with other evidence');
select throws_ok($$select pg_temp.add(note => 'Another note.')$$, 'PT409',
  'This was stored already, before you changed it. Look at it again.', 'nor with another note');
select throws_ok($$select pg_temp.add('00098765432109')$$, '22023',
  'That request was for something else.', 'nor for another product');
select throws_ok($$select pg_temp.add(reviewer => '00000000-0000-0000-0000-000000000002')$$, '42501',
  'Only the owner can do this.', 'and nobody else hears what it made');
select throws_ok($$select pg_temp.add(request => '60000000-0000-0000-0000-000000000001')$$, '22023',
  'That request was for something else.', 'an approval''s request id counts for that alone');
select throws_ok(
  $$select pg_temp.approve('50000000-0000-0000-0000-000000000002',
      '60000000-0000-0000-0000-000000000021')$$,
  '22023', 'That request was for something else.', 'as this one''s does');
select throws_ok(
  $$select pg_temp.add(request => '60000000-0000-0000-0000-000000000022')$$,
  'PT409', 'There''s already an active rule for that ingredient in this product. Retire it first.',
  'a second rule for the spot isn''t stored');
select throws_ok(
  $$select pg_temp.add(request => '60000000-0000-0000-0000-000000000022',
      approved => '[{"ingredient": "enzymes", "within": null, "comes_from": ["rennet_byproduct"]},
        {"ingredient": "whey", "within": null, "comes_from": ["fermentation_additive"]}]')$$,
  'PT409', null, 'nor anything else in its request');
select is(
  pg_temp.everything() - 'submissions',
  (select jsonb_object_agg(k, v::int + 1) from answers, jsonb_each_text(answer - 'submissions') e(k, v)
   where name = 'before'),
  'one rule, one label, one piece of evidence and one line in the log, however often');

insert into answers values ('several', pg_temp.add(
  request => '60000000-0000-0000-0000-000000000023',
  approved => '[{"ingredient": "whey", "within": "cheese", "comes_from": ["rennet_byproduct"]},
    {"ingredient": "enzymes", "within": null, "comes_from": ["rennet_byproduct"]}]',
  evidence => '{"kind": "community_report", "date": "2026-10-20", "own": {"note": "Asked them."}}',
  note => ''));
select is(
  (select row(count(*), count(distinct r.evidence_id), count(l.rule_id))::text
   from public.rules r left join public.rule_labels l on l.rule_id = r.id, answers a
   where a.name = 'several' and a.answer -> 'rule_ids' ? r.id::text),
  row(2::bigint, 1::bigint, 2::bigint)::text,
  'several in one request rest on one piece of evidence, each with its label');
select is(
  (select jsonb_agg((select jsonb_agg(row(l.action, l.note)::text) from public.admin_actions l
     where l.details -> 'rule_ids' ? made))
   from answers, jsonb_array_elements_text(answer -> 'rule_ids') made where name = 'several'),
  '[["(add_rule,)"], ["(add_rule,)"]]'::jsonb, 'and each is found in the log');
select lives_ok(
  $$select pg_temp.add('00098765432109', '60000000-0000-0000-0000-000000000024',
      checked => '{"fingerprint": "off-1"}')$$,
  'a product only Open Food Facts has can have one too');
reset role;

set local role authenticated;
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-000000000001", "role": "authenticated", "is_anonymous": false}';
select is(
  (select row(r #>> '{product,name}', r -> 'submission_id', r #>> '{evidence,link}',
     r #>> '{labels,0,current_fingerprint}')::text
   from jsonb_array_elements(public.admin_rules()) r, answers a
   where a.name = 'added' and a.answer -> 'rule_ids' ? (r ->> 'id')),
  row('Crackers'::text, 'null'::jsonb, 'https://example.com/faq'::text, 'print-2'::text)::text,
  'the owner sees it with the others');
select lives_ok(
  $$select public.admin_retire_rule((select (answer #>> '{rule_ids,0}')::uuid from answers
    where name = 'added'), 'The wrong package.')$$,
  'and can retire it');

reset role;
set local role service_role;
set local request.jwt.claims to '{"role": "service_role"}';
select is(pg_temp.add() -> 'rule_ids', (select answer -> 'rule_ids' from answers where name = 'added'),
  'which its request doesn''t undo');
select is(
  (select r.status from public.rules r, answers a
   where a.name = 'added' and a.answer -> 'rule_ids' ? r.id::text), 'retired', 'it stays retired');
select is(pg_temp.add(request => '60000000-0000-0000-0000-000000000025') -> 'repeat', 'false'::jsonb,
  'but another one can be written');
reset role;

set local role authenticated;
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-000000000001", "role": "authenticated", "is_anonymous": false}';

reset role;

-- 8. Publishing rules, on the ingredient database that's published

update public.knowledge_base_releases
set release = '{"format": 1, "version": "release-1", "rules": [],
  "knowledgeBase": {"ingredients": [{"id": "whey"}]}}'
where version = 'release-1';
insert into public.knowledge_base_releases
  (version, format, release, ingredients, rules, published_at)
values ('release-2', 2, '{"format": 2, "rules": []}', 3, 0, now() + interval '1 day');

select is(
  (select jsonb_agg(r -> 'id') from jsonb_array_elements(public.release_rules()) r),
  (select jsonb_agg(r.id order by r.id::text collate "C") from public.rules r
   where r.status = 'active'),
  'a release has every active rule, by id');
select is(
  (select r - 'id' from jsonb_array_elements(public.release_rules()) r where r ->> 'within' = 'cheese'),
  '{"scope": "product", "scopeId": "00012345678905", "market": "US", "ingredient": "whey",
    "within": "cheese", "comesFrom": ["rennet_byproduct"],
    "verifiedLabels": [{"product": "00012345678905", "fingerprint": "print-2"}],
    "evidence": {"kind": "community_report", "date": "2026-10-20"}}'::jsonb,
  'as the engine has them');
select is(
  (select count(*) from jsonb_array_elements(public.release_rules()) r where r ? 'within'), 1::bigint,
  'and "within" only where a rule says one');

insert into answers values ('active', public.release_rules());
-- A good one, changed one thing at a time. What the engine checked is what was active at the start.
create function pg_temp.publish(
  request uuid default '60000000-0000-0000-0000-000000000031',
  based_on text default 'release-1',
  version text default 'aaaaaaaaaaaaaaaa',
  rules jsonb default null,
  release_format integer default 1,
  reviewer uuid default '00000000-0000-0000-0000-000000000001')
returns jsonb language sql as $$
  select public.publish_rules(reviewer, request, based_on, release_format, version,
    coalesce(rules, (select answer from answers where name = 'active')));
$$;
create function pg_temp.published() returns jsonb language sql as $$
  select jsonb_build_object(
    'newest', (select r.version from public.knowledge_base_releases r where r.format = 1
      order by r.published_at desc limit 1),
    'releases', (select count(*) from public.knowledge_base_releases),
    'actions', (select count(*) from public.admin_actions));
$$;
insert into answers values ('before publishing', pg_temp.published());

set local role service_role;
set local request.jwt.claims to '{"role": "service_role"}';
select throws_ok(
  $$select pg_temp.publish(reviewer => '00000000-0000-0000-0000-000000000002')$$,
  '42501', 'Only the owner can do this.', 'nobody else publishes');
select throws_ok(
  $$select pg_temp.publish(reviewer => '00000000-0000-0000-0000-00000000000b')$$,
  '42501', 'Only the owner can do this.', 'an anonymous account in admins included');
select throws_ok($$select pg_temp.publish(reviewer => null)$$, '42501', 'Only the owner can do this.',
  'or nobody');
select throws_ok($$select pg_temp.publish(request => null)$$, '22023',
  'Send a request_id with each publish.', 'publishing has a request id');
select throws_ok(
  format('select pg_temp.publish(version => %L)', version), '22023', 'Say which version.',
  'and a version: ' || coalesce(version, 'none'))
from unnest('{NULL,newest,AAAAAAAAAAAAAAAA,aaaaaaaaaaaaaaaa0}'::text[]) version;
select throws_ok($$select pg_temp.publish(based_on => 'release-0')$$, 'PT409',
  'Something was published since you opened this. Look at it again.',
  'it refuses when another release has been published since');
select throws_ok($$select pg_temp.publish(based_on => null)$$, 'PT409', null, 'or it doesn''t say');
select throws_ok($$select pg_temp.publish(based_on => 'release-2')$$, 'PT409', null,
  'a newer release in another format isn''t the one');
select throws_ok($$select pg_temp.publish(release_format => 3)$$, '22023',
  'Nothing has been published yet. Run npm run kb:publish first.',
  'there has to be one to build on');
select throws_ok($$select pg_temp.publish(rules => '[]')$$, 'PT409',
  'A rule has changed since you opened this. Look at it again.',
  'it refuses when the engine checked other rules');
select throws_ok(
  $$select pg_temp.publish(rules =>
    (select jsonb_agg(r || '{"comesFrom": ["fermentation_additive"]}') from answers,
      jsonb_array_elements(answer) r where name = 'active'))$$,
  'PT409', 'A rule has changed since you opened this. Look at it again.', 'or the same ones otherwise');
select throws_ok($$select pg_temp.publish(request => '60000000-0000-0000-0000-000000000021')$$,
  '22023', 'That request was for something else.', 'a rule''s request id counts for that alone');
reset role;
select is(pg_temp.published(), (select answer from answers where name = 'before publishing'),
  'none of which published anything');

set local role service_role;
select is(
  pg_temp.publish(),
  (select jsonb_build_object('status', 'published', 'version', 'aaaaaaaaaaaaaaaa',
     'rules', jsonb_array_length(answer), 'repeat', false) from answers where name = 'active'),
  'the owner publishes the active rules');
select is(
  pg_temp.publish() - 'repeat',
  (select jsonb_build_object('status', 'published', 'version', 'aaaaaaaaaaaaaaaa',
     'rules', jsonb_array_length(answer)) from answers where name = 'active'),
  'the same request again answers the same');
select is(pg_temp.publish(rules => '[]', based_on => 'x') -> 'repeat', 'true'::jsonb,
  'whatever has changed since');
select throws_ok($$select pg_temp.publish(version => 'bbbbbbbbbbbbbbbb')$$, '22023',
  'That request was for something else.', 'but not with another version');
select throws_ok($$select pg_temp.publish(reviewer => '00000000-0000-0000-0000-000000000002')$$,
  '42501', null, 'or for anyone else');
reset role;
insert into public.admins (user_id) values ('00000000-0000-0000-0000-000000000002');
set local role service_role;
select throws_ok($$select pg_temp.publish(reviewer => '00000000-0000-0000-0000-000000000002')$$,
  '22023', 'That request was for something else.', 'another admin included');
reset role;
delete from public.admins where user_id = '00000000-0000-0000-0000-000000000002';
set local role service_role;
select throws_ok(
  $$select pg_temp.add(request => '60000000-0000-0000-0000-000000000031')$$,
  '22023', 'That request was for something else.', 'and it counts for publishing alone');
select throws_ok(
  $$select pg_temp.publish(request => '60000000-0000-0000-0000-000000000032')$$, 'PT409',
  'Something was published since you opened this. Look at it again.',
  'a second one that started from the same release is refused');
select throws_ok(
  $$select pg_temp.publish(request => '60000000-0000-0000-0000-000000000032',
      based_on => 'aaaaaaaaaaaaaaaa')$$,
  'PT409', 'Phones already have every rule as it is.', 'and there''s nothing more to publish');
reset role;
select is(
  (select row(r.format, r.ingredients, r.rules, r.release = jsonb_build_object('format', 1,
     'version', 'aaaaaaaaaaaaaaaa', 'rules', answer,
     'knowledgeBase', '{"ingredients": [{"id": "whey"}]}'::jsonb))::text
   from public.knowledge_base_releases r, answers
   where r.version = 'aaaaaaaaaaaaaaaa' and name = 'active'),
  (select row(1, 3, jsonb_array_length(answer), true)::text from answers where name = 'active'),
  'the release has those rules, and the ingredient database that was published');
select is(
  pg_temp.published(),
  (select answer || jsonb_build_object('newest', 'aaaaaaaaaaaaaaaa',
     'releases', (answer ->> 'releases')::int + 1, 'actions', (answer ->> 'actions')::int + 1)
   from answers where name = 'before publishing'),
  'one release and one line in the log, however often');
select is(
  (select row(a.admin_id, a.details ->> 'version', a.details ->> 'based_on',
     a.details -> 'added' = (select jsonb_agg(r -> 'id') from jsonb_array_elements(answer) r),
     a.details -> 'changed', a.details -> 'removed')::text
   from public.admin_actions a, answers where a.action = 'publish_rules' and name = 'active'),
  row('00000000-0000-0000-0000-000000000001'::uuid, 'aaaaaaaaaaaaaaaa'::text, 'release-1'::text,
    true, '[]'::jsonb, '[]'::jsonb)::text,
  'the log says which rules it added');

set local role authenticated;
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-00000000000a", "role": "authenticated", "is_anonymous": true}';
select is(
  public.knowledge_base_update('release-1', 1) -> 'release' -> 'rules',
  (select answer from answers where name = 'active'), 'a phone with the one before gets it');
select is(public.knowledge_base_update('aaaaaaaaaaaaaaaa', 1) -> 'changed', 'false'::jsonb,
  'and a phone that has it has the newest');
reset role;

-- A rule retired and another checked against a new list, as the owner's own functions do.
update public.rules set status = 'retired' where within_ingredient_id = 'cheese' and status = 'active';
update public.rule_labels set fingerprint = 'off-4' where barcode = '00098765432109';
insert into answers values ('later', public.release_rules());
set local role service_role;
select lives_ok(
  $$select pg_temp.publish(request => '60000000-0000-0000-0000-000000000033',
      based_on => 'aaaaaaaaaaaaaaaa', version => 'bbbbbbbbbbbbbbbb',
      rules => (select answer from answers where name = 'later'))$$,
  'a retired rule and a changed label can be published');
reset role;
select is(
  (select row(jsonb_array_length(a.details -> 'added'),
     a.details -> 'changed' = (select jsonb_agg(r.id) from public.rules r
       join public.rule_labels l on l.rule_id = r.id
       where r.status = 'active' and l.barcode = '00098765432109'),
     a.details -> 'removed' = (select jsonb_agg(r -> 'id') from answers,
       jsonb_array_elements(answer) r where name = 'active' and r ->> 'within' = 'cheese'))::text
   from public.admin_actions a where a.details ->> 'version' = 'bbbbbbbbbbbbbbbb'),
  row(0, true, true)::text, 'the log says which it changed and took away');

-- Back to how it was, which is the version there already was.
update public.rules set status = 'active' where within_ingredient_id = 'cheese' and status = 'retired'
  and id::text in (select r ->> 'id' from answers, jsonb_array_elements(answer) r where name = 'active');
set local role service_role;
select throws_ok(
  $$select pg_temp.publish(request => '60000000-0000-0000-0000-000000000034',
      based_on => 'bbbbbbbbbbbbbbbb', version => 'aaaaaaaaaaaaaaaa',
      rules => (select jsonb_agg(r order by r ->> 'id') from (
        select r from answers, jsonb_array_elements(answer) r where name = 'later'
        union all
        select r from answers, jsonb_array_elements(answer) r
        where name = 'active' and r ->> 'within' = 'cheese') rules))$$,
  '22023', 'That version is another release.', 'a version already used for something else is refused');
reset role;
update public.rule_labels set fingerprint = 'off-1' where barcode = '00098765432109';
set local role service_role;
select is(
  pg_temp.publish(request => '60000000-0000-0000-0000-000000000034',
    based_on => 'bbbbbbbbbbbbbbbb') ->> 'version', 'aaaaaaaaaaaaaaaa', 'the same content is the same version');
reset role;
select is(
  pg_temp.published() - 'actions',
  (select answer - 'actions' || jsonb_build_object('newest', 'aaaaaaaaaaaaaaaa',
     'releases', (answer ->> 'releases')::int + 2) from answers where name = 'before publishing'),
  'and is the newest again, once');

-- The 5 newest are kept, in this format (step 5.6c), and another format's are left as they are.
insert into public.knowledge_base_releases
  (version, format, release, ingredients, rules, published_at)
select 'old-' || n, 1, '{"rules": []}', 3, 0, now() - n * interval '1 day'
from generate_series(1, 25) n;
insert into public.knowledge_base_releases
  (version, format, release, ingredients, rules, published_at)
select 'other-' || n, 2, '{"rules": []}', 3, 0, now() - n * interval '1 day'
from generate_series(1, 6) n;
insert into answers values ('newest four', (
  select jsonb_agg(version order by version) from (
    select r.version from public.knowledge_base_releases r where r.format = 1
    order by r.published_at desc limit 4) newest));
update public.rules set status = 'retired' where within_ingredient_id = 'cheese' and status = 'active';
insert into answers values ('fewer', public.release_rules());
set local role service_role;
select lives_ok(
  $$select pg_temp.publish(request => '60000000-0000-0000-0000-000000000035',
      based_on => 'aaaaaaaaaaaaaaaa', version => 'cccccccccccccccc',
      rules => (select answer from answers where name = 'fewer'))$$,
  'another one can be published');
reset role;
select is(
  (select row(count(*) filter (where format = 1), count(*) filter (where format = 2),
     bool_or(version = 'cccccccccccccccc'), bool_or(version = 'old-25'))::text
   from public.knowledge_base_releases),
  row(5, 7, true, false)::text, 'and only 5 are kept, with other formats’ left alone');
select is(
  (select jsonb_agg(r.version order by r.version) from public.knowledge_base_releases r
   where r.format = 1),
  (select jsonb_agg(v order by v) from (
     select jsonb_array_elements_text(answer) v from answers where name = 'newest four'
     union all select 'cccccccccccccccc') kept),
  'the new one and the 4 that were newest before it, by when they were published');

-- 9. A brand's products, for using one rule's evidence for more of them

insert into public.products (id, barcode, name, brand_name, size) values
  ('10000000-0000-0000-0000-000000000011', '00012345678912', 'Crackers, large', ' TEST BRAND ', '2 lb'),
  ('10000000-0000-0000-0000-000000000012', '00012345678929', 'Like Test Brand crackers', 'Other', null),
  ('10000000-0000-0000-0000-000000000013', '00012345678936', 'Test brand snack', null, null);
update public.products set brand_owner = 'Test brand' where barcode = '00012345678936';
insert into public.product_claims (barcode, claims) values ('00012345678912', '{gluten_free}');
insert into public.off_products
  (barcode, code, name, brands, ingredients_text, fingerprint, last_modified)
values
  ('00012345678943', '012345678943', 'Dip', 'Someone, Test Brand', 'Tomatoes, whey', 'off-9', now()),
  ('00012345678950', '012345678950', 'Dip', 'Test Brand Foods', 'Tomatoes', 'off-10', now()),
  ('00012345678912', '012345678912', 'Crackers', 'Test brand', 'Wheat', 'off-11', now()),
  -- Ours says it's another brand's, and one we have only from a label photo has no brand but this.
  ('00012345678929', '012345678929', 'Crackers', 'Test brand', 'Wheat', 'off-12', now()),
  ('00012345678967', '012345678967', 'Test brand bites', 'Test brand', 'Wheat', 'off-13', now());
insert into public.products (id, barcode) values
  ('10000000-0000-0000-0000-000000000014', '00012345678967');

set local role authenticated;
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-000000000001", "role": "authenticated", "is_anonymous": false}';
insert into answers values ('brand', public.admin_brand_products(' test Brand '));
select is(
  (select jsonb_agg(p -> 'barcode' order by p ->> 'barcode')
   from answers, jsonb_array_elements(answer -> 'products') p where name = 'brand'),
  '["00012345678905", "00012345678912", "00012345678936", "00012345678943", "00012345678967"]'::jsonb,
  'a brand''s products are those of exactly that brand, from both tables, each once');
select is((select answer -> 'more' from answers where name = 'brand'), 'false'::jsonb,
  'and it says when that''s all of them');
select is(
  (select jsonb_agg(p #> '{product}' order by p ->> 'barcode')
   from answers, jsonb_array_elements(answer -> 'products') p where name = 'brand'),
  (select jsonb_agg((public.lookup_product(b) -> 'product') - 'brand_owner' order by b)
   from unnest('{00012345678905,00012345678912,00012345678936,00012345678943,00012345678967}'::text[]) b),
  'each is named as a lookup names it, with its size and claims');
select is(
  (select jsonb_agg((p -> 'ingredients') order by p ->> 'barcode')
   from answers, jsonb_array_elements(answer -> 'products') p where name = 'brand'),
  (select jsonb_agg(
     case jsonb_typeof(public.lookup_product(b) -> 'ingredients') when 'object' then
       (select jsonb_object_agg(k, v)
        from jsonb_each(public.lookup_product(b) -> 'ingredients') e(k, v)
        where k in ('text', 'source', 'source_date', 'fingerprint'))
     else 'null' end order by b)
   from unnest('{00012345678905,00012345678912,00012345678936,00012345678943,00012345678967}'::text[]) b),
  'and has the list a lookup has, or none');
select is(
  (select p -> 'ingredients' ->> 'fingerprint'
   from answers, jsonb_array_elements(answer -> 'products') p
   where name = 'brand' and p ->> 'barcode' = '00012345678943'), 'off-9',
  'Open Food Facts'' included');
select is(public.admin_brand_products('nobody''s'), '{"products": [], "more": false}'::jsonb,
  'a brand we don''t have has none');
select throws_ok(format('select public.admin_brand_products(%L)', brand), '22023', 'Say which brand.',
  'it has to say which: ' || coalesce(brand, 'none'))
from unnest('{NULL," ",the}'::text[]) brand;
reset role;
insert into public.products (barcode, name, brand_name)
select '7' || lpad(n::text, 13, '0'), 'Thing ' || n, 'Big brand' from generate_series(1, 501) n;
set local role authenticated;
select is(
  (select row(jsonb_array_length(b -> 'products'), b -> 'more')::text
   from public.admin_brand_products('Big brand') b),
  row(500, 'true'::jsonb)::text, 'a very big one is cut off, and says so');

-- Words the ingredient database doesn't have, once the owner has looked at them

select throws_ok('select * from public.reviewed_words', '42501', null,
  'the owner''s session reads reviews only through the function');
select is(public.admin_reviewed_words(), '[]'::jsonb, 'no word is reviewed at first');
select throws_ok($$select public.admin_review_word(' ', 'Zorblin')$$, '22023', 'Say which word.',
  'a review says which word');
select throws_ok($$select public.admin_review_word('zorblin', null)$$, '22023', 'Say which word.',
  'as printed too');
select throws_ok($$select public.admin_review_word(repeat('a', 501), 'a')$$, '22023',
  'That''s too long to be one ingredient.', 'a whole list isn''t a word');
select throws_ok($$select public.admin_review_word('zorblin', 'Zorblin', repeat('a', 2001))$$, '22023',
  'Keep the note to 2000 characters.', 'the note is kept short');
select lives_ok($$select public.admin_review_word('zorblin', 'Zorblin', ' A misread. ')$$,
  'a word can be reviewed');
select lives_ok($$select public.admin_review_word(repeat(chr(233), 500), repeat(chr(233), 500))$$,
  'without a note, and as long as the limit lets through');
select throws_ok($$select public.admin_review_word('zorblin', 'Zorblin', 'Again.')$$, 'PT409', null,
  'once');
select is(
  (select jsonb_agg(w - '{id,reviewed_at}'::text[])
   from jsonb_array_elements(public.admin_reviewed_words()) w where w ->> 'word_key' = 'zorblin'),
  '[{"word_key": "zorblin", "word": "Zorblin", "note": "A misread."}]'::jsonb,
  'and is listed with its note');
insert into answers values ('review', public.admin_reviewed_words());
select lives_ok(
  $$select public.admin_unreview_word((select (w ->> 'id')::uuid
    from answers, jsonb_array_elements(answer) w where name = 'review' and w ->> 'word_key' = 'zorblin'))$$,
  'it can be put back');
select is(
  (select count(*) from jsonb_array_elements(public.admin_reviewed_words()) w
   where w ->> 'word_key' = 'zorblin'), 0::bigint, 'and then isn''t reviewed');
select lives_ok($$select public.admin_review_word('zorblin', 'Zorblin')$$, 'and reviewed again');
select throws_ok(
  $$select public.admin_unreview_word((select (w ->> 'id')::uuid
    from answers, jsonb_array_elements(answer) w where name = 'review' and w ->> 'word_key' = 'zorblin'))$$,
  'PT409', null, 'which undoing the earlier review leaves alone');
reset role;

select results_eq(
  'select action, count(*) from public.admin_actions group by action order by action',
  $$values ('add_rule', 4::bigint), ('approve', 2), ('ask_for_info', 1), ('check_again', 4),
    ('close', 1), ('dismiss_label', 2), ('publish_label', 1), ('publish_rules', 4),
    ('recheck_rule', 1), ('reject', 1), ('reopen', 2), ('retire_rule', 2), ('review_word', 3),
    ('unreview_word', 1)$$,
  'every action is in the log');
select is(
  (select row(note, details ->> 'key', details ->> 'word')::text from public.admin_actions
   where action = 'review_word' and note is not null),
  row('A misread.'::text, 'zorblin'::text, 'Zorblin'::text)::text, 'with the word and the note');
select is(
  (select row(details ->> 'key', details ->> 'note')::text from public.admin_actions
   where action = 'unreview_word'),
  row('zorblin'::text, 'A misread.'::text)::text, 'and what was undone');

-- An account that's no longer an admin's can do nothing, at once.
delete from public.admins where user_id = '00000000-0000-0000-0000-000000000001';
set local role authenticated;
select throws_ok('select public.admin_queue()', '42501', 'Only the owner can do this.',
  'without their row in admins, the owner''s session does nothing');
select is((select count(*) from storage.objects), 0::bigint, 'and sees no photo');
reset role;
set local role service_role;
select throws_ok(
  $$select pg_temp.add(request => '60000000-0000-0000-0000-000000000026')$$,
  '42501', 'Only the owner can do this.', 'and no rule is written in their name');
select throws_ok(
  $$select pg_temp.publish(request => '60000000-0000-0000-0000-000000000036')$$,
  '42501', 'Only the owner can do this.', 'or published');
reset role;

select * from finish();
rollback;
