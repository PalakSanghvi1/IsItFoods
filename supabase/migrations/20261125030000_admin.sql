-- The admin web app (build plan step 5.4): the owner reviews shoppers' suggestions, approves rules,
-- and sees rules to check again and label photos waiting for approval.
--
-- Who the owner is, and what they may do, is decided here, never in the page:
--
-- - public.admins names the owner's account by its user id. Only the database owner can write it
--   (the SQL editor), so nobody becomes an admin by signing up, and no key the backend uses can
--   add one.
-- - The admin_* functions below run with the database owner's rights, so each first calls
--   require_admin(), which only lets through a signed-in, non-anonymous account in public.admins.
--   Functions rather than policies, because shoppers share the "authenticated" role: a grant on
--   submissions.ai_check, for one, would show them what gets past the pre-check.
-- - What makes a rule live (approve_submission, recheck_rule) only the admin-review Edge Function
--   can call, with the service role, after the rules engine has checked the rule again. Both check
--   that the reviewer is an admin too.
-- - Everything the owner does is logged in admin_actions, in the same transaction.
--
-- The functions the deployed submit-correction calls are unchanged.

-- 1. Who the owner is

create table public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);

alter table public.admins enable row level security;
revoke all on table public.admins from public, anon, authenticated, service_role;
grant select on table public.admins to service_role;

-- Whether this account is an admin's. An anonymous one never is.
create function public.is_admin_user(who uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select from public.admins a
    join auth.users u on u.id = a.user_id
    where a.user_id = who and not u.is_anonymous);
$$;

-- Whether the caller is an admin: their session says it isn't anonymous, and their account is in
-- admins. Without a session, or with one that doesn't say, they aren't.
create function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((auth.jwt() -> 'is_anonymous') = 'false'::jsonb, false)
    and public.is_admin_user(auth.uid());
$$;

create function public.require_admin()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception using errcode = '42501', message = 'Only the owner can do this.';
  end if;
  return auth.uid();
end;
$$;

revoke execute on function public.is_admin_user(uuid) from public, anon, authenticated;
grant execute on function public.is_admin_user(uuid) to service_role;
revoke execute on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;
revoke execute on function public.require_admin() from public, anon, authenticated, service_role;

-- 2. What an action records

-- Append-only: nothing writes it but the functions below, and nothing changes or deletes a row.
create table public.admin_actions (
  id uuid primary key default gen_random_uuid(),
  at timestamptz not null default clock_timestamp(),
  admin_id uuid references auth.users (id) on delete set null,
  action text not null check (action in (
    'approve', 'reject', 'ask_for_info', 'close', 'reopen', 'check_again',
    'retire_rule', 'recheck_rule', 'publish_label', 'dismiss_label')),
  submission_id uuid references public.submissions (id) on delete set null,
  rule_id uuid references public.rules (id) on delete set null,
  label_read_id uuid references public.label_reads (id) on delete set null,
  -- For the owner only, unlike submissions.decision_notes, which the shopper can read.
  note text check (char_length(note) <= 2000),
  -- What's needed to see later why: the rules as approved and what the owner confirmed about them,
  -- the list they were checked against, the engine's direction and effects, the release.
  details jsonb not null default '{}' check (jsonb_typeof(details) = 'object'),
  -- The page's id for an action, so sending it again after a lost answer does it once.
  request_id uuid unique
);

create index admin_actions_submission_id on public.admin_actions (submission_id);
create index admin_actions_rule_id on public.admin_actions (rule_id);
create index admin_actions_label_read_id on public.admin_actions (label_read_id);
create index admin_actions_admin_id on public.admin_actions (admin_id);

alter table public.admin_actions enable row level security;
revoke all on table public.admin_actions from public, anon, authenticated, service_role;
grant select on table public.admin_actions to service_role;

-- A rule knows the suggestion it came from, so every verdict can be followed back to it.
alter table public.rules
  add column submission_id uuid references public.submissions (id) on delete set null;
create index rules_submission_id on public.rules (submission_id);

-- Two active rules for exactly the same spot either disagree, which publishing refuses, or say the
-- same twice. One has to be retired first.
create unique index rules_one_active_per_spot on public.rules
  (scope, scope_id, market, ingredient_id, coalesce(within_ingredient_id, ''))
  where status = 'active';

-- The list itself, as it was when the rule was checked against it. Imports update a product's list
-- in place, so it can be gone by the time the rule has to be checked again.
alter table public.rule_labels
  add column list_text text;

-- A suggestion can be settled without a rule: the list was updated, or the ingredient database was.
alter table public.submissions drop constraint submissions_status_check;
alter table public.submissions add constraint submissions_status_check
  check (status in ('pending', 'approved', 'rejected', 'needs_info', 'done'));

-- A label photo the owner turned down. It can't count as a second photo of the list any more, so
-- it isn't confirmed either.
alter table public.label_reads
  add column dismissed_at timestamptz,
  add constraint label_reads_dismissed_not_confirmed
    check (dismissed_at is null or confirmed_at is null);

-- 3. Photos: the owner sees evidence and label photos with their own session

create policy "The owner can see evidence and label photos"
  on storage.objects for select to authenticated
  using (bucket_id in ('evidence-photos', 'label-photos') and (select public.is_admin()));

-- 4. Checking again. It calls Claude, so it uses a quota of the owner's own.

insert into public.ai_limits (action, label, per_hour, per_day)
values ('check_again', 'repeat checks', 20, 100);

-- Takes a suggestion for another run of its pre-check, whatever it was checked with before, and
-- answers as claim_submission_check does. Null when it isn't waiting (or waiting for information),
-- or a run is still going: one that was taken in the last five minutes and hasn't finished.
-- A check it already has stays until the new one is stored.
create function public.claim_submission_recheck(submission uuid, reviewer uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  claimed public.submissions;
  proof public.evidence;
begin
  if not public.is_admin_user(reviewer) then
    raise exception using errcode = '42501', message = 'Only the owner can do this.';
  end if;

  update public.submissions s
  set ai_check_attempts = s.ai_check_attempts + 1,
    ai_check_claimed_at = clock_timestamp(),
    ai_check_error = null
  where s.id = claim_submission_recheck.submission
    and s.status in ('pending', 'needs_info')
    and (
      s.ai_check_claimed_at is null
      or s.ai_check_claimed_at < now() - interval '5 minutes'
      or s.ai_check_error is not null
      or s.ai_checked_at >= s.ai_check_claimed_at)
  returning s.* into claimed;
  if not found then
    return null;
  end if;

  if claimed.evidence_id is not null then
    select * into proof from public.evidence e where e.id = claimed.evidence_id;
  end if;

  insert into public.admin_actions (admin_id, action, submission_id, details)
  values (reviewer, 'check_again', claimed.id,
    jsonb_build_object('attempt', claimed.ai_check_attempts));

  return jsonb_build_object(
    'submission_id', claimed.id,
    'attempt', claimed.ai_check_attempts,
    'claim', claimed.claim,
    'ingredient_id', claimed.ingredient_id,
    'comes_from', claimed.comes_from,
    'requested_scope', claimed.requested_scope,
    'label_fingerprint', claimed.label_fingerprint,
    'evidence', case when proof.id is not null then jsonb_build_object(
      'file_path', proof.file_path, 'link', proof.link, 'note', proof.note) end,
    'lookup', case when claimed.barcode is not null
      then public.lookup_product(claimed.barcode) end);
end;
$$;

-- Stores that run's result, or why it failed. Answers false, and stores nothing, when the run is no
-- longer the suggestion's latest or has already finished, or the suggestion has been decided since.
create function public.store_submission_recheck(
  submission uuid,
  attempt integer,
  result jsonb,
  error text
)
returns boolean
language plpgsql
set search_path = ''
as $$
begin
  if (result is null) = (error is null) then
    raise exception using
      errcode = '22023',
      message = 'Send either the check''s result or why it failed.';
  end if;
  update public.submissions s
  set ai_check = coalesce(result, s.ai_check),
    ai_checked_at = case when result is not null then clock_timestamp() else s.ai_checked_at end,
    ai_check_error = left(error, 500)
  where s.id = store_submission_recheck.submission
    and s.ai_check_attempts = attempt
    and attempt > 0
    and s.status in ('pending', 'needs_info')
    and s.ai_check_error is null
    and (s.ai_checked_at is null or s.ai_checked_at < s.ai_check_claimed_at);
  return found;
end;
$$;

revoke execute on function public.claim_submission_recheck(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.claim_submission_recheck(uuid, uuid) to service_role;
revoke execute on function public.store_submission_recheck(uuid, integer, jsonb, text)
  from public, anon, authenticated;
grant execute on function public.store_submission_recheck(uuid, integer, jsonb, text)
  to service_role;

-- 5. Approving

-- The active rules for these ingredients and the labels they were checked against, as one value
-- that changes when any of them does. The Edge Function reads it before judging with the rules,
-- and approving refuses when it has changed since.
create function public.rules_state(ingredients text[])
returns text
language sql
stable
set search_path = ''
as $$
  select md5(coalesce(jsonb_agg(
    jsonb_build_array(
      r.id, r.scope, r.scope_id, r.market, r.ingredient_id, r.within_ingredient_id, r.comes_from,
      r.evidence_kind, r.evidence_date, (
        select jsonb_agg(jsonb_build_array(l.barcode, l.fingerprint) order by l.barcode)
        from public.rule_labels l
        where l.rule_id = r.id))
    order by r.id)::text, ''))
  from public.rules r
  where r.status = 'active' and r.ingredient_id = any (rules_state.ingredients);
$$;

-- The product's current list, as what the owner approved from. Refuses when that isn't how things are
-- any more. `checked` is {fingerprint, format, release, ingredients, rules_state}. Call it with the
-- rules lock held, and use the list it answers with: an import can commit another one at any moment.
-- A rule then keeps the fingerprint of the list it was judged with, and doesn't count for another.
create function public.unchanged_list(barcode text, checked jsonb)
returns table (raw_text text, fingerprint text, source text, source_date date)
language plpgsql
set search_path = ''
as $$
declare
  list record;
  newest text;
begin
  select cur.raw_text, cur.fingerprint, cur.source, cur.source_date into list
  from public.current_ingredient_list(unchanged_list.barcode) cur;
  if list.fingerprint is null or list.fingerprint is distinct from checked ->> 'fingerprint' then
    raise exception using
      errcode = 'PT409',
      message = 'The product''s ingredient list has changed since you opened this. Look at it again.';
  end if;

  select r.version into newest
  from public.knowledge_base_releases r
  where r.format = (checked ->> 'format')::integer
  order by r.published_at desc
  limit 1;
  if newest is null or newest is distinct from checked ->> 'release' then
    raise exception using
      errcode = 'PT409',
      message = 'The ingredient database was published again since you opened this. Look at it again.';
  end if;

  if public.rules_state(array(select jsonb_array_elements_text(checked -> 'ingredients')))
    is distinct from checked ->> 'rules_state' then
    raise exception using
      errcode = 'PT409',
      message = 'A rule for this product has changed since you opened this. Look at it again.';
  end if;

  return query select list.raw_text, list.fingerprint, list.source, list.source_date;
end;
$$;

-- The evidence a rule points to: the owner's own ({link, note}) when they gave some, or else the
-- shopper's, which the owner has now said the kind and date of.
create function public.reviewed_evidence(reviewer uuid, theirs uuid, evidence jsonb)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  said_kind constant text := evidence ->> 'kind';
  said_date constant date := (evidence ->> 'date')::date;
  own_link constant text := nullif(btrim(evidence #>> '{own,link}'), '');
  own_note constant text := nullif(btrim(evidence #>> '{own,note}'), '');
  row_id uuid;
begin
  if said_kind is null or said_date is null then
    raise exception using errcode = '22023', message = 'Say what the evidence is, and its date.';
  end if;
  if said_date > current_date then
    raise exception using errcode = '22023', message = 'The evidence''s date is in the future.';
  end if;
  if own_link is not null or own_note is not null then
    insert into public.evidence (kind, link, note, evidence_date, submitted_by)
    values (said_kind, own_link, own_note, said_date, reviewer)
    returning id into row_id;
  else
    -- A photo that's gone can't be what a rule rests on.
    if exists (
      select from public.evidence e
      where e.id = theirs and e.file_path is not null and not exists (
        select from storage.objects o
        where o.bucket_id = 'evidence-photos' and o.name = e.file_path)
    ) then
      raise exception using
        errcode = '22023', message = 'The shopper''s photo isn''t there any more. Add what you found.';
    end if;
    update public.evidence e set kind = said_kind, evidence_date = said_date
    where e.id = theirs
    returning e.id into row_id;
  end if;
  if row_id is null then
    raise exception using errcode = '22023', message = 'A rule needs evidence. Add what you found.';
  end if;
  return row_id;
end;
$$;

-- Approves a suggestion as one or more rules for its product, checked against the list as it is
-- now. The rules engine has checked them (admin-review); this checks what the database knows, with
-- nothing able to change in between.
--
-- approved: [{"ingredient", "within" (or null), "comes_from": [...]}], for this product alone.
-- evidence: {"kind", "date", "own": null or {"link", "note"}}.
-- checked: what the engine judged with, as unchanged_list takes it, and the shopper's evidence as the
-- owner saw it: "evidence_id" and "evidence" ({"file_path", "link", "note"} or null).
-- details: what the owner confirmed and the engine's answer, for the log.
-- Errors: 42501 not an admin, P0002 no such suggestion, PT409 things have changed, 22023 anything
-- else wrong, each with a message the page can show.
create function public.approve_submission(
  reviewer uuid,
  submission uuid,
  request_id uuid,
  approved jsonb,
  evidence jsonb,
  checked jsonb,
  note text,
  details jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  earlier public.admin_actions;
  item public.submissions;
  theirs public.evidence;
  proof uuid;
  list record;
  wanted jsonb;
  entry public.ingredients;
  sources text[];
  new_rule uuid;
  rule_ids uuid[] := '{}';
begin
  if not public.is_admin_user(reviewer) then
    raise exception using errcode = '42501', message = 'Only the owner can do this.';
  end if;
  if approve_submission.request_id is null then
    raise exception using errcode = '22023', message = 'Send a request_id with each approval.';
  end if;

  -- One change to the rules at a time, so nothing this checks can change before it's done.
  perform pg_advisory_xact_lock(hashtextextended('rules', 0));

  select * into earlier from public.admin_actions a
  where a.request_id = approve_submission.request_id;
  if found then
    if earlier.action <> 'approve'
      or earlier.submission_id is distinct from approve_submission.submission then
      raise exception using errcode = '22023', message = 'That request was for something else.';
    end if;
    return jsonb_build_object(
      'status', 'approved', 'rule_ids', earlier.details -> 'rule_ids', 'repeat', true);
  end if;

  select * into item from public.submissions s where s.id = approve_submission.submission for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'That suggestion isn''t there any more.';
  end if;
  if item.status not in ('pending', 'needs_info') then
    raise exception using
      errcode = 'PT409', message = 'This suggestion has already been decided. Reopen it first.';
  end if;
  if item.barcode is null then
    raise exception using errcode = '22023', message = 'This suggestion has no product.';
  end if;
  select * into theirs from public.evidence e where e.id = item.evidence_id for update;
  if item.evidence_id is distinct from (checked ->> 'evidence_id')::uuid
    or coalesce(checked -> 'evidence', 'null') is distinct from (
      case when theirs.id is null then 'null'::jsonb else jsonb_build_object(
        'file_path', theirs.file_path, 'link', theirs.link, 'note', theirs.note) end) then
    raise exception using errcode = 'PT409', message = 'The evidence has changed. Look at it again.';
  end if;

  -- The product's label lock, as in confirm_label_read, so a label photo can't replace the list.
  perform pg_advisory_xact_lock(hashtextextended('label-photo:' || item.barcode, 0));
  select * into list from public.unchanged_list(item.barcode, checked);

  if jsonb_typeof(approved) is distinct from 'array'
    or jsonb_array_length(approved) not between 1 and 10 then
    raise exception using errcode = '22023', message = 'Approve one rule or a few.';
  end if;
  proof := public.reviewed_evidence(reviewer, item.evidence_id, approve_submission.evidence);

  for wanted in select e.value from jsonb_array_elements(approved) e loop
    select * into entry from public.ingredients i where i.id = wanted ->> 'ingredient';
    if not found then
      raise exception using errcode = '22023', message = 'That ingredient isn''t in our database.';
    end if;
    sources := array(select jsonb_array_elements_text(wanted -> 'comes_from'));
    if cardinality(sources) = 0 or not (sources <@ entry.may_come_from) then
      raise exception using
        errcode = '22023', message = 'Pick from the places the ingredient can come from.';
    end if;
    begin
      insert into public.rules
        (scope, scope_id, market, ingredient_id, within_ingredient_id, comes_from, evidence_kind,
         evidence_date, evidence_id, status, verified_by, verified_at, submission_id)
      values
        ('product', item.barcode, 'US', entry.id, wanted ->> 'within', sources,
         approve_submission.evidence ->> 'kind', (approve_submission.evidence ->> 'date')::date,
         proof, 'active', reviewer, now(), item.id)
      returning id into new_rule;
    exception when unique_violation then
      raise exception using
        errcode = 'PT409',
        message = 'There''s already an active rule for that ingredient in this product. Retire it first.';
    end;
    insert into public.rule_labels (rule_id, barcode, fingerprint, list_text)
    values (new_rule, item.barcode, list.fingerprint, list.raw_text);
    rule_ids := rule_ids || new_rule;
  end loop;

  update public.submissions s
  set status = 'approved', reviewed_by = reviewer, decision_notes = null
  where s.id = item.id;

  insert into public.admin_actions
    (admin_id, action, submission_id, rule_id, note, details, request_id)
  values
    (reviewer, 'approve', item.id, rule_ids[1], nullif(btrim(approve_submission.note), ''),
     coalesce(approve_submission.details, '{}') || jsonb_build_object(
       'rule_ids', to_jsonb(rule_ids),
       'approved', approved,
       'evidence', approve_submission.evidence || jsonb_build_object('id', proof),
       'checked', checked,
       'list', jsonb_build_object('barcode', item.barcode, 'text', list.raw_text,
         'fingerprint', list.fingerprint, 'source', list.source, 'source_date', list.source_date)),
     approve_submission.request_id);

  return jsonb_build_object(
    'status', 'approved', 'rule_ids', to_jsonb(rule_ids), 'repeat', false);
end;
$$;

-- Says a rule for one product still holds for its changed list, on new evidence. Same checks and
-- arguments as approve_submission. Not a broader rule: its evidence is about more than this product.
create function public.recheck_rule(
  reviewer uuid,
  rule uuid,
  barcode text,
  request_id uuid,
  evidence jsonb,
  checked jsonb,
  note text,
  details jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  earlier public.admin_actions;
  item public.rules;
  label public.rule_labels;
  list record;
  proof uuid;
begin
  if not public.is_admin_user(reviewer) then
    raise exception using errcode = '42501', message = 'Only the owner can do this.';
  end if;
  if recheck_rule.request_id is null then
    raise exception using errcode = '22023', message = 'Send a request_id with each check.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('rules', 0));

  select * into earlier from public.admin_actions a where a.request_id = recheck_rule.request_id;
  if found then
    if earlier.action <> 'recheck_rule' or earlier.rule_id is distinct from recheck_rule.rule then
      raise exception using errcode = '22023', message = 'That request was for something else.';
    end if;
    return jsonb_build_object('status', 'active', 'repeat', true);
  end if;

  select * into item from public.rules r where r.id = recheck_rule.rule for update;
  if not found or item.status <> 'active' then
    raise exception using errcode = 'P0002', message = 'That rule isn''t active any more.';
  end if;
  if item.scope <> 'product' then
    raise exception using
      errcode = '22023',
      message = 'Only a rule for one product can be checked again here. Retire this one instead.';
  end if;
  select * into label from public.rule_labels l
  where l.rule_id = item.id and l.barcode = recheck_rule.barcode;
  if not found then
    raise exception using errcode = 'P0002', message = 'The rule wasn''t checked against that product.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('label-photo:' || label.barcode, 0));
  select * into list from public.unchanged_list(label.barcode, checked);
  if list.fingerprint = label.fingerprint then
    raise exception using errcode = '22023', message = 'The rule is already checked against this list.';
  end if;

  -- The old evidence was about the old list, so it takes new evidence.
  proof := public.reviewed_evidence(reviewer, null, recheck_rule.evidence);
  update public.rules r
  set evidence_id = proof, evidence_kind = recheck_rule.evidence ->> 'kind',
    evidence_date = (recheck_rule.evidence ->> 'date')::date, verified_by = reviewer,
    verified_at = now()
  where r.id = item.id;
  update public.rule_labels l
  set fingerprint = list.fingerprint, list_text = list.raw_text, checked_at = now()
  where l.rule_id = item.id and l.barcode = label.barcode;

  insert into public.admin_actions
    (admin_id, action, submission_id, rule_id, note, details, request_id)
  values
    (reviewer, 'recheck_rule', item.submission_id, item.id, nullif(btrim(recheck_rule.note), ''),
     coalesce(recheck_rule.details, '{}') || jsonb_build_object(
       'evidence', recheck_rule.evidence || jsonb_build_object('id', proof),
       'checked', checked,
       'before', jsonb_build_object('fingerprint', label.fingerprint, 'text', label.list_text,
         'checked_at', label.checked_at, 'evidence_id', item.evidence_id,
         'evidence_kind', item.evidence_kind, 'evidence_date', item.evidence_date),
       'list', jsonb_build_object('barcode', label.barcode, 'text', list.raw_text,
         'fingerprint', list.fingerprint, 'source', list.source, 'source_date', list.source_date)),
     recheck_rule.request_id);
  return jsonb_build_object('status', 'active', 'repeat', false);
end;
$$;

revoke execute on function public.rules_state(text[]) from public, anon, authenticated;
grant execute on function public.rules_state(text[]) to service_role;
revoke execute on function public.unchanged_list(text, jsonb)
  from public, anon, authenticated, service_role;
revoke execute on function public.reviewed_evidence(uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
revoke execute on function
  public.approve_submission(uuid, uuid, uuid, jsonb, jsonb, jsonb, text, jsonb)
  from public, anon, authenticated;
grant execute on function
  public.approve_submission(uuid, uuid, uuid, jsonb, jsonb, jsonb, text, jsonb) to service_role;
revoke execute on function
  public.recheck_rule(uuid, uuid, text, uuid, jsonb, jsonb, text, jsonb)
  from public, anon, authenticated;
grant execute on function
  public.recheck_rule(uuid, uuid, text, uuid, jsonb, jsonb, text, jsonb) to service_role;

-- The only ways to make a rule count are those two, and the database owner (the SQL editor, the
-- dashboard's table editor, kb:publish and fingerprints:update). No other function the backend runs
-- with the service role writes rules, so none can by mistake, unchecked and unlogged.
revoke insert, update, delete, truncate on table public.rules, public.rule_labels from service_role;
-- The same for a label photo the owner publishes: admin_publish_label, below.
revoke execute on function public.approve_label_read(uuid) from service_role;

-- 6. The owner's other decisions, called from the page with the owner's own session

-- A note of a sensible length, or an error that says what's wanted.
create function public.admin_note(note text, wanted text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  clean constant text := nullif(btrim(note), '');
begin
  if clean is null then
    raise exception using errcode = '22023', message = wanted;
  end if;
  if char_length(clean) > 2000 then
    raise exception using errcode = '22023', message = 'Keep the note to 2000 characters.';
  end if;
  return clean;
end;
$$;
revoke execute on function public.admin_note(text, text)
  from public, anon, authenticated, service_role;

-- Rejects a suggestion, asks for more information, or closes it without a rule. The note is the
-- shopper's to read (submissions.decision_notes).
create function public.admin_decide(submission uuid, decision text, note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  reviewer constant uuid := public.require_admin();
  why text;
begin
  if decision is null or decision not in ('rejected', 'needs_info', 'done') then
    raise exception using errcode = '22023', message = 'Reject it, ask for information, or close it.';
  end if;
  why := public.admin_note(note, case decision
    when 'rejected' then 'Say why it''s rejected.'
    when 'needs_info' then 'Say what you need to know.'
    else 'Say what was done.' end);

  update public.submissions s
  set status = decision, reviewed_by = reviewer, decision_notes = why
  where s.id = admin_decide.submission and s.status in ('pending', 'needs_info');
  if not found then
    raise exception using
      errcode = 'PT409', message = 'This suggestion has already been decided. Reopen it first.';
  end if;

  insert into public.admin_actions (admin_id, action, submission_id, note)
  values (reviewer, case decision
      when 'rejected' then 'reject' when 'needs_info' then 'ask_for_info' else 'close' end,
    admin_decide.submission, why);
end;
$$;

-- Undoes a decision: the suggestion waits for review again, and the rules it made are retired.
create function public.admin_reopen(submission uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  reviewer constant uuid := public.require_admin();
  was text;
  retired uuid[];
begin
  perform pg_advisory_xact_lock(hashtextextended('rules', 0));
  select s.status into was from public.submissions s where s.id = admin_reopen.submission for update;
  if was is null then
    raise exception using errcode = 'P0002', message = 'That suggestion isn''t there any more.';
  end if;
  if was = 'pending' then
    raise exception using errcode = 'PT409', message = 'This suggestion is already waiting for review.';
  end if;

  with gone as (
    update public.rules r set status = 'retired'
    where r.submission_id = admin_reopen.submission and r.status = 'active'
    returning r.id
  )
  select coalesce(array_agg(g.id), '{}') into retired from gone g;

  update public.submissions s
  set status = 'pending', reviewed_by = null, decision_notes = null
  where s.id = admin_reopen.submission;

  insert into public.admin_actions (admin_id, action, submission_id, details)
  values (reviewer, 'reopen', admin_reopen.submission,
    jsonb_build_object('was', was, 'retired', to_jsonb(retired)));
  return jsonb_build_object('retired', to_jsonb(retired));
end;
$$;

-- Retires a rule, which then counts nowhere once it's published.
create function public.admin_retire_rule(rule uuid, note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  reviewer constant uuid := public.require_admin();
  why constant text := public.admin_note(note, 'Say why it''s retired.');
  came_from uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('rules', 0));
  update public.rules r set status = 'retired'
  where r.id = admin_retire_rule.rule and r.status = 'active'
  returning r.submission_id into came_from;
  if not found then
    raise exception using errcode = 'PT409', message = 'That rule isn''t active any more.';
  end if;
  insert into public.admin_actions (admin_id, action, submission_id, rule_id, note)
  values (reviewer, 'retire_rule', came_from, admin_retire_rule.rule, why);
end;
$$;

-- Publishes a label photo's list for everyone, as the owner saw it: next to the list with this
-- fingerprint, or none (null).
create function public.admin_publish_label(read_id uuid, beside_fingerprint text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  reviewer constant uuid := public.require_admin();
  candidate public.label_reads;
  was record;
  stored jsonb;
begin
  -- The barcode's lock first, as in approve_label_read.
  select * into candidate from public.label_reads r where r.id = admin_publish_label.read_id;
  if not found or candidate.barcode is null then
    raise exception using errcode = 'P0002', message = 'That label photo isn''t there any more.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('label-photo:' || candidate.barcode, 0));
  select cur.raw_text, cur.fingerprint, cur.source, cur.source_date into was
  from public.current_ingredient_list(candidate.barcode) cur;
  if was.fingerprint is distinct from beside_fingerprint then
    raise exception using
      errcode = 'PT409',
      message = 'The product''s ingredient list has changed since you opened this. Look at it again.';
  end if;

  -- The owner can't have checked the words against a photo that isn't there.
  if not exists (
    select from storage.objects o
    where o.bucket_id = 'label-photos' and o.name = candidate.photo_path
  ) then
    raise exception using
      errcode = '22023', message = 'The label photo isn''t there any more, so it can''t be checked.';
  end if;

  stored := public.approve_label_read(admin_publish_label.read_id);
  insert into public.admin_actions (admin_id, action, label_read_id, details)
  values (reviewer, 'publish_label', candidate.id, jsonb_build_object(
    'barcode', candidate.barcode, 'text', candidate.raw_text,
    'fingerprint', candidate.fingerprint, 'photo_path', candidate.photo_path, 'stored', stored,
    'before', case when was.fingerprint is not null then jsonb_build_object('text', was.raw_text,
      'fingerprint', was.fingerprint, 'source', was.source, 'source_date', was.source_date) end));
  return stored;
end;
$$;

-- Turns a label photo down. It no longer counts as a photo of its list.
create function public.admin_dismiss_label(read_id uuid, note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  reviewer constant uuid := public.require_admin();
  why constant text := public.admin_note(note, 'Say what''s wrong with it.');
  candidate public.label_reads;
begin
  -- The barcode's lock first, as in confirm_label_read.
  select * into candidate from public.label_reads r where r.id = admin_dismiss_label.read_id;
  if found and candidate.barcode is not null then
    perform pg_advisory_xact_lock(hashtextextended('label-photo:' || candidate.barcode, 0));
  end if;
  update public.label_reads r set dismissed_at = now(), confirmed_at = null
  where r.id = admin_dismiss_label.read_id
    and r.confirmed_at is not null and r.published_at is null;
  if not found then
    raise exception using errcode = 'PT409', message = 'That label photo isn''t waiting any more.';
  end if;
  insert into public.admin_actions (admin_id, action, label_read_id, note, details)
  values (reviewer, 'dismiss_label', candidate.id, why, jsonb_build_object(
    'barcode', candidate.barcode, 'fingerprint', candidate.fingerprint,
    'confirmed_at', candidate.confirmed_at));
end;
$$;

-- 7. What the page shows

-- A product's name and brand, as lookup_product gives them.
create function public.product_names(barcode text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'name', coalesce(p.name, o.name),
    'brand', coalesce(p.brand_name, p.brand_owner, o.brands))
  from (select product_names.barcode as code) b
  left join public.products p on p.barcode = b.code
  left join public.off_products o on o.barcode = b.code;
$$;
revoke execute on function public.product_names(text)
  from public, anon, authenticated, service_role;

-- The review queue: every suggestion waiting, and the last 100 decided.
create function public.admin_queue()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.require_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', s.id,
      'status', s.status,
      'created_at', s.created_at,
      'updated_at', s.updated_at,
      'barcode', s.barcode,
      'product', case when s.barcode is not null then public.product_names(s.barcode) end,
      'ingredient_id', s.ingredient_id,
      'comes_from', s.comes_from,
      'direction', s.direction) order by s.created_at desc, s.id)
    from (
      (select * from public.submissions w where w.status in ('pending', 'needs_info'))
      union all
      (select * from public.submissions d where d.status not in ('pending', 'needs_info')
       order by d.updated_at desc limit 100)
    ) s
  ), '[]'::jsonb);
end;
$$;

-- One suggestion, with everything the owner needs to decide it.
create function public.admin_submission(submission uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  item public.submissions;
  proof public.evidence;
begin
  perform public.require_admin();
  select * into item from public.submissions s where s.id = admin_submission.submission;
  if not found then
    return null;
  end if;
  select * into proof from public.evidence e where e.id = item.evidence_id;

  return jsonb_build_object(
    'id', item.id,
    'status', item.status,
    'created_at', item.created_at,
    'updated_at', item.updated_at,
    'claim', item.claim,
    'barcode', item.barcode,
    'ingredient_id', item.ingredient_id,
    'comes_from', item.comes_from,
    'requested_scope', item.requested_scope,
    'direction', item.direction,
    'safer_for', item.safer_for,
    'stricter_for', item.stricter_for,
    'label_fingerprint', item.label_fingerprint,
    'label_source', item.label_source,
    'label_date', item.label_date,
    'decision_notes', item.decision_notes,
    'shopper', jsonb_build_object(
      'id', left(item.submitted_by::text, 8),
      'earlier', (select count(*) from public.submissions o
        where o.submitted_by = item.submitted_by and o.created_at < item.created_at),
      'accepted', (select count(*) from public.submissions o
        where o.submitted_by = item.submitted_by and o.created_at < item.created_at
          and o.status in ('approved', 'done'))),
    'evidence', case when proof.id is not null then jsonb_build_object(
      'id', proof.id, 'kind', proof.kind, 'file_path', proof.file_path, 'link', proof.link,
      'note', proof.note, 'evidence_date', proof.evidence_date) end,
    'lookup', case when item.barcode is not null then public.lookup_product(item.barcode) end,
    'ai_check', item.ai_check,
    'ai_checked_at', item.ai_checked_at,
    'ai_check_attempts', item.ai_check_attempts,
    'ai_check_claimed_at', item.ai_check_claimed_at,
    'ai_check_error', item.ai_check_error,
    'rules', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id, 'status', r.status) order by r.created_at, r.id)
      from public.rules r where r.submission_id = item.id), '[]'::jsonb),
    'actions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'at', a.at, 'action', a.action, 'note', a.note) order by a.at desc)
      from public.admin_actions a where a.submission_id = item.id), '[]'::jsonb));
end;
$$;

-- Every rule, with the labels it was checked against (and the list each product has now), its
-- evidence, and the suggestion it came from.
create function public.admin_rules()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.require_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', r.id,
      'scope', r.scope,
      'scope_id', r.scope_id,
      'market', r.market,
      'product', case when r.scope = 'product' then public.product_names(r.scope_id) end,
      'ingredient_id', r.ingredient_id,
      'within_ingredient_id', r.within_ingredient_id,
      'comes_from', r.comes_from,
      'evidence_kind', r.evidence_kind,
      'evidence_date', r.evidence_date,
      'status', r.status,
      'verified_at', r.verified_at,
      'created_at', r.created_at,
      'updated_at', r.updated_at,
      'submission_id', r.submission_id,
      'labels', coalesce((
        select jsonb_agg(jsonb_build_object(
          'barcode', l.barcode, 'fingerprint', l.fingerprint, 'checked_at', l.checked_at,
          'current_fingerprint', cur.fingerprint) order by l.barcode)
        from public.rule_labels l
        left join lateral public.current_ingredient_list(l.barcode) cur on true
        where l.rule_id = r.id), '[]'::jsonb),
      'evidence', (
        select jsonb_build_object('id', e.id, 'file_path', e.file_path, 'link', e.link, 'note', e.note)
        from public.evidence e where e.id = r.evidence_id))
      order by r.created_at desc, r.id)
    from public.rules r
  ), '[]'::jsonb);
end;
$$;

-- What changed on labels: the rules to check again (rules_to_recheck), and the label photos that
-- wait for the owner, each with the list shoppers see now.
create function public.admin_label_changes()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.require_admin();
  return jsonb_build_object(
    'rechecks', coalesce((
      select jsonb_agg(jsonb_build_object(
        'rule_id', c.rule_id,
        'barcode', c.barcode,
        'checked_fingerprint', c.checked_fingerprint,
        'checked_at', c.checked_at,
        'checked_text', l.list_text,
        'lookup', public.lookup_product(c.barcode)) order by c.checked_at desc, c.rule_id, c.barcode)
      from public.rules_to_recheck c
      join public.rule_labels l on l.rule_id = c.rule_id and l.barcode = c.barcode
    ), '[]'::jsonb),
    'photos', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id,
        'barcode', p.barcode,
        'text', p.raw_text,
        'fingerprint', p.fingerprint,
        'photo_path', p.photo_path,
        'created_at', p.created_at,
        'confirmed_at', p.confirmed_at,
        'lookup', public.lookup_product(p.barcode),
        'rules', (select count(*) from public.rule_labels l
          join public.rules r on r.id = l.rule_id and r.status = 'active'
          where l.barcode = p.barcode and l.fingerprint <> p.fingerprint))
        order by p.confirmed_at desc, p.id)
      from public.label_reads p
      where p.confirmed_at is not null and p.published_at is null and p.raw_text is not null
        and p.photo_path is not null and p.fingerprint is not null
    ), '[]'::jsonb));
end;
$$;

-- Lists to look for ingredients we don't have in: the newest 500 label photos read for a product,
-- and the current lists of the 500 products with the newest suggestions.
create function public.admin_lists()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.require_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'from', l.found_in, 'barcode', l.barcode, 'product', public.product_names(l.barcode),
      'text', l.list_text, 'date', l.dated) order by l.dated desc, l.barcode)
    from (
      (select 'label_photo' as found_in, r.barcode, r.raw_text as list_text,
        r.created_at::date as dated
       from public.label_reads r
       where r.raw_text is not null and r.barcode is not null and r.dismissed_at is null
       order by r.created_at desc
       limit 500)
      union all
      (select 'suggestion', s.barcode, cur.raw_text, s.newest::date
       from (
         select w.barcode, max(w.created_at) as newest
         from public.submissions w
         where w.barcode is not null
         group by w.barcode
         order by newest desc
         limit 500) s
       cross join lateral public.current_ingredient_list(s.barcode) cur)
    ) l
  ), '[]'::jsonb);
end;
$$;

revoke execute on function
  public.admin_decide(uuid, text, text),
  public.admin_reopen(uuid),
  public.admin_retire_rule(uuid, text),
  public.admin_publish_label(uuid, text),
  public.admin_dismiss_label(uuid, text),
  public.admin_queue(),
  public.admin_submission(uuid),
  public.admin_rules(),
  public.admin_label_changes(),
  public.admin_lists()
  from public, anon;
grant execute on function
  public.admin_decide(uuid, text, text),
  public.admin_reopen(uuid),
  public.admin_retire_rule(uuid, text),
  public.admin_publish_label(uuid, text),
  public.admin_dismiss_label(uuid, text),
  public.admin_queue(),
  public.admin_submission(uuid),
  public.admin_rules(),
  public.admin_label_changes(),
  public.admin_lists()
  to authenticated;
