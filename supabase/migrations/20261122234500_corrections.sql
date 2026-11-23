-- Shoppers suggest corrections (build plan step 5.2): a claim about where an ingredient in a
-- product comes from, or something else they found, with evidence: a photo, a link or a note.
--
-- Everything goes through the submit-correction Edge Function, which acts for the signed-in
-- shopper with the service role:
-- 1. The rules engine says whether the claim would make verdicts stricter or safer
--    (claimDirection). A claim that could make any verdict less strict needs evidence; one that
--    can only make verdicts stricter doesn't.
-- 2. Every suggestion is pre-checked by Claude in step 5.3, so sending one uses one of the
--    shopper's claim checks (use_ai_quota('check_submission')). It's the only moment we have their
--    session: the pre-check itself may run later, with the service role.
-- 3. The photo goes into the private evidence-photos bucket, and store_submission() writes the
--    evidence and the submission in one transaction. It refuses a claim that isn't stricter
--    without evidence too, so the rule holds in the database as well.
--
-- Shoppers can no longer insert into evidence or submissions directly, so neither the evidence
-- rule nor the limit can be skipped. They still read only their own.

-- 1. What a submission records

alter table public.submissions
  -- The product's barcode as stored (GTIN-14). Products from Open Food Facts have no row in
  -- products, so product_id is set only when there is one.
  add column barcode text check (barcode ~ '^[0-9]{14}$'),
  -- The ingredient the claim is about, or null for something else about the product. kb:publish
  -- deletes entries the JSON no longer has, which leaves the claim's words.
  add column ingredient_id text references public.ingredients (id)
    on update cascade on delete set null,
  -- Where the shopper says it comes from: one of the ingredient's "may come from" categories, the
  -- shape of a rule. Null for something else.
  add column comes_from text[] check (comes_from is null or cardinality(comes_from) between 1 and 10),
  -- The product's list when the claim was sent, as lookup_product gave it: its fingerprint (what
  -- a rule records in rule_labels), source and date.
  add column label_fingerprint text,
  add column label_source text,
  add column label_date date,
  -- The diets for which the claim could make verdicts less strict, and stricter (claimDirection).
  add column safer_for text[],
  add column stricter_for text[],
  -- Chosen by the app for each suggestion, so sending it again after a lost answer stores it once.
  add column request_id uuid,
  -- Filled by the AI pre-check (step 5.3): a summary of the evidence, whether it supports the
  -- claim, the narrowest rule it supports, conflicts with existing rules. Only for the reviewer:
  -- AI never decides a verdict.
  add column ai_check jsonb,
  add column ai_checked_at timestamptz,
  add constraint submissions_request_once unique (submitted_by, request_id);

comment on column public.submissions.direction is
  'From the rules engine when the claim is sent: safer, stricter, mixed (safer with some settings, '
  'stricter with others) or no_change. Null for a claim that names no source.';

alter table public.submissions drop constraint submissions_direction_check;
alter table public.submissions add constraint submissions_direction_check
  check (direction in ('stricter', 'safer', 'mixed', 'no_change'));

create index submissions_ingredient_id on public.submissions (ingredient_id);
create index submissions_barcode on public.submissions (barcode);

-- Evidence a shopper sends: a web link, a note of a sensible length. NOT VALID: checked for new
-- rows, without rereading any old ones.
alter table public.evidence
  add constraint evidence_link_is_web check (
    link is null or (char_length(link) <= 2000 and link ~* '^https?://[^\s/?#]+\.[^\s]*$')
  ) not valid,
  add constraint evidence_note_length check (
    note is null or char_length(note) between 1 and 2000
  ) not valid;

-- 2. Shoppers no longer write evidence or submissions themselves

-- Revoking the table privilege revokes the column privileges granted in
-- 20261031191322_rules_and_submissions.sql too; the column revokes say so explicitly.
revoke insert on table public.evidence from authenticated;
revoke insert (file_path, link, note, evidence_date) on table public.evidence from authenticated;
revoke insert on table public.submissions from authenticated;
revoke insert (claim, product_id, requested_scope, requested_scope_id, evidence_id)
  on table public.submissions from authenticated;
drop policy "Shoppers can add their own evidence" on public.evidence;
drop policy "Shoppers can submit claims with their own evidence" on public.submissions;

-- 3. Evidence photos

-- Private, with no policies: only the service role reads or writes it. The function checks the
-- type and size as well; the bucket's own limits are a second line.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('evidence-photos', 'evidence-photos', false, 3932160,
        array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

-- 4. Storing a submission

-- Writes a shopper's suggestion and its evidence, for the submit-correction function. Answers
-- {submission_id, status, direction, repeat}; the same request_id again answers with the first.
-- shown_fingerprint is the fingerprint of the ingredient list the shopper was shown. It must
-- still be the product's current list, so a claim and its evidence are always about the list the
-- shopper saw, never one that replaced it since (the app keeps recent scans on the phone).
-- Errors: P0002 for a product we don't have, 22023 with a message the app can show for anything
-- else wrong.
create function public.store_submission(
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
  existing public.submissions;
  lookup jsonb;
  entry public.ingredients;
  claim_text text;
  scope_id text;
  evidence_row uuid;
  new_id uuid;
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

  -- One answer per request, even when the same one arrives twice at once.
  perform pg_advisory_xact_lock(
    hashtextextended('submission:' || shopper::text || ':' || store_submission.request_id::text, 0));
  select * into existing
  from public.submissions s
  where s.submitted_by = shopper and s.request_id = store_submission.request_id;
  if found then
    return jsonb_build_object(
      'submission_id', existing.id,
      'status', existing.status,
      'direction', existing.direction,
      'repeat', true);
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

  -- A photo is stored where the function puts it: under the shopper, named by the request.
  if store_submission.file_path is not null and store_submission.file_path !~
    ('^' || shopper::text || '/' || store_submission.request_id::text || '\.(jpg|png|webp)$') then
    raise exception using errcode = '22023', message = 'That photo isn''t this suggestion''s.';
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
    (lookup -> 'ingredients' ->> 'source_date')::date)
  returning id into new_id;

  return jsonb_build_object(
    'submission_id', new_id,
    'status', 'pending',
    'direction', store_submission.direction,
    'repeat', false);
end;
$$;

revoke execute on function public.store_submission(
  uuid, uuid, text, text, text[], text, text[], text[], text, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.store_submission(
  uuid, uuid, text, text, text[], text, text[], text[], text, text, text, text, text
) to service_role;
-- store_submission reads the product the way the app was shown it.
grant execute on function public.lookup_product(text) to service_role;

-- 5. The limit, as the shopper reads it: "You've reached the limit of 10 suggestions an hour."

update public.ai_limits set label = 'suggestions' where action = 'check_submission';
