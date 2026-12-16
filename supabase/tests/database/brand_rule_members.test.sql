-- A brand rule's members (build plan step 5.6b): writing a brand rule, storing its products as drafts
-- and making them active together, adding an exception, checking a member again, and retiring one or
-- all, with what each checks, refuses and logs. Who may call them is in admin.test.sql. Run with
-- `npx supabase test db`, which needs a local database; CI runs it on every pull request.
begin;

create extension if not exists pgtap with schema extensions;

select plan(148);

-- The owner, and someone else with a real account.

insert into auth.users (id, aud, role, is_anonymous) values
  ('00000000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', false),
  ('00000000-0000-0000-0000-000000000002', 'authenticated', 'authenticated', false),
  ('00000000-0000-0000-0000-00000000000a', 'authenticated', 'authenticated', true);
insert into public.admins (user_id) values ('00000000-0000-0000-0000-000000000001');

-- Enzymes and the cheese they're in, and a published release.

insert into public.source_categories (id, label, position) values
  ('slaughter', 'Meat, fish & slaughter by-products', 0),
  ('fermentation_additive', 'Purified additives made by fermentation', 1),
  ('plant', 'Plants', 2);
insert into public.ingredient_groups (id, label, position) values ('dairy', 'Dairy', 0);
insert into public.ingredients (id, name, group_id, always_contains, may_come_from, position) values
  ('enzymes', 'Enzymes', 'dairy', '{}', '{slaughter,fermentation_additive,plant}', 0),
  ('cheese', 'Cheese', 'dairy', '{}', '{slaughter,fermentation_additive}', 1);
insert into public.knowledge_base_releases (version, format, release, ingredients, rules)
  values ('release-1', 1, '{}', 2, 0);

-- A brand's cheeses (P1 to P10), each with a list, and another brand's.

insert into public.products (id, barcode, name, brand_name, brand_owner) values
  ('10000000-0000-0000-0000-000000000001', '00046100000011', 'Medium Asiago', 'SARGENTO', 'Sargento Foods Inc'),
  ('10000000-0000-0000-0000-000000000002', '00046100000028', 'Sharp Provolone', 'SARGENTO', 'Sargento Foods Inc'),
  ('10000000-0000-0000-0000-000000000003', '00046100000035', 'Swiss Slices', 'SARGENTO', 'Sargento Foods Inc'),
  ('10000000-0000-0000-0000-000000000004', '00046100000042', 'Mozzarella', 'SARGENTO', 'Sargento Foods Inc'),
  ('10000000-0000-0000-0000-000000000006', '00046100000066', 'Cheddar', 'SARGENTO', 'Sargento Foods Inc'),
  ('10000000-0000-0000-0000-000000000007', '00046100000073', 'Colby Jack', 'SARGENTO', 'Sargento Foods Inc'),
  ('10000000-0000-0000-0000-000000000008', '00046100000080', 'Pepper Jack', 'SARGENTO', 'Sargento Foods Inc'),
  ('10000000-0000-0000-0000-000000000009', '00046100000097', 'Gouda', 'SARGENTO', 'Sargento Foods Inc'),
  ('10000000-0000-0000-0000-000000000010', '00046100000103', 'Havarti', 'SARGENTO', 'Sargento Foods Inc'),
  ('10000000-0000-0000-0000-000000000013', '00046100000134', 'Provolone', 'SARGENTO', 'Sargento Foods Inc'),
  ('10000000-0000-0000-0000-000000000014', '00046100000141', 'Muenster', 'SARGENTO', 'Sargento Foods Inc'),
  ('10000000-0000-0000-0000-000000000015', '00046100000158', 'Feta', 'SARGENTO', 'Sargento Foods Inc'),
  ('10000000-0000-0000-0000-000000000016', '00046100000165', 'Brie', 'SARGENTO', 'Sargento Foods Inc'),
  ('10000000-0000-0000-0000-000000000017', '00046100000172', 'Edam', 'SARGENTO', 'Sargento Foods Inc'),
  ('10000000-0000-0000-0000-000000000018', '00046100000189', 'Fontina', 'SARGENTO', 'Sargento Foods Inc'),
  -- Its brand ends in a tab and a no-break space, which the engine trims as it trims spaces.
  ('10000000-0000-0000-0000-000000000019', '00046100000196', 'Asiago', E'SARGENTO\t\u00a0', 'Sargento Foods Inc'),
  ('10000000-0000-0000-0000-000000000011', '00099900000011', 'Swiss', 'OTHER', 'Other Foods'),
  -- A product whose USDA entry has no brand: Open Food Facts' counts.
  ('10000000-0000-0000-0000-000000000012', '00046100000127', 'Parmesan', null, null);
insert into public.ingredient_snapshots (product_id, source, source_date, raw_text, fingerprint)
select p.id, 'usda', '2026-04-01', 'PASTEURIZED MILK, CHEESE CULTURE, SALT, ENZYMES.',
  'print-' || right(p.barcode, 3)
from public.products p;
insert into public.off_products (barcode, code, name, brands, ingredients_text, fingerprint, last_modified) values
  ('00046100000059', '046100000059', 'Romano', 'Sargento', 'MILK, ENZYMES', 'off-059', now()),
  ('00046100000127', '046100000127', 'Parmesan', 'Kraft, Sargento', 'MILK, ENZYMES', 'off-127', now()),
  -- Its USDA entry names another brand, so Open Food Facts' doesn't count.
  ('00099900000011', '099900000011', 'Swiss', 'Sargento', 'MILK, ENZYMES', 'off-011', now());

-- A product rule written by hand for P3's enzymes.
insert into public.evidence (id, kind, note, evidence_date) values
  ('40000000-0000-0000-0000-000000000001', 'manufacturer_statement', 'They wrote back.', '2026-11-25');
insert into public.rules
  (id, scope, scope_id, ingredient_id, comes_from, evidence_kind, evidence_date, evidence_id,
   status, verified_at)
values
  ('30000000-0000-0000-0000-000000000003', 'product', '00046100000035', 'enzymes', '{slaughter}',
   'manufacturer_statement', '2026-11-25', '40000000-0000-0000-0000-000000000001', 'active', now());
insert into public.rule_labels (rule_id, barcode, fingerprint)
  values ('30000000-0000-0000-0000-000000000003', '00046100000035', 'print-035');

create temporary table answers (name text, answer jsonb);
grant all on table answers to service_role, authenticated;

-- What admin-review sends, changed one thing at a time.

create function pg_temp.write(
  request uuid default '70000000-0000-0000-0000-000000000001',
  rule jsonb default '{}',
  evidence jsonb default '{}',
  reviewer uuid default '00000000-0000-0000-0000-000000000001')
returns jsonb language sql as $$
  select public.store_brand_rule(reviewer, request,
    '{"name": "Sargento", "brand_texts": ["sargento"], "brand_owners": ["sargento foods inc"],
      "ingredient": "enzymes", "within": null, "comes_from": ["slaughter"]}'::jsonb || rule,
    '{"kind": "manufacturer_statement", "date": "2026-11-25", "link": null,
      "note": "Their consumer team: the enzymes in all their cheeses are from calves."}'::jsonb
      || evidence,
    '[{"words": "Reserve", "why": "evidence", "note": "The reply names it."},
      {"barcode": "00046100000066", "why": "look_alike", "note": "Not theirs."}]');
$$;

create function pg_temp.brand_rule() returns uuid language sql as $$
  select (answer ->> 'brand_rule_id')::uuid from answers where name = 'written';
$$;

-- A product as judged: its list's fingerprint, its key, the ingredients on its list.
create function pg_temp.member(barcode text, key text default 'aaaaaaaaaaaaaaaa')
returns jsonb language sql as $$
  select jsonb_build_object('barcode', barcode, 'fingerprint', 'print-' || right(barcode, 3),
    'key', key, 'ingredients', '["enzymes", "cheese"]'::jsonb,
    'details', '{"statement": "The enzymes come only from slaughter."}'::jsonb);
$$;

-- The brand rule's exceptions, as admin-review reads them.
create function pg_temp.exceptions() returns jsonb language sql as $$
  select coalesce(jsonb_agg(x.id), '[]') from public.brand_rule_exceptions x
  where x.brand_rule_id = pg_temp.brand_rule();
$$;

create function pg_temp.batch(
  members jsonb,
  left_out jsonb default '[]',
  checked jsonb default '{}',
  reviewer uuid default '00000000-0000-0000-0000-000000000001',
  dropped jsonb default '[]')
returns jsonb language sql as $$
  select public.store_brand_rule_members(reviewer, pg_temp.brand_rule(),
    jsonb_build_object('format', 1, 'release', 'release-1',
      'ingredients', '["cheese", "enzymes"]'::jsonb,
      'rules_state', public.rules_state('{cheese,enzymes}')) || checked,
    members, pg_temp.exceptions(), left_out, dropped);
$$;

create function pg_temp.outcomes(answer jsonb) returns jsonb language sql as $$
  select jsonb_object_agg(p ->> 'barcode', p ->> 'outcome')
  from jsonb_array_elements(answer -> 'products') p;
$$;

-- The drafts as admin-review reads them.
create function pg_temp.drafts() returns jsonb language sql as $$
  select coalesce(jsonb_agg(jsonb_build_object('rule_id', d.rule_id, 'key', d.key)), '[]')
  from public.brand_rule_drafts d where d.brand_rule_id = pg_temp.brand_rule();
$$;

create function pg_temp.activate(
  request uuid,
  drafts jsonb default null,
  not_taken_in jsonb default '[]',
  release_format integer default 1,
  reviewer uuid default '00000000-0000-0000-0000-000000000001',
  exceptions jsonb default null)
returns jsonb language sql as $$
  select public.activate_brand_rule_members(reviewer, pg_temp.brand_rule(), request, release_format,
    coalesce(drafts, pg_temp.drafts()), not_taken_in, coalesce(exceptions, pg_temp.exceptions()),
    ' All of them. ', '{"page": "brand rule"}');
$$;

create function pg_temp.rule_of(code text) returns uuid language sql as $$
  select r.id from public.rules r
  where r.scope_id = code and r.brand_rule_id = pg_temp.brand_rule()
  order by r.created_at desc limit 1;
$$;

create function pg_temp.recheck_member(
  rule uuid,
  request uuid,
  fingerprint text,
  reviewer uuid default '00000000-0000-0000-0000-000000000001')
returns jsonb language sql as $$
  select public.recheck_member(reviewer, rule, request,
    jsonb_build_object('fingerprint', fingerprint, 'format', 1, 'release', 'release-1',
      'ingredients', '["cheese", "enzymes"]'::jsonb,
      'rules_state', public.rules_state('{cheese,enzymes}')),
    'Same maker.', '{"statements": ["The enzymes come only from slaughter."]}');
$$;

create function pg_temp.except_(
  request uuid,
  item jsonb,
  retire jsonb,
  members jsonb default null)
returns jsonb language sql as $$
  select public.add_brand_rule_exception('00000000-0000-0000-0000-000000000001',
    pg_temp.brand_rule(), request, item, retire,
    coalesce(members, (select jsonb_agg(r.id) from public.rules r
      where r.brand_rule_id = pg_temp.brand_rule() and r.status = 'active')),
    'From the maker''s list.');
$$;

-- 0. Who reads and writes the drafts: nobody but the database owner, and the service role reads

select ok((select c.relrowsecurity from pg_catalog.pg_class c
  where c.oid = 'public.brand_rule_drafts'::regclass), 'the drafts have row-level security');
select is(has_function_privilege(r, 'public.brand_rule_keeps_its_members_in_step()', 'execute'),
  false, r || ' can''t run the trigger that keeps a brand rule''s products in step')
  from unnest('{anon,authenticated,service_role}'::text[]) r;

create temporary table draft_writes (statement text);
insert into draft_writes values
  ($$insert into public.brand_rule_drafts
      (rule_id, brand_rule_id, barcode, key, release, ingredients, rules_state)
    values ('30000000-0000-0000-0000-000000000003', '60000000-0000-0000-0000-000000000001',
      '00046100000035', 'aaaaaaaaaaaaaaaa', 'release-1', '{}', 'x')$$),
  ($$update public.brand_rule_drafts set key = 'bbbbbbbbbbbbbbbb'$$),
  ($$delete from public.brand_rule_drafts$$);
grant select on table draft_writes to anon, authenticated, service_role;

set local role anon;
select throws_ok('select * from public.brand_rule_drafts', '42501', null,
  'without a session, the drafts can''t be read');
select throws_ok(statement, '42501', null, 'or written: ' || left(statement, 30)) from draft_writes;
set local role authenticated;
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-00000000000a", "role": "authenticated", "is_anonymous": true}';
select throws_ok('select * from public.brand_rule_drafts', '42501', null,
  'a shopper can''t read them');
select throws_ok(statement, '42501', null, 'or write them: ' || left(statement, 30))
  from draft_writes;
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-000000000001", "role": "authenticated", "is_anonymous": false}';
select throws_ok('select * from public.brand_rule_drafts', '42501', null,
  'nor can the owner''s session, but through the functions');
reset role;
set local role service_role;
set local request.jwt.claims to '{"role": "service_role"}';
select lives_ok('select * from public.brand_rule_drafts', 'the service role reads them');
select throws_ok(statement, '42501', null, 'and writes none: ' || left(statement, 30))
  from draft_writes;
reset role;

set local role service_role;
set local request.jwt.claims to '{"role": "service_role"}';

-- 1. Writing a brand rule, as a draft

select throws_ok($$select pg_temp.write(reviewer => '00000000-0000-0000-0000-000000000002')$$,
  '42501', 'Only the owner can do this.', 'only the owner writes a brand rule');
select throws_ok($$select pg_temp.write(request => null)$$, '22023', null, 'with a request id');
select throws_ok($$select pg_temp.write(evidence => '{"kind": "label_qualifier"}')$$, '22023',
  'Only a maker''s statement or a certification can make a brand rule.',
  'on a maker''s statement or a certification');
select throws_ok($$select pg_temp.write(evidence => '{"note": null}')$$, '22023', null,
  'with a link or a note');
select throws_ok(
  $$select pg_temp.write(evidence => jsonb_build_object('date', current_date + 1))$$, '22023', null,
  'dated, not in the future');
select throws_ok($$select pg_temp.write(rule => '{"brand_texts": ["Sargento"]}')$$, '22023', null,
  'with its names in lower case');
select throws_ok($$select pg_temp.write(rule => '{"brand_texts": []}')$$, '22023', null,
  'and at least one');
select throws_ok($$select pg_temp.write(rule => '{"comes_from": ["dairy"]}')$$, '22023', null,
  'from places the ingredient can come from');
select throws_ok($$select pg_temp.write(rule => '{"ingredient": "gold"}')$$, '22023', null,
  'about an ingredient we have');

insert into answers values ('written', pg_temp.write());
select is((select answer - 'brand_rule_id' from answers where name = 'written'),
  '{"status": "draft", "repeat": false}'::jsonb, 'a good one is stored as a draft');
select is(
  (select row(b.name, b.brand_texts, b.brand_owners, b.status, b.approved_by, b.approved_at, e.kind,
     e.note, e.evidence_date, e.submitted_by)::text
   from public.brand_rules b join public.evidence e on e.id = b.evidence_id
   where b.id = pg_temp.brand_rule()),
  row('Sargento'::text, '{sargento}'::text[], '{"sargento foods inc"}'::text[], 'draft'::text,
    '00000000-0000-0000-0000-000000000001'::uuid, null::timestamptz,
    'manufacturer_statement'::text,
    'Their consumer team: the enzymes in all their cheeses are from calves.'::text,
    '2026-11-25'::date, '00000000-0000-0000-0000-000000000001'::uuid)::text,
  'with the names and makers it takes in, and its evidence as a new row');
select is(
  (select jsonb_agg(jsonb_build_array(x.barcode, x.words, x.why) order by x.why)
   from public.brand_rule_exceptions x where x.brand_rule_id = pg_temp.brand_rule()),
  '[[null, "Reserve", "evidence"], ["00046100000066", null, "look_alike"]]'::jsonb,
  'and its exceptions');
select is(pg_temp.write() -> 'repeat', 'true'::jsonb, 'the same request again stores nothing');
select is((pg_temp.write() ->> 'brand_rule_id')::uuid, pg_temp.brand_rule(), 'and answers the same');
select throws_ok($$select pg_temp.write(rule => '{"name": "Sargento cheeses"}')$$, 'PT409', null,
  'the same request with something else in it says it''s stored');
select throws_ok($$select pg_temp.write(evidence => '{"note": "Something else."}')$$, 'PT409', null,
  'evidence included');
select is((select count(*) from public.brand_rules), 1::bigint, 'one brand rule, however often');

-- 2. Its products, as drafts, a batch at a time

select throws_ok(
  $$select pg_temp.batch(jsonb_build_array(pg_temp.member('00046100000011')),
      reviewer => '00000000-0000-0000-0000-000000000002')$$,
  '42501', 'Only the owner can do this.', 'only the owner stores products');
select throws_ok(
  $$select pg_temp.batch(jsonb_build_array(pg_temp.member('00046100000011')),
      checked => '{"release": "release-0"}')$$,
  'PT409', null, 'judged with the release phones have');
select throws_ok(
  $$select pg_temp.batch(jsonb_build_array(pg_temp.member('00046100000011')),
      checked => '{"rules_state": "x"}')$$,
  'PT409', null, 'and the rules as they are');
select throws_ok(
  $$select pg_temp.batch(jsonb_build_array(pg_temp.member('00046100000011'),
      pg_temp.member('00046100000011')))$$,
  '22023', null, 'each product once');
select throws_ok(
  $$select pg_temp.batch(jsonb_build_array(pg_temp.member('00046100000011', 'nope')))$$,
  '22023', null, 'with what the owner saw');
select throws_ok(
  $$select pg_temp.batch(jsonb_build_array(pg_temp.member('00046100000011')
      || '{"ingredients": ["gold"]}'))$$,
  '22023', null, 'and the ingredients on its list among those judged with');
select throws_ok(
  $$select pg_temp.batch((select jsonb_agg(pg_temp.member(lpad(n::text, 14, '0')))
      from generate_series(1, 101) n))$$,
  '22023', null, 'at most 100 at a time');
select is((select count(*) from public.rules where brand_rule_id is not null), 0::bigint,
  'none of those stored anything');

insert into answers values ('batch', pg_temp.batch(jsonb_build_array(
  pg_temp.member('00046100000011'),
  pg_temp.member('00046100000028'),
  pg_temp.member('00046100000035'),
  pg_temp.member('00046100000042') || '{"fingerprint": "print-old"}',
  pg_temp.member('00046100000066'),
  pg_temp.member('00046100000080'),
  pg_temp.member('00046100000097'),
  pg_temp.member('00046100000103')),
  '["00046100000073"]'));
select is(pg_temp.outcomes((select answer from answers where name = 'batch')),
  '{"00046100000011": "stored", "00046100000028": "stored", "00046100000035": "has_rule",
    "00046100000042": "changed", "00046100000066": "exception", "00046100000080": "stored",
    "00046100000097": "stored", "00046100000103": "stored"}'::jsonb,
  'a batch stores those it can, and says why it didn''t store the others');
select is(
  (select (to_jsonb(r) - '{id,created_at,updated_at,brand_rule_id,evidence_id}'::text[])
   from public.rules r where r.id = pg_temp.rule_of('00046100000011')),
  '{"scope": "product", "scope_id": "00046100000011", "market": "US", "ingredient_id": "enzymes",
    "within_ingredient_id": null, "comes_from": ["slaughter"], "uses_all": false,
    "evidence_kind": "manufacturer_statement", "evidence_date": "2026-11-25", "status": "draft",
    "verified_by": "00000000-0000-0000-0000-000000000001", "verified_at": null,
    "submission_id": null, "added_by": "approved"}'::jsonb,
  'each is a draft of a rule for its product, as the brand rule says it');
select is(
  (select r.evidence_id from public.rules r where r.id = pg_temp.rule_of('00046100000011')),
  (select b.evidence_id from public.brand_rules b where b.id = pg_temp.brand_rule()),
  'on the brand rule''s evidence');
select is(
  (select row(l.fingerprint, l.list_text)::text from public.rule_labels l
   where l.rule_id = pg_temp.rule_of('00046100000011')),
  row('print-011'::text, 'PASTEURIZED MILK, CHEESE CULTURE, SALT, ENZYMES.'::text)::text,
  'checked against its own list');
select is(
  (select row(d.key, d.release, d.ingredients, d.rules_state = public.rules_state('{cheese,enzymes}'),
     d.details ->> 'statement', d.details #>> '{list,source}')::text
   from public.brand_rule_drafts d where d.rule_id = pg_temp.rule_of('00046100000011')),
  row('aaaaaaaaaaaaaaaa'::text, 'release-1'::text, '{cheese,enzymes}'::text[], true,
    'The enzymes come only from slaughter.'::text, 'usda'::text)::text,
  'keeping what it was judged with, and what it says');
select is(
  (select jsonb_agg(x.why) from public.brand_rule_exceptions x
   where x.brand_rule_id = pg_temp.brand_rule() and x.barcode = '00046100000073'),
  '["left_out"]'::jsonb, 'a product not ticked is left out');
reset role;
select is(jsonb_array_length(public.release_rules()), 1, 'drafts don''t reach phones');
set local role service_role;

insert into answers values ('again', pg_temp.batch(jsonb_build_array(
  pg_temp.member('00046100000011', 'bbbbbbbbbbbbbbbb'))));
select is(pg_temp.outcomes((select answer from answers where name = 'again')),
  '{"00046100000011": "again"}'::jsonb, 'a product sent again is judged again');
select is(
  (select count(*) from public.rules r where r.scope_id = '00046100000011'), 1::bigint,
  'and stored once');
select is(
  (select d.key from public.brand_rule_drafts d where d.rule_id = pg_temp.rule_of('00046100000011')),
  'bbbbbbbbbbbbbbbb', 'with what it was judged with now');

-- 3. Making them active, together

-- What changes meanwhile: P2's list, and P8 the engine no longer takes in.
reset role;
-- As an import changes a list: in place.
update public.ingredient_snapshots
set source_date = '2026-10-01', raw_text = 'PASTEURIZED MILK, CHEESE CULTURE, SALT, MICROBIAL ENZYMES.',
  fingerprint = 'print-028b'
where product_id = '10000000-0000-0000-0000-000000000002' and source = 'usda';
set local role service_role;

select throws_ok(
  $$select pg_temp.activate('70000000-0000-0000-0000-000000000010',
      reviewer => '00000000-0000-0000-0000-000000000002')$$,
  '42501', 'Only the owner can do this.', 'only the owner makes them active');
select throws_ok($$select pg_temp.activate(null)$$, '22023', null, 'with a request id');
select throws_ok(
  $$select pg_temp.activate('70000000-0000-0000-0000-000000000010',
      pg_temp.drafts() - 0)$$,
  'PT409', null, 'all of the drafts the owner confirmed, and no others');
select throws_ok(
  $$select pg_temp.activate('70000000-0000-0000-0000-000000000010',
      (select jsonb_agg(d || '{"key": "cccccccccccccccc"}') from jsonb_array_elements(pg_temp.drafts()) d))$$,
  'PT409', null, 'each as the owner saw it');

-- A rule for the same ingredient in another product, approved meanwhile.
reset role;
insert into public.rules
  (id, scope, scope_id, ingredient_id, comes_from, evidence_kind, evidence_date, evidence_id,
   status, verified_at)
values
  ('30000000-0000-0000-0000-000000000099', 'product', '00099900000011', 'enzymes', '{plant}',
   'manufacturer_statement', '2026-11-25', '40000000-0000-0000-0000-000000000001', 'active', now());
set local role service_role;
select throws_ok($$select pg_temp.activate('70000000-0000-0000-0000-000000000010')$$, 'PT409',
  'A rule for some of them has changed since they were checked. Check them again.',
  'not when a rule they were judged with has changed');
reset role;
update public.rules set status = 'retired' where id = '30000000-0000-0000-0000-000000000099';
delete from public.rules where id = '30000000-0000-0000-0000-000000000099';
insert into public.knowledge_base_releases (version, format, release, ingredients, rules, published_at)
  values ('release-2', 1, '{}', 2, 0, now() + interval '1 second');
set local role service_role;
select throws_ok($$select pg_temp.activate('70000000-0000-0000-0000-000000000010')$$, 'PT409',
  'The ingredient database was published again since some were checked. Check them again.',
  'or the ingredient database was published again');
reset role;
delete from public.knowledge_base_releases where version = 'release-2';
set local role service_role;
select is((select status from public.brand_rules where id = pg_temp.brand_rule()), 'draft',
  'none of those made anything active');

insert into answers values ('active', pg_temp.activate('70000000-0000-0000-0000-000000000010',
  not_taken_in => jsonb_build_array(jsonb_build_object(
    'rule_id', pg_temp.rule_of('00046100000080'), 'why', 'maker'))));
select is(
  (select row(answer ->> 'status', answer -> 'repeat', jsonb_array_length(answer -> 'rule_ids'),
     answer -> 'refused')::text from answers where name = 'active'),
  row('active'::text, 'false'::jsonb, 3,
    '[{"why": "changed", "barcode": "00046100000028"}, {"why": "maker", "barcode": "00046100000080"}]'::jsonb)::text,
  'the drafts become active, apart from those whose list changed or that it doesn''t take in now');
select is(
  (select row(status, approved_by, approved_at is not null)::text
   from public.brand_rules where id = pg_temp.brand_rule()),
  row('active'::text, '00000000-0000-0000-0000-000000000001'::uuid, true)::text,
  'the brand rule is active, approved by the owner');
select is(
  (select jsonb_object_agg(r.scope_id, r.status) from public.rules r
   where r.brand_rule_id = pg_temp.brand_rule()),
  '{"00046100000011": "active", "00046100000097": "active", "00046100000103": "active"}'::jsonb,
  'those it left out aren''t kept');
select is(
  (select count(*) from public.rules r
   where r.brand_rule_id = pg_temp.brand_rule() and r.verified_at is null), 0::bigint,
  'each is verified now');
select is((select count(*) from public.brand_rule_drafts), 0::bigint, 'no drafts are left');
select is(
  (select row(a.action, a.admin_id, a.note, a.details ->> 'page',
     jsonb_array_length(a.details -> 'members'), jsonb_array_length(a.details -> 'refused'),
     a.details #>> '{brand_rule,name}', jsonb_array_length(a.details #> '{brand_rule,exceptions}'),
     a.details #>> '{brand_rule,evidence,note}', a.details ->> 'release')::text
   from public.admin_actions a where a.brand_rule_id = pg_temp.brand_rule()),
  row('write_brand_rule'::text, '00000000-0000-0000-0000-000000000001'::uuid, 'All of them.'::text,
    'brand rule'::text, 3, 2, 'Sargento'::text, 3,
    'Their consumer team: the enzymes in all their cheeses are from calves.'::text,
    'release-1'::text)::text,
  'it''s logged once, with what the brand rule says, every product it covers and those it doesn''t');
select is(
  (select m - '{rule_id,list}'::text[] from public.admin_actions a,
     jsonb_array_elements(a.details -> 'members') m
   where a.brand_rule_id = pg_temp.brand_rule() and m ->> 'barcode' = '00046100000011'),
  '{"barcode": "00046100000011", "statement": "The enzymes come only from slaughter."}'::jsonb,
  'each with what it says');
select is(pg_temp.activate('70000000-0000-0000-0000-000000000010') -> 'repeat', 'true'::jsonb,
  'the same request again does nothing');
select is(pg_temp.activate('70000000-0000-0000-0000-000000000010') -> 'rule_ids',
  (select answer -> 'rule_ids' from answers where name = 'active'), 'and answers the same');
reset role;
select is(jsonb_array_length(public.release_rules()), 4, 'its products reach phones');
select ok(
  not exists (select from jsonb_array_elements(public.release_rules()) r
    where r ? 'brand_rule_id' or r ? 'added_by'),
  'as product rules, without their brand rule');
set local role service_role;
select throws_ok($$select pg_temp.activate('70000000-0000-0000-0000-000000000011')$$, '22023',
  'There are no products to make active.', 'with no drafts there''s nothing to make active');

-- 4. More products for a brand rule in use

select throws_ok(
  $$select pg_temp.batch('[]', '["00046100000042"]')$$, '22023', null,
  'a product is left out of one in use with an exception instead');
insert into answers values ('more', pg_temp.batch(jsonb_build_array(
  pg_temp.member('00046100000011'),
  pg_temp.member('00046100000028') || '{"fingerprint": "print-028b"}')));
select is(pg_temp.outcomes((select answer from answers where name = 'more')),
  '{"00046100000011": "member", "00046100000028": "stored"}'::jsonb,
  'a member is one already, and a product with a changed list is stored with it');
select is(
  pg_temp.activate('70000000-0000-0000-0000-000000000012') -> 'rule_ids',
  jsonb_build_array(pg_temp.rule_of('00046100000028')), 'adding it makes it active');
select is(
  (select a.action from public.admin_actions a
   where a.request_id = '70000000-0000-0000-0000-000000000012'),
  'add_members', 'logged as adding products');

-- 4b. A draft never stands in the way of the others

-- Two drafts, and then a rule of its own for one of them, approved meanwhile: the rules both were
-- judged with have changed.
select is(pg_temp.outcomes(pg_temp.batch(jsonb_build_array(
    pg_temp.member('00046100000134'), pg_temp.member('00046100000141')))),
  '{"00046100000134": "stored", "00046100000141": "stored"}'::jsonb, 'two products waiting');
reset role;
insert into public.rules
  (id, scope, scope_id, ingredient_id, comes_from, evidence_kind, evidence_date, evidence_id,
   status, verified_at)
values
  ('30000000-0000-0000-0000-000000000134', 'product', '00046100000134', 'enzymes', '{slaughter}',
   'manufacturer_statement', '2026-11-25', '40000000-0000-0000-0000-000000000001', 'active', now());
set local role service_role;
select throws_ok($$select pg_temp.activate('70000000-0000-0000-0000-000000000040')$$, 'PT409',
  'A rule for some of them has changed since they were checked. Check them again.',
  'one judged with rules that have changed since isn''t made active');
reset role;
set local role authenticated;
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-000000000001", "role": "authenticated", "is_anonymous": false}';
select is(
  (select jsonb_agg(d ->> 'barcode') from jsonb_array_elements(
     public.admin_brand_rule_drafts(pg_temp.brand_rule(), 1)) d),
  '["00046100000134", "00046100000141"]'::jsonb,
  'the owner''s page lists the drafts, to carry on where it stopped');
reset role;
set local role service_role;
set local request.jwt.claims to '{"role": "service_role"}';
select is(pg_temp.outcomes(pg_temp.batch(jsonb_build_array(
    pg_temp.member('00046100000134'), pg_temp.member('00046100000141')))),
  '{"00046100000134": "has_rule", "00046100000141": "again"}'::jsonb,
  'sent again, one has a rule of its own now, and the other is judged again');
select is(
  (select jsonb_agg(d.barcode) from public.brand_rule_drafts d
   where d.brand_rule_id = pg_temp.brand_rule()),
  '["00046100000141"]'::jsonb, 'and the draft of the one it didn''t store is gone');
select is(
  pg_temp.activate('70000000-0000-0000-0000-000000000040') - '{brand_rule_id,status,repeat}'::text[],
  jsonb_build_object('rule_ids', jsonb_build_array(pg_temp.rule_of('00046100000141')),
    'refused', '[]'::jsonb),
  'then the other is made active');

-- One with an exception after it was stored, and another with a rule of its own: each is left out,
-- whatever the rules, and nothing else is in the way.
select is(pg_temp.outcomes(pg_temp.batch(jsonb_build_array(
    pg_temp.member('00046100000158'), pg_temp.member('00046100000165')))),
  '{"00046100000158": "stored", "00046100000165": "stored"}'::jsonb, 'two more waiting');
insert into answers values ('exceptions before', pg_temp.exceptions());
reset role;
insert into public.brand_rule_exceptions (brand_rule_id, barcode, why, note)
  values (pg_temp.brand_rule(), '00046100000158', 'evidence', 'Their reply names it.');
insert into public.rules
  (id, scope, scope_id, ingredient_id, comes_from, evidence_kind, evidence_date, evidence_id,
   status, verified_at)
values
  ('30000000-0000-0000-0000-000000000165', 'product', '00046100000165', 'enzymes', '{plant}',
   'manufacturer_statement', '2026-11-25', '40000000-0000-0000-0000-000000000001', 'active', now());
set local role service_role;
select throws_ok(
  $$select pg_temp.activate('70000000-0000-0000-0000-000000000041',
      exceptions => (select answer from answers where name = 'exceptions before'))$$,
  'PT409', null, 'not with the exceptions as they were before one was added');
select is(
  pg_temp.activate('70000000-0000-0000-0000-000000000041') - '{brand_rule_id,status,repeat}'::text[],
  '{"rule_ids": [], "refused": [{"barcode": "00046100000158", "why": "exception"},
    {"barcode": "00046100000165", "why": "has_rule"}]}'::jsonb,
  'each is left out, the rules changed for that one notwithstanding');
select is(
  (select count(*) from public.rules r
   where r.brand_rule_id = pg_temp.brand_rule() and r.scope_id in ('00046100000158', '00046100000165')),
  0::bigint, 'and nothing of them is kept');

-- One whose brand id changed after it was stored: the rules that cover it could be others.
select is(pg_temp.outcomes(pg_temp.batch(jsonb_build_array(pg_temp.member('00046100000189')))),
  '{"00046100000189": "stored"}'::jsonb, 'one more waiting');
reset role;
insert into public.brands (id, name) values ('11000000-0000-0000-0000-000000000001', 'Sargento');
update public.products set brand_id = '11000000-0000-0000-0000-000000000001'
  where barcode = '00046100000189';
set local role service_role;
select is(
  pg_temp.activate('70000000-0000-0000-0000-000000000042') -> 'refused',
  '[{"barcode": "00046100000189", "why": "changed"}]'::jsonb,
  'it''s left out');
select is(pg_temp.outcomes(pg_temp.batch(jsonb_build_array(pg_temp.member('00046100000189')))),
  '{"00046100000189": "changed"}'::jsonb, 'and a batch judged with its old ids doesn''t store it');

-- Drafts the owner left: dropped from the page, or by a batch that didn't ready them.
select is(pg_temp.outcomes(pg_temp.batch(jsonb_build_array(pg_temp.member('00046100000172')))),
  '{"00046100000172": "stored"}'::jsonb, 'a product left waiting');
select is(
  pg_temp.outcomes(pg_temp.batch('[]', dropped => '["00046100000172"]')), null,
  'a batch that names it as not ready this time stores nothing');
select is(
  (select count(*) from public.brand_rule_drafts d where d.brand_rule_id = pg_temp.brand_rule()),
  0::bigint, 'and drops its draft');
select is(pg_temp.outcomes(pg_temp.batch(jsonb_build_array(pg_temp.member('00046100000172')))),
  '{"00046100000172": "stored"}'::jsonb, 'left waiting again');
reset role;
set local role authenticated;
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-000000000001", "role": "authenticated", "is_anonymous": false}';
select is(public.admin_drop_brand_rule_drafts(pg_temp.brand_rule()), 1,
  'the owner drops the drafts left from a run that stopped');
reset role;
select is(
  (select row(a.action, a.details ->> 'barcodes')::text from public.admin_actions a
   where a.action = 'drop_drafts'),
  row('drop_drafts'::text, '["00046100000172"]'::text)::text, 'logged');
set local role service_role;
set local request.jwt.claims to '{"role": "service_role"}';
select throws_ok($$select pg_temp.activate('70000000-0000-0000-0000-000000000043')$$, '22023',
  'There are no products to make active.', 'and nothing is left to make active');

-- 5. A member's status follows its brand rule's

reset role;
select throws_ok(
  $$update public.brand_rules set status = 'draft' where id = pg_temp.brand_rule()$$,
  '23514', 'A brand rule''s products count only while the brand rule does.',
  'a brand rule with active products can''t go back to a draft');
select throws_ok(
  $$update public.brand_rules set status = 'retired' where id = pg_temp.brand_rule()$$,
  '23514', null, 'or be retired without them');
insert into public.brand_rules
  (id, name, brand_texts, ingredient_id, comes_from, evidence_id, evidence_kind, evidence_date)
values
  ('60000000-0000-0000-0000-000000000009', 'Draft', '{draft}', 'enzymes', '{slaughter}',
   '40000000-0000-0000-0000-000000000001', 'manufacturer_statement', '2026-11-25');
select throws_ok(
  $$insert into public.rules (scope, scope_id, ingredient_id, comes_from, evidence_kind,
      evidence_date, status, verified_at, brand_rule_id, added_by)
    values ('product', '00046100000042', 'enzymes', '{slaughter}', 'manufacturer_statement',
      '2026-11-25', 'active', now(), '60000000-0000-0000-0000-000000000009', 'approved')$$,
  '23514', 'A brand rule''s product rule counts only while its brand rule does.',
  'a draft brand rule''s product isn''t active');
set local role service_role;

-- 6. A member is checked again with its brand rule's evidence, and only that way


reset role;
update public.ingredient_snapshots
set source_date = '2026-10-01', raw_text = 'PASTEURIZED MILK, CHEESE CULTURES, SALT, ENZYMES.',
  fingerprint = 'print-011b'
where product_id = '10000000-0000-0000-0000-000000000001' and source = 'usda';
set local role service_role;

select throws_ok(
  $$select public.recheck_rule('00000000-0000-0000-0000-000000000001',
      pg_temp.rule_of('00046100000011'), '00046100000011', gen_random_uuid(),
      '{"kind": "manufacturer_statement", "date": "2026-12-01", "own": {"note": "New."}}',
      '{}', null, '{}')$$,
  '22023', 'It''s one of the Sargento brand rule''s products. Check it again from that brand rule, with its evidence.',
  'checking a member again as a product rule is refused, and says which brand rule it''s in');
select throws_ok(
  $$select pg_temp.recheck_member('30000000-0000-0000-0000-000000000003',
      '70000000-0000-0000-0000-000000000020', 'print-035')$$,
  '22023', null, 'a rule that isn''t a member is checked again as a product rule');
select throws_ok(
  $$select pg_temp.recheck_member(pg_temp.rule_of('00046100000011'),
      '70000000-0000-0000-0000-000000000020', 'print-011',
      reviewer => '00000000-0000-0000-0000-000000000002')$$,
  '42501', 'Only the owner can do this.', 'only the owner checks one again');
select throws_ok(
  $$select pg_temp.recheck_member(pg_temp.rule_of('00046100000011'),
      '70000000-0000-0000-0000-000000000020', 'print-011')$$,
  'PT409', null, 'against its list as it is now');
select is(
  pg_temp.recheck_member(pg_temp.rule_of('00046100000011'), '70000000-0000-0000-0000-000000000020',
    'print-011b') -> 'repeat',
  'false'::jsonb, 'a member is checked again against its new list');
select is(
  (select row(l.fingerprint, l.list_text, r.evidence_id = b.evidence_id, r.status)::text
   from public.rules r join public.rule_labels l on l.rule_id = r.id
   join public.brand_rules b on b.id = r.brand_rule_id
   where r.id = pg_temp.rule_of('00046100000011')),
  row('print-011b'::text, 'PASTEURIZED MILK, CHEESE CULTURES, SALT, ENZYMES.'::text, true,
    'active'::text)::text,
  'with the brand rule''s evidence still');
select is(
  (select row(a.action, a.brand_rule_id = pg_temp.brand_rule(), a.details #>> '{before,fingerprint}',
     a.details #>> '{list,fingerprint}')::text
   from public.admin_actions a where a.request_id = '70000000-0000-0000-0000-000000000020'),
  row('recheck_member'::text, true, 'print-011'::text, 'print-011b'::text)::text,
  'logged with the list before and after');
select is(
  pg_temp.recheck_member(pg_temp.rule_of('00046100000011'), '70000000-0000-0000-0000-000000000020',
    'print-011b') -> 'repeat',
  'true'::jsonb, 'the same request again does nothing');
select throws_ok(
  $$select public.recheck_member('00000000-0000-0000-0000-000000000001',
      pg_temp.rule_of('00046100000011'), '70000000-0000-0000-0000-000000000020', '{}',
      'Another note.', '{}')$$,
  'PT409', 'This was stored already, before you changed it. Look at it again.',
  'but sent again changed, it says it''s stored');
select throws_ok(
  $$select pg_temp.recheck_member(pg_temp.rule_of('00046100000011'),
      '70000000-0000-0000-0000-000000000021', 'print-011b')$$,
  '22023', 'The rule is already checked against this list.', 'and once is enough');

-- 7. Exceptions


select throws_ok(
  $$select pg_temp.except_('70000000-0000-0000-0000-000000000030',
      '{"words": "Havarti", "why": "evidence", "note": "Named."}',
      jsonb_build_array(pg_temp.rule_of('00046100000103')), '[]')$$,
  'PT409', null, 'an exception is added to the members the owner saw');
select throws_ok(
  $$select pg_temp.except_('70000000-0000-0000-0000-000000000030',
      '{"words": "Havarti", "why": "evidence", "note": "Named."}',
      '["30000000-0000-0000-0000-000000000003"]')$$,
  'PT409', null, 'and retires only its members');
select throws_ok(
  $$select pg_temp.except_('70000000-0000-0000-0000-000000000030',
      '{"barcode": "00046100000103", "why": "evidence", "note": "Named."}', '[]')$$,
  '22023', null, 'a member it names by barcode is retired too');
select throws_ok(
  $$select pg_temp.except_('70000000-0000-0000-0000-000000000030',
      '{"words": "Havarti", "why": "left_out", "note": "Named."}', '[]')$$,
  '22023', null, 'a product left out is named by its barcode');
insert into answers values ('excepted', pg_temp.except_('70000000-0000-0000-0000-000000000030',
  '{"words": "Havarti", "why": "evidence", "note": "Named in their reply."}',
  jsonb_build_array(pg_temp.rule_of('00046100000103'))));
select is(
  (select row(r.status, x.why, x.added_by)::text
   from public.rules r, public.brand_rule_exceptions x
   where r.id = pg_temp.rule_of('00046100000103') and x.words = 'Havarti'),
  row('retired'::text, 'evidence'::text, '00000000-0000-0000-0000-000000000001'::uuid)::text,
  'an exception retires the members it takes out');
select is(
  (select row(a.action, a.note, a.details #>> '{exception,words}',
     a.details #>> '{retired,0,barcode}')::text
   from public.admin_actions a where a.request_id = '70000000-0000-0000-0000-000000000030'),
  row('add_exception'::text, 'From the maker''s list.'::text, 'Havarti'::text,
    '00046100000103'::text)::text,
  'logged with them');
select is(
  pg_temp.except_('70000000-0000-0000-0000-000000000030',
    '{"words": "Havarti", "why": "evidence", "note": "Named in their reply."}',
    jsonb_build_array(pg_temp.rule_of('00046100000103'))) -> 'repeat',
  'true'::jsonb, 'the same request again does nothing');
select throws_ok(
  $$select pg_temp.except_('70000000-0000-0000-0000-000000000030',
      '{"words": "Havarti", "why": "evidence", "note": "Something else."}',
      jsonb_build_array(pg_temp.rule_of('00046100000103')))$$,
  'PT409', 'This was stored already, before you changed it. Look at it again.',
  'but sent again changed, it says it''s stored');
select throws_ok(
  $$select pg_temp.except_('70000000-0000-0000-0000-000000000031',
      '{"words": "havarti", "why": "evidence", "note": "Again."}', '[]')$$,
  '22023', 'That''s an exception already.', 'an exception is added once');
reset role;

-- 8. The owner's session: retiring, and taking an exception out

-- The owner's session can't read rules or exceptions directly, so their ids are kept here first.
insert into answers select 'ids', jsonb_build_object(
  'gouda', pg_temp.rule_of('00046100000097'),
  'havarti', (select x.id from public.brand_rule_exceptions x where x.words = 'Havarti'));
create function pg_temp.id(what text) returns text language sql as $$
  select answer ->> what from answers where name = 'ids';
$$;

set local role authenticated;
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-000000000001", "role": "authenticated", "is_anonymous": false}';

select throws_ok(
  format('select public.admin_retire_rule(%L, %L)', pg_temp.id('gouda'), 'Wrong.'),
  '22023', 'It''s one of the Sargento brand rule''s products. Retire it from that brand rule, so it doesn''t come back.',
  'a member isn''t retired as a product rule, and that says which brand rule it''s in');
select throws_ok(
  $$select public.admin_retire_member('30000000-0000-0000-0000-000000000003', 'Wrong.')$$,
  '22023', null, 'a product rule isn''t retired as a member');
select throws_ok(
  format('select public.admin_retire_member(%L, %L)', pg_temp.id('gouda'), ' '),
  '22023', 'Say why it''s left out.', 'retiring a member says why');
select lives_ok(
  format('select public.admin_retire_member(%L, %L)', pg_temp.id('gouda'), 'Not on their list.'),
  'a member is retired from its brand rule');
reset role;
select is(
  (select row(r.status, x.why, x.note)::text
   from public.rules r join public.brand_rule_exceptions x
     on x.brand_rule_id = r.brand_rule_id and x.barcode = r.scope_id
   where r.id = pg_temp.id('gouda')::uuid),
  row('retired'::text, 'left_out'::text, 'Not on their list.'::text)::text,
  'with an exception for it, so it doesn''t come back');
select is(
  (select row(a.action, a.rule_id::text = pg_temp.id('gouda'), a.details ->> 'barcode')::text
   from public.admin_actions a where a.action = 'retire_member'),
  row('retire_member'::text, true, '00046100000097'::text)::text, 'logged');
set local role authenticated;
select throws_ok(
  format('select public.admin_retire_member(%L, %L)', pg_temp.id('gouda'), 'Again.'),
  'PT409', null, 'once');

select lives_ok(
  format('select public.admin_remove_brand_rule_exception(%L, %L)', pg_temp.id('havarti'),
    'Misread.'),
  'an exception is taken out');
reset role;
select is(
  (select row(a.action, a.note, a.details #>> '{exception,words}')::text
   from public.admin_actions a where a.action = 'remove_exception'),
  row('remove_exception'::text, 'Misread.'::text, 'Havarti'::text)::text,
  'logged with what it was');
select is(
  (select r.status from public.rules r where r.id = pg_temp.rule_of('00046100000103')),
  'retired', 'its product stays retired until it''s added again');
set local role authenticated;
select throws_ok(
  $$select public.admin_remove_brand_rule_exception('62000000-0000-0000-0000-000000000009', 'No.')$$,
  'PT409', null, 'one that isn''t there can''t be taken out');

-- Undoing the suggestion a member came from: as folded rules keep theirs.
reset role;
insert into public.submissions (id, submitted_by, claim, barcode, status) values
  ('50000000-0000-0000-0000-000000000009', '00000000-0000-0000-0000-000000000002', 'Calf rennet',
   '00046100000042', 'approved');
insert into public.rules
  (scope, scope_id, ingredient_id, comes_from, evidence_kind, evidence_date, evidence_id, status,
   verified_at, submission_id, brand_rule_id, added_by)
values
  ('product', '00046100000042', 'enzymes', '{slaughter}', 'manufacturer_statement', '2026-11-25',
   '40000000-0000-0000-0000-000000000001', 'active', now(), '50000000-0000-0000-0000-000000000009',
   pg_temp.brand_rule(), 'folded');
set local role authenticated;
select is(
  jsonb_array_length(public.admin_reopen('50000000-0000-0000-0000-000000000009') -> 'retired'), 1,
  'undoing a suggestion retires the member it made');
reset role;
select is(
  (select x.why from public.brand_rule_exceptions x
   where x.brand_rule_id = pg_temp.brand_rule() and x.barcode = '00046100000042'),
  'left_out', 'with an exception for it');

-- Retiring the brand rule: every product, at once. P1 and P2 are still active.
set local role service_role;
select is(pg_temp.outcomes(pg_temp.batch(jsonb_build_array(pg_temp.member('00046100000059')
  || '{"fingerprint": "off-059"}'))),
  '{"00046100000059": "stored"}'::jsonb, 'a product waiting as a draft');
reset role;
set local role authenticated;
select throws_ok(
  format('select public.admin_retire_brand_rule(%L, %L)', pg_temp.brand_rule(), ''),
  '22023', 'Say why it''s retired.', 'retiring a brand rule says why');
insert into answers values ('retired',
  public.admin_retire_brand_rule(pg_temp.brand_rule(), 'They changed supplier.'));
reset role;
select is((select answer -> 'retired' from answers where name = 'retired'), '3'::jsonb,
  'retiring a brand rule retires every product it covers');
select is(
  (select jsonb_object_agg(r.status, r.n) from (
     select r.status, count(*) as n from public.rules r
     where r.brand_rule_id = pg_temp.brand_rule() group by r.status) r),
  '{"retired": 6}'::jsonb, 'none is left active, and the draft is dropped');
select is((select status from public.brand_rules where id = pg_temp.brand_rule()), 'retired',
  'and the brand rule is retired');
select is(
  (select row(a.details ->> 'was', jsonb_array_length(a.details -> 'rule_ids'),
     jsonb_array_length(a.details -> 'dropped'))::text
   from public.admin_actions a where a.action = 'retire_brand_rule'),
  row('active'::text, 3, 1)::text, 'logged once, with their rule ids');
select is(
  (select count(*) from jsonb_array_elements(public.release_rules()) r
   join public.rules x on x.id = (r ->> 'id')::uuid
   where x.brand_rule_id = pg_temp.brand_rule()),
  0::bigint, 'phones get none of them once it''s published');
set local role authenticated;
select throws_ok(
  format('select public.admin_retire_brand_rule(%L, %L)', pg_temp.brand_rule(), 'Again.'),
  'PT409', null, 'once');
reset role;
set local role service_role;
select throws_ok(
  $$select pg_temp.batch(jsonb_build_array(pg_temp.member('00046100000011')))$$,
  'PT409', 'That brand rule has been retired.', 'a retired brand rule takes no more products');

-- 9. Reading a brand's products, a page at a time

reset role;
set local role authenticated;
select throws_ok($$select public.admin_brand_rule_products('{}')$$, '22023', null,
  'a brand''s products are read by its names');
select throws_ok($$select public.admin_brand_rule_products('{sargento}', null, 0)$$, '22023', null,
  'a page at a time');
insert into answers values ('page1', public.admin_brand_rule_products('{ Sargento }', null, 4));
select is(
  (select jsonb_agg(p ->> 'barcode') from answers, jsonb_array_elements(answer -> 'products') p
   where name = 'page1'),
  '["00046100000011", "00046100000028", "00046100000035", "00046100000042"]'::jsonb,
  'in barcode order');
select is((select answer ->> 'next' from answers where name = 'page1'), '00046100000042',
  'with where the next page starts');
insert into answers values ('page2',
  public.admin_brand_rule_products('{sargento}', '00046100000042', 100));
select is(
  (select jsonb_agg(p ->> 'barcode') from answers, jsonb_array_elements(answer -> 'products') p
   where name = 'page2'),
  '["00046100000059", "00046100000066", "00046100000073", "00046100000080", "00046100000097",
    "00046100000103", "00046100000127", "00046100000134", "00046100000141", "00046100000158",
    "00046100000165", "00046100000172", "00046100000189", "00046100000196"]'::jsonb,
  'then the rest, with Open Food Facts'' brand only where USDA names none, and brands trimmed as the engine trims them');
select is((select answer -> 'next' from answers where name = 'page2'), 'null'::jsonb,
  'and no page after');
select is(
  (select p - 'product' from answers, jsonb_array_elements(answer -> 'products') p
   where name = 'page2' and p ->> 'barcode' = '00046100000127'),
  '{"barcode": "00046100000127", "found": true, "market": "US", "name": "Parmesan",
    "brand_name": null, "brand_owner": null, "off": {"name": "Parmesan", "brands": "Kraft, Sargento"},
    "ingredients": {"text": "PASTEURIZED MILK, CHEESE CULTURE, SALT, ENZYMES.", "source": "usda",
      "source_date": "2026-04-01", "fingerprint": "print-127"}}'::jsonb,
  'each with what brandTakesIn reads, and its list');
reset role;
set local role service_role;
select is(
  public.brand_product_facts('{00046100000011,00000000000000}', false) #> '{1,ingredients}',
  'null'::jsonb, 'admin-review reads them without their lists when it only needs their brands');
select is(
  public.brand_product_facts('{00046100000011,00000000000000}', false) #> '{0,found}',
  'false'::jsonb, 'and one we don''t have isn''t found');

select * from finish();
rollback;
