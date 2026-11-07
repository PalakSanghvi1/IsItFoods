-- The ingredient database releases the app downloads (knowledge_base_update). Run with
-- `npx supabase test db`, which needs a local database; CI runs it on every pull request.
begin;

create extension if not exists pgtap with schema extensions;

select plan(12);

insert into auth.users (id, aud, role)
  values ('00000000-0000-0000-0000-00000000000a', 'authenticated', 'authenticated');

-- Without a session.

set local role anon;

select throws_ok($$select public.knowledge_base_update(null, 1)$$, '42501', null,
  'without a session, nothing can be downloaded');

reset role;

-- A signed-in shopper, before anything is published.

set local role authenticated;
set local request.jwt.claims to '{"sub": "00000000-0000-0000-0000-00000000000a", "role": "authenticated"}';

select is(public.knowledge_base_update(null, 1), '{"version": null, "changed": false}'::jsonb,
  'before the first release, there is nothing newer than the copy the app ships with');

reset role;

-- Three releases: two in format 1, a day apart, and a newer one in format 2.

insert into public.knowledge_base_releases (version, format, release, ingredients, rules, published_at)
values
  ('v1-old', 1, '{"version": "v1-old"}', 186, 0, now() - interval '2 days'),
  ('v1-new', 1, '{"version": "v1-new"}', 187, 1, now() - interval '1 day'),
  ('v2', 2, '{"version": "v2"}', 187, 1, now());

set local role authenticated;
set local request.jwt.claims to '{"sub": "00000000-0000-0000-0000-00000000000a", "role": "authenticated"}';

select is(public.knowledge_base_update(null, 1) ->> 'version', 'v1-new',
  'an app with no release gets the newest one in its format');
select is(public.knowledge_base_update(null, 1) -> 'release', '{"version": "v1-new"}'::jsonb,
  'with the release itself');
select is(public.knowledge_base_update('v1-old', 1) -> 'changed', 'true'::jsonb,
  'an app with an older release is told it has changed');
select is(public.knowledge_base_update('v1-new', 1) -> 'changed', 'false'::jsonb,
  'an app with the newest release is told it hasn''t');
select ok(not (public.knowledge_base_update('v1-new', 1) ? 'release'),
  'and isn''t sent it again');
select is(public.knowledge_base_update('v1-new', 2) ->> 'version', 'v2',
  'an app that reads format 2 gets the newest format-2 release');
select is(public.knowledge_base_update(null, 3), '{"version": null, "changed": false}'::jsonb,
  'an app that reads a format nobody published gets nothing');

select throws_ok($$select * from public.knowledge_base_releases$$, '42501', null,
  'a shopper can''t read the releases table directly');
select throws_ok(
  $$insert into public.knowledge_base_releases (version, format, release, ingredients, rules)
    values ('fake', 1, '{}', 0, 0)$$,
  '42501', null, 'a shopper can''t publish a release');
select throws_ok($$delete from public.knowledge_base_releases$$, '42501', null,
  'or remove one');

reset role;

select * from finish();
rollback;
