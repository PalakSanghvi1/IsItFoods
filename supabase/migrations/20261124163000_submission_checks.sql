-- The AI pre-check of shoppers' suggestions (build plan step 5.3). submit-correction runs it in
-- the background, right after storing a suggestion: Claude reads the evidence, and the rules engine
-- works out whether it supports the claim, the narrowest rule it supports, and that rule's
-- conflicts (packages/engine/src/review). The result goes into submissions.ai_check, for the
-- reviewer. It never changes a verdict, a rule or the suggestion's status.
--
-- A suggestion's one use of the shopper's quota (use_ai_quota('check_submission'), spent when it
-- was sent) pays for its check. claim_submission_check hands it to one run at a time, twice at
-- most, so sending a request again can't run Claude over and over.

-- 1. What a check records, beside ai_check and ai_checked_at from 20261122234500_corrections.sql

alter table public.submissions
  -- Runs so far. A run that fails says why in ai_check_error, for the reviewer.
  add column ai_check_attempts smallint not null default 0 check (ai_check_attempts >= 0),
  add column ai_check_claimed_at timestamptz,
  add column ai_check_error text check (char_length(ai_check_error) <= 500),
  add constraint submissions_ai_check_is_object
    check (ai_check is null or jsonb_typeof(ai_check) = 'object'),
  add constraint submissions_ai_check_is_dated
    check ((ai_check is null) = (ai_checked_at is null));

comment on column public.submissions.ai_check is
  'The AI pre-check (step 5.3), as PreCheck in supabase/functions/_shared/pre-check.ts. Only for '
  'the reviewer: shoppers can''t read it.';

-- 2. Shoppers read their own suggestions, but not the pre-check of them: it would show what gets
-- past it. Until now they could read every column.

revoke select on table public.submissions from authenticated;
grant select (
  id, submitted_by, request_id, claim, barcode, product_id, ingredient_id, comes_from,
  requested_scope, requested_scope_id, evidence_id, label_fingerprint, label_source, label_date,
  direction, safer_for, stricter_for, status, reviewed_by, decision_notes, created_at, updated_at
) on table public.submissions to authenticated;

-- 3. Running a check

-- Takes a suggestion for one run of its pre-check, and answers with what the check needs: the
-- claim, its evidence, and the product with its current list (lookup_product). Null when there's
-- nothing to do: it isn't waiting for review, it's been checked, a run took it in the last five
-- minutes, or two runs have tried.
create function public.claim_submission_check(submission uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  claimed public.submissions;
  proof public.evidence;
begin
  update public.submissions s
  set ai_check_attempts = s.ai_check_attempts + 1,
    ai_check_claimed_at = now(),
    ai_check_error = null
  where s.id = claim_submission_check.submission
    and s.status = 'pending'
    and s.ai_checked_at is null
    and s.ai_check_attempts < 2
    and (s.ai_check_claimed_at is null or s.ai_check_claimed_at < now() - interval '5 minutes')
  returning s.* into claimed;
  if not found then
    return null;
  end if;

  if claimed.evidence_id is not null then
    select * into proof from public.evidence e where e.id = claimed.evidence_id;
  end if;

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

-- Stores a run's result, or why it failed. Answers false, and stores nothing, when the run is no
-- longer the suggestion's latest, or the suggestion has been checked or decided since.
create function public.store_submission_check(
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
  set ai_check = result,
    ai_checked_at = case when result is not null then now() end,
    ai_check_error = left(error, 500)
  where s.id = store_submission_check.submission
    and s.ai_check_attempts = attempt
    and attempt > 0
    and s.status = 'pending'
    and s.ai_checked_at is null;
  return found;
end;
$$;

revoke execute on function public.claim_submission_check(uuid) from public, anon, authenticated;
grant execute on function public.claim_submission_check(uuid) to service_role;
revoke execute on function public.store_submission_check(uuid, integer, jsonb, text)
  from public, anon, authenticated;
grant execute on function public.store_submission_check(uuid, integer, jsonb, text) to service_role;
