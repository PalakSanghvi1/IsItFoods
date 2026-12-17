-- New and changed products of a brand rule, for the review queue (build plan step 5.6e): which it
-- finds, which stay away once they've been looked at and what brings each back, and its own products
-- whose list or brand changed. Who may call the functions is in admin.test.sql, and who reads the
-- table in brand_rules.test.sql. Run with `npx supabase test db`, which needs a local database; CI
-- runs it on every pull request.
begin;

create extension if not exists pgtap with schema extensions;

select plan(65);

insert into auth.users (id, aud, role, is_anonymous) values
  ('00000000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', false);
insert into public.admins (user_id) values ('00000000-0000-0000-0000-000000000001');

insert into public.source_categories (id, label, position) values
  ('slaughter', 'Meat, fish & slaughter by-products', 0),
  ('fermentation_additive', 'Purified additives made by fermentation', 1);
insert into public.ingredient_groups (id, label, position) values ('dairy', 'Dairy', 0);
insert into public.ingredients (id, name, group_id, always_contains, may_come_from, position) values
  ('enzymes', 'Enzymes', 'dairy', '{}', '{slaughter,fermentation_additive}', 0);

-- A made-up brand's products. The first four are its brand rule's.
insert into public.products (barcode, name, brand_name, brand_owner, market) values
  ('00099910000011', 'Mild Cheddar', 'Meadowlark', 'Meadowlark Dairy Inc', 'US'),
  ('00099910000028', 'Aged Cheddar', 'Meadowlark', 'Meadowlark Dairy Inc', 'US'),
  ('00099910000035', 'Swiss', 'Meadowlark', 'Meadowlark Dairy Inc', 'US'),
  ('00099910000042', 'Gouda', 'Meadowlark', 'Meadowlark Dairy Inc', 'US'),
  -- New: one as usual, one without a maker, one that only Open Food Facts names a brand for, one with
  -- an exception's word in its name, and one with a rule of its own.
  ('00099910000110', 'Colby', ' MEADOWLARK ', 'Meadowlark Dairy Inc', 'US'),
  ('00099910000127', 'Curds', 'Meadowlark', null, 'US'),
  ('00099910000134', null, null, null, 'US'),
  ('00099910000141', 'Maker’s Reserve Cheddar', 'Meadowlark', 'Meadowlark Dairy Inc', 'US'),
  ('00099910000158', 'Havarti', 'Meadowlark', 'Meadowlark Dairy Inc', 'US'),
  -- Never its own: an exception, another maker's, a store's barcode, another market, another brand,
  -- and one we have no list for.
  ('00099910000219', 'Brie', 'Meadowlark', 'Meadowlark Dairy Inc', 'US'),
  ('00099920000010', 'Beef Jerky', 'Meadowlark', 'Meadowlark Smokehouse', 'US'),
  ('00212345000015', 'Cheddar, by weight', 'Meadowlark', 'Meadowlark Dairy Inc', 'US'),
  ('00099910000226', 'Cheddar', 'Meadowlark', 'Meadowlark Dairy Inc', 'CA'),
  ('00099930000019', 'Honey Ham', 'Meadowlark Farms', 'Farm Foods', 'US'),
  ('00099910000233', 'Cream Cheese', 'Meadowlark', 'Meadowlark Dairy Inc', 'US');
insert into public.ingredient_snapshots (product_id, source, source_date, raw_text, fingerprint)
select p.id, 'usda', '2026-04-01', 'MILK, SALT, ENZYMES.', 'print-' || right(p.barcode, 3)
from public.products p where p.barcode <> '00099910000233';
insert into public.off_products (barcode, code, name, brands, ingredients_text, fingerprint, last_modified) values
  ('00099910000134', '099910000134', 'Feta', 'Hill Co, Meadowlark', 'MILK, ENZYMES', 'off-134', now()),
  ('00099910000165', '099910000165', 'Muenster', 'Meadowlark', 'MILK, ENZYMES', 'off-165', now()),
  -- USDA names another brand for it, so Open Food Facts' doesn't count.
  ('00099930000019', '099930000019', 'Ham', 'Meadowlark', 'HAM', 'off-019', now());

insert into public.evidence (id, kind, note, evidence_date) values
  ('40000000-0000-0000-0000-000000000001', 'manufacturer_statement', 'Every cheese.', '2026-12-01');
insert into public.brand_rules
  (id, name, brand_texts, brand_owners, ingredient_id, comes_from, evidence_id, evidence_kind,
   evidence_date, status, approved_at)
values
  ('61000000-0000-0000-0000-000000000001', 'Meadowlark', '{meadowlark}', '{meadowlark dairy inc}',
   'enzymes', '{fermentation_additive}', '40000000-0000-0000-0000-000000000001',
   'manufacturer_statement', '2026-12-01', 'active', now()),
  ('61000000-0000-0000-0000-000000000002', 'Unfinished', '{unfinished}', '{}',
   'enzymes', '{fermentation_additive}', '40000000-0000-0000-0000-000000000001',
   'manufacturer_statement', '2026-12-01', 'draft', null);
insert into public.brand_rule_exceptions (id, brand_rule_id, barcode, words, why, note) values
  ('62000000-0000-0000-0000-000000000001', '61000000-0000-0000-0000-000000000001', null,
   'makers reserve', 'evidence', 'The reply names it.'),
  ('62000000-0000-0000-0000-000000000002', '61000000-0000-0000-0000-000000000001', '00099910000219',
   null, 'left_out', 'Not ticked.');
insert into public.rules
  (id, scope, scope_id, ingredient_id, comes_from, evidence_kind, evidence_date, evidence_id, status,
   verified_at, brand_rule_id, added_by)
select ('30000000-0000-0000-0000-00000000000' || n)::uuid, 'product', code, 'enzymes',
  '{fermentation_additive}', 'manufacturer_statement', '2026-12-01',
  '40000000-0000-0000-0000-000000000001', 'active', now(),
  case when n < 5 then '61000000-0000-0000-0000-000000000001'::uuid end,
  case when n < 5 then 'approved' end
from (values
  (1, '00099910000011'), (2, '00099910000028'), (3, '00099910000035'), (4, '00099910000042'),
  (5, '00099910000158')) as r (n, code);
insert into public.rule_labels (rule_id, barcode, fingerprint, list_text)
select r.id, r.scope_id, 'print-' || right(r.scope_id, 3), 'MILK, SALT, ENZYMES.' from public.rules r;

-- A newer list for a product, as an import brings one.
create function pg_temp.import(code text, print text) returns void language sql as $$
  update public.ingredient_snapshots s set raw_text = 'MILK, ' || print, fingerprint = print
  from public.products p where p.id = s.product_id and p.barcode = code;
$$;
-- What the news has: the products and the brand rule's own, by the end of their barcodes.
create function pg_temp.news(
  judged text default 'kb-1', after text default null, most integer default 200
) returns jsonb language sql as $$
  select jsonb_build_object(
    'products', (select coalesce(jsonb_agg(right(p ->> 'barcode', 3)), '[]')
      from jsonb_array_elements(n -> 'products') p),
    'members', (select coalesce(jsonb_agg(right(m #>> '{facts,barcode}', 3)), '[]')
      from jsonb_array_elements(n -> 'members') m),
    'put_away', n -> 'put_away',
    'next', right(n ->> 'next', 3))
  from public.admin_brand_rule_news('61000000-0000-0000-0000-000000000001', judged, after, most) n;
$$;
create function pg_temp.products(judged text default 'kb-1') returns text language sql as $$
  select array_to_string(array(
    select jsonb_array_elements_text(pg_temp.news(judged) -> 'products')), ' ');
$$;
create function pg_temp.members() returns text language sql as $$
  select array_to_string(array(
    select jsonb_array_elements_text(pg_temp.news() -> 'members')), ' ');
$$;
-- Some products with the list each has, as the page sends them.
create function pg_temp.sent(variadic codes text[]) returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('barcode', c, 'fingerprint', cur.fingerprint))
  from unnest(codes) c cross join lateral public.current_ingredient_list(c) cur;
$$;
create temporary table answers (name text, answer jsonb);
grant all on table answers to authenticated;

set local role authenticated;
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-000000000001", "role": "authenticated", "is_anonymous": false}';

-- 1. What's new

select is(pg_temp.news(),
  '{"products": ["110", "127", "134", "141", "158", "165"], "members": [], "put_away": 0,
    "next": null}'::jsonb,
  'the products its names find that aren''t its own: not an exception, another maker''s, a store''s, another market''s, or one without a list');
select is(
  (select p - '{product}'::text[] from jsonb_array_elements(
     public.admin_brand_rule_news('61000000-0000-0000-0000-000000000001') -> 'products') p
   where p ->> 'barcode' = '00099910000127'),
  '{"barcode": "00099910000127", "found": true, "market": "US", "name": "Curds",
    "brand_name": "Meadowlark", "brand_owner": null, "off": null,
    "ingredients": {"text": "MILK, SALT, ENZYMES.", "source": "usda", "source_date": "2026-04-01",
      "fingerprint": "print-127"}}'::jsonb,
  'each as the engine reads it, with its list');
select is(pg_temp.news(most => 4),
  '{"products": ["110", "127", "134", "141"], "members": [], "put_away": 0, "next": "141"}'::jsonb,
  'a page at a time');
select is(pg_temp.news(after => '00099910000141'),
  '{"products": ["158", "165"], "members": [], "put_away": 0, "next": null}'::jsonb, 'then the rest');
select throws_ok($$select pg_temp.news(most => 501)$$, '22023', null, 'never more than 500');
select throws_ok($$select pg_temp.news(most => 0)$$, '22023', null, 'or none');
select throws_ok(
  $$select public.admin_brand_rule_news('61000000-0000-0000-0000-000000000002')$$,
  'PT409', 'That brand rule isn''t in use.', 'one that''s being written has none');
select throws_ok(
  $$select public.admin_brand_rule_news('61000000-0000-0000-0000-000000000009')$$,
  'P0002', null, 'nor has one that isn''t there');

-- 2. Looked at by the engine: the ingredient isn't there

select is(
  public.admin_note_not_at_spot('61000000-0000-0000-0000-000000000001', 'kb-1',
    pg_temp.sent('00099910000110', '00099910000134')),
  2, 'the page records the products without the ingredient at its spot');
select is(pg_temp.products(), '127 141 158 165', 'which are then left out');
select is(pg_temp.products('kb-2'), '110 127 134 141 158 165',
  'until the ingredient database or the engine is another');
select is(pg_temp.products(null), '110 127 134 141 158 165', 'or nobody says which it is');
select is(
  public.admin_note_not_at_spot('61000000-0000-0000-0000-000000000001', 'kb-1',
    pg_temp.sent('00099910000110', '00099910000134')),
  0, 'recording it again changes nothing');
reset role;
select pg_temp.import('00099910000110', 'print-new');
set local role authenticated;
select is(pg_temp.products(), '110 127 141 158 165', 'one whose list changes comes back');
select is(
  public.admin_note_not_at_spot('61000000-0000-0000-0000-000000000001', 'kb-1',
    '[{"barcode": "00099910000110", "fingerprint": "print-110"}]'),
  0, 'and the list it had before says nothing about the one it has now');
select is(
  public.admin_note_not_at_spot('61000000-0000-0000-0000-000000000001', 'kb-2',
    pg_temp.sent('00099910000110', '00099910000134')),
  2, 'they''re recorded again with the next ingredient database');
select is(pg_temp.products('kb-2'), '127 141 158 165', 'in place of the last');
select is(
  public.admin_note_not_at_spot('61000000-0000-0000-0000-000000000001', 'kb-1',
    pg_temp.sent('00099910000011')),
  0, 'one of its own products is never recorded');
select is(
  public.admin_note_not_at_spot('61000000-0000-0000-0000-000000000002', 'kb-1',
    pg_temp.sent('00099910000110')),
  0, 'and nothing is for a brand rule that isn''t in use');
select throws_ok(
  $$select public.admin_note_not_at_spot('61000000-0000-0000-0000-000000000001', ' ',
    '[{"barcode": "00099910000110", "fingerprint": "print-110"}]')$$,
  '22023', 'Say what they were judged with.', 'without saying what with, nothing is');
select throws_ok(
  $$select public.admin_note_not_at_spot('61000000-0000-0000-0000-000000000001', 'kb-1', '[]')$$,
  '22023', null, 'nor without products');
select throws_ok(
  $$select public.admin_note_not_at_spot('61000000-0000-0000-0000-000000000001', 'kb-1',
    '[{"barcode": "99910000110", "fingerprint": "print-110"}]')$$,
  '22023', 'Name each product once, with the list you saw.', 'or a whole barcode');
select throws_ok(
  $$select public.admin_note_not_at_spot('61000000-0000-0000-0000-000000000001', 'kb-1',
    '[{"barcode": "00099910000110"}]')$$,
  '22023', null, 'or its list');
select throws_ok(
  $$select public.admin_put_away_products('61000000-0000-0000-0000-000000000001',
    '[{"barcode": "00099910000127", "fingerprint": "a"}, {"barcode": "00099910000127", "fingerprint": "b"}]')$$,
  '22023', null, 'or with one twice');

-- 3. Looked at by the owner, and not ticked

insert into answers values ('sent', pg_temp.sent('00099910000127', '00099910000165'));
select is(
  public.admin_put_away_products('61000000-0000-0000-0000-000000000001',
    (select answer from answers where name = 'sent')),
  '{"put_away": 2, "changed": []}'::jsonb, 'the owner puts away what they didn''t tick');
select is(pg_temp.news(),
  '{"products": ["110", "134", "141", "158"], "members": [], "put_away": 2, "next": null}'::jsonb,
  'which are left out, and counted');
select is(pg_temp.products('kb-9'), '110 134 141 158', 'whatever the ingredient database becomes');
select is(
  public.admin_put_away_products('61000000-0000-0000-0000-000000000001',
    (select answer from answers where name = 'sent')),
  '{"put_away": 0, "changed": []}'::jsonb, 'sent again after a lost answer, it does nothing more');
select is(
  public.admin_note_not_at_spot('61000000-0000-0000-0000-000000000001', 'kb-9',
    (select answer from answers where name = 'sent')),
  0, 'and the engine''s word doesn''t replace the owner''s');
reset role;
select is(
  (select jsonb_agg(jsonb_build_array(a.admin_id, a.brand_rule_id, a.details)) from public.admin_actions a
   where a.action = 'put_away_products'),
  '[["00000000-0000-0000-0000-000000000001", "61000000-0000-0000-0000-000000000001",
     {"products": [{"barcode": "00099910000127", "fingerprint": "print-127"},
       {"barcode": "00099910000165", "fingerprint": "off-165"}]}]]'::jsonb,
  'it''s logged once, with the products and the list each had');
select pg_temp.import('00099910000127', 'print-127-new');
set local role authenticated;
select is(pg_temp.news(),
  '{"products": ["110", "127", "134", "141", "158"], "members": [], "put_away": 1, "next": null}'::jsonb,
  'one comes back when its list changes');
select is(
  public.admin_put_away_products('61000000-0000-0000-0000-000000000001',
    (select answer from answers where name = 'sent')),
  '{"put_away": 0, "changed": ["00099910000127"]}'::jsonb,
  'and isn''t put away for the list it had when the owner looked');
select is(
  public.admin_put_away_products('61000000-0000-0000-0000-000000000001',
    pg_temp.sent('00099910000011', '00099910000134')),
  '{"put_away": 1, "changed": []}'::jsonb, 'one the brand rule covers can''t be put away');
select is(public.admin_show_products_again('61000000-0000-0000-0000-000000000001'), 3,
  'the owner can have them back');
select is(pg_temp.news('kb-2'),
  '{"products": ["127", "134", "141", "158", "165"], "members": [], "put_away": 0, "next": null}'::jsonb,
  'all but those the engine says don''t have the ingredient');
select is(public.admin_show_products_again('61000000-0000-0000-0000-000000000001'), 0,
  'with none put away, there''s nothing to do');
select throws_ok(
  $$select public.admin_put_away_products('61000000-0000-0000-0000-000000000002',
    '[{"barcode": "00099910000127", "fingerprint": "a"}]')$$,
  'PT409', 'That brand rule isn''t in use.', 'only a brand rule in use puts products away');
select throws_ok(
  $$select public.admin_put_away_products('61000000-0000-0000-0000-000000000009',
    '[{"barcode": "00099910000127", "fingerprint": "a"}]')$$,
  'P0002', null, 'and one that''s there');
reset role;
select is(
  (select jsonb_agg(a.details) from public.admin_actions a where a.action = 'show_products_again'),
  '[{"barcodes": ["00099910000127", "00099910000134", "00099910000165"]}]'::jsonb,
  'having them back is logged too');

-- 4. Its own products

select pg_temp.import('00099910000028', 'print-028-new');
update public.products set brand_owner = 'Larkspur Foods' where barcode = '00099910000035';
update public.products set name = 'MAKERS'' RESERVE Gouda' where barcode = '00099910000042';
set local role authenticated;
insert into answers values ('members', (
  select jsonb_object_agg(m #>> '{facts,barcode}', m) from jsonb_array_elements(
    public.admin_brand_rule_news('61000000-0000-0000-0000-000000000001') -> 'members') m));
select is(pg_temp.members(), '028 035 042',
  'one whose list changed, one another maker has now, and one whose name may be an exception''s');
select is(
  (select (answer -> '00099910000028') - '{facts,checked_at,facts_key}'::text[] from answers
   where name = 'members'),
  '{"rule_id": "30000000-0000-0000-0000-000000000002", "added_by": "approved",
    "checked_fingerprint": "print-028", "checked_text": "MILK, SALT, ENZYMES."}'::jsonb,
  'each with the list it was checked against');
select is(
  (select answer #>> '{00099910000028,facts,ingredients,fingerprint}' from answers where name = 'members'),
  'print-028-new', 'beside the one it has now');
reset role;
select is(
  (select array_agg(r.status order by r.scope_id) from public.rules r
   where r.brand_rule_id = '61000000-0000-0000-0000-000000000001'),
  '{active,active,active,active}'::text[], 'and all of them hold their place meanwhile');
set local role authenticated;

select throws_ok(
  $$select public.admin_keep_member('30000000-0000-0000-0000-000000000003', 'another')$$,
  'PT409', 'This product has changed since you looked. Look at it again.',
  'one isn''t kept as something the owner didn''t see');
select throws_ok(format(
    'select public.admin_keep_member(%L, %L)', '30000000-0000-0000-0000-000000000002',
    (select answer #>> '{00099910000028,facts_key}' from answers where name = 'members')),
  'PT409', null, 'nor when its list changed');
select throws_ok(
  $$select public.admin_keep_member('30000000-0000-0000-0000-000000000005', 'key')$$,
  '22023', 'That rule isn''t in a brand rule.', 'nor when it''s no brand rule''s');
select throws_ok(
  $$select public.admin_keep_member('30000000-0000-0000-0000-000000000009', 'key')$$,
  'PT409', null, 'nor when it isn''t there');
select lives_ok(format(
    'select public.admin_keep_member(%L, %L)', '30000000-0000-0000-0000-000000000003',
    (select answer #>> '{00099910000035,facts_key}' from answers where name = 'members')),
  'the owner keeps one another maker has now');
select is(pg_temp.members(), '028 042', 'which then stays away');
select is(pg_temp.news() -> 'put_away', '0'::jsonb, 'and isn''t one of those they didn''t tick');
reset role;
select is(
  (select jsonb_build_array(a.rule_id, a.brand_rule_id, a.details ->> 'barcode',
     a.details ->> 'brand_owner', a.details ->> 'fingerprint')
   from public.admin_actions a where a.action = 'keep_member'),
  '["30000000-0000-0000-0000-000000000003", "61000000-0000-0000-0000-000000000001",
    "00099910000035", "Larkspur Foods", "print-035"]'::jsonb, 'logged with what it was then');
update public.products set brand_owner = 'Somebody Else' where barcode = '00099910000035';
set local role authenticated;
select is(pg_temp.members(), '028 035 042', 'until its maker changes again');
reset role;
update public.products set brand_owner = 'Larkspur Foods' where barcode = '00099910000035';
select pg_temp.import('00099910000035', 'print-035-new');
set local role authenticated;
select is(pg_temp.members(), '028 035 042', 'or its list does, whoever makes it');

-- 5. Retiring one and taking exceptions out

select lives_ok(
  $$select public.admin_retire_member('30000000-0000-0000-0000-000000000003', 'Sold to another maker.')$$,
  'one can be retired instead');
select is(pg_temp.news('kb-2'),
  '{"products": ["127", "134", "141", "158", "165"], "members": ["028", "042"], "put_away": 0,
    "next": null}'::jsonb, 'with an exception, so it isn''t new either');
select lives_ok(
  $$select public.admin_put_away_products('61000000-0000-0000-0000-000000000001',
    pg_temp.sent('00099910000141', '00099910000165'))$$, 'two are put away');
select lives_ok(
  $$select public.admin_remove_brand_rule_exception('62000000-0000-0000-0000-000000000002', 'It is.')$$,
  'an exception that''s a product is taken out');
select is(pg_temp.products('kb-2'), '127 134 158 219', 'and the product is back');
select lives_ok(
  $$select public.admin_remove_brand_rule_exception('62000000-0000-0000-0000-000000000001', 'It is.')$$,
  'so is one that''s words in a name');
select is(pg_temp.products('kb-2'), '127 134 141 158 219',
  'and a product it kept out is back even if it was put away, but no other');
select is(pg_temp.members(), '028', 'its own product with the words is taken in again');

-- 6. Label changes, and retiring the brand rule

reset role;
select pg_temp.import('00099910000158', 'print-158-new');
set local role authenticated;
select is(
  (select jsonb_agg(c ->> 'barcode') from jsonb_array_elements(public.admin_label_changes() -> 'rechecks') c),
  '["00099910000158"]'::jsonb,
  'label changes lists the product rule to check again, and leaves the brand rule''s to its card');
select lives_ok(
  $$select public.admin_retire_brand_rule('61000000-0000-0000-0000-000000000001', 'They changed supplier.')$$,
  'the brand rule is retired');
reset role;
select is((select count(*) from public.brand_rule_seen), 0::bigint, 'and what it looked at is forgotten');
set local role authenticated;
select throws_ok($$select pg_temp.news()$$, 'PT409', null, 'it has no news any more');
reset role;

select * from finish();
rollback;
