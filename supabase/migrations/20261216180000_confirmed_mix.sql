-- A confirmed mix of sources (build plan step 5.7; docs/architecture.md, "When the maker uses several
-- sources"). A maker can say that it uses, say, both animal and microbial enzymes and won't say which
-- product has which. Asking again won't settle it, so it's No for a diet that avoids one of them, not
-- Can't confirm (decided by the owner on 2026-12-16).
--
-- A rule with several sources says only that these weren't ruled out, and stays Can't confirm. So the
-- mix is a fact of its own, uses_all: the maker uses every one of comes_from. The rules engine turns it
-- into a verdict (SourceRule.usesAll). Rules there are today don't say it, and don't change.
--
-- Phones on an older build ignore it and show Can't confirm, so the release format stays the same.

-- 1. The fact, on a rule and on a brand rule: at least two different sources (one isn't the first),
-- on the maker's own word

alter table public.rules
  add column uses_all boolean not null default false,
  add constraint rules_uses_all_is_the_makers_word check (
    not uses_all
    or (array_position(comes_from, null) is null and comes_from[1] <> any (comes_from)
      and evidence_kind = 'manufacturer_statement'));

alter table public.brand_rules
  add column uses_all boolean not null default false,
  add constraint brand_rules_uses_all_is_the_makers_word check (
    not uses_all
    or (array_position(comes_from, null) is null and comes_from[1] <> any (comes_from)
      and evidence_kind = 'manufacturer_statement'));

-- 2. A brand rule keeps its statement, and its products say the same

-- As in 20261214120000_brand_rules.sql, with uses_all.
create or replace function public.brand_rule_keeps_its_statement()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.market, new.ingredient_id, new.within_ingredient_id, new.comes_from, new.uses_all,
      new.evidence_id, new.evidence_kind, new.evidence_date)
    is distinct from (old.market, old.ingredient_id, old.within_ingredient_id, old.comes_from,
      old.uses_all, old.evidence_id, old.evidence_kind, old.evidence_date) then
    raise exception using errcode = '23514',
      message = 'A brand rule can''t change what it says or its evidence. Write a new one.';
  end if;
  return new;
end;
$$;

drop trigger brand_rules_keep_their_statement on public.brand_rules;
create trigger brand_rules_keep_their_statement
  before update of market, ingredient_id, within_ingredient_id, comes_from, uses_all, evidence_id,
    evidence_kind, evidence_date
  on public.brand_rules
  for each row execute function public.brand_rule_keeps_its_statement();

-- As in 20261215120000_brand_rule_members.sql, with uses_all.
create or replace function public.member_says_what_its_brand_rule_says()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  parent public.brand_rules;
begin
  if new.brand_rule_id is null then
    return new;
  end if;
  select * into parent from public.brand_rules b where b.id = new.brand_rule_id;
  -- A brand rule that doesn't exist is the foreign key's to refuse.
  if not found then
    return new;
  end if;
  if (new.market, new.ingredient_id, new.within_ingredient_id, new.uses_all, new.evidence_kind,
      new.evidence_date)
      is distinct from (parent.market, parent.ingredient_id, parent.within_ingredient_id,
        parent.uses_all, parent.evidence_kind, parent.evidence_date)
    or not (new.comes_from @> parent.comes_from and parent.comes_from @> new.comes_from) then
    raise exception using errcode = '23514',
      message = 'A brand rule''s product rule says what the brand rule says.';
  end if;
  if (new.status = 'active' and parent.status <> 'active')
    or (new.status = 'draft' and parent.status = 'retired') then
    raise exception using errcode = '23514',
      message = 'A brand rule''s product rule counts only while its brand rule does.';
  end if;
  return new;
end;
$$;

drop trigger rules_members_say_what_their_brand_rule_says on public.rules;
create trigger rules_members_say_what_their_brand_rule_says
  before insert or update of brand_rule_id, market, ingredient_id, within_ingredient_id, comes_from,
    uses_all, evidence_kind, evidence_date, status
  on public.rules
  for each row execute function public.member_says_what_its_brand_rule_says();

-- 3. Storing it

-- As in 20261125030000_admin.sql, and a rule that says it has "uses_all" at the end, so approving
-- notices when that has changed. The state of rules that don't is as it was, so an approval or a
-- brand rule's drafts from before this migration still go through.
create or replace function public.rules_state(ingredients text[])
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
      || case when r.uses_all then '["uses_all"]'::jsonb else '[]'::jsonb end
    order by r.id)::text, ''))
  from public.rules r
  where r.status = 'active' and r.ingredient_id = any (rules_state.ingredients);
$$;

-- As in 20261215120000_brand_rule_members.sql, with "uses_all" (true, or left out) in each of the
-- approved rules. A brand rule's product takes it from the brand rule, which says the same for all of
-- them, so store_brand_rule_members doesn't change.
create or replace function public.store_rules(
  reviewer uuid,
  barcode text,
  submission uuid,
  approved jsonb,
  evidence jsonb,
  proof uuid,
  list_fingerprint text,
  list_text text,
  -- The brand rule it's a member of, how it joined (added_by: 'approved' unless said), and whether
  -- it's stored as a draft.
  brand_rule uuid default null,
  as_draft boolean default false,
  joined text default null
)
returns uuid[]
language plpgsql
set search_path = ''
as $$
declare
  wanted jsonb;
  entry public.ingredients;
  sources text[];
  mix boolean;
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
    if brand_rule is null then
      mix := coalesce((wanted ->> 'uses_all')::boolean, false);
    else
      select b.uses_all into strict mix from public.brand_rules b where b.id = brand_rule;
    end if;
    if mix and (not sources[1] <> any (sources)
      or store_rules.evidence ->> 'kind' is distinct from 'manufacturer_statement') then
      raise exception using
        errcode = '22023',
        message = 'Only a statement from the maker can say it uses all of these, and at least two.';
    end if;
    begin
      insert into public.rules
        (scope, scope_id, market, ingredient_id, within_ingredient_id, comes_from, uses_all,
         evidence_kind, evidence_date, evidence_id, status, verified_by, verified_at, submission_id,
         brand_rule_id, added_by)
      values
        ('product', store_rules.barcode, 'US', entry.id, wanted ->> 'within', sources, mix,
         store_rules.evidence ->> 'kind', (store_rules.evidence ->> 'date')::date, proof,
         case when as_draft then 'draft' else 'active' end, reviewer,
         case when as_draft then null else now() end, store_rules.submission,
         brand_rule, case when brand_rule is not null then coalesce(joined, 'approved') end)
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

-- As in 20261215120000_brand_rule_members.sql, with "uses_all" (true, or left out) in `rule`.
create or replace function public.store_brand_rule(
  reviewer uuid,
  request_id uuid,
  rule jsonb,
  evidence jsonb,
  exceptions jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  earlier public.brand_rules;
  entry public.ingredients;
  texts text[];
  owners text[];
  sources text[];
  mix boolean;
  inside text;
  said record;
  proof uuid;
  made uuid;
  item jsonb;
begin
  if not public.is_admin_user(reviewer) then
    raise exception using errcode = '42501', message = 'Only the owner can do this.';
  end if;
  if store_brand_rule.request_id is null then
    raise exception using errcode = '22023', message = 'Send a request_id with each brand rule.';
  end if;
  if jsonb_typeof(rule) is distinct from 'object'
    or jsonb_typeof(rule -> 'brand_texts') is distinct from 'array'
    or jsonb_typeof(coalesce(rule -> 'brand_owners', '[]')) is distinct from 'array'
    or jsonb_typeof(rule -> 'comes_from') is distinct from 'array'
    or jsonb_typeof(coalesce(exceptions, '[]')) is distinct from 'array' then
    raise exception using errcode = '22023', message = 'Say what the brand rule is.';
  end if;
  texts := array(select jsonb_array_elements_text(rule -> 'brand_texts'));
  owners := array(select jsonb_array_elements_text(coalesce(rule -> 'brand_owners', '[]')));
  sources := array(select jsonb_array_elements_text(rule -> 'comes_from'));
  mix := coalesce((rule ->> 'uses_all')::boolean, false);
  inside := nullif(rule ->> 'within', '');

  -- One change to the rules at a time, so two tries of one request store it once.
  perform pg_advisory_xact_lock(hashtextextended('rules', 0));

  select * into earlier from public.brand_rules b where b.request_id = store_brand_rule.request_id;
  if found then
    select e.link, e.note into said from public.evidence e where e.id = earlier.evidence_id;
    -- Changed after an answer that was lost: what's stored isn't what the owner has on screen. Its
    -- own exceptions are those stored with it; a batch can leave out more later.
    if earlier.approved_by is distinct from reviewer
      or (earlier.name, earlier.brand_texts, earlier.brand_owners, earlier.ingredient_id,
          earlier.within_ingredient_id, earlier.comes_from, earlier.uses_all, earlier.evidence_kind,
          earlier.evidence_date::text, said.link, said.note)
        is distinct from (btrim(rule ->> 'name'), texts, owners, rule ->> 'ingredient', inside,
          sources, mix, evidence ->> 'kind', evidence ->> 'date',
          nullif(btrim(evidence ->> 'link'), ''), nullif(btrim(evidence ->> 'note'), ''))
      or coalesce((
          select jsonb_agg(jsonb_build_array(x.barcode, x.words, x.why, x.note)
            order by x.barcode, x.words)
          from public.brand_rule_exceptions x
          where x.brand_rule_id = earlier.id and x.added_at = earlier.created_at), '[]')
        is distinct from coalesce((
          select jsonb_agg(jsonb_build_array(nullif(btrim(t ->> 'barcode'), ''),
              nullif(btrim(t ->> 'words'), ''), t ->> 'why', nullif(btrim(t ->> 'note'), ''))
            order by nullif(btrim(t ->> 'barcode'), ''), nullif(btrim(t ->> 'words'), ''))
          from jsonb_array_elements(coalesce(exceptions, '[]')) t), '[]') then
      raise exception using
        errcode = 'PT409',
        message = 'This was stored already, before you changed it. Look at it again.';
    end if;
    return jsonb_build_object(
      'status', earlier.status, 'brand_rule_id', earlier.id, 'repeat', true);
  end if;

  if nullif(btrim(rule ->> 'name'), '') is null or char_length(btrim(rule ->> 'name')) > 200 then
    raise exception using errcode = '22023', message = 'Give the brand''s name.';
  end if;
  if cardinality(texts) = 0 or not public.is_brand_text_list(texts)
    or not public.is_brand_text_list(owners) then
    raise exception using
      errcode = '22023',
      message = 'Give the brand''s names and makers once each, in lower case, without spacing at either end.';
  end if;
  select * into entry from public.ingredients i where i.id = rule ->> 'ingredient';
  if not found or (inside is not null and not exists (
    select from public.ingredients i where i.id = inside)) then
    raise exception using errcode = '22023', message = 'That ingredient isn''t in our database.';
  end if;
  if cardinality(sources) = 0 or not (sources <@ entry.may_come_from) then
    raise exception using
      errcode = '22023', message = 'Pick from the places the ingredient can come from.';
  end if;
  if evidence ->> 'kind' is null
    or evidence ->> 'kind' not in ('manufacturer_statement', 'certification') then
    raise exception using
      errcode = '22023',
      message = 'Only a maker''s statement or a certification can make a brand rule.';
  end if;
  if mix and (not sources[1] <> any (sources)
    or evidence ->> 'kind' <> 'manufacturer_statement') then
    raise exception using
      errcode = '22023',
      message = 'Only a statement from the maker can say it uses all of these, and at least two.';
  end if;
  if nullif(btrim(evidence ->> 'link'), '') is null and nullif(btrim(evidence ->> 'note'), '') is null then
    raise exception using
      errcode = '22023', message = 'Add the maker''s statement or the certification: a link or a note.';
  end if;
  if jsonb_array_length(coalesce(exceptions, '[]')) > 500 then
    raise exception using errcode = '22023', message = 'Give at most 500 exceptions at once.';
  end if;

  proof := public.reviewed_evidence(reviewer, null, jsonb_build_object(
    'kind', evidence ->> 'kind', 'date', evidence ->> 'date',
    'own', jsonb_build_object('link', evidence ->> 'link', 'note', evidence ->> 'note')));
  insert into public.brand_rules
    (name, brand_texts, brand_owners, ingredient_id, within_ingredient_id, comes_from, uses_all,
     evidence_id, evidence_kind, evidence_date, status, approved_by, request_id)
  values
    (btrim(rule ->> 'name'), texts, owners, entry.id, inside, sources, mix, proof,
     evidence ->> 'kind', (evidence ->> 'date')::date, 'draft', reviewer,
     store_brand_rule.request_id)
  returning id into made;

  for item in select e.value from jsonb_array_elements(coalesce(exceptions, '[]')) e loop
    perform public.add_exception_row(made, item, reviewer);
  end loop;

  return jsonb_build_object('status', 'draft', 'brand_rule_id', made, 'repeat', false);
end;
$$;

-- As in 20261215120000_brand_rule_members.sql, with uses_all.
create or replace function public.brand_rule_said(brand_rule uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', b.id, 'name', b.name, 'brand_texts', b.brand_texts, 'brand_owners', b.brand_owners,
    'market', b.market, 'ingredient', b.ingredient_id, 'within', b.within_ingredient_id,
    'comes_from', b.comes_from, 'uses_all', b.uses_all, 'status', b.status,
    'evidence', jsonb_build_object('id', e.id, 'kind', b.evidence_kind, 'date', b.evidence_date,
      'link', e.link, 'note', e.note),
    'exceptions', coalesce((
      select jsonb_agg(jsonb_build_object('id', x.id, 'barcode', x.barcode, 'words', x.words,
        'why', x.why, 'note', x.note) order by x.added_at, x.id)
      from public.brand_rule_exceptions x where x.brand_rule_id = b.id), '[]'))
  from public.brand_rules b
  left join public.evidence e on e.id = b.evidence_id
  where b.id = brand_rule;
$$;

-- 4. Sending it to phones

-- As in 20261125060000_publish_rules.sql, with usesAll on a rule that says it, and only there, as
-- scripts/publish-knowledge-base.ts reads them. So a release without one is the same as before.
create or replace function public.release_rules()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', r.id,
      'scope', r.scope,
      'scopeId', r.scope_id,
      'market', r.market,
      'ingredient', r.ingredient_id,
      'comesFrom', to_jsonb(r.comes_from),
      'verifiedLabels', coalesce((
        select jsonb_agg(
          jsonb_build_object('product', l.barcode, 'fingerprint', l.fingerprint)
          order by l.barcode collate "C")
        from public.rule_labels l
        where l.rule_id = r.id), '[]'),
      'evidence', jsonb_build_object(
        'kind', r.evidence_kind, 'date', to_char(r.evidence_date, 'YYYY-MM-DD')))
    || case when r.within_ingredient_id is null then '{}'::jsonb
         else jsonb_build_object('within', r.within_ingredient_id) end
    || case when r.uses_all then jsonb_build_object('usesAll', true) else '{}'::jsonb end
    order by r.id), '[]')
  from public.rules r
  where r.status = 'active';
$$;

-- 5. Showing it on the owner's page

-- As in 20261216010000_brand_rule_page.sql, with uses_all.
create or replace function public.admin_brand_rules()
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
      'id', b.id,
      'name', b.name,
      'brand_texts', b.brand_texts,
      'brand_owners', b.brand_owners,
      'market', b.market,
      'ingredient_id', b.ingredient_id,
      'within_ingredient_id', b.within_ingredient_id,
      'comes_from', b.comes_from,
      'uses_all', b.uses_all,
      'status', b.status,
      'approved_at', b.approved_at,
      'created_at', b.created_at,
      'updated_at', b.updated_at,
      'evidence', jsonb_build_object(
        'id', b.evidence_id, 'kind', b.evidence_kind, 'date', b.evidence_date,
        'file_path', e.file_path, 'link', e.link, 'note', e.note),
      'exceptions', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', x.id, 'barcode', x.barcode, 'words', x.words, 'why', x.why, 'note', x.note,
          'added_at', x.added_at,
          'product', case when x.barcode is not null then public.product_names(x.barcode) end)
          order by x.why, x.words, x.barcode)
        from public.brand_rule_exceptions x where x.brand_rule_id = b.id), '[]'::jsonb))
      order by b.created_at desc, b.id)
    from public.brand_rules b
    join public.evidence e on e.id = b.evidence_id
    where b.status <> 'retired' or b.approved_at is not null
  ), '[]'::jsonb);
end;
$$;

-- As in 20261216010000_brand_rule_page.sql, with uses_all.
create or replace function public.admin_rules()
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
      'uses_all', r.uses_all,
      'evidence_kind', r.evidence_kind,
      'evidence_date', r.evidence_date,
      'status', r.status,
      'verified_at', r.verified_at,
      'created_at', r.created_at,
      'updated_at', r.updated_at,
      'submission_id', r.submission_id,
      'brand_rule_id', r.brand_rule_id,
      'added_by', r.added_by,
      'labels', coalesce((
        select jsonb_agg(jsonb_build_object(
          'barcode', l.barcode, 'fingerprint', l.fingerprint, 'checked_at', l.checked_at,
          'current_fingerprint', cur.fingerprint) order by l.barcode)
        from public.rule_labels l
        left join lateral public.current_ingredient_list(l.barcode) cur on true
        where l.rule_id = r.id), '[]'::jsonb),
      'evidence', (
        select jsonb_build_object('id', e.id, 'file_path', e.file_path, 'link', e.link, 'note', e.note)
        from public.evidence e
        where e.id = r.evidence_id and e.id is distinct from b.evidence_id))
      order by r.created_at desc, r.id)
    from public.rules r
    left join public.brand_rules b on b.id = r.brand_rule_id
  ), '[]'::jsonb);
end;
$$;
