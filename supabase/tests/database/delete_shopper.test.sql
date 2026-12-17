-- "Delete my data" in the app (build plan step 7.2): everything from one shopper goes, once their
-- photos have, and another shopper's, and what everyone uses, stays. Run with `npx supabase test db`,
-- which needs a local database; CI runs it on every pull request.
begin;

create extension if not exists pgtap with schema extensions;

select plan(40);

-- The owner, the shopper who leaves (a) and one who stays (b).

insert into auth.users (id, aud, role, is_anonymous) values
  ('00000000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', false),
  ('00000000-0000-0000-0000-00000000000a', 'authenticated', 'authenticated', true),
  ('00000000-0000-0000-0000-00000000000b', 'authenticated', 'authenticated', true);
insert into public.admins (user_id) values ('00000000-0000-0000-0000-000000000001');

insert into public.source_categories (id, label, position) values
  ('slaughter', 'Meat, fish & slaughter by-products', 0),
  ('fermentation_additive', 'Purified additives made by fermentation', 1);
insert into public.ingredient_groups (id, label, position) values ('dairy', 'Dairy', 0);
insert into public.ingredients (id, name, group_id, always_contains, may_come_from, position) values
  ('enzymes', 'Enzymes', 'dairy', '{}', '{slaughter,fermentation_additive}', 0);
insert into public.knowledge_base_releases (version, format, release, ingredients, rules)
  values ('release-1', 1, '{}', 1, 0);

insert into public.products (id, barcode, name) values
  ('10000000-0000-0000-0000-000000000001', '00012345678905', 'Test crackers'),
  ('10000000-0000-0000-0000-000000000002', '00012345678912', 'Test cheese');
-- The second product's list came from both shoppers' photos, and shows a's.
insert into public.ingredient_snapshots
  (id, product_id, source, source_date, raw_text, fingerprint, photo_path)
values
  ('11000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'usda',
   '2026-04-01', 'Wheat flour, enzymes', 'print-1', null),
  ('11000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', 'label_photo',
   current_date - 10, 'Milk, enzymes', 'print-2', 'labels/a-published.jpg'),
  ('11000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000002', 'label_photo',
   current_date - 20, 'Milk, salt', 'print-3', 'labels/b-older.jpg');

-- For each: label reads with a photo waiting, one published, and one without, a suggestion waiting
-- and one the owner approved, a use of a limit, a scan, and a line of Supabase Auth's log.
insert into public.label_reads
  (id, user_id, barcode, outcome, prompt_version, attempts, cost_usd, raw_text, fingerprint,
   photo_path, photo_sha256, created_at, confirmed_at, published_at, snapshot_id)
select ('21000000-0000-0000-0000-0000000000' || who || n)::uuid,
  ('00000000-0000-0000-0000-00000000000' || who)::uuid, '00012345678912', 'read', '2', '[]', 0,
  'Milk, enzymes', 'print-2', 'labels/' || who || '-' || name || '.jpg', repeat(who || n, 32),
  now() - interval '10 days', now() - interval '10 days',
  case when name = 'published' then now() end,
  case when name = 'published' then '11000000-0000-0000-0000-000000000002'::uuid end
from (values ('a'), ('b')) shoppers (who), (values ('1', 'published'), ('2', 'waiting')) reads (n, name);
insert into public.label_reads (user_id, barcode, outcome, prompt_version, attempts, cost_usd) values
  ('00000000-0000-0000-0000-00000000000a', null, 'no_list', '2', '[]', 0),
  ('00000000-0000-0000-0000-00000000000b', null, 'no_list', '2', '[]', 0);
insert into public.label_list_changes
  (id, barcode, snapshot_id, read_id, second_read_id, after_text, after_fingerprint)
values
  ('22000000-0000-0000-0000-000000000001', '00012345678912', '11000000-0000-0000-0000-000000000002',
   '21000000-0000-0000-0000-0000000000a1', '21000000-0000-0000-0000-0000000000b1', 'Milk, enzymes',
   'print-2');

insert into public.evidence (id, file_path, link, note, submitted_by)
select ('40000000-0000-0000-0000-0000000000' || who || n)::uuid,
  '00000000-0000-0000-0000-00000000000' || who || '/' || n || '/try.jpg', 'https://example.com/' || who,
  'Jo at the maker wrote to ' || who || '.', ('00000000-0000-0000-0000-00000000000' || who)::uuid
from (values ('a'), ('b')) shoppers (who), (values ('1'), ('2')) suggestions (n);
insert into public.submissions
  (id, submitted_by, request_id, claim, barcode, ingredient_id, comes_from, requested_scope,
   evidence_id, direction)
select ('50000000-0000-0000-0000-0000000000' || who || n)::uuid,
  ('00000000-0000-0000-0000-00000000000' || who)::uuid, gen_random_uuid(),
  'Purified additives made by fermentation',
  case who when 'a' then '00012345678905' else '00012345678912' end, 'enzymes',
  '{fermentation_additive}', 'product', ('40000000-0000-0000-0000-0000000000' || who || n)::uuid, 'safer'
from (values ('a'), ('b')) shoppers (who), (values ('1'), ('2')) suggestions (n);

insert into public.ai_usage (user_id, action) values
  ('00000000-0000-0000-0000-00000000000a', 'read_label'),
  ('00000000-0000-0000-0000-00000000000b', 'read_label');
insert into public.scans (user_id, product_id) values
  ('00000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-00000000000b', '10000000-0000-0000-0000-000000000001');
insert into auth.audit_log_entries (id, payload) values
  (gen_random_uuid(), '{"action": "user_signedup", "actor_id": "00000000-0000-0000-0000-00000000000a"}'),
  (gen_random_uuid(), '{"action": "user_signedup", "actor_id": "00000000-0000-0000-0000-00000000000b"}');

-- The photos, and one of a's that a try of a suggestion left behind.
insert into storage.objects (bucket_id, name)
select 'label-photos', r.photo_path from public.label_reads r where r.photo_path is not null
union all select 'label-photos', 'labels/b-older.jpg'
union all select 'evidence-photos', e.file_path from public.evidence e
union all select 'evidence-photos', '00000000-0000-0000-0000-00000000000a/1/left-behind.jpg';

-- The owner approves the first suggestion of each, as admin-review does, on the shopper's evidence.
create function pg_temp.approve(who text, barcode text, fingerprint text) returns jsonb language sql as $$
  select public.approve_submission('00000000-0000-0000-0000-000000000001', s.id, gen_random_uuid(),
    '[{"ingredient": "enzymes", "within": null, "comes_from": ["fermentation_additive"]}]',
    '{"kind": "manufacturer_statement", "date": "2026-11-01", "own": null}',
    jsonb_build_object('fingerprint', approve.fingerprint, 'format', 1, 'release', 'release-1',
      'ingredients', '["enzymes"]'::jsonb, 'rules_state', public.rules_state('{enzymes}'),
      'evidence_id', e.id, 'evidence',
      jsonb_build_object('file_path', e.file_path, 'link', e.link, 'note', e.note)),
    null, '{"statements": ["The enzymes come only from fermentation."]}')
  from public.submissions s join public.evidence e on e.id = s.evidence_id
  where s.id = ('50000000-0000-0000-0000-0000000000' || who || '1')::uuid;
$$;
select is(pg_temp.approve('a', '00012345678905', 'print-1') ->> 'status', 'approved',
  'the owner approves one shopper''s suggestion');
select is(pg_temp.approve('b', '00012345678912', 'print-2') ->> 'status', 'approved', 'and the other''s');

-- And used a's evidence again for a brand rule, which stores a copy as the owner's.
insert into public.evidence (id, kind, link, note, evidence_date, submitted_by) values
  ('40000000-0000-0000-0000-000000000009', 'manufacturer_statement', 'https://example.com/a',
   'Jo at the maker wrote to a.', '2026-11-01', '00000000-0000-0000-0000-000000000001');
insert into public.brand_rules
  (id, name, brand_texts, ingredient_id, comes_from, evidence_id, evidence_kind, evidence_date, status,
   approved_by, approved_at)
values
  ('60000000-0000-0000-0000-000000000001', 'Test brand', '{test brand}', 'enzymes',
   '{fermentation_additive}', '40000000-0000-0000-0000-000000000009', 'manufacturer_statement',
   '2026-11-01', 'active', '00000000-0000-0000-0000-000000000001', now());

-- Every row of every public table, and of auth's and storage's that matter, as text: to see where a
-- shopper's id is, in whatever column, and that nothing else changed.
create function pg_temp.everything()
returns table (place text, line text) language plpgsql as $$
declare
  t text;
begin
  for t in
    select c.oid::regclass::text from pg_class c
    where c.relkind = 'r' and (c.relnamespace = 'public'::regnamespace
      or c.oid in ('auth.users'::regclass, 'auth.audit_log_entries'::regclass,
        'storage.objects'::regclass))
  loop
    return query execute format('select %L::text, x::text from %s x', t, t);
  end loop;
end;
$$;
create temporary table before as select * from pg_temp.everything();
select is(
  (select count(distinct place)::integer from before where line like '%00000000000a%'), 9,
  'the shopper is in nine places: reads, suggestions, uses, scans, evidence, the owner''s log, their sign-in, its log and their photos');

-- 1. Who can delete

select ok(not has_function_privilege('anon', 'public.delete_shopper(uuid)', 'execute'),
  'nobody without a session can call it');
select ok(not has_function_privilege('authenticated', 'public.delete_shopper(uuid)', 'execute'),
  'nor a shopper, for themselves or anyone else');
set local role authenticated;
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-00000000000a", "role": "authenticated", "is_anonymous": true}';
select throws_ok($$select public.delete_shopper('00000000-0000-0000-0000-00000000000b')$$, '42501',
  'permission denied for function delete_shopper', 'and one who tries is refused');

reset role;
set local role service_role;
set local request.jwt.claims to '{"role": "service_role"}';
select throws_ok($$select public.delete_shopper('00000000-0000-0000-0000-000000000001')$$, '42501',
  'The owner''s account can''t be deleted from the app.', 'the owner''s account is refused');
select throws_ok('select public.delete_shopper(null)', '22023', 'Say whose data to delete.',
  'and so is nobody');

-- 2. The photos first

create function pg_temp.photos(answer jsonb, bucket text) returns text[] language sql as $$
  select array(select jsonb_array_elements_text(answer -> 'photos' -> bucket) order by 1);
$$;
create temporary table answers (name text, answer jsonb);
insert into answers select 'photos', public.delete_shopper('00000000-0000-0000-0000-00000000000a');
select is((select answer -> 'deleted' from answers where name = 'photos'), 'false'::jsonb,
  'with photos still there, it isn''t done');
select is((select pg_temp.photos(answer, 'label-photos') from answers where name = 'photos'),
  '{labels/a-published.jpg,labels/a-waiting.jpg}'::text[],
  'it names their label photos, published ones included, and nobody else''s');
select is((select pg_temp.photos(answer, 'evidence-photos') from answers where name = 'photos'),
  array['00000000-0000-0000-0000-00000000000a/1/left-behind.jpg',
    '00000000-0000-0000-0000-00000000000a/1/try.jpg', '00000000-0000-0000-0000-00000000000a/2/try.jpg'],
  'and everything in their evidence folder, with what a try left behind');
reset role;
select is_empty(
  'select * from before except select * from pg_temp.everything()',
  'and nothing has changed');

-- The Storage API deletes them, except one. (Moved here: only the API may delete a file's row.)
update storage.objects set name = 'deleted/' || id, bucket_id = 'label-photos'
where name in ('labels/a-published.jpg', 'labels/a-waiting.jpg')
  or name like '00000000-0000-0000-0000-00000000000a/1/%';
select is(public.delete_shopper('00000000-0000-0000-0000-00000000000a'),
  '{"deleted": false, "photos": {"label-photos": [],
    "evidence-photos": ["00000000-0000-0000-0000-00000000000a/2/try.jpg"]}}'::jsonb,
  'one photo that stayed is named again, and holds up the rest');
select is((select count(*)::integer from public.submissions
  where submitted_by = '00000000-0000-0000-0000-00000000000a'), 2, 'so their suggestions are still there');

-- 3. Then the rest

-- A pre-check is reading the waiting suggestion's evidence meanwhile.
select isnt(public.claim_submission_check('50000000-0000-0000-0000-0000000000a2'), null,
  'a pre-check takes their suggestion');
update storage.objects set name = 'deleted/' || id, bucket_id = 'label-photos'
where name like '00000000-0000-0000-0000-00000000000a/%';
set local role service_role;
select is(public.delete_shopper('00000000-0000-0000-0000-00000000000a'), '{"deleted": true}'::jsonb,
  'with the photos gone, the rest goes');
reset role;

create temporary table after as select * from pg_temp.everything();
select is_empty(
  $$select * from after where line like '%00000000000a%'$$,
  'their id isn''t in any table, in any column, nor in the sign-ins or their log');
select is_empty(
  $$select place, line from after where line like '%wrote to a.%' and line not like '(40000000-%9,%'$$,
  'nor is their note, but for the owner''s own copy');
select is_empty(
  $$select * from before
    where line like '%00000000000b%' and place not in ('storage.objects')
    except select * from after$$,
  'everything with another shopper''s id is as it was, to the letter');
select is(
  (select count(*)::integer from after where line like '%00000000000b%'),
  (select count(*)::integer from before where line like '%00000000000b%'), 'and all of it');
select results_eq(
  $$select place, count(*)::integer from after group by place order by place$$,
  $$select place, count(*)::integer - case place
      when 'auth.audit_log_entries' then 1 when 'auth.users' then 1 when 'ai_usage' then 1
      when 'evidence' then 2 when 'label_reads' then 3 when 'scans' then 1
      when 'submissions' then 2 else 0 end
    from before group by place order by place$$,
  'no table lost any other row');

-- What stays, without them.
select is(
  (select row(raw_text, photo_path)::text from public.ingredient_snapshots
   where id = '11000000-0000-0000-0000-000000000002'),
  row('Milk, enzymes'::text, null::text)::text,
  'the list published from their photo stays, and no longer points to it');
select is(
  (select photo_path from public.ingredient_snapshots where id = '11000000-0000-0000-0000-000000000003'),
  'labels/b-older.jpg', 'another list keeps its photo');
select is(
  (select row(read_id, second_read_id)::text from public.label_list_changes),
  row(null::uuid, '21000000-0000-0000-0000-0000000000b1'::uuid)::text,
  'the list change the owner sees forgets their read, not the other shopper''s');
select is(
  (select row(status, evidence_kind, evidence_date, evidence_id, submission_id)::text from public.rules
   where scope_id = '00012345678905'),
  row('active'::text, 'manufacturer_statement'::text, '2026-11-01'::date, null::uuid, null::uuid)::text,
  'the rule approved on their evidence stays, with its kind and date');
select is(
  (select row(link, note)::text from public.evidence where id = '40000000-0000-0000-0000-000000000009'),
  row('https://example.com/a'::text, 'Jo at the maker wrote to a.'::text)::text,
  'and so does the copy a brand rule rests on');
select is(
  (select details #> '{checked,evidence}' from public.admin_actions a
   join public.rules r on r.id = a.rule_id where r.scope_id = '00012345678905'),
  '{"deleted": true}'::jsonb, 'the owner''s log says their evidence was deleted');
select is(
  (select row(details ->> 'statements', details #>> '{checked,fingerprint}',
     details #>> '{evidence,kind}')::text
   from public.admin_actions a join public.rules r on r.id = a.rule_id
   where r.scope_id = '00012345678905'),
  row('["The enzymes come only from fermentation."]'::text, 'print-1'::text,
    'manufacturer_statement'::text)::text,
  'and keeps the rest of what was approved');

-- 4. Again, and after

set local role service_role;
select is(public.delete_shopper('00000000-0000-0000-0000-00000000000a'), '{"deleted": true}'::jsonb,
  'deleting them again finds nothing left to do');
select is(public.delete_shopper('00000000-0000-0000-0000-00000000000c'), '{"deleted": true}'::jsonb,
  'and so does deleting someone who was never here');
select is(
  public.store_submission_check('50000000-0000-0000-0000-0000000000a2', 1, '{"version": 3}', null),
  false, 'a pre-check that finishes later has nowhere to store what it read');
select is(public.claim_submission_check('50000000-0000-0000-0000-0000000000a2'), null,
  'and one that starts later finds nothing to read');
select throws_ok(
  $$insert into public.label_reads (user_id, outcome, prompt_version, attempts, cost_usd)
    values ('00000000-0000-0000-0000-00000000000a', 'read', '2', '[]', 0)$$,
  '23503', null, 'a label read that finishes later can''t be logged');
select throws_ok(
  $$insert into public.evidence (note, submitted_by)
    values ('Late.', '00000000-0000-0000-0000-00000000000a')$$,
  '23503', null, 'nor can evidence that was on its way');

-- Their access token still works for up to an hour.
reset role;
set local role authenticated;
set local request.jwt.claims to
  '{"sub": "00000000-0000-0000-0000-00000000000a", "role": "authenticated", "is_anonymous": true}';
select throws_ok($$select public.use_ai_quota('read_label')$$, '23503', null,
  'with it, nothing more can be sent to Claude');
select throws_ok(
  $$insert into public.scans (product_id) values ('10000000-0000-0000-0000-000000000001')$$,
  '23503', null, 'and no scan recorded');
reset role;

-- A photo that arrived after the last look is still found, in the folder of someone who's gone.
insert into storage.objects (bucket_id, name)
  values ('evidence-photos', '00000000-0000-0000-0000-00000000000a/3/late.jpg');
select is(public.delete_shopper('00000000-0000-0000-0000-00000000000a') #>> '{photos,evidence-photos,0}',
  '00000000-0000-0000-0000-00000000000a/3/late.jpg', 'a late photo is named if they''re deleted again');

-- 5. New tables

-- Whatever a shopper adds must go with them. These keys only forget the user instead, which is right
-- for what the owner did, and delete_shopper deletes evidence itself. Before adding one here, make
-- sure that it's the owner's, or that delete_shopper deletes it.
select is(
  array(
    select c.conrelid::regclass::text || '.' || a.attname::text
    from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f' and c.confrelid = 'auth.users'::regclass
      and c.connamespace = 'public'::regnamespace and c.confdeltype <> 'c'
    order by c.conrelid::regclass::text collate "C", a.attname),
  array['admin_actions.admin_id', 'brand_rule_exceptions.added_by', 'brand_rules.approved_by',
    'evidence.submitted_by', 'label_list_changes.seen_by', 'reviewed_words.reviewed_by',
    'rules.verified_by', 'submissions.reviewed_by'],
  'only these keep a row when its user goes');
select is_empty(
  $$select c.relname || '.' || a.attname from pg_class c
    join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
      and a.attname in ('user_id', 'shopper', 'shopper_id', 'submitted_by')
      and not exists (select from pg_constraint k
        where k.conrelid = c.oid and k.contype = 'f' and k.confrelid = 'auth.users'::regclass
          and a.attnum = any (k.conkey))$$,
  'and no column for a shopper is without a key to them');
select is(
  (select count(*)::integer from auth.users where id = '00000000-0000-0000-0000-00000000000b'), 1,
  'the other shopper is still signed up');

select * from finish();
rollback;
