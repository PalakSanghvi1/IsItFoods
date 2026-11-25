-- A rule without a suggestion (build plan step 5.1): the owner writes verified facts for a product they
-- looked up, on evidence of their own. The admin-review Edge Function has the rules engine check the
-- rule first, as for an approval, and then calls add_rule.
--
-- Both ways in store rules with one function, store_rules, under the same locks and checks:
-- approve_submission's own code moves there unchanged.

alter table public.admin_actions drop constraint admin_actions_action_check;
alter table public.admin_actions add constraint admin_actions_action_check check (action in (
  'approve', 'reject', 'ask_for_info', 'close', 'reopen', 'check_again',
  'add_rule', 'retire_rule', 'recheck_rule', 'publish_label', 'dismiss_label',
  'review_word', 'unreview_word'));

-- 1. Storing rules for one product, for both

-- Stores active rules for one product, each checked against its list and resting on `proof`, and
-- answers with their ids. Only approve_submission and add_rule call it: the reviewer, the locks, and
-- that nothing has changed are theirs to check.
create function public.store_rules(
  reviewer uuid,
  barcode text,
  submission uuid,
  approved jsonb,
  evidence jsonb,
  proof uuid,
  list_fingerprint text,
  list_text text
)
returns uuid[]
language plpgsql
set search_path = ''
as $$
declare
  wanted jsonb;
  entry public.ingredients;
  sources text[];
  new_rule uuid;
  rule_ids uuid[] := '{}';
begin
  if jsonb_typeof(approved) is distinct from 'array'
    or jsonb_array_length(approved) not between 1 and 10 then
    raise exception using errcode = '22023', message = 'Approve one rule or a few.';
  end if;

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
        ('product', store_rules.barcode, 'US', entry.id, wanted ->> 'within', sources,
         store_rules.evidence ->> 'kind', (store_rules.evidence ->> 'date')::date, proof, 'active',
         reviewer, now(), store_rules.submission)
      returning id into new_rule;
    exception when unique_violation then
      raise exception using
        errcode = 'PT409',
        message = 'There''s already an active rule for that ingredient in this product. Retire it first.';
    end;
    insert into public.rule_labels (rule_id, barcode, fingerprint, list_text)
    values (new_rule, store_rules.barcode, store_rules.list_fingerprint, store_rules.list_text);
    rule_ids := rule_ids || new_rule;
  end loop;
  return rule_ids;
end;
$$;

revoke execute on function
  public.store_rules(uuid, text, uuid, jsonb, jsonb, uuid, text, text)
  from public, anon, authenticated, service_role;

-- 2. Approving a suggestion, as in 20261125030000_admin.sql, with its rules stored by store_rules.
-- create or replace keeps its grants: only the service role can call it.

create or replace function public.approve_submission(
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
  rule_ids uuid[];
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

  proof := public.reviewed_evidence(reviewer, item.evidence_id, approve_submission.evidence);
  rule_ids := public.store_rules(reviewer, item.barcode, item.id, approved,
    approve_submission.evidence, proof, list.fingerprint, list.raw_text);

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

-- 3. A rule without a suggestion

-- Stores one or more rules for a product, on the owner's own evidence, checked against its list as it
-- is now. The rules engine has checked them (admin-review); this checks what the database knows, with
-- nothing able to change in between. Arguments and errors as approve_submission's; `evidence` has the
-- owner's own ({"link", "note"}), and `checked` is as unchanged_list takes it.
create function public.add_rule(
  reviewer uuid,
  barcode text,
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
  why constant text := nullif(btrim(add_rule.note), '');
  proof uuid;
  list record;
  rule_ids uuid[];
begin
  if not public.is_admin_user(reviewer) then
    raise exception using errcode = '42501', message = 'Only the owner can do this.';
  end if;
  if add_rule.request_id is null then
    raise exception using errcode = '22023', message = 'Send a request_id with each rule.';
  end if;
  if add_rule.barcode is null or add_rule.barcode !~ '^[0-9]{14}$' then
    raise exception using errcode = '22023', message = 'Say which product.';
  end if;

  -- One change to the rules at a time, so nothing this checks can change before it's done.
  perform pg_advisory_xact_lock(hashtextextended('rules', 0));

  select * into earlier from public.admin_actions a where a.request_id = add_rule.request_id;
  if found then
    if earlier.action <> 'add_rule'
      or earlier.admin_id is distinct from reviewer
      or earlier.details #>> '{list,barcode}' is distinct from add_rule.barcode then
      raise exception using errcode = '22023', message = 'That request was for something else.';
    end if;
    -- Changed after an answer that was lost: what's stored isn't what the owner has on screen.
    if earlier.details -> 'approved' is distinct from add_rule.approved
      or (earlier.details -> 'evidence') - 'id' is distinct from add_rule.evidence
      or earlier.note is distinct from why then
      raise exception using
        errcode = 'PT409',
        message = 'This was stored already, before you changed it. Look at it again.';
    end if;
    return jsonb_build_object(
      'status', 'active', 'rule_ids', earlier.details -> 'rule_ids', 'repeat', true);
  end if;

  -- The product's label lock, as in confirm_label_read, so a label photo can't replace the list.
  perform pg_advisory_xact_lock(hashtextextended('label-photo:' || add_rule.barcode, 0));
  select * into list from public.unchanged_list(add_rule.barcode, checked);

  proof := public.reviewed_evidence(reviewer, null, add_rule.evidence);
  rule_ids := public.store_rules(reviewer, add_rule.barcode, null, add_rule.approved,
    add_rule.evidence, proof, list.fingerprint, list.raw_text);

  insert into public.admin_actions (admin_id, action, rule_id, note, details, request_id)
  values
    (reviewer, 'add_rule', rule_ids[1], why,
     coalesce(add_rule.details, '{}') || jsonb_build_object(
       'rule_ids', to_jsonb(rule_ids),
       'approved', add_rule.approved,
       'evidence', add_rule.evidence || jsonb_build_object('id', proof),
       'checked', checked,
       'product', public.product_names(add_rule.barcode),
       'list', jsonb_build_object('barcode', add_rule.barcode, 'text', list.raw_text,
         'fingerprint', list.fingerprint, 'source', list.source, 'source_date', list.source_date)),
     add_rule.request_id);

  return jsonb_build_object('status', 'active', 'rule_ids', to_jsonb(rule_ids), 'repeat', false);
end;
$$;

revoke execute on function public.add_rule(uuid, text, uuid, jsonb, jsonb, jsonb, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.add_rule(uuid, text, uuid, jsonb, jsonb, jsonb, text, jsonb)
  to service_role;
