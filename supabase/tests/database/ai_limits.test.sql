-- Per-shopper limits on the AI features (use_ai_quota). Run with `npx supabase test db`, which
-- needs a local database; CI runs it on every pull request. now() is fixed for the whole
-- transaction, so the waits in the messages are exact.
begin;

create extension if not exists pgtap with schema extensions;

select plan(24);

-- Five anonymous shoppers and a small test limit, set up as the database owner.

insert into auth.users (id, aud, role) values
  ('00000000-0000-0000-0000-00000000000a', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000b', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000c', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000d', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000e', 'authenticated', 'authenticated');

insert into public.ai_limits (action, label, per_hour, per_day, cost_usd)
  values ('test', 'test reads', 2, 3, 0.20);

-- Shopper B used it twice earlier today, and shopper C two days ago.
insert into public.ai_usage (user_id, action, used_at) values
  ('00000000-0000-0000-0000-00000000000b', 'test', now() - interval '2 hours'),
  ('00000000-0000-0000-0000-00000000000b', 'test', now() - interval '3 hours'),
  ('00000000-0000-0000-0000-00000000000c', 'test', now() - interval '2 days');

-- Without a session.

set local role anon;

select throws_ok($$select public.use_ai_quota('test')$$, '42501', null,
  'without a session, the AI features can''t be used');
select throws_ok(
  $$select public.use_ai_quota('test', '50000000-0000-0000-0000-000000000001')$$, '42501', null,
  'with a request id or not');

-- Shopper A: the hourly limit.

set local role authenticated;
set local request.jwt.claims to '{"sub": "00000000-0000-0000-0000-00000000000a", "role": "authenticated"}';

select is(public.use_ai_quota('test') - 'use_id',
  '{"action": "test", "remaining_this_hour": 1, "remaining_today": 2}'::jsonb,
  'a use is recorded, and says what''s left');
select lives_ok($$select public.use_ai_quota('test')$$, 'the second use this hour is allowed');
select throws_ok($$select public.use_ai_quota('test')$$, 'PT429',
  'You''ve reached the limit of 2 test reads an hour. Try again in 1 hour.',
  'the third use this hour is refused with a clear message');
select throws_ok($$select public.use_ai_quota('nope')$$, '22023', 'Unknown AI action "nope".',
  'an unknown feature is refused');

select is((select count(*) from public.ai_limits where action = 'read_label'), 1::bigint,
  'a shopper can read the limits');
select throws_ok($$update public.ai_limits set per_hour = 1000$$, '42501', null,
  'a shopper can''t change the limits');
select throws_ok($$select * from public.ai_usage$$, '42501', null,
  'a shopper can''t read the usage records');
select throws_ok($$delete from public.ai_usage$$, '42501', null,
  'a shopper can''t clear their usage');

-- Shopper B: the daily limit. Shopper A's uses don't count against them.

set local request.jwt.claims to '{"sub": "00000000-0000-0000-0000-00000000000b", "role": "authenticated"}';

select lives_ok($$select public.use_ai_quota('test')$$,
  'one shopper''s uses don''t count against another');
select throws_ok($$select public.use_ai_quota('test')$$, 'PT429',
  'You''ve reached the limit of 3 test reads a day. Try again in 21 hours.',
  'a use past the daily limit is refused with a clear message');

-- Shopper C: uses older than a day are cleared.

set local request.jwt.claims to '{"sub": "00000000-0000-0000-0000-00000000000c", "role": "authenticated"}';

select is(public.use_ai_quota('test') ->> 'remaining_today', '2',
  'uses older than a day don''t count');

-- Shopper D: the same request, sent again.

set local request.jwt.claims to '{"sub": "00000000-0000-0000-0000-00000000000d", "role": "authenticated"}';

select is(public.use_ai_quota('test', '50000000-0000-0000-0000-000000000001') - 'use_id',
  '{"action": "test", "remaining_this_hour": 1, "remaining_today": 2}'::jsonb,
  'a request''s use is recorded');
select is(public.use_ai_quota('test', '50000000-0000-0000-0000-000000000001') - 'use_id',
  '{"action": "test", "remaining_this_hour": 1, "remaining_today": 2}'::jsonb,
  'the same request sent again doesn''t use it again');
select is(public.use_ai_quota('test', '50000000-0000-0000-0000-000000000002') - 'use_id',
  '{"action": "test", "remaining_this_hour": 0, "remaining_today": 1}'::jsonb,
  'another request does');
select is(public.use_ai_quota('test', '50000000-0000-0000-0000-000000000001') - 'use_id',
  '{"action": "test", "remaining_this_hour": 0, "remaining_today": 1}'::jsonb,
  'over the limit, a request that has its use isn''t refused');
select throws_ok(
  $$select public.use_ai_quota('test', '50000000-0000-0000-0000-000000000003')$$, 'PT429',
  'You''ve reached the limit of 2 test reads an hour. Try again in 1 hour.',
  'but a new one is');

-- Shopper E: the same request id from someone else.

set local request.jwt.claims to '{"sub": "00000000-0000-0000-0000-00000000000e", "role": "authenticated"}';

select is(public.use_ai_quota('test', '50000000-0000-0000-0000-000000000001') ->> 'remaining_today',
  '2', 'another shopper''s request with the same id uses their own');

-- A use covers ten tries of its request, so it can't be sent without end.

reset role;

select is(
  (select array_agg(tries order by request_id) from public.ai_usage
   where user_id = '00000000-0000-0000-0000-00000000000d'),
  '{3,1}'::smallint[], 'a use counts its tries');
update public.ai_usage set tries = 10, used_at = now() - interval '2 hours'
where user_id = '00000000-0000-0000-0000-00000000000d';

set local role authenticated;
set local request.jwt.claims to '{"sub": "00000000-0000-0000-0000-00000000000d", "role": "authenticated"}';

select is(public.use_ai_quota('test', '50000000-0000-0000-0000-000000000001') - 'use_id',
  '{"action": "test", "remaining_this_hour": 1, "remaining_today": 0}'::jsonb,
  'after ten tries, a request uses another');
select throws_ok(
  $$select public.use_ai_quota('test', '50000000-0000-0000-0000-000000000002')$$, 'PT429', null,
  'if there is one');

reset role;

select is(
  (select count(*) from public.ai_usage where user_id = '00000000-0000-0000-0000-00000000000c'),
  1::bigint, 'uses older than a day are deleted');
select is((select count(*) from public.ai_usage where user_id = '00000000-0000-0000-0000-00000000000a'),
  2::bigint, 'refused uses aren''t recorded');

select * from finish();
rollback;
