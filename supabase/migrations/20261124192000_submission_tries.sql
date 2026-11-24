-- Two tries of the same suggestion at the same moment (a follow-up of build plan step 5.2). The app
-- sends a suggestion again, with the same request id, when the answer didn't come back, and the
-- first try may still be running. Two things went wrong, found by Codex while reviewing step 5.3:
--
-- - Both tries used the shopper's quota.
-- - Both put their photo at the same path, so the first one there served both. If the other try was
--   stored first, the one that had uploaded the photo took it for its own unused one and removed
--   it, and the suggestion lost its evidence.
--
-- Now:
--
-- 1. use_ai_quota takes the request's id, and records one use for it.
-- 2. Each try of a suggestion puts its photo at a path of its own, so no try can remove another's.
--    store_submission, which takes one try of a request at a time, decides whose is the evidence,
--    and says which photos of the request nothing points to. The function removes those.
--
-- The submit-correction function from before this keeps working, with the race, until the new one
-- is deployed.

-- 1. The quota: one use for a request, sent again or not

alter table public.ai_usage
  -- What the use was for, chosen by the caller. Null when each call is a use of its own.
  add column request_id uuid,
  -- How often it was sent, so one use can't pay for uploading photos without end.
  add column tries smallint not null default 1 check (tries >= 1);

-- Replaced rather than overloaded, so a call without a request id has one function to find.
drop function public.use_ai_quota(text);

-- Records one use of an AI feature by the signed-in shopper, or refuses if it would go over a
-- limit. Returns what's left: {"action": "read_label", "remaining_this_hour": 19, ...}. A request
-- id's use covers ten tries of it within a day: those record no other use and are never refused.
create function public.use_ai_quota(action text, request_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  shopper uuid := auth.uid();
  lim public.ai_limits;
  used_before boolean;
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

  -- One request at a time per shopper and feature, so two at once can't both slip under a limit,
  -- or both record a use for the same request.
  perform pg_advisory_xact_lock(hashtextextended(shopper::text || ':' || lim.action, 0));

  delete from public.ai_usage u
  where u.user_id = shopper and u.action = lim.action and u.used_at <= now() - interval '1 day';

  update public.ai_usage u
  set tries = u.tries + 1
  where u.user_id = shopper and u.action = lim.action
    and u.request_id = use_ai_quota.request_id
    and u.tries < 10;
  used_before := found;

  select count(*) filter (where u.used_at > now() - interval '1 hour'), count(*)
  into hour_count, day_count
  from public.ai_usage u
  where u.user_id = shopper and u.action = lim.action;

  if used_before then
    return jsonb_build_object(
      'action', lim.action,
      'remaining_this_hour', greatest(0, lim.per_hour - hour_count),
      'remaining_today', greatest(0, lim.per_day - day_count));
  end if;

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

  insert into public.ai_usage (user_id, action, request_id)
  values (shopper, lim.action, use_ai_quota.request_id);

  return jsonb_build_object(
    'action', lim.action,
    'remaining_this_hour', lim.per_hour - hour_count - 1,
    'remaining_today', lim.per_day - day_count - 1);
end;
$$;

revoke execute on function public.use_ai_quota(text, uuid) from public, anon;
grant execute on function public.use_ai_quota(text, uuid) to authenticated;

-- 2. The photos: each try's own

-- A shopper's stored suggestion for a request, or null: {submission_id, status, direction, repeat,
-- unused_photos}. unused_photos are the request's photos in the evidence-photos bucket that no
-- evidence points to: another try's, or one that died before it could remove its own. Once the
-- suggestion is stored, no other try of it can be, so nothing will ever point to them.
create function public.stored_submission(shopper uuid, request_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'submission_id', s.id,
    'status', s.status,
    'direction', s.direction,
    'repeat', true,
    'unused_photos', coalesce((
      select jsonb_agg(o.name order by o.name collate "C")
      from storage.objects o
      where o.bucket_id = 'evidence-photos'
        and o.name like s.submitted_by::text || '/' || s.request_id::text || '%'
        and not exists (select from public.evidence e where e.file_path = o.name)
    ), '[]'::jsonb))
  from public.submissions s
  where s.submitted_by = stored_submission.shopper
    and s.request_id = stored_submission.request_id;
$$;

revoke execute on function public.stored_submission(uuid, uuid) from public, anon, authenticated;
grant execute on function public.stored_submission(uuid, uuid) to service_role;

-- Writes a shopper's suggestion and its evidence, for the submit-correction function. Answers what
-- stored_submission does, with repeat false; the same request_id again answers with the first.
-- shown_fingerprint is the fingerprint of the ingredient list the shopper was shown. It must
-- still be the product's current list, so a claim and its evidence are always about the list the
-- shopper saw, never one that replaced it since (the app keeps recent scans on the phone).
-- Errors: P0002 for a product we don't have, 22023 with a message the app can show for anything
-- else wrong.
--
-- As in 20261122234500_corrections.sql, except that the answer names the photos it doesn't use, a
-- photo is at its try's own path, and it must be in the bucket.
create or replace function public.store_submission(
  shopper uuid,
  request_id uuid,
  barcode text,
  ingredient_id text,
  comes_from text[],
  direction text,
  safer_for text[],
  stricter_for text[],
  requested_scope text,
  file_path text,
  link text,
  note text,
  shown_fingerprint text
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  clean_link constant text := nullif(btrim(store_submission.link), '');
  clean_note constant text := nullif(btrim(store_submission.note), '');
  has_evidence constant boolean :=
    store_submission.file_path is not null or clean_link is not null or clean_note is not null;
  existing jsonb;
  lookup jsonb;
  entry public.ingredients;
  claim_text text;
  scope_id text;
  evidence_row uuid;
begin
  -- The foreign keys check that the shopper exists.
  if shopper is null then
    raise exception using errcode = '22023', message = 'Say who sent the suggestion.';
  end if;
  if store_submission.request_id is null then
    raise exception using errcode = '22023', message = 'Send a request_id with each suggestion.';
  end if;
  if shown_fingerprint is null then
    raise exception using
      errcode = '22023',
      message = 'Send the fingerprint of the ingredient list the shopper was shown.';
  end if;

  -- One answer per request, even when the same one arrives twice at once. The function counts on
  -- this lock: when a call's answer never came back, it calls again, and this waits until the
  -- first call is done.
  perform pg_advisory_xact_lock(
    hashtextextended('submission:' || shopper::text || ':' || store_submission.request_id::text, 0));
  existing := public.stored_submission(shopper, store_submission.request_id);
  if existing is not null then
    return existing;
  end if;

  -- lookup_product checks the barcode's form, and says what the shopper was shown.
  lookup := public.lookup_product(store_submission.barcode);
  if not (lookup ->> 'found')::boolean then
    raise exception using errcode = 'P0002', message = 'We don''t have that product.';
  end if;
  if shown_fingerprint is distinct from lookup -> 'ingredients' ->> 'fingerprint' then
    raise exception using
      errcode = '22023',
      message = 'This product''s ingredient list has changed since you opened it. Go back to the '
        || 'result to see the new list.';
  end if;

  if store_submission.ingredient_id is not null then
    select * into entry from public.ingredients i where i.id = store_submission.ingredient_id;
    if not found then
      raise exception using errcode = '22023', message = 'That ingredient isn''t in our database.';
    end if;
  end if;

  if store_submission.comes_from is not null then
    if entry.id is null then
      raise exception using errcode = '22023', message = 'Say which ingredient the claim is about.';
    end if;
    if cardinality(store_submission.comes_from) <> 1
      or not (store_submission.comes_from <@ entry.may_come_from) then
      raise exception using
        errcode = '22023',
        message = 'Pick one of the places the ingredient can come from.';
    end if;
    if store_submission.direction is null then
      raise exception using errcode = '22023', message = 'A claim about a source needs its direction.';
    end if;
    select c.label into claim_text
    from public.source_categories c
    where c.id = store_submission.comes_from[1];
  else
    if store_submission.direction is not null then
      raise exception using errcode = '22023', message = 'Only a claim about a source has a direction.';
    end if;
    -- Something else: the shopper's own explanation is the claim.
    if clean_note is null then
      raise exception using errcode = '22023', message = 'Explain what you found first.';
    end if;
    claim_text := 'Something else';
  end if;

  if store_submission.direction is distinct from 'stricter' and not has_evidence then
    raise exception using
      errcode = '22023',
      message = 'Add evidence first: a screenshot, photo, link, or a note about what you found.';
  end if;

  if store_submission.file_path is not null then
    -- A photo is stored where the function puts it: under the shopper and the request, named by
    -- the try. (Named by the request alone, from the function before this.)
    if store_submission.file_path !~ (
      '^' || shopper::text || '/' || store_submission.request_id::text
      || '(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})?\.(jpg|png|webp)$') then
      raise exception using errcode = '22023', message = 'That photo isn''t this suggestion''s.';
    end if;
    -- And is still there, so a call that arrives after its try gave up and removed the photo
    -- stores nothing.
    if not exists (
      select from storage.objects o
      where o.bucket_id = 'evidence-photos' and o.name = store_submission.file_path
    ) then
      raise exception using
        errcode = '22023', message = 'Your photo didn''t arrive. Send it again.';
    end if;
  end if;

  scope_id := case store_submission.requested_scope
    when 'product' then store_submission.barcode
    when 'product_line' then lookup -> 'product' ->> 'product_line_id'
    when 'brand' then lookup -> 'product' ->> 'brand_id'
  end;
  if store_submission.requested_scope is null
    or store_submission.requested_scope not in ('product', 'product_line', 'brand') then
    raise exception using errcode = '22023', message = 'Say which products the claim covers.';
  end if;

  if has_evidence then
    insert into public.evidence (file_path, link, note, submitted_by)
    values (store_submission.file_path, clean_link, clean_note, shopper)
    returning id into evidence_row;
  end if;

  insert into public.submissions (
    submitted_by, request_id, claim, barcode, product_id, ingredient_id, comes_from,
    requested_scope, requested_scope_id, evidence_id, direction, safer_for, stricter_for,
    label_fingerprint, label_source, label_date)
  values (
    shopper, store_submission.request_id, claim_text, lookup ->> 'barcode',
    (select p.id from public.products p where p.barcode = lookup ->> 'barcode'),
    store_submission.ingredient_id, store_submission.comes_from,
    store_submission.requested_scope, scope_id, evidence_row, store_submission.direction,
    store_submission.safer_for, store_submission.stricter_for,
    lookup -> 'ingredients' ->> 'fingerprint',
    lookup -> 'ingredients' ->> 'source',
    (lookup -> 'ingredients' ->> 'source_date')::date);

  return public.stored_submission(shopper, store_submission.request_id)
    || jsonb_build_object('repeat', false);
end;
$$;
