-- Storing, retiring and checking a brand rule's members (build plan step 5.6b; docs/architecture.md,
-- "Brand rules with a list of products"). Step 5.6a made the tables; this writes them.
--
-- A member is an ordinary product rule that points at its brand rule, stored by store_rules as
-- every product rule is. What makes members count only the admin-review Edge Function can call,
-- with the service role, after the rules engine has checked each product on its own list with the
-- brand rule's evidence (checkApproval): store_brand_rule, store_brand_rule_members,
-- activate_brand_rule_members, add_brand_rule_exception and recheck_member. Each checks that the
-- reviewer is an admin (is_admin_user), takes the rules lock, and is logged in admin_actions in the
-- same transaction. Retiring needs no engine, so the owner's page calls those itself, and they start
-- with require_admin().
--
-- Writing one: the owner approves the brand rule and its products at once. admin-review stores the
-- brand rule as a draft, then its products as drafts, a batch at a time, and then makes them all
-- active in one transaction, which checks each again and leaves out those whose list changed
-- meanwhile. Publishing reads only active rules, so phones never get half of one. Adding products to
-- a brand rule in use works the same way.
--
-- publish_rules isn't changed: members are product rules, and release_rules doesn't send
-- brand_rule_id or added_by, so a release doesn't change when a rule joins a brand rule.

-- 1. What the log records

alter table public.admin_actions drop constraint admin_actions_action_check;
alter table public.admin_actions add constraint admin_actions_action_check check (action in (
  'approve', 'reject', 'ask_for_info', 'close', 'reopen', 'check_again',
  'add_rule', 'retire_rule', 'recheck_rule', 'publish_label', 'dismiss_label',
  'review_word', 'unreview_word', 'publish_rules', 'seen_list_change',
  'write_brand_rule', 'add_members', 'retire_member', 'retire_brand_rule', 'add_exception',
  'remove_exception', 'recheck_member', 'drop_drafts'));

-- The brand rule an action was about, so its card can show its history.
alter table public.admin_actions
  add column brand_rule_id uuid references public.brand_rules (id) on delete set null;
create index admin_actions_brand_rule_id on public.admin_actions (brand_rule_id);

-- The page's id for the request that wrote a brand rule, so sending it again after a lost answer
-- writes it once. Folded brand rules (step 5.6f) have none.
alter table public.brand_rules add column request_id uuid unique;

-- 2. A member's status follows its brand rule's

-- As in 20261214120000_brand_rules.sql, and also: a member is active only while its brand rule is,
-- and a draft only beside a draft or active one.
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
  if (new.market, new.ingredient_id, new.within_ingredient_id, new.evidence_kind, new.evidence_date)
      is distinct from (parent.market, parent.ingredient_id, parent.within_ingredient_id,
        parent.evidence_kind, parent.evidence_date)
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
    evidence_kind, evidence_date, status
  on public.rules
  for each row execute function public.member_says_what_its_brand_rule_says();

-- And from the other side: a brand rule that's retired has no member that's active or a draft, and
-- one that's a draft has no active member. So retiring one retires its members first.
create function public.brand_rule_keeps_its_members_in_step()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (
    select from public.rules r
    where r.brand_rule_id = new.id
      and (r.status = 'active' and new.status <> 'active'
        or r.status = 'draft' and new.status = 'retired')
  ) then
    raise exception using errcode = '23514',
      message = 'A brand rule''s products count only while the brand rule does.';
  end if;
  return null;
end;
$$;

create trigger brand_rules_keep_their_members_in_step
  after update of status on public.brand_rules
  for each row execute function public.brand_rule_keeps_its_members_in_step();

revoke execute on function public.brand_rule_keeps_its_members_in_step()
  from public, anon, authenticated, service_role;

-- 3. Drafts: what each product was judged with, until they're all made active

-- A draft member is a rules row with status 'draft' and its label, as store_rules stores it. This
-- keeps, beside it, what the engine judged it with and what the owner confirmed, which making it
-- active checks again and then moves into the log.
create table public.brand_rule_drafts (
  rule_id uuid primary key references public.rules (id) on delete cascade,
  brand_rule_id uuid not null references public.brand_rules (id) on delete cascade,
  barcode text not null check (barcode ~ '^[0-9]{14}$'),
  -- What the owner was looking at for this product (the engine's memberKey), as admin-review
  -- checked it. Making the drafts active refuses when one isn't what the page confirmed.
  key text not null check (key ~ '^[0-9a-f]{16}$'),
  -- The release it was judged with, the ingredients on its list, and the active rules for them then
  -- (rules_state).
  release text not null,
  ingredients text[] not null,
  rules_state text not null,
  -- The ids the engine's rules cover the product by (rulesForProduct), as it was judged.
  product_brand_id uuid,
  product_line_id uuid,
  manufacturer_id uuid,
  -- What it says and changes, as the engine said: for the log.
  details jsonb not null default '{}' check (jsonb_typeof(details) = 'object'),
  stored_at timestamptz not null default now(),
  unique (brand_rule_id, barcode)
);

alter table public.brand_rule_drafts enable row level security;
revoke all on table public.brand_rule_drafts from public, anon, authenticated, service_role;
grant select on table public.brand_rule_drafts to service_role;

-- 4. Storing rules for one product: as in 20261125050000_add_rule.sql, and also as a brand rule's
-- member, which can be a draft. approve_submission and add_rule call it as before. It takes no locks
-- itself: its callers take the rules lock and the product's label lock, and check that nothing has
-- changed.

drop function public.store_rules(uuid, text, uuid, jsonb, jsonb, uuid, text, text);
create function public.store_rules(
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
         evidence_date, evidence_id, status, verified_by, verified_at, submission_id,
         brand_rule_id, added_by)
      values
        ('product', store_rules.barcode, 'US', entry.id, wanted ->> 'within', sources,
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

revoke execute on function
  public.store_rules(uuid, text, uuid, jsonb, jsonb, uuid, text, text, uuid, boolean, text)
  from public, anon, authenticated, service_role;

-- 5. What admin-review and the page read about a brand's products

-- A brand name or maker as the engine's brandText compares it: in lower case, without whitespace at
-- either end, as JavaScript's trim() takes it (tabs and no-break spaces too, which btrim keeps).
create function public.brand_text(raw text)
returns text
language sql
immutable
set search_path = ''
as $$
  select lower(regexp_replace(raw,
    '^[\s   -     　﻿]+|[\s   -     　﻿]+$',
    '', 'g'));
$$;

-- The ids the engine's rules cover a product by (its brand, product line and maker), or nulls.
create function public.product_scope_ids(barcode text)
returns table (brand_id uuid, product_line_id uuid, manufacturer_id uuid)
language sql
stable
set search_path = ''
as $$
  select p.brand_id, p.product_line_id, b.manufacturer_id
  from (select product_scope_ids.barcode as code) c
  left join public.products p on p.barcode = c.code
  left join public.brands b on b.id = p.brand_id;
$$;

revoke execute on function public.brand_text(text), public.product_scope_ids(text)
  from public, anon, authenticated, service_role;

-- For each barcode, as lookup_product answers (its names, size, ids and current list), and the
-- names, brands and maker the engine's brandTakesIn reads: USDA's name, brand and maker, and Open
-- Food Facts' name and brands. Without lists when with_lists is false.
create function public.brand_product_facts(barcodes text[], with_lists boolean default true)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'barcode', b.code,
      'found', p.id is not null or o.barcode is not null,
      'market', coalesce(p.market, 'US'),
      'name', p.name,
      'brand_name', p.brand_name,
      'brand_owner', p.brand_owner,
      'off', case when o.barcode is not null then
        jsonb_build_object('name', o.name, 'brands', o.brands) end,
      'product', jsonb_build_object(
        'name', coalesce(p.name, o.name),
        'brand', coalesce(p.brand_name, p.brand_owner, o.brands),
        'size', coalesce(p.size, o.size),
        'brand_id', p.brand_id,
        'product_line_id', p.product_line_id,
        'manufacturer_id', br.manufacturer_id),
      'ingredients', case when cur.source is not null then jsonb_build_object(
        'text', cur.raw_text,
        'source', cur.source,
        'source_date', cur.source_date,
        'fingerprint', cur.fingerprint) end)
    order by b.code), '[]')
  from (select distinct unnest(barcodes) as code) b
  left join public.products p on p.barcode = b.code
  left join public.brands br on br.id = p.brand_id
  left join public.off_products o on o.barcode = b.code
  left join lateral (
    select c.source, c.source_date, c.raw_text, c.fingerprint
    from public.current_ingredient_list(b.code) c
    where with_lists) cur on true;
$$;

revoke execute on function public.brand_product_facts(text[], boolean)
  from public, anon, authenticated;
grant execute on function public.brand_product_facts(text[], boolean) to service_role;

-- The products whose brand is one of these names, a page at a time in barcode order, for writing a
-- brand rule: {"products": [as brand_product_facts], "next": the barcode to send as `after_barcode` for the
-- next page, or null}. A product's brand is USDA's (or its maker, where it prints no brand), or each
-- of Open Food Facts' comma-separated brands where we have none, as the engine's productBrands reads
-- them. Paged by barcode rather than by position, so products added meanwhile never repeat a product
-- or skip one that was there: those added behind the page come up the next time, through the queue.
create function public.admin_brand_rule_products(
  brand_names text[],
  after_barcode text default null,
  max_rows integer default 200
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  wanted text[];
  terms tsquery;
  one text;
  term tsquery;
  page text[];
begin
  perform public.require_admin();
  wanted := array(
    select distinct public.brand_text(n) from unnest(brand_names) n
    where nullif(public.brand_text(n), '') is not null);
  if cardinality(wanted) = 0 or cardinality(wanted) > 50 then
    raise exception using errcode = '22023', message = 'Say which of the brand''s names.';
  end if;
  if max_rows is null or max_rows not between 1 and 500 then
    raise exception using errcode = '22023', message = 'Ask for 1 to 500 products at a time.';
  end if;
  -- Found by the search indexes, whose text has the brand in it. The brand is compared after.
  foreach one in array wanted loop
    term := plainto_tsquery('english', one);
    if numnode(term) > 0 then
      terms := case when terms is null then term else terms || term end;
    end if;
  end loop;
  if terms is null then
    raise exception using errcode = '22023', message = 'Say which of the brand''s names.';
  end if;

  page := array(
    select f.barcode from (
      select p.barcode from public.products p
      where to_tsvector('english', coalesce(p.brand_name, p.brand_owner, '') || ' ' || coalesce(p.name, ''))
          @@ terms
        and coalesce(nullif(public.brand_text(p.brand_name), ''), public.brand_text(p.brand_owner))
          = any (wanted)
        and p.barcode > coalesce(after_barcode, '')
      union
      select o.barcode from public.off_products o
      where to_tsvector('english', coalesce(o.brands, '') || ' ' || coalesce(o.name, '')) @@ terms
        and exists (
          select from unnest(string_to_array(o.brands, ',')) b where public.brand_text(b) = any (wanted))
        and not exists (
          select from public.products p
          where p.barcode = o.barcode
            and coalesce(nullif(public.brand_text(p.brand_name), ''),
              nullif(public.brand_text(p.brand_owner), '')) is not null)
        and o.barcode > coalesce(after_barcode, '')
    ) f
    order by f.barcode
    limit max_rows + 1);

  return jsonb_build_object(
    'products', public.brand_product_facts(page[1:max_rows], true),
    'next', case when cardinality(page) > max_rows then page[max_rows] end);
end;
$$;

revoke execute on function public.admin_brand_rule_products(text[], text, integer)
  from public, anon;
grant execute on function public.admin_brand_rule_products(text[], text, integer) to authenticated;

-- 6. Writing a brand rule, and storing and making active its members

-- rules_state for each set of ingredients, each given as their ids joined with commas, worked out
-- once for each different set: many of a brand's products have the same.
create function public.rules_states(sets text[])
returns text[]
language plpgsql
stable
set search_path = ''
as $$
declare
  seen jsonb := '{}';
  states text[] := '{}';
  one text;
begin
  foreach one in array coalesce(sets, '{}') loop
    if not seen ? one then
      seen := seen || jsonb_build_object(one, public.rules_state(string_to_array(one, ',')));
    end if;
    states := states || (seen ->> one);
  end loop;
  return states;
end;
$$;

-- Stores a brand rule as a draft, for one approval that stores its products next (below). Its
-- evidence is a maker's statement or a certification the owner gives ({"kind", "date", "link",
-- "note"}), and is stored as a new evidence row. `rule` is {"name", "brand_texts", "brand_owners",
-- "ingredient", "within", "comes_from"}, and `exceptions` [{"barcode" or "words", "why", "note"}].
-- The engine has checked it (brandRuleProblems). Logged when it's made active, with everything it
-- says. Errors: 42501 not an admin, PT409 the request was stored already with other content, 22023
-- anything else wrong, each with a message the page can show.
create function public.store_brand_rule(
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
          earlier.within_ingredient_id, earlier.comes_from, earlier.evidence_kind,
          earlier.evidence_date::text, said.link, said.note)
        is distinct from (btrim(rule ->> 'name'), texts, owners, rule ->> 'ingredient', inside,
          sources, evidence ->> 'kind', evidence ->> 'date', nullif(btrim(evidence ->> 'link'), ''),
          nullif(btrim(evidence ->> 'note'), ''))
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
    (name, brand_texts, brand_owners, ingredient_id, within_ingredient_id, comes_from, evidence_id,
     evidence_kind, evidence_date, status, approved_by, request_id)
  values
    (btrim(rule ->> 'name'), texts, owners, entry.id, inside, sources, proof,
     evidence ->> 'kind', (evidence ->> 'date')::date, 'draft', reviewer,
     store_brand_rule.request_id)
  returning id into made;

  for item in select e.value from jsonb_array_elements(coalesce(exceptions, '[]')) e loop
    perform public.add_exception_row(made, item, reviewer);
  end loop;

  return jsonb_build_object('status', 'draft', 'brand_rule_id', made, 'repeat', false);
end;
$$;

-- One exception for a brand rule, as {"barcode" or "words", "why", "note"}, with what's wrong said
-- in words. Answers its id. Only the brand rules' functions call it.
create function public.add_exception_row(brand_rule uuid, item jsonb, reviewer uuid)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  code constant text := nullif(btrim(item ->> 'barcode'), '');
  said constant text := nullif(btrim(item ->> 'words'), '');
  why constant text := item ->> 'why';
  about constant text := nullif(btrim(item ->> 'note'), '');
  made uuid;
begin
  if jsonb_typeof(item) is distinct from 'object' or num_nonnulls(code, said) <> 1 then
    raise exception using
      errcode = '22023', message = 'An exception is a product''s barcode, or words in its name.';
  end if;
  if code is not null and code !~ '^[0-9]{14}$' then
    raise exception using errcode = '22023', message = 'An exception''s barcode isn''t a stored barcode.';
  end if;
  if said is not null and (said !~ '[[:alnum:]]' or char_length(said) > 200) then
    raise exception using errcode = '22023', message = 'An exception''s words need a letter or a digit.';
  end if;
  if why is null or why not in ('evidence', 'look_alike', 'left_out') then
    raise exception using
      errcode = '22023',
      message = 'Say whether the evidence names it, it''s a look-alike, or you left it out.';
  end if;
  if why = 'left_out' and code is null then
    raise exception using errcode = '22023', message = 'Leave out a product by its barcode.';
  end if;
  if about is null or char_length(about) > 2000 then
    raise exception using errcode = '22023', message = 'Give each exception a note.';
  end if;
  begin
    insert into public.brand_rule_exceptions (brand_rule_id, barcode, words, why, note, added_by)
    values (brand_rule, code, said, why, about, reviewer)
    returning id into made;
  exception when unique_violation then
    raise exception using errcode = '22023', message = 'That''s an exception already.';
  end;
  return made;
end;
$$;

revoke execute on function public.add_exception_row(uuid, jsonb, uuid)
  from public, anon, authenticated, service_role;

-- Stores a batch of a brand rule's products as draft members, each checked against its own list.
-- The rules engine has checked each with the brand rule's evidence (admin-review); this checks what
-- the database knows, with nothing able to change in between. Drafts count for nothing: making them
-- active (below) does, and logs them.
--
-- checked: what the engine judged them all with: {"format", "release", "ingredients" (on any of
-- their lists), "rules_state"}, as the rules were before this batch (drafts aren't active, so the
-- batch's own never change it). members: [{"barcode", "fingerprint" (of the list it judged), "key"
-- (memberKey), "ingredients" (on its list), "product" ({"brand_id", "product_line_id",
-- "manufacturer_id"} it was judged with), "details"}], at most 100. exceptions_seen: the ids of the
-- brand rule's exceptions as admin-review read them. left_out: barcodes the owner didn't tick, kept
-- out as exceptions of a brand rule that's being written. dropped: barcodes the engine didn't ready
-- this time.
--
-- A product that isn't stored or judged again here leaves no draft of this brand rule behind, so a
-- draft from an earlier try never stands in the way of making the others active.
--
-- Answers {"products": [{"barcode", "outcome", "rule_id"}]}, where outcome is `stored`, `again`
-- (its draft from an earlier try, judged again now), `member` (it's one already), or why it isn't:
-- `changed` (its list or ids), `exception`, `has_rule` (another rule is active for the spot).
-- Errors: 42501 not an admin, P0002 no such brand rule, PT409 things have changed, 22023 anything
-- else wrong.
create function public.store_brand_rule_members(
  reviewer uuid,
  brand_rule uuid,
  checked jsonb,
  members jsonb,
  exceptions_seen jsonb,
  left_out jsonb default '[]',
  dropped jsonb default '[]'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  most constant integer := 100;
  parent public.brand_rules;
  newest text;
  every_ingredient text[];
  item jsonb;
  code text;
  own text[];
  states text[];
  i integer := 0;
  list record;
  ids record;
  existing public.rules;
  made uuid[];
  outcomes jsonb := '[]';
  gone text[] := '{}';
begin
  if not public.is_admin_user(reviewer) then
    raise exception using errcode = '42501', message = 'Only the owner can do this.';
  end if;
  if jsonb_typeof(members) is distinct from 'array'
    or jsonb_typeof(coalesce(left_out, '[]')) is distinct from 'array'
    or jsonb_typeof(coalesce(dropped, '[]')) is distinct from 'array'
    or jsonb_typeof(exceptions_seen) is distinct from 'array' then
    raise exception using errcode = '22023', message = 'Say which products.';
  end if;
  if jsonb_array_length(members) > most or jsonb_array_length(coalesce(dropped, '[]')) > most
    or jsonb_array_length(coalesce(left_out, '[]')) > 500 then
    raise exception using errcode = '22023', message = 'Send at most 100 products at a time.';
  end if;
  if jsonb_array_length(members) + jsonb_array_length(coalesce(left_out, '[]'))
    + jsonb_array_length(coalesce(dropped, '[]')) = 0 then
    raise exception using errcode = '22023', message = 'Say which products.';
  end if;
  if exists (
    select from (
      select m ->> 'barcode' as code from jsonb_array_elements(members) m
      union all
      select l from jsonb_array_elements_text(coalesce(left_out, '[]')) l
      union all
      select d from jsonb_array_elements_text(coalesce(dropped, '[]')) d
    ) b
    group by b.code having count(*) > 1 or b.code is null or b.code !~ '^[0-9]{14}$'
  ) then
    raise exception using errcode = '22023', message = 'Name each product once, by its barcode.';
  end if;
  every_ingredient := array(select jsonb_array_elements_text(checked -> 'ingredients'));
  if exists (
    select from jsonb_array_elements(members) m
    where jsonb_typeof(m -> 'ingredients') is distinct from 'array'
      or not (array(select jsonb_array_elements_text(m -> 'ingredients')) <@ every_ingredient)
      or coalesce(m ->> 'key', '') !~ '^[0-9a-f]{16}$'
      or m ->> 'fingerprint' is null
  ) then
    raise exception using errcode = '22023', message = 'Say what each product was judged with.';
  end if;

  -- One change to the rules at a time, so nothing this checks can change before it's done.
  perform pg_advisory_xact_lock(hashtextextended('rules', 0));

  select * into parent from public.brand_rules b
  where b.id = store_brand_rule_members.brand_rule for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'That brand rule isn''t there any more.';
  end if;
  if parent.status = 'retired' then
    raise exception using errcode = 'PT409', message = 'That brand rule has been retired.';
  end if;
  if jsonb_array_length(coalesce(left_out, '[]')) > 0 and parent.status <> 'draft' then
    raise exception using
      errcode = '22023',
      message = 'Products are left out as the brand rule is written. Use “Not this one” for one in use.';
  end if;
  if not public.same_exceptions(parent.id, exceptions_seen) then
    raise exception using
      errcode = 'PT409',
      message = 'Its exceptions have changed since you opened this. Look at it again.';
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
  if public.rules_state(every_ingredient) is distinct from checked ->> 'rules_state' then
    raise exception using
      errcode = 'PT409',
      message = 'A rule for these products has changed since you opened this. Look at it again.';
  end if;
  -- As they are now, which is as the engine saw them: for each product's own ingredients, so making
  -- it active can tell whether they're still the same.
  states := public.rules_states(array(
    select array_to_string(array(
      select g from jsonb_array_elements_text(m -> 'ingredients') g order by g), ',')
    from jsonb_array_elements(members) m
    order by m ->> 'barcode'));

  for item in select m from jsonb_array_elements(members) m order by m ->> 'barcode' loop
    i := i + 1;
    code := item ->> 'barcode';
    own := array(select g from jsonb_array_elements_text(item -> 'ingredients') g order by g);

    -- The product's label lock, as in confirm_label_read, so a label photo can't replace the list.
    perform pg_advisory_xact_lock(hashtextextended('label-photo:' || code, 0));
    select cur.raw_text, cur.fingerprint, cur.source, cur.source_date into list
    from public.current_ingredient_list(code) cur;
    select * into ids from public.product_scope_ids(code);
    if list.fingerprint is null or list.fingerprint is distinct from item ->> 'fingerprint'
      or (ids.brand_id, ids.product_line_id, ids.manufacturer_id) is distinct from (
        (item #>> '{product,brand_id}')::uuid, (item #>> '{product,product_line_id}')::uuid,
        (item #>> '{product,manufacturer_id}')::uuid) then
      outcomes := outcomes || jsonb_build_object('barcode', code, 'outcome', 'changed');
      gone := gone || code;
      continue;
    end if;
    if exists (
      select from public.brand_rule_exceptions x
      where x.brand_rule_id = parent.id and x.barcode = code) then
      outcomes := outcomes || jsonb_build_object('barcode', code, 'outcome', 'exception');
      gone := gone || code;
      continue;
    end if;

    -- The rule for the spot: an active one, or this brand rule's draft from an earlier try.
    select r.* into existing from public.rules r
    where r.scope = 'product' and r.scope_id = code and r.market = parent.market
      and r.ingredient_id = parent.ingredient_id
      and r.within_ingredient_id is not distinct from parent.within_ingredient_id
      and (r.status = 'active' or (r.status = 'draft' and r.brand_rule_id = parent.id))
    order by r.status = 'active' desc
    limit 1;
    if found and existing.status = 'active' then
      outcomes := outcomes || jsonb_build_object(
        'barcode', code,
        'outcome', case when existing.brand_rule_id = parent.id then 'member' else 'has_rule' end,
        'rule_id', existing.id);
      gone := gone || code;
      continue;
    end if;

    if found then
      update public.rule_labels l
      set fingerprint = list.fingerprint, list_text = list.raw_text, checked_at = now()
      where l.rule_id = existing.id;
      update public.brand_rule_drafts d
      set key = item ->> 'key', release = newest, ingredients = own, rules_state = states[i],
        product_brand_id = ids.brand_id, product_line_id = ids.product_line_id,
        manufacturer_id = ids.manufacturer_id,
        details = coalesce(item -> 'details', '{}') || jsonb_build_object('list',
          jsonb_build_object('fingerprint', list.fingerprint, 'source', list.source,
            'source_date', list.source_date)),
        stored_at = now()
      where d.rule_id = existing.id;
      outcomes := outcomes || jsonb_build_object(
        'barcode', code, 'outcome', 'again', 'rule_id', existing.id);
      continue;
    end if;

    made := public.store_rules(reviewer, code, null,
      jsonb_build_array(jsonb_build_object(
        'ingredient', parent.ingredient_id, 'within', parent.within_ingredient_id,
        'comes_from', to_jsonb(parent.comes_from))),
      jsonb_build_object('kind', parent.evidence_kind, 'date', parent.evidence_date),
      parent.evidence_id, list.fingerprint, list.raw_text, parent.id, true);
    insert into public.brand_rule_drafts
      (rule_id, brand_rule_id, barcode, key, release, ingredients, rules_state, product_brand_id,
       product_line_id, manufacturer_id, details)
    values
      (made[1], parent.id, code, item ->> 'key', newest, own, states[i], ids.brand_id,
       ids.product_line_id, ids.manufacturer_id,
       coalesce(item -> 'details', '{}') || jsonb_build_object('list',
         jsonb_build_object('fingerprint', list.fingerprint, 'source', list.source,
           'source_date', list.source_date)));
    outcomes := outcomes || jsonb_build_object('barcode', code, 'outcome', 'stored', 'rule_id', made[1]);
  end loop;

  -- Products not ticked: kept out.
  insert into public.brand_rule_exceptions (brand_rule_id, barcode, why, note, added_by)
  select parent.id, l, 'left_out', 'Not ticked when the brand rule was written.', reviewer
  from jsonb_array_elements_text(coalesce(left_out, '[]')) l
  on conflict (brand_rule_id, barcode) where barcode is not null do nothing;

  -- And no draft of this brand rule is left for a product this batch didn't store: not ticked, not
  -- readied by the engine, or refused above.
  delete from public.rules r
  where r.brand_rule_id = parent.id and r.status = 'draft'
    and r.scope_id = any (gone || array(
      select jsonb_array_elements_text(coalesce(left_out, '[]'))
      union all
      select jsonb_array_elements_text(coalesce(dropped, '[]'))));

  return jsonb_build_object('products', outcomes);
end;
$$;

-- Makes a brand rule's draft members active, all in one transaction, and the brand rule too where
-- it's a draft. admin-review has read the drafts and checked with the engine that the brand rule
-- still takes each product in (brandTakesIn); this checks each again with nothing able to change in
-- between, and leaves out those it can't make active, which then go back to the queue.
--
-- drafts: [{"rule_id", "key"}], the drafts as admin-review read them, which must be exactly the
-- brand rule's now. not_taken_in: [{"rule_id", "why"}] from brandTakesIn. exceptions_seen: the ids of
-- the brand rule's exceptions as admin-review read them. release_format: the release format the
-- engine judged with.
--
-- First, each draft it can't make active, and why: its list or ids changed, an exception, the engine
-- doesn't take it in, or another rule is active for the spot. Then, only for those it would make
-- active, the release and the rules they were judged with must be as they are now: if not, it makes
-- none active, and the page sends them again (store_brand_rule_members judges them again, and drops
-- the drafts of any it doesn't store). Worked out for all of them at once, so thousands take one pass.
--
-- It takes the rules lock, not each product's label lock: a brand can have thousands, more than
-- Postgres's lock table holds in one transaction. A label photo that replaces a list at that moment
-- makes the member stale rather than wrong, as an import does: it holds its place, and is checked
-- again.
--
-- Answers {"status", "brand_rule_id", "rule_ids", "refused": [{"barcode", "why"}], "repeat"}.
-- Errors as store_brand_rule_members'.
create function public.activate_brand_rule_members(
  reviewer uuid,
  brand_rule uuid,
  request_id uuid,
  release_format integer,
  drafts jsonb,
  not_taken_in jsonb,
  exceptions_seen jsonb,
  note text,
  details jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  why constant text := nullif(btrim(activate_brand_rule_members.note), '');
  earlier public.admin_actions;
  parent public.brand_rules;
  was text;
  newest text;
  ready uuid[];
  refused jsonb;
  joined jsonb;
begin
  if not public.is_admin_user(reviewer) then
    raise exception using errcode = '42501', message = 'Only the owner can do this.';
  end if;
  if activate_brand_rule_members.request_id is null then
    raise exception using errcode = '22023', message = 'Send a request_id with each approval.';
  end if;
  if jsonb_typeof(drafts) is distinct from 'array'
    or jsonb_typeof(coalesce(not_taken_in, '[]')) is distinct from 'array'
    or jsonb_typeof(exceptions_seen) is distinct from 'array' then
    raise exception using errcode = '22023', message = 'Say which products.';
  end if;
  if char_length(why) > 2000 then
    raise exception using errcode = '22023', message = 'Keep the note to 2000 characters.';
  end if;

  -- One change to the rules at a time, so nothing this checks can change before it's done.
  perform pg_advisory_xact_lock(hashtextextended('rules', 0));

  select * into earlier from public.admin_actions a
  where a.request_id = activate_brand_rule_members.request_id;
  if found then
    if earlier.action not in ('write_brand_rule', 'add_members')
      or earlier.admin_id is distinct from reviewer
      or earlier.brand_rule_id is distinct from activate_brand_rule_members.brand_rule then
      raise exception using errcode = '22023', message = 'That request was for something else.';
    end if;
    return jsonb_build_object(
      'status', 'active', 'brand_rule_id', earlier.brand_rule_id,
      'rule_ids', earlier.details -> 'rule_ids',
      'refused', (select coalesce(jsonb_agg(jsonb_build_object('barcode', r -> 'barcode', 'why', r -> 'why')), '[]')
        from jsonb_array_elements(earlier.details -> 'refused') r),
      'repeat', true);
  end if;

  select * into parent from public.brand_rules b
  where b.id = activate_brand_rule_members.brand_rule for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'That brand rule isn''t there any more.';
  end if;
  if parent.status = 'retired' then
    raise exception using errcode = 'PT409', message = 'That brand rule has been retired.';
  end if;

  -- Exactly the drafts admin-review read, each as the owner confirmed it, with its exceptions as
  -- admin-review read them.
  if exists (
    (select x.rule_id, x.key from public.brand_rule_drafts x where x.brand_rule_id = parent.id
     except
     select (s ->> 'rule_id')::uuid, s ->> 'key' from jsonb_array_elements(drafts) s)
    union all
    (select (s ->> 'rule_id')::uuid, s ->> 'key' from jsonb_array_elements(drafts) s
     except
     select x.rule_id, x.key from public.brand_rule_drafts x where x.brand_rule_id = parent.id)
  ) or (select count(*) from public.brand_rule_drafts x where x.brand_rule_id = parent.id)
      <> jsonb_array_length(drafts)
    or not public.same_exceptions(parent.id, exceptions_seen) then
    raise exception using
      errcode = 'PT409',
      message = 'Its products have changed since you looked. Look at them again.';
  end if;
  if jsonb_array_length(drafts) = 0 then
    raise exception using errcode = '22023', message = 'There are no products to make active.';
  end if;

  select r.version into newest
  from public.knowledge_base_releases r
  where r.format = activate_brand_rule_members.release_format
  order by r.published_at desc
  limit 1;

  -- Each draft it can't make active, and why, all at once.
  with judged as (
    select x.rule_id, x.barcode, l.fingerprint,
      case
        when cur.fingerprint is distinct from l.fingerprint
          or (ids.brand_id, ids.product_line_id, ids.manufacturer_id)
            is distinct from (x.product_brand_id, x.product_line_id, x.manufacturer_id)
          then 'changed'
        when e.barcode is not null then 'exception'
        when n.why is not null then n.why
        when spot.id is not null then 'has_rule'
      end as refusal
    from public.brand_rule_drafts x
    join public.rule_labels l on l.rule_id = x.rule_id and l.barcode = x.barcode
    left join lateral (
      select c.fingerprint from public.current_ingredient_list(x.barcode) c) cur on true
    cross join lateral public.product_scope_ids(x.barcode) ids
    left join (
      select distinct b.barcode from public.brand_rule_exceptions b
      where b.brand_rule_id = parent.id and b.barcode is not null) e on e.barcode = x.barcode
    left join (
      select distinct on (t.rule_id) t.rule_id, t.why
      from jsonb_to_recordset(coalesce(not_taken_in, '[]')) as t (rule_id uuid, why text)
      order by t.rule_id, t.why) n on n.rule_id = x.rule_id
    left join lateral (
      select r.id from public.rules r
      where r.status = 'active' and r.scope = 'product' and r.scope_id = x.barcode
        and r.market = parent.market and r.ingredient_id = parent.ingredient_id
        and r.within_ingredient_id is not distinct from parent.within_ingredient_id
      limit 1) spot on true
    where x.brand_rule_id = parent.id
  )
  select
    coalesce(array_agg(j.rule_id order by j.barcode) filter (where j.refusal is null), '{}'),
    coalesce(jsonb_agg(jsonb_build_object('barcode', j.barcode, 'why', j.refusal,
      'fingerprint', j.fingerprint, 'rule_id', j.rule_id) order by j.barcode)
      filter (where j.refusal is not null), '[]')
  into ready, refused
  from judged j;

  -- Those it would make active were judged with the release and the rules as they are now: the
  -- rules for each set of ingredients worked out once.
  if exists (
    select from public.brand_rule_drafts x
    join unnest(ready) as o (id) on o.id = x.rule_id
    where x.release is distinct from newest
  ) then
    raise exception using
      errcode = 'PT409',
      message = 'The ingredient database was published again since some were checked. Check them again.';
  end if;
  if exists (
    select from (
      select distinct x.ingredients, x.rules_state
      from public.brand_rule_drafts x
      join unnest(ready) as o (id) on o.id = x.rule_id
    ) s
    where public.rules_state(s.ingredients) is distinct from s.rules_state
  ) then
    raise exception using
      errcode = 'PT409',
      message = 'A rule for some of them has changed since they were checked. Check them again.';
  end if;

  was := parent.status;
  if was = 'draft' then
    update public.brand_rules b set status = 'active', approved_by = reviewer, approved_at = now()
    where b.id = parent.id;
  end if;

  -- What the log keeps of each, before its draft goes.
  select coalesce(jsonb_agg(
    x.details || jsonb_build_object('rule_id', x.rule_id, 'barcode', x.barcode) order by x.barcode),
    '[]')
  into joined
  from public.brand_rule_drafts x
  join unnest(ready) as o (id) on o.id = x.rule_id;

  update public.rules r set status = 'active', verified_by = reviewer, verified_at = now()
  from unnest(ready) as o (id)
  where r.id = o.id;
  -- Those left out never counted, so nothing of them is kept: they come back through the queue.
  delete from public.rules r
  using jsonb_array_elements(refused) f
  where r.id = (f ->> 'rule_id')::uuid;
  delete from public.brand_rule_drafts x where x.brand_rule_id = parent.id;

  insert into public.admin_actions (admin_id, action, brand_rule_id, note, details, request_id)
  values
    (reviewer, case when was = 'draft' then 'write_brand_rule' else 'add_members' end, parent.id,
     why,
     coalesce(activate_brand_rule_members.details, '{}') || jsonb_build_object(
       'brand_rule', public.brand_rule_said(parent.id),
       'release', newest,
       'rule_ids', to_jsonb(ready),
       'members', joined,
       'refused', (select coalesce(jsonb_agg(f - 'rule_id'), '[]') from jsonb_array_elements(refused) f)),
     activate_brand_rule_members.request_id);

  return jsonb_build_object(
    'status', 'active', 'brand_rule_id', parent.id, 'rule_ids', to_jsonb(ready),
    'refused', (select coalesce(jsonb_agg(f - '{rule_id,fingerprint}'::text[]), '[]')
      from jsonb_array_elements(refused) f),
    'repeat', false);
end;
$$;

-- Whether these are the ids of all of a brand rule's exceptions, as they are now.
create function public.same_exceptions(brand_rule uuid, seen jsonb)
returns boolean
language sql
stable
set search_path = ''
as $$
  select array(
      select x.id from public.brand_rule_exceptions x
      where x.brand_rule_id = same_exceptions.brand_rule order by x.id)
    = array(
      select distinct (e #>> '{}')::uuid from jsonb_array_elements(coalesce(seen, '[]')) e order by 1);
$$;

-- A brand rule's drafts, as the page carries on where it stopped: what each was judged with, and
-- whether that's still the newest release of the format the page reads.
create function public.admin_brand_rule_drafts(brand_rule uuid, release_format integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  newest text;
begin
  perform public.require_admin();
  select r.version into newest
  from public.knowledge_base_releases r
  where r.format = admin_brand_rule_drafts.release_format
  order by r.published_at desc
  limit 1;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'rule_id', x.rule_id, 'barcode', x.barcode, 'key', x.key, 'release', x.release,
      'current_release', x.release = newest, 'stored_at', x.stored_at) order by x.barcode)
    from public.brand_rule_drafts x
    where x.brand_rule_id = admin_brand_rule_drafts.brand_rule), '[]');
end;
$$;

-- Drops a brand rule's drafts: these barcodes', or all of them when there are none. They never
-- counted, so no exception is added, and the products can be confirmed again. Answers how many.
create function public.admin_drop_brand_rule_drafts(brand_rule uuid, barcodes text[] default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  reviewer constant uuid := public.require_admin();
  gone jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended('rules', 0));
  with dropped as (
    delete from public.rules r
    where r.brand_rule_id = admin_drop_brand_rule_drafts.brand_rule and r.status = 'draft'
      and (admin_drop_brand_rule_drafts.barcodes is null
        or r.scope_id = any (admin_drop_brand_rule_drafts.barcodes))
    returning r.scope_id
  )
  select coalesce(jsonb_agg(d.scope_id order by d.scope_id), '[]') into gone from dropped d;
  if jsonb_array_length(gone) > 0 then
    insert into public.admin_actions (admin_id, action, brand_rule_id, details)
    values (reviewer, 'drop_drafts', admin_drop_brand_rule_drafts.brand_rule,
      jsonb_build_object('barcodes', gone));
  end if;
  return jsonb_array_length(gone);
end;
$$;

-- What a brand rule says, its names and makers, its evidence and its exceptions, for the log.
create function public.brand_rule_said(brand_rule uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', b.id, 'name', b.name, 'brand_texts', b.brand_texts, 'brand_owners', b.brand_owners,
    'market', b.market, 'ingredient', b.ingredient_id, 'within', b.within_ingredient_id,
    'comes_from', b.comes_from, 'status', b.status,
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

revoke execute on function public.brand_rule_said(uuid), public.same_exceptions(uuid, jsonb)
  from public, anon, authenticated, service_role;
revoke execute on function public.rules_states(text[]) from public, anon, authenticated, service_role;

-- 7. Exceptions

-- Adds an exception to a brand rule in use, and retires the members it takes out, which admin-review
-- worked out with the engine (brandTakesIn) and the page showed the owner with what their verdicts go
-- back to. members: the active members' rule ids, as admin-review saw them. new_exception:
-- {"barcode" or "words", "why", "note"}. Answers {"exception_id", "retired", "repeat"}.
create function public.add_brand_rule_exception(
  reviewer uuid,
  brand_rule uuid,
  request_id uuid,
  new_exception jsonb,
  retire jsonb,
  members jsonb,
  note text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  why constant text := nullif(btrim(add_brand_rule_exception.note), '');
  earlier public.admin_actions;
  parent public.brand_rules;
  out_ids uuid[];
  made uuid;
  gone jsonb;
begin
  if not public.is_admin_user(reviewer) then
    raise exception using errcode = '42501', message = 'Only the owner can do this.';
  end if;
  if add_brand_rule_exception.request_id is null then
    raise exception using errcode = '22023', message = 'Send a request_id with each exception.';
  end if;
  if jsonb_typeof(retire) is distinct from 'array' or jsonb_typeof(members) is distinct from 'array' then
    raise exception using errcode = '22023', message = 'Say which products it takes out.';
  end if;
  if char_length(why) > 2000 then
    raise exception using errcode = '22023', message = 'Keep the note to 2000 characters.';
  end if;
  out_ids := array(select distinct (r #>> '{}')::uuid from jsonb_array_elements(retire) r);

  perform pg_advisory_xact_lock(hashtextextended('rules', 0));

  select * into earlier from public.admin_actions a
  where a.request_id = add_brand_rule_exception.request_id;
  if found then
    if earlier.action <> 'add_exception' or earlier.admin_id is distinct from reviewer
      or earlier.brand_rule_id is distinct from add_brand_rule_exception.brand_rule then
      raise exception using errcode = '22023', message = 'That request was for something else.';
    end if;
    -- Changed after an answer that was lost: what's stored isn't what the owner has on screen.
    if (earlier.details #>> '{exception,barcode}', earlier.details #>> '{exception,words}',
        earlier.details #>> '{exception,why}', earlier.details #>> '{exception,note}', earlier.note)
        is distinct from (nullif(btrim(new_exception ->> 'barcode'), ''),
          nullif(btrim(new_exception ->> 'words'), ''), new_exception ->> 'why',
          nullif(btrim(new_exception ->> 'note'), ''), why)
      or array(select (r #>> '{}')::uuid from jsonb_array_elements(earlier.details -> 'rule_ids') r
          order by 1)
        is distinct from array(select o from unnest(out_ids) o order by 1) then
      raise exception using
        errcode = 'PT409',
        message = 'This was stored already, before you changed it. Look at it again.';
    end if;
    return jsonb_build_object(
      'exception_id', earlier.details #> '{exception,id}', 'retired', earlier.details -> 'rule_ids',
      'repeat', true);
  end if;

  select * into parent from public.brand_rules b
  where b.id = add_brand_rule_exception.brand_rule for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'That brand rule isn''t there any more.';
  end if;
  if parent.status <> 'active' then
    raise exception using errcode = 'PT409', message = 'That brand rule isn''t in use.';
  end if;
  if array(
      select r.id from public.rules r
      where r.brand_rule_id = parent.id and r.status = 'active'
      order by r.id)
    is distinct from array(
      select distinct (m #>> '{}')::uuid from jsonb_array_elements(add_brand_rule_exception.members) m
      order by 1) then
    raise exception using
      errcode = 'PT409', message = 'Its products have changed since you looked. Look at them again.';
  end if;
  if exists (
    select from unnest(out_ids) o
    where not exists (
      select from public.rules r
      where r.id = o and r.brand_rule_id = parent.id and r.status = 'active')
  ) then
    raise exception using
      errcode = 'PT409', message = 'Its products have changed since you looked. Look at them again.';
  end if;
  -- A product it names by barcode can't stay a member.
  if exists (
    select from public.rules r
    where r.brand_rule_id = parent.id and r.status = 'active'
      and r.scope_id = nullif(btrim(new_exception ->> 'barcode'), '')
      and not r.id = any (out_ids)
  ) then
    raise exception using
      errcode = '22023', message = 'That product is one of its members, so it''s retired too.';
  end if;

  made := public.add_exception_row(parent.id, new_exception, reviewer);
  with retired as (
    update public.rules r set status = 'retired'
    where r.id = any (out_ids)
    returning r.id, r.scope_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('rule_id', t.id, 'barcode', t.scope_id)
    order by t.scope_id), '[]') into gone
  from retired t;

  insert into public.admin_actions (admin_id, action, brand_rule_id, note, details, request_id)
  values
    (reviewer, 'add_exception', parent.id, why,
     jsonb_build_object(
       'exception', (select jsonb_build_object('id', x.id, 'barcode', x.barcode, 'words', x.words,
         'why', x.why, 'note', x.note) from public.brand_rule_exceptions x where x.id = made),
       'retired', gone,
       'rule_ids', to_jsonb(out_ids)),
     add_brand_rule_exception.request_id);

  return jsonb_build_object(
    'exception_id', made, 'retired', to_jsonb(out_ids), 'repeat', false);
end;
$$;

-- Takes an exception out of a brand rule. The products it kept out come back through the queue
-- (step 5.6e), so nothing is stored for them here.
create function public.admin_remove_brand_rule_exception(exception_id uuid, note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  reviewer constant uuid := public.require_admin();
  why constant text := public.admin_note(note, 'Say why it''s taken out.');
  gone public.brand_rule_exceptions;
begin
  perform pg_advisory_xact_lock(hashtextextended('rules', 0));
  delete from public.brand_rule_exceptions x
  where x.id = admin_remove_brand_rule_exception.exception_id
  returning x.* into gone;
  if not found then
    raise exception using errcode = 'PT409', message = 'That exception isn''t there any more.';
  end if;
  insert into public.admin_actions (admin_id, action, brand_rule_id, note, details)
  values (reviewer, 'remove_exception', gone.brand_rule_id, why, jsonb_build_object(
    'exception', jsonb_build_object('id', gone.id, 'barcode', gone.barcode, 'words', gone.words,
      'why', gone.why, 'note', gone.note, 'added_by', gone.added_by, 'added_at', gone.added_at)));
end;
$$;

-- 8. Retiring

-- Retires one of a brand rule's products, with an exception for its barcode so it doesn't come back.
create function public.admin_retire_member(rule uuid, note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  reviewer constant uuid := public.require_admin();
  why constant text := public.admin_note(note, 'Say why it''s left out.');
  item public.rules;
  kept_out uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('rules', 0));
  select * into item from public.rules r where r.id = admin_retire_member.rule for update;
  if not found or item.status <> 'active' then
    raise exception using errcode = 'PT409', message = 'That rule isn''t active any more.';
  end if;
  if item.brand_rule_id is null then
    raise exception using
      errcode = '22023', message = 'That rule isn''t in a brand rule. Retire it as a product''s rule.';
  end if;
  update public.rules r set status = 'retired' where r.id = item.id;
  insert into public.brand_rule_exceptions (brand_rule_id, barcode, why, note, added_by)
  values (item.brand_rule_id, item.scope_id, 'left_out', why, reviewer)
  on conflict (brand_rule_id, barcode) where barcode is not null do nothing
  returning id into kept_out;
  insert into public.admin_actions
    (admin_id, action, submission_id, rule_id, brand_rule_id, note, details)
  values (reviewer, 'retire_member', item.submission_id, item.id, item.brand_rule_id, why,
    jsonb_build_object('barcode', item.scope_id, 'exception_id', kept_out));
end;
$$;

-- Retires a brand rule and every product it covers, in one transaction, logged once with their rule
-- ids. Drafts are dropped: they never counted. A draft brand rule, left after a run that stopped, is
-- retired the same way.
create function public.admin_retire_brand_rule(brand_rule uuid, note text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  reviewer constant uuid := public.require_admin();
  why constant text := public.admin_note(note, 'Say why it''s retired.');
  parent public.brand_rules;
  retired jsonb;
  dropped jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended('rules', 0));
  select * into parent from public.brand_rules b
  where b.id = admin_retire_brand_rule.brand_rule for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'That brand rule isn''t there.';
  end if;
  if parent.status = 'retired' then
    raise exception using errcode = 'PT409', message = 'That brand rule is retired already.';
  end if;

  with gone as (
    update public.rules r set status = 'retired'
    where r.brand_rule_id = parent.id and r.status = 'active'
    returning r.id, r.scope_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('rule_id', g.id, 'barcode', g.scope_id)
    order by g.scope_id), '[]') into retired
  from gone g;
  with gone as (
    delete from public.rules r
    where r.brand_rule_id = parent.id and r.status = 'draft'
    returning r.id, r.scope_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('rule_id', g.id, 'barcode', g.scope_id)
    order by g.scope_id), '[]') into dropped
  from gone g;
  update public.brand_rules b set status = 'retired' where b.id = parent.id;

  insert into public.admin_actions (admin_id, action, brand_rule_id, note, details)
  values (reviewer, 'retire_brand_rule', parent.id, why, jsonb_build_object(
    'was', parent.status,
    'retired', retired,
    'dropped', dropped,
    'rule_ids', (select coalesce(jsonb_agg(r -> 'rule_id'), '[]') from jsonb_array_elements(retired) r)));
  return jsonb_build_object('retired', jsonb_array_length(retired));
end;
$$;

-- 9. Checking a member again: against its product's changed list, with the brand rule's own evidence
-- (decided 2026-12-14). Same checks and arguments as recheck_rule; its evidence row isn't changed.
create function public.recheck_member(
  reviewer uuid,
  rule uuid,
  request_id uuid,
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
  parent public.brand_rules;
  label public.rule_labels;
  list record;
begin
  if not public.is_admin_user(reviewer) then
    raise exception using errcode = '42501', message = 'Only the owner can do this.';
  end if;
  if recheck_member.request_id is null then
    raise exception using errcode = '22023', message = 'Send a request_id with each check.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('rules', 0));

  select * into earlier from public.admin_actions a where a.request_id = recheck_member.request_id;
  if found then
    if earlier.action <> 'recheck_member' or earlier.rule_id is distinct from recheck_member.rule
      or earlier.admin_id is distinct from reviewer then
      raise exception using errcode = '22023', message = 'That request was for something else.';
    end if;
    -- Changed after an answer that was lost: only the note can be.
    if earlier.note is distinct from nullif(btrim(recheck_member.note), '') then
      raise exception using
        errcode = 'PT409',
        message = 'This was stored already, before you changed it. Look at it again.';
    end if;
    return jsonb_build_object('status', 'active', 'repeat', true);
  end if;

  select * into item from public.rules r where r.id = recheck_member.rule for update;
  if not found or item.status <> 'active' then
    raise exception using errcode = 'P0002', message = 'That rule isn''t active any more.';
  end if;
  if item.brand_rule_id is null then
    raise exception using
      errcode = '22023',
      message = 'That rule isn''t in a brand rule. Check it again as a product''s rule, with new evidence.';
  end if;
  select * into parent from public.brand_rules b where b.id = item.brand_rule_id;
  if parent.status <> 'active' then
    raise exception using errcode = 'PT409', message = 'Its brand rule isn''t in use.';
  end if;
  select * into label from public.rule_labels l
  where l.rule_id = item.id and l.barcode = item.scope_id;
  if not found then
    raise exception using errcode = 'P0002', message = 'The rule wasn''t checked against its product.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('label-photo:' || label.barcode, 0));
  select * into list from public.unchanged_list(label.barcode, checked);
  if list.fingerprint = label.fingerprint then
    raise exception using errcode = '22023', message = 'The rule is already checked against this list.';
  end if;

  update public.rules r set verified_by = reviewer, verified_at = now() where r.id = item.id;
  update public.rule_labels l
  set fingerprint = list.fingerprint, list_text = list.raw_text, checked_at = now()
  where l.rule_id = item.id and l.barcode = label.barcode;

  insert into public.admin_actions
    (admin_id, action, submission_id, rule_id, brand_rule_id, note, details, request_id)
  values
    (reviewer, 'recheck_member', item.submission_id, item.id, parent.id,
     nullif(btrim(recheck_member.note), ''),
     coalesce(recheck_member.details, '{}') || jsonb_build_object(
       'evidence', jsonb_build_object('id', item.evidence_id, 'brand_rule_evidence_id',
         parent.evidence_id, 'kind', parent.evidence_kind, 'date', parent.evidence_date),
       'checked', checked,
       'before', jsonb_build_object('fingerprint', label.fingerprint, 'text', label.list_text,
         'checked_at', label.checked_at),
       'list', jsonb_build_object('barcode', label.barcode, 'text', list.raw_text,
         'fingerprint', list.fingerprint, 'source', list.source, 'source_date', list.source_date)),
     recheck_member.request_id);
  return jsonb_build_object('status', 'active', 'repeat', false);
end;
$$;

revoke execute on function
  public.store_brand_rule(uuid, uuid, jsonb, jsonb, jsonb),
  public.store_brand_rule_members(uuid, uuid, jsonb, jsonb, jsonb, jsonb, jsonb),
  public.activate_brand_rule_members(uuid, uuid, uuid, integer, jsonb, jsonb, jsonb, text, jsonb),
  public.add_brand_rule_exception(uuid, uuid, uuid, jsonb, jsonb, jsonb, text),
  public.recheck_member(uuid, uuid, uuid, jsonb, text, jsonb)
  from public, anon, authenticated;
grant execute on function
  public.store_brand_rule(uuid, uuid, jsonb, jsonb, jsonb),
  public.store_brand_rule_members(uuid, uuid, jsonb, jsonb, jsonb, jsonb, jsonb),
  public.activate_brand_rule_members(uuid, uuid, uuid, integer, jsonb, jsonb, jsonb, text, jsonb),
  public.add_brand_rule_exception(uuid, uuid, uuid, jsonb, jsonb, jsonb, text),
  public.recheck_member(uuid, uuid, uuid, jsonb, text, jsonb)
  to service_role;

revoke execute on function
  public.admin_remove_brand_rule_exception(uuid, text),
  public.admin_retire_member(uuid, text),
  public.admin_retire_brand_rule(uuid, text),
  public.admin_brand_rule_drafts(uuid, integer),
  public.admin_drop_brand_rule_drafts(uuid, text[])
  from public, anon;
grant execute on function
  public.admin_remove_brand_rule_exception(uuid, text),
  public.admin_retire_member(uuid, text),
  public.admin_retire_brand_rule(uuid, text),
  public.admin_brand_rule_drafts(uuid, integer),
  public.admin_drop_brand_rule_drafts(uuid, text[])
  to authenticated;

-- 10. A member is retired and checked again only with its brand rule

-- As in 20261125030000_admin.sql, and refuses a brand rule's product: retiring one from its brand rule
-- adds its exception, so it doesn't come back. create or replace keeps its grants.
create or replace function public.admin_retire_rule(rule uuid, note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  reviewer constant uuid := public.require_admin();
  why constant text := public.admin_note(note, 'Say why it''s retired.');
  came_from uuid;
  brand text;
begin
  perform pg_advisory_xact_lock(hashtextextended('rules', 0));
  select b.name into brand
  from public.rules r join public.brand_rules b on b.id = r.brand_rule_id
  where r.id = admin_retire_rule.rule;
  if brand is not null then
    raise exception using
      errcode = '22023',
      message = format('It''s one of the %s brand rule''s products. Retire it from that brand rule, '
        'so it doesn''t come back.', brand);
  end if;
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

-- As in 20261125030000_admin.sql, and refuses a brand rule's product: checking it again here would
-- swap its evidence for another (recheck_member keeps the brand rule's). create or replace keeps its
-- grants: only the service role can call it.
create or replace function public.recheck_rule(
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
  brand text;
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
  if item.brand_rule_id is not null then
    select b.name into brand from public.brand_rules b where b.id = item.brand_rule_id;
    raise exception using
      errcode = '22023',
      message = format('It''s one of the %s brand rule''s products. Check it again from that '
        'brand rule, with its evidence.', brand);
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

-- As in 20261125030000_admin.sql, and a brand rule's product that undoing retires gets an exception
-- for its barcode, as retiring one from its brand rule does. create or replace keeps its grants.
create or replace function public.admin_reopen(submission uuid)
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
    returning r.id, r.brand_rule_id, r.scope_id
  ),
  kept_out as (
    insert into public.brand_rule_exceptions (brand_rule_id, barcode, why, note, added_by)
    select g.brand_rule_id, g.scope_id, 'left_out', 'The suggestion it came from was reopened.',
      reviewer
    from gone g
    where g.brand_rule_id is not null
    on conflict (brand_rule_id, barcode) where barcode is not null do nothing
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
