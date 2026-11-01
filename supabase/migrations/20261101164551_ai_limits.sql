-- Per-shopper limits on the features that call Claude (label photos, package photos, claim
-- checks), so one install, or a script posing as many, can't run up the bill.
--
-- Every Edge Function that calls Claude first calls use_ai_quota() as the signed-in shopper. Over
-- a limit, it raises an error that the API returns as HTTP 429, with a message the app can show
-- as it is and the details in machine-readable form.

-- The limits. Change a row to change a limit; no deploy needed.
create table public.ai_limits (
  action text primary key,
  -- How messages name it: "You've reached the limit of 20 label reads an hour."
  label text not null,
  per_hour integer not null check (per_hour > 0),
  per_day integer not null check (per_day >= per_hour)
);

insert into public.ai_limits (action, label, per_hour, per_day) values
  ('read_label', 'label reads', 20, 100),
  ('read_package_front', 'package photo reads', 20, 100),
  ('check_submission', 'claim checks', 10, 30);

-- Each shopper's uses in the last day. Older rows are deleted as new ones come in.
create table public.ai_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  action text not null references public.ai_limits (action) on update cascade on delete cascade,
  used_at timestamptz not null default now()
);

create index ai_usage_user_action_used_at on public.ai_usage (user_id, action, used_at desc);

-- "12 minutes", "1 hour", "22 hours": how long until the next use is allowed, rounded up.
create function public.ai_wait_text(wait interval)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when minutes < 60 then minutes || case when minutes = 1 then ' minute' else ' minutes' end
    else ceil(minutes / 60.0)::integer
      || case when ceil(minutes / 60.0) = 1 then ' hour' else ' hours' end
  end
  from (select greatest(1, ceil(extract(epoch from wait) / 60))::integer as minutes) as w;
$$;

-- Records one use of an AI feature by the signed-in shopper, or refuses if it would go over a
-- limit. Returns what's left: {"action": "read_label", "remaining_this_hour": 19, ...}.
create function public.use_ai_quota(action text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  shopper uuid := auth.uid();
  lim public.ai_limits;
  hour_count integer;
  day_count integer;
  wait interval;
begin
  if shopper is null then
    raise exception using errcode = '42501', message = 'Sign in first.';
  end if;

  select * into lim from public.ai_limits l where l.action = use_ai_quota.action;
  if not found then
    raise exception using errcode = '22023', message = format('Unknown AI action "%s".', action);
  end if;

  -- One request at a time per shopper and feature, so two at once can't both slip under a limit.
  perform pg_advisory_xact_lock(hashtextextended(shopper::text || ':' || lim.action, 0));

  delete from public.ai_usage u
  where u.user_id = shopper and u.action = lim.action and u.used_at <= now() - interval '1 day';

  select count(*) filter (where u.used_at > now() - interval '1 hour'), count(*)
  into hour_count, day_count
  from public.ai_usage u
  where u.user_id = shopper and u.action = lim.action;

  -- Uses are never recorded past a limit, so the oldest use in the window is the next to expire.
  if hour_count >= lim.per_hour then
    select min(u.used_at) + interval '1 hour' - now() into wait
    from public.ai_usage u
    where u.user_id = shopper and u.action = lim.action and u.used_at > now() - interval '1 hour';
    raise exception using
      errcode = 'PT429',
      message = format('You''ve reached the limit of %s %s an hour. Try again in %s.',
        lim.per_hour, lim.label, public.ai_wait_text(wait)),
      detail = jsonb_build_object(
        'action', lim.action, 'limit', lim.per_hour, 'window', 'hour',
        'retry_after_seconds', ceil(extract(epoch from wait))::integer)::text;
  end if;

  if day_count >= lim.per_day then
    select min(u.used_at) + interval '1 day' - now() into wait
    from public.ai_usage u
    where u.user_id = shopper and u.action = lim.action;
    raise exception using
      errcode = 'PT429',
      message = format('You''ve reached the limit of %s %s a day. Try again in %s.',
        lim.per_day, lim.label, public.ai_wait_text(wait)),
      detail = jsonb_build_object(
        'action', lim.action, 'limit', lim.per_day, 'window', 'day',
        'retry_after_seconds', ceil(extract(epoch from wait))::integer)::text;
  end if;

  insert into public.ai_usage (user_id, action) values (shopper, lim.action);

  return jsonb_build_object(
    'action', lim.action,
    'remaining_this_hour', lim.per_hour - hour_count - 1,
    'remaining_today', lim.per_day - day_count - 1);
end;
$$;

-- Access: shoppers can read the limits and use their own quota. They can't see or change the
-- usage records, which only use_ai_quota() writes.

alter table public.ai_limits enable row level security;
revoke all on table public.ai_limits from anon, authenticated;
grant select on table public.ai_limits to authenticated;
create policy "Signed-in users can read the AI limits"
  on public.ai_limits for select to authenticated using (true);

alter table public.ai_usage enable row level security;
revoke all on table public.ai_usage from anon, authenticated;

revoke execute on function public.ai_wait_text(interval) from public, anon, authenticated;
revoke execute on function public.use_ai_quota(text) from public, anon;
grant execute on function public.use_ai_quota(text) to authenticated;
