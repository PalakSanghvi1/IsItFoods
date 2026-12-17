-- Brand rules (build plan step 5.6a): nobody reads or writes brand_rules, brand_rule_exceptions or
-- brand_rule_seen directly but the database owner, and the service role reads them; what each
-- refuses; and a member says what its brand rule says. Run with `npx supabase test db`, which needs
-- a local database; CI runs it on every pull request.
begin;

create extension if not exists pgtap with schema extensions;

select plan(136);

-- The owner, someone else with a real account, and an anonymous shopper.

insert into auth.users (id, aud, role, is_anonymous) values
  ('00000000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', false),
  ('00000000-0000-0000-0000-000000000002', 'authenticated', 'authenticated', false),
  ('00000000-0000-0000-0000-00000000000a', 'authenticated', 'authenticated', true);
insert into public.admins (user_id) values ('00000000-0000-0000-0000-000000000001');

-- Enzymes, and a maker's reply about them: once for the brand rule, and once more as the folded
-- rule's own copy.

insert into public.source_categories (id, label, position) values
  ('slaughter', 'Meat, fish & slaughter by-products', 0),
  ('fermentation_additive', 'Purified additives made by fermentation', 1),
  ('plant', 'Plants', 2);
insert into public.ingredient_groups (id, label, position) values ('dairy', 'Dairy', 0);
insert into public.ingredients (id, name, group_id, always_contains, may_come_from, position) values
  ('enzymes', 'Enzymes', 'dairy', '{}', '{slaughter,fermentation_additive,plant}', 0),
  ('cheese', 'Cheese', 'dairy', '{}', '{slaughter,fermentation_additive}', 1);

insert into public.evidence (id, kind, note, evidence_date, submitted_by) values
  ('40000000-0000-0000-0000-000000000001', 'manufacturer_statement',
   'The maker''s consumer team: the enzymes in these cheeses are from calves.', '2026-11-25', null),
  ('40000000-0000-0000-0000-000000000002', 'manufacturer_statement',
   'The maker''s consumer team: the enzymes in these cheeses are from calves.', '2026-11-25', null),
  ('40000000-0000-0000-0000-000000000003', 'certification',
   'A certificate for the brand''s spreads.', '2023-07-21', null);

-- A brand rule with an exception of each kind, a product it looked at, a member, and a product
-- rule written before brand rules, with its own copy of the evidence.

insert into public.brand_rules
  (id, name, brand_texts, brand_owners, ingredient_id, comes_from, evidence_id, evidence_kind,
   evidence_date, status, approved_by, approved_at)
values
  ('60000000-0000-0000-0000-000000000001', 'Sargento', '{sargento}', '{sargento foods inc}',
   'enzymes', '{slaughter}', '40000000-0000-0000-0000-000000000001', 'manufacturer_statement',
   '2026-11-25', 'active', '00000000-0000-0000-0000-000000000001', now());
insert into public.brand_rule_exceptions (brand_rule_id, barcode, words, why, note) values
  ('60000000-0000-0000-0000-000000000001', '00046100019979', null, 'left_out', 'Not ticked.'),
  ('60000000-0000-0000-0000-000000000001', null, 'Reserve', 'evidence', 'The reply names it.');
insert into public.brand_rule_seen (brand_rule_id, barcode, fingerprint, judged_with, why) values
  ('60000000-0000-0000-0000-000000000001', '00046100002308', 'v2:1ba84b0ed640b760', 'kb-1',
   'not_at_spot');
insert into public.rules
  (id, scope, scope_id, ingredient_id, comes_from, evidence_kind, evidence_date, evidence_id,
   status, verified_at, brand_rule_id, added_by)
values
  ('30000000-0000-0000-0000-000000000001', 'product', '00046100019948', 'enzymes', '{slaughter}',
   'manufacturer_statement', '2026-11-25', '40000000-0000-0000-0000-000000000001', 'active', now(),
   '60000000-0000-0000-0000-000000000001', 'approved'),
  ('30000000-0000-0000-0000-000000000002', 'product', '00046100001561', 'enzymes', '{slaughter}',
   'manufacturer_statement', '2026-11-25', '40000000-0000-0000-0000-000000000002', 'active', now(),
   null, null);
insert into public.rule_labels (rule_id, barcode, fingerprint) values
  ('30000000-0000-0000-0000-000000000001', '00046100019948', 'v2:1ba84b0ed640b760'),
  ('30000000-0000-0000-0000-000000000002', '00046100001561', 'v2:1ba84b0ed640b760');

create temporary table answers (name text, answer jsonb);

-- Reading and writing each table directly.
create temporary table statements (statement text);
insert into statements values
  ('select * from public.brand_rules'),
  ($$insert into public.brand_rules (name, brand_texts, ingredient_id, comes_from, evidence_id,
      evidence_kind, evidence_date)
    values ('Mine', '{mine}', 'enzymes', '{plant}', '40000000-0000-0000-0000-000000000001',
      'manufacturer_statement', '2026-12-01')$$),
  ('update public.brand_rules set covers_other_sizes = true'),
  ('delete from public.brand_rules'),
  ('truncate public.brand_rules'),
  ('select * from public.brand_rule_exceptions'),
  ($$insert into public.brand_rule_exceptions (brand_rule_id, barcode, why, note)
    values ('60000000-0000-0000-0000-000000000001', '00046100002308', 'left_out', 'Mine.')$$),
  ($$update public.brand_rule_exceptions set note = 'Changed.'$$),
  ('delete from public.brand_rule_exceptions'),
  ('truncate public.brand_rule_exceptions'),
  ('select * from public.brand_rule_seen'),
  ($$insert into public.brand_rule_seen (brand_rule_id, barcode, fingerprint, why)
    values ('60000000-0000-0000-0000-000000000001', '00046100019962', 'v2:1', 'not_ticked')$$),
  ($$update public.brand_rule_seen set fingerprint = 'v2:2'$$),
  ('delete from public.brand_rule_seen'),
  ('truncate public.brand_rule_seen');
grant select on table statements to anon, authenticated, service_role;

-- 1. Row-level security, and the functions behind the checks

select ok((select c.relrowsecurity from pg_class c where c.oid = ('public.' || t)::regclass),
  'row-level security is on for ' || t)
  from unnest('{brand_rules,brand_rule_exceptions,brand_rule_seen}'::text[]) t;
select is(has_function_privilege(r, f, 'execute'), false, r || ' can''t run ' || f)
  from unnest('{anon,authenticated,service_role}'::text[]) r
  cross join unnest('{public.is_brand_text_list(text[]),public.brand_rule_keeps_its_statement(),public.member_says_what_its_brand_rule_says()}'::text[]) f;

-- 2. Nobody else

-- Without a session.
set local role anon;
select throws_ok(statement, '42501', null, 'without a session: ' || statement) from statements;
select throws_ok('update public.rules set brand_rule_id = null, added_by = null', '42501', null,
  'without a session, no rule joins or leaves a brand rule');

-- An anonymous shopper.
set local role authenticated;
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-00000000000a", "role": "authenticated", "is_anonymous": true}';
select throws_ok(statement, '42501', null, 'a shopper: ' || statement) from statements;
select throws_ok('update public.rules set brand_rule_id = null, added_by = null', '42501', null,
  'a shopper can''t take a rule out of its brand rule');

-- Someone else with a real account.
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-000000000002", "role": "authenticated", "is_anonymous": false}';
select throws_ok(statement, '42501', null, 'another account: ' || statement) from statements;
select throws_ok('update public.rules set brand_rule_id = null, added_by = null', '42501', null,
  'nor can another account');

-- The owner's session: brand rules are read and written only through the admin functions and
-- admin-review (step 5.6b), so even the owner gets nothing directly.
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-000000000001", "role": "authenticated", "is_anonymous": false}';
select is(public.is_admin(), true, 'this is the owner''s session');
select throws_ok(statement, '42501', null, 'the owner''s session: ' || statement) from statements;
select throws_ok('update public.rules set brand_rule_id = null, added_by = null', '42501', null,
  'nor can the owner''s session');

-- The service role reads them, as admin-review reads rules, and writes none.
reset role;
set local role service_role;
set local request.jwt.claims to '{"role": "service_role"}';
select is((select count(*) from public.brand_rules), 1::bigint, 'the service role reads brand rules');
select is((select count(*) from public.brand_rule_exceptions), 2::bigint, 'and their exceptions');
select is((select count(*) from public.brand_rule_seen), 1::bigint, 'and the products they looked at');
select throws_ok(statement, '42501', null, 'the service role: ' || statement)
  from statements where statement not like 'select%';
select throws_ok('update public.rules set brand_rule_id = null, added_by = null', '42501', null,
  'and it can''t take a rule out of its brand rule either');
reset role;

-- 3. What a brand rule refuses (as the database owner, as the functions in step 5.6b will run)

select throws_ok(
  $$insert into public.brand_rules (name, brand_texts, ingredient_id, comes_from, evidence_id,
      evidence_kind, evidence_date)
    values ('Mine', '{mine}', 'enzymes', '{plant}', '40000000-0000-0000-0000-000000000001',
      'label_qualifier', '2026-12-01')$$,
  '23514', null, 'wording printed on one package can''t make a brand rule');
select throws_ok(
  $$insert into public.brand_rules (name, brand_texts, ingredient_id, comes_from, evidence_id,
      evidence_kind, evidence_date)
    values ('Mine', '{mine}', 'enzymes', '{plant}', '40000000-0000-0000-0000-000000000001',
      'community_report', '2026-12-01')$$,
  '23514', null, 'nor can a shopper''s word');
select lives_ok(
  $$insert into public.brand_rules (id, name, brand_texts, ingredient_id, comes_from, evidence_id,
      evidence_kind, evidence_date)
    values ('60000000-0000-0000-0000-000000000002', 'Skippy', '{skippy}', 'enzymes',
      '{plant,fermentation_additive}', '40000000-0000-0000-0000-000000000003', 'certification',
      '2023-07-21')$$,
  'a certification makes a draft, with no makers and nobody''s approval yet');
select throws_ok(
  $$update public.brand_rules set status = 'active' where id = '60000000-0000-0000-0000-000000000002'$$,
  '23514', null, 'an active brand rule was approved');
select lives_ok(
  $$update public.brand_rules
    set status = 'active', approved_at = now(), approved_by = '00000000-0000-0000-0000-000000000001'
    where id = '60000000-0000-0000-0000-000000000002'$$,
  'the draft is made active once approved');
select throws_ok(
  $$insert into public.brand_rules (name, brand_texts, ingredient_id, comes_from, evidence_id,
      evidence_kind, evidence_date)
    values ('Tillamook', '{Tillamook}', 'enzymes', '{plant}', '40000000-0000-0000-0000-000000000001',
      'manufacturer_statement', '2026-12-01')$$,
  '23514', null, 'brand names are kept in lower case');
select throws_ok(
  $$insert into public.brand_rules (name, brand_texts, ingredient_id, comes_from, evidence_id,
      evidence_kind, evidence_date)
    values ('Tillamook', '{"tillamook "}', 'enzymes', '{plant}',
      '40000000-0000-0000-0000-000000000001', 'manufacturer_statement', '2026-12-01')$$,
  '23514', null, 'without spacing at either end');
select throws_ok(
  $$insert into public.brand_rules (name, brand_texts, ingredient_id, comes_from, evidence_id,
      evidence_kind, evidence_date)
    values ('Tillamook', '{}', 'enzymes', '{plant}', '40000000-0000-0000-0000-000000000001',
      'manufacturer_statement', '2026-12-01')$$,
  '23514', null, 'a brand rule takes in at least one name');
select throws_ok(
  $$insert into public.brand_rules (name, brand_texts, ingredient_id, comes_from, evidence_id,
      evidence_kind, evidence_date)
    values ('Cabot', '{cabot,cabot}', 'enzymes', '{plant}', '40000000-0000-0000-0000-000000000001',
      'manufacturer_statement', '2026-12-01')$$,
  '23514', null, 'each name once');
select throws_ok(
  $$insert into public.brand_rules (name, brand_texts, brand_owners, ingredient_id, comes_from,
      evidence_id, evidence_kind, evidence_date)
    values ('Skippy', '{skippy}', '{"Hormel Foods Corporation"}', 'enzymes', '{plant}',
      '40000000-0000-0000-0000-000000000001', 'manufacturer_statement', '2026-12-01')$$,
  '23514', null, 'makers are kept in lower case too');
select throws_ok(
  $$update public.brand_rules set comes_from = '{plant}'
    where id = '60000000-0000-0000-0000-000000000001'$$,
  '23514', 'A brand rule can''t change what it says or its evidence. Write a new one.',
  'a brand rule can''t change what it says');
select throws_ok(
  $$update public.brand_rules set ingredient_id = 'cheese'
    where id = '60000000-0000-0000-0000-000000000001'$$,
  '23514', null, 'or which ingredient it''s about');
select throws_ok(
  $$update public.brand_rules set evidence_id = '40000000-0000-0000-0000-000000000002'
    where id = '60000000-0000-0000-0000-000000000001'$$,
  '23514', null, 'or its evidence');
select lives_ok(
  $$update public.brand_rules
    set covers_other_sizes = true, brand_owners = '{"sargento foods inc","sargento foods, inc."}'
    where id = '60000000-0000-0000-0000-000000000001'$$,
  'its makers, and whether it covers other sizes, can change');
select throws_ok(
  $$delete from public.brand_rules where id = '60000000-0000-0000-0000-000000000001'$$,
  '23503', null, 'a brand rule with products isn''t deleted, but retired');

-- Exceptions.
select throws_ok(
  $$insert into public.brand_rule_exceptions (brand_rule_id, barcode, words, why, note)
    values ('60000000-0000-0000-0000-000000000001', '00046100019962', 'Havarti', 'evidence', 'Both.')$$,
  '23514', null, 'an exception is a barcode or words, not both');
select throws_ok(
  $$insert into public.brand_rule_exceptions (brand_rule_id, why, note)
    values ('60000000-0000-0000-0000-000000000001', 'evidence', 'Neither.')$$,
  '23514', null, 'and not neither');
select throws_ok(
  $$insert into public.brand_rule_exceptions (brand_rule_id, words, why, note)
    values ('60000000-0000-0000-0000-000000000001', 'Havarti', 'left_out', 'Words.')$$,
  '23514', null, 'a product left out is left out by its barcode');
select throws_ok(
  $$insert into public.brand_rule_exceptions (brand_rule_id, barcode, why, note)
    values ('60000000-0000-0000-0000-000000000001', '00046100019979', 'evidence', 'Again.')$$,
  '23505', null, 'a barcode is an exception once');
select throws_ok(
  $$insert into public.brand_rule_exceptions (brand_rule_id, words, why, note)
    values ('60000000-0000-0000-0000-000000000001', 'RESERVE', 'look_alike', 'Again.')$$,
  '23505', null, 'and so are words, whatever their case');
select throws_ok(
  $$insert into public.brand_rule_exceptions (brand_rule_id, words, why, note)
    values ('60000000-0000-0000-0000-000000000001', '--', 'look_alike', 'No words.')$$,
  '23514', null, 'words have a letter or digit');
select throws_ok(
  $$insert into public.brand_rule_exceptions (brand_rule_id, barcode, why, note)
    values ('60000000-0000-0000-0000-000000000001', '00046100019962', 'left_out', '  ')$$,
  '23514', null, 'every exception has a note');
select throws_ok(
  $$insert into public.brand_rule_exceptions (brand_rule_id, barcode, why, note)
    values ('60000000-0000-0000-0000-000000000001', '46100019962', 'left_out', 'Short.')$$,
  '23514', null, 'a barcode is a GTIN-14');
select lives_ok(
  $$insert into public.brand_rule_exceptions (brand_rule_id, words, why, note)
    values ('60000000-0000-0000-0000-000000000002', 'Country Smoker', 'look_alike', 'Jerky.')$$,
  'words can be a look-alike''s');

-- Products looked at.
select throws_ok(
  $$insert into public.brand_rule_seen (brand_rule_id, barcode, fingerprint, why)
    values ('60000000-0000-0000-0000-000000000001', '00046100019962', 'v2:1', 'left_out')$$,
  '23514', null, 'a product is put away for one of three reasons');
select throws_ok(
  $$insert into public.brand_rule_seen (brand_rule_id, barcode, fingerprint, judged_with, why)
    values ('60000000-0000-0000-0000-000000000001', '00046100002308', 'v2:2', 'kb-1',
      'not_at_spot')$$,
  '23505', null, 'and is recorded once for each brand rule');
select throws_ok(
  $$insert into public.brand_rule_seen (brand_rule_id, barcode, fingerprint, why)
    values ('60000000-0000-0000-0000-000000000001', '00046100019962', 'v2:1', 'not_at_spot')$$,
  '23514', null, 'what the engine said goes with what it was judged with');
select throws_ok(
  $$insert into public.brand_rule_seen (brand_rule_id, barcode, fingerprint, why)
    values ('60000000-0000-0000-0000-000000000001', '00046100019962', 'v2:1', 'kept')$$,
  '23514', null, 'and one the owner kept with what it was then');

-- 4. Members

select throws_ok(
  $$insert into public.rules (scope, scope_id, ingredient_id, comes_from, evidence_kind,
      evidence_date, added_by)
    values ('product', '00046100019962', 'enzymes', '{slaughter}', 'manufacturer_statement',
      '2026-11-25', 'approved')$$,
  '23514', null, 'only a member says how it joined');
select throws_ok(
  $$insert into public.rules (scope, scope_id, ingredient_id, comes_from, evidence_kind,
      evidence_date, brand_rule_id)
    values ('product', '00046100019962', 'enzymes', '{slaughter}', 'manufacturer_statement',
      '2026-11-25', '60000000-0000-0000-0000-000000000001')$$,
  '23514', null, 'and every member does');
select throws_ok(
  $$insert into public.rules (scope, scope_id, ingredient_id, comes_from, evidence_kind,
      evidence_date, brand_rule_id, added_by)
    values ('brand', 'sargento', 'enzymes', '{slaughter}', 'manufacturer_statement',
      '2026-11-25', '60000000-0000-0000-0000-000000000001', 'approved')$$,
  '23514', null, 'a member is a product''s rule, not the engine''s brand scope');
select throws_ok(
  $$insert into public.rules (scope, scope_id, ingredient_id, comes_from, evidence_kind,
      evidence_date, brand_rule_id, added_by)
    values ('product', '00046100019962', 'enzymes', '{slaughter}', 'manufacturer_statement',
      '2026-11-25', '60000000-0000-0000-0000-000000000001', 'shopper')$$,
  '23514', null, 'a member was approved, covered automatically or folded in');
select throws_ok(
  $$insert into public.rules (scope, scope_id, ingredient_id, comes_from, evidence_kind,
      evidence_date, brand_rule_id, added_by)
    values ('product', '00046100019962', 'enzymes', '{plant}', 'manufacturer_statement',
      '2026-11-25', '60000000-0000-0000-0000-000000000001', 'approved')$$,
  '23514', 'A brand rule''s product rule says what the brand rule says.',
  'a member says where the ingredient comes from as its brand rule does');
select throws_ok(
  $$insert into public.rules (scope, scope_id, ingredient_id, comes_from, evidence_kind,
      evidence_date, brand_rule_id, added_by)
    values ('product', '00046100019962', 'enzymes', '{slaughter}', 'manufacturer_statement',
      '2026-11-26', '60000000-0000-0000-0000-000000000001', 'approved')$$,
  '23514', null, 'with its evidence''s date');
select throws_ok(
  $$insert into public.rules (scope, scope_id, ingredient_id, comes_from, evidence_kind,
      evidence_date, brand_rule_id, added_by)
    values ('product', '00046100019962', 'enzymes', '{slaughter}', 'certification',
      '2026-11-25', '60000000-0000-0000-0000-000000000001', 'approved')$$,
  '23514', null, 'and kind');
select throws_ok(
  $$insert into public.rules (scope, scope_id, ingredient_id, within_ingredient_id, comes_from,
      evidence_kind, evidence_date, brand_rule_id, added_by)
    values ('product', '00046100019962', 'enzymes', 'cheese', '{slaughter}',
      'manufacturer_statement', '2026-11-25', '60000000-0000-0000-0000-000000000001', 'approved')$$,
  '23514', null, 'about the same spot');
select lives_ok(
  $$insert into public.rules (scope, scope_id, ingredient_id, comes_from, evidence_kind,
      evidence_date, evidence_id, brand_rule_id, added_by)
    values ('product', '00037600230933', 'enzymes', '{fermentation_additive,plant}',
      'certification', '2023-07-21', '40000000-0000-0000-0000-000000000003',
      '60000000-0000-0000-0000-000000000002', 'approved')$$,
  'a member can list the sources in another order');
select lives_ok(
  $$insert into public.rules (scope, scope_id, ingredient_id, comes_from, evidence_kind,
      evidence_date, evidence_id, brand_rule_id, added_by)
    values ('product', '00046100019962', 'enzymes', '{slaughter}', 'manufacturer_statement',
      '2026-11-25', '40000000-0000-0000-0000-000000000002', '60000000-0000-0000-0000-000000000001',
      'folded')$$,
  'and keep its own copy of the evidence');
select throws_ok(
  $$insert into public.rules (scope, scope_id, ingredient_id, comes_from, evidence_kind,
      evidence_date, brand_rule_id, added_by)
    values ('product', '00046100019962', 'enzymes', '{slaughter}', 'manufacturer_statement',
      '2026-11-25', '60000000-0000-0000-0000-0000000000ff', 'approved')$$,
  '23503', null, 'a member''s brand rule exists');
select throws_ok(
  $$update public.rules set comes_from = '{plant}'
    where id = '30000000-0000-0000-0000-000000000001'$$,
  '23514', null, 'a member can''t come to say something else');

-- Folding a product rule in only sets brand_rule_id and added_by, and phones get the same rules.
insert into answers select 'before', public.release_rules();
select lives_ok(
  $$update public.rules
    set brand_rule_id = '60000000-0000-0000-0000-000000000001', added_by = 'folded'
    where id = '30000000-0000-0000-0000-000000000002'$$,
  'a product rule that says the same is folded in');
select is(public.release_rules(), (select answer from answers where name = 'before'),
  'and the rules phones get are the same');
select lives_ok(
  $$update public.rules set status = 'retired' where id = '30000000-0000-0000-0000-000000000001'$$,
  'a member can be retired');

select * from finish();
rollback;
