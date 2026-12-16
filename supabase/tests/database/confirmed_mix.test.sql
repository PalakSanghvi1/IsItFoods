-- A confirmed mix of sources (build plan step 5.7): the maker uses every one of a rule's sources and
-- doesn't say which is in a product. What says it, what may, that a brand rule's products say the
-- same, and that phones hear of it. Run with `npx supabase test db`, which needs a local database; CI
-- runs it on every pull request.
begin;

create extension if not exists pgtap with schema extensions;

select plan(33);

insert into auth.users (id, aud, role, is_anonymous) values
  ('00000000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', false);
insert into public.admins (user_id) values ('00000000-0000-0000-0000-000000000001');

insert into public.source_categories (id, label, position) values
  ('slaughter', 'Meat, fish & slaughter by-products', 0),
  ('fermentation_additive', 'Purified additives made by fermentation', 1),
  ('plant', 'Plants', 2);
insert into public.ingredient_groups (id, label, position) values ('dairy', 'Dairy', 0);
insert into public.ingredients (id, name, group_id, always_contains, may_come_from, position) values
  ('enzymes', 'Enzymes', 'dairy', '{}', '{slaughter,fermentation_additive,plant}', 0);
insert into public.knowledge_base_releases (version, format, release, ingredients, rules)
  values ('release-1', 1, '{}', 1, 0);

insert into public.products (id, barcode, name, brand_name) values
  ('10000000-0000-0000-0000-000000000001', '00099910000011', 'Slices', 'MEADOWLARK'),
  ('10000000-0000-0000-0000-000000000002', '00099910000028', 'Shreds', 'MEADOWLARK'),
  ('10000000-0000-0000-0000-000000000003', '00099910000035', 'Blocks', 'MEADOWLARK'),
  ('10000000-0000-0000-0000-000000000004', '00099910000042', 'Cubes', 'MEADOWLARK');
insert into public.ingredient_snapshots (product_id, source, source_date, raw_text, fingerprint)
select p.id, 'usda', '2026-04-01', 'MILK, SALT, ENZYMES.', 'print-' || right(p.barcode, 3)
from public.products p;

create temporary table answers (name text, answer jsonb);
grant all on table answers to service_role, authenticated;

-- What admin-review sends, changed one thing at a time.

create function pg_temp.add(
  barcode text,
  request uuid,
  said jsonb default '{}',
  kind text default 'manufacturer_statement')
returns uuid language sql as $$
  select (public.add_rule('00000000-0000-0000-0000-000000000001', barcode, request,
    jsonb_build_array(
      '{"ingredient": "enzymes", "within": null,
        "comes_from": ["slaughter", "fermentation_additive"]}'::jsonb || said),
    jsonb_build_object('kind', kind, 'date', '2026-12-01',
      'own', '{"link": "", "note": "Some animal, some microbial."}'::jsonb),
    jsonb_build_object('fingerprint', 'print-' || right(barcode, 3), 'format', 1,
      'release', 'release-1', 'ingredients', '["enzymes"]'::jsonb,
      'rules_state', public.rules_state('{enzymes}')),
    null, '{}') #>> '{rule_ids,0}')::uuid;
$$;

create function pg_temp.write(
  request uuid,
  said jsonb default '{}',
  kind text default 'manufacturer_statement')
returns jsonb language sql as $$
  select public.store_brand_rule('00000000-0000-0000-0000-000000000001', request,
    '{"name": "Meadowlark", "brand_texts": ["meadowlark"], "brand_owners": [],
      "ingredient": "enzymes", "within": null,
      "comes_from": ["slaughter", "fermentation_additive"]}'::jsonb || said,
    jsonb_build_object('kind', kind, 'date', '2026-12-01', 'link', null,
      'note', 'Some animal, some microbial.'),
    '[]');
$$;

-- A rule as phones get it, without its id.
create function pg_temp.sent(rule uuid) returns jsonb language sql as $$
  select r - 'id' from jsonb_array_elements(public.release_rules()) r where r ->> 'id' = rule::text;
$$;

-- 1. A product's rule

-- One statement each: the second is checked against the rules with the first.
insert into answers values
  ('mix', to_jsonb(pg_temp.add('00099910000011', '60000000-0000-0000-0000-000000000001',
    '{"uses_all": true}')));
insert into answers values
  ('open', to_jsonb(pg_temp.add('00099910000028', '60000000-0000-0000-0000-000000000002')));
create function pg_temp.rule(called text) returns uuid language sql as $$
  select (answer #>> '{}')::uuid from answers where name = called;
$$;

select is((select r.uses_all from public.rules r where r.id = pg_temp.rule('mix')), true,
  'a rule keeps that the maker uses all of its sources');
select is((select r.uses_all from public.rules r where r.id = pg_temp.rule('open')), false,
  'and one that doesn''t say so leaves them open');
select is(pg_temp.sent(pg_temp.rule('mix')),
  '{"scope": "product", "scopeId": "00099910000011", "market": "US", "ingredient": "enzymes",
    "comesFrom": ["slaughter", "fermentation_additive"], "usesAll": true,
    "verifiedLabels": [{"product": "00099910000011", "fingerprint": "print-011"}],
    "evidence": {"kind": "manufacturer_statement", "date": "2026-12-01"}}'::jsonb,
  'phones hear of it');
select ok(not pg_temp.sent(pg_temp.rule('open')) ? 'usesAll',
  'and a rule that doesn''t say it is sent as before');

select throws_ok(
  $$select pg_temp.add('00099910000035', '60000000-0000-0000-0000-000000000003',
    '{"uses_all": true, "comes_from": ["slaughter"]}')$$,
  '22023', 'Only a statement from the maker can say it uses all of these, and at least two.',
  'it takes two sources');
select throws_ok(
  $$select pg_temp.add('00099910000035', '60000000-0000-0000-0000-000000000003',
    '{"uses_all": true, "comes_from": ["slaughter", "slaughter"]}')$$,
  '22023', null, 'that aren''t the same one twice');
select throws_ok(
  format($$select pg_temp.add('00099910000035', '60000000-0000-0000-0000-000000000003',
    '{"uses_all": true}', %L)$$, kind),
  '22023', 'Only a statement from the maker can say it uses all of these, and at least two.',
  'and not on ' || kind)
  from unnest('{certification,label_qualifier,community_report}'::text[]) kind;

-- The table refuses it too, whatever wrote it.
select throws_ok(
  format($$insert into public.rules
      (scope, scope_id, ingredient_id, comes_from, uses_all, evidence_kind, evidence_date)
    values ('product', '00099910000035', 'enzymes', %L, true, %L, '2026-12-01')$$, sources, kind),
  '23514', null, 'a rule can''t say it with ' || sources || ' on ' || kind)
  from (values
    ('{slaughter}', 'manufacturer_statement'),
    ('{slaughter,slaughter}', 'manufacturer_statement'),
    ('{slaughter,null}', 'manufacturer_statement'),
    ('{slaughter,plant}', 'certification')) t (sources, kind);
select throws_ok(
  format($$insert into public.brand_rules
      (name, brand_texts, ingredient_id, comes_from, uses_all, evidence_id, evidence_kind,
       evidence_date)
    select 'X', '{x}', 'enzymes', %L, true, e.id, %L, '2026-12-01' from public.evidence e limit 1$$,
    sources, kind),
  '23514', null, 'nor a brand rule')
  from (values
    ('{slaughter,slaughter}', 'manufacturer_statement'),
    ('{slaughter,plant}', 'certification')) t (sources, kind);

-- Approving notices when a rule starts or stops saying it.
insert into answers values ('state', to_jsonb(public.rules_state('{enzymes}')));
update public.rules set uses_all = false where id = pg_temp.rule('mix');
select isnt(to_jsonb(public.rules_state('{enzymes}')),
  (select answer from answers where name = 'state'), 'the rules'' state is another without it');
update public.rules set uses_all = true where id = pg_temp.rule('mix');
select is(to_jsonb(public.rules_state('{enzymes}')),
  (select answer from answers where name = 'state'), 'and the same with it again');
-- As 20261125030000_admin.sql worked it out, for a rule from before this one.
update public.rules set status = 'retired' where id = pg_temp.rule('mix');
select is(public.rules_state('{enzymes}'),
  (select md5(jsonb_agg(jsonb_build_array(r.id, r.scope, r.scope_id, r.market, r.ingredient_id,
      r.within_ingredient_id, r.comes_from, r.evidence_kind, r.evidence_date,
      jsonb_build_array(jsonb_build_array(l.barcode, l.fingerprint))) order by r.id)::text)
    from public.rules r join public.rule_labels l on l.rule_id = r.id
    where r.id = pg_temp.rule('open')),
  'a rule that doesn''t say it has the state it had');
update public.rules set status = 'active' where id = pg_temp.rule('mix');

-- 2. A brand rule, and its products

select throws_ok(
  $$select pg_temp.write('70000000-0000-0000-0000-000000000001',
    '{"uses_all": true, "comes_from": ["plant"]}')$$,
  '22023', 'Only a statement from the maker can say it uses all of these, and at least two.',
  'a brand rule takes two sources too');
select throws_ok(
  $$select pg_temp.write('70000000-0000-0000-0000-000000000001', '{"uses_all": true}',
    'certification')$$, '22023', null, 'and the maker''s word');

insert into answers values
  ('brand', pg_temp.write('70000000-0000-0000-0000-000000000001', '{"uses_all": true}'));
create function pg_temp.brand_rule() returns uuid language sql as $$
  select (answer ->> 'brand_rule_id')::uuid from answers where name = 'brand';
$$;
select is((select b.uses_all from public.brand_rules b where b.id = pg_temp.brand_rule()), true,
  'a brand rule keeps it');
select is(pg_temp.write('70000000-0000-0000-0000-000000000001', '{"uses_all": true}') -> 'repeat',
  'true'::jsonb, 'sent again, it''s the same one');
select throws_ok($$select pg_temp.write('70000000-0000-0000-0000-000000000001')$$, 'PT409', null,
  'but not when it leaves them open now');
select throws_ok(
  $$update public.brand_rules set uses_all = false where id = pg_temp.brand_rule()$$,
  '23514', null, 'and it can''t change what it says');
select is(public.brand_rule_said(pg_temp.brand_rule()) -> 'uses_all', 'true'::jsonb,
  'the log says it');

insert into answers values ('stored', public.store_brand_rule_members(
  '00000000-0000-0000-0000-000000000001', pg_temp.brand_rule(),
  jsonb_build_object('format', 1, 'release', 'release-1', 'ingredients', '["enzymes"]'::jsonb,
    'rules_state', public.rules_state('{enzymes}')),
  '[{"barcode": "00099910000035", "fingerprint": "print-035", "key": "aaaaaaaaaaaaaaaa",
     "ingredients": ["enzymes"], "details": {}}]', '[]'));
select is((select answer #>> '{products,0,outcome}' from answers where name = 'stored'), 'stored',
  'its product is stored');
create function pg_temp.member() returns uuid language sql as $$
  select (answer #>> '{products,0,rule_id}')::uuid from answers where name = 'stored';
$$;
select is((select r.uses_all from public.rules r where r.id = pg_temp.member()), true,
  'and says what the brand rule says');
select throws_ok($$update public.rules set uses_all = false where id = pg_temp.member()$$,
  '23514', 'A brand rule''s product rule says what the brand rule says.', 'always');

insert into answers values ('active', public.activate_brand_rule_members(
  '00000000-0000-0000-0000-000000000001', pg_temp.brand_rule(),
  '70000000-0000-0000-0000-000000000002', 1,
  (select jsonb_agg(jsonb_build_object('rule_id', d.rule_id, 'key', d.key))
    from public.brand_rule_drafts d), '[]', '[]', null, '{}'));
select is(pg_temp.sent(pg_temp.member()) -> 'usesAll', 'true'::jsonb, 'phones hear of it there too');

-- A brand rule that leaves them open still does, and so do its products.
insert into answers values ('brand 2', pg_temp.write('70000000-0000-0000-0000-000000000003'));
select is(
  (select b.uses_all from public.brand_rules b
    where b.id = (select (answer ->> 'brand_rule_id')::uuid from answers where name = 'brand 2')),
  false, 'a brand rule that doesn''t say it leaves them open');
select throws_ok(
  format($$insert into public.rules
      (scope, scope_id, ingredient_id, comes_from, uses_all, evidence_kind, evidence_date,
       brand_rule_id, added_by)
    values ('product', '00099910000042', 'enzymes', '{slaughter,fermentation_additive}', true,
      'manufacturer_statement', '2026-12-01', %L, 'approved')$$,
    (select answer ->> 'brand_rule_id' from answers where name = 'brand 2')),
  '23514', null, 'and its products can''t say more');

-- 3. The owner's page

set local role authenticated;
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-000000000001", "role": "authenticated", "is_anonymous": false}';
select is(
  (select jsonb_object_agg(r ->> 'scope_id', r -> 'uses_all')
    from jsonb_array_elements(public.admin_rules()) r),
  '{"00099910000011": true, "00099910000028": false, "00099910000035": true}'::jsonb,
  'the page''s rules say which do');
select is(
  (select jsonb_agg(b -> 'uses_all' order by b -> 'uses_all')
    from jsonb_array_elements(public.admin_brand_rules()) b),
  '[false, true]'::jsonb, 'and its brand rules');

select * from finish();
rollback;
