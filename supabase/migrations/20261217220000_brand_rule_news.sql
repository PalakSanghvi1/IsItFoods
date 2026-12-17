-- New and changed products of each brand rule, for the admin page's review queue (build plan step
-- 5.6e; docs/architecture.md, "Brand rules with a list of products").
--
-- brand_rule_news lists, for a brand rule in use, the products its names find that nobody has decided
-- about, and its own products whose list or brand changed. The page has the rules engine look at
-- each, and covers those the owner ticks as writing a brand rule does (store_brand_rule_members and
-- activate_brand_rule_members, through admin-review). Nothing here makes a rule count.

-- 1. What the log records

alter table public.admin_actions drop constraint admin_actions_action_check;
alter table public.admin_actions add constraint admin_actions_action_check check (action in (
  'approve', 'reject', 'ask_for_info', 'close', 'reopen', 'check_again',
  'add_rule', 'retire_rule', 'recheck_rule', 'publish_label', 'dismiss_label',
  'review_word', 'unreview_word', 'publish_rules', 'seen_list_change',
  'write_brand_rule', 'add_members', 'retire_member', 'retire_brand_rule', 'add_exception',
  'remove_exception', 'recheck_member', 'drop_drafts',
  'put_away_products', 'show_products_again', 'keep_member'));

-- 2. Products a brand rule needn't show again

-- Step 5.6a made the table, and nothing has written it yet. Each row says why:
-- - not_at_spot: the engine read its list, and the ingredient isn't at the brand rule's spot. It's
--   looked at again when its list changes, or what it was judged with does (judged_with: the
--   ingredient database and the engine that read the list, as the page hashes them).
-- - not_ticked: the owner looked at it and didn't tick it. It comes back when its list changes.
-- - kept: one of the brand rule's products, which an import changed so that it wouldn't be taken in
--   now, and which the owner kept. It comes back when its names, brands or maker change again
--   (facts_key).
-- Not recorded: a product the engine refuses, or with another rule for the spot. Both can rest on
-- another rule, so they're worked out each time.
alter table public.brand_rule_seen rename column knowledge_base_version to judged_with;
alter table public.brand_rule_seen
  alter column judged_with drop not null,
  drop column release_version,
  add column facts_key text,
  drop constraint brand_rule_seen_why_check,
  add constraint brand_rule_seen_why_check check (why in ('not_at_spot', 'not_ticked', 'kept')),
  add constraint brand_rule_seen_says_what_with check (
    (why = 'not_at_spot') = (judged_with is not null) and (why = 'kept') = (facts_key is not null));

-- A retired brand rule looks at nothing, so what it saw goes.
create function public.brand_rule_forgets_what_it_saw()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  delete from public.brand_rule_seen s where s.brand_rule_id = new.id;
  return null;
end;
$$;

create trigger brand_rules_forget_what_they_saw
  after update of status on public.brand_rules
  for each row when (new.status = 'retired')
  execute function public.brand_rule_forgets_what_it_saw();

-- 3. The products a brand rule's names find

-- The words to search for, for any of these brand names, or null when none has one.
create function public.brand_terms(wanted text[])
returns tsquery
language plpgsql
stable
set search_path = ''
as $$
declare
  terms tsquery;
  one text;
  term tsquery;
begin
  foreach one in array wanted loop
    term := plainto_tsquery('english', one);
    if numnode(term) > 0 then
      terms := case when terms is null then term else terms || term end;
    end if;
  end loop;
  return terms;
end;
$$;

-- The barcodes of the products whose brand is one of these names (as brand_text gives them), after
-- this one: USDA's brand (or its maker, where it prints no brand), or each of Open Food Facts'
-- comma-separated brands where we have none, as the engine's productBrands reads them.
create function public.brand_barcodes(wanted text[], after_barcode text)
returns setof text
language plpgsql
stable
set search_path = ''
as $$
declare
  -- Found by the search indexes, whose text has the brand in it. The brand is compared after.
  terms constant tsquery := public.brand_terms(wanted);
begin
  return query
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
      and o.barcode > coalesce(after_barcode, '');
end;
$$;

revoke execute on function public.brand_terms(text[]), public.brand_barcodes(text[], text)
  from public, anon, authenticated, service_role;

-- As in 20261215120000_brand_rule_members.sql, with the search in brand_barcodes. create or replace
-- keeps its grants.
create or replace function public.admin_brand_rule_products(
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
  page text[];
begin
  perform public.require_admin();
  wanted := array(
    select distinct public.brand_text(n) from unnest(brand_names) n
    where nullif(public.brand_text(n), '') is not null);
  if cardinality(wanted) = 0 or cardinality(wanted) > 50 or public.brand_terms(wanted) is null then
    raise exception using errcode = '22023', message = 'Say which of the brand''s names.';
  end if;
  if max_rows is null or max_rows not between 1 and 500 then
    raise exception using errcode = '22023', message = 'Ask for 1 to 500 products at a time.';
  end if;
  page := array(
    select b from public.brand_barcodes(wanted, after_barcode) b order by b limit max_rows + 1);
  return jsonb_build_object(
    'products', public.brand_product_facts(page[1:max_rows], true),
    'next', case when cardinality(page) > max_rows then page[max_rows] end);
end;
$$;

-- 4. Which of them a brand rule would take in

-- Whether the engine's brandTakesIn surely doesn't take this product in, the brand rule's exceptions
-- aside: another market, a barcode stores reuse, another brand or another maker. It only saves
-- reading products that can't be: the engine decides about the rest.
create function public.brand_rule_refuses(rule public.brand_rules, barcode text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(p.market, 'US') <> (brand_rule_refuses.rule).market
    or c.code ~ '^(00[24]|02)'
    or case
      when ours.brand is not null then ours.brand <> all ((brand_rule_refuses.rule).brand_texts)
      else not exists (
        select from unnest(string_to_array(o.brands, ',')) b
        where public.brand_text(b) = any ((brand_rule_refuses.rule).brand_texts))
    end
    or coalesce(nullif(public.brand_text(p.brand_owner), '')
      <> all ((brand_rule_refuses.rule).brand_owners), false)
  from (select brand_rule_refuses.barcode as code) c
  left join public.products p on p.barcode = c.code
  left join public.off_products o on o.barcode = c.code
  cross join lateral (
    select coalesce(nullif(public.brand_text(p.brand_name), ''),
      nullif(public.brand_text(p.brand_owner), '')) as brand) ours;
$$;

-- Text without its accents, apostrophes and case, as the engine's names are compared (brand.ts).
create function public.plain_text(raw text)
returns text
language sql
immutable
set search_path = ''
as $$
  select regexp_replace(lower(normalize(raw, NFKD)),
    '[\u0300-\u036f\u0027\u2018\u2019\u02bc\u0060\u00b4]', '', 'g');
$$;

-- Whether a product can have all of an exception's words in its name, ours or Open Food Facts'. It's
-- yes for every product the engine's isException names, and for a few more ("reserve" in
-- "reserved"), so only the engine says which they are.
create function public.may_have_words(barcode text, words text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select from (
      select p.name from public.products p where p.barcode = may_have_words.barcode
      union all
      select o.name from public.off_products o where o.barcode = may_have_words.barcode
    ) n
    cross join lateral (
      select regexp_replace(public.plain_text(n.name), '[^[:alnum:]]+', '', 'g') as letters) l
    where n.name is not null and not exists (
      select from regexp_split_to_table(
        public.plain_text(may_have_words.words), '[^[:alnum:]]+') w
      where position(w in l.letters) = 0));
$$;

-- What our sources say a product is, as a short hash: its market, names, brands and maker.
create function public.brand_facts_key(barcode text)
returns text
language sql
stable
set search_path = ''
as $$
  select md5(jsonb_build_array(
    p.market, p.name, p.brand_name, p.brand_owner, o.name, o.brands)::text)
  from (select brand_facts_key.barcode as code) c
  left join public.products p on p.barcode = c.code
  left join public.off_products o on o.barcode = c.code;
$$;

revoke execute on function
  public.brand_rule_forgets_what_it_saw(),
  public.brand_rule_refuses(public.brand_rules, text),
  public.plain_text(text),
  public.may_have_words(text, text),
  public.brand_facts_key(text)
  from public, anon, authenticated, service_role;

-- 5. A brand rule's news

-- What a brand rule in use has for the owner to look at, a page at a time in barcode order:
-- {"products": [as brand_product_facts], "members": [as admin_brand_rule_members, with "facts_key"],
-- "put_away": how many products the owner didn't tick and that stay away, "next": the barcode to send
-- as after_barcode for the next page, or null}.
--
-- products: those its names find, with a list, that aren't its products or exceptions already, and
-- that weren't put away with that list. The engine says which the brand rule can cover
-- (checkMember), and the page records those without the ingredient (admin_note_not_at_spot), so
-- they're left out from then on while judged_with is the same. Without judged_with, they're all here.
--
-- members: its products whose list isn't the one they were checked against, which hold their place
-- until they're checked again; and those the brand rule may not take in now, unless the owner kept
-- them as they are. The engine says which it really doesn't (brandTakesIn).
--
-- The imports run it as the database owner (scripts/brand-rule-news.ts).
create function public.brand_rule_news(
  brand_rule uuid,
  judged_with text default null,
  after_barcode text default null,
  max_rows integer default 200
)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  parent public.brand_rules;
  page text[];
  mine text[];
begin
  if max_rows is null or max_rows not between 1 and 500 then
    raise exception using errcode = '22023', message = 'Ask for 1 to 500 products at a time.';
  end if;
  select * into parent from public.brand_rules b where b.id = brand_rule_news.brand_rule;
  if not found then
    raise exception using errcode = 'P0002', message = 'That brand rule isn''t there any more.';
  end if;
  if parent.status <> 'active' then
    raise exception using errcode = 'PT409', message = 'That brand rule isn''t in use.';
  end if;

  page := array(
    select f.code from (
      select n.code
      from (
        select b.code
        from public.brand_barcodes(parent.brand_texts, after_barcode) as b (code)
        where not exists (
            select from public.rules r
            where r.scope = 'product' and r.scope_id = b.code and r.status = 'active'
              and r.brand_rule_id = parent.id)
          and not exists (
            select from public.brand_rule_exceptions x
            where x.brand_rule_id = parent.id and x.barcode = b.code)
          and not public.brand_rule_refuses(parent, b.code)
        -- Worked out first, so only what's left has its list read.
        offset 0
      ) n
      cross join lateral public.current_ingredient_list(n.code) cur
      where not exists (
        select from public.brand_rule_seen s
        where s.brand_rule_id = parent.id and s.barcode = n.code
          and s.fingerprint = cur.fingerprint
          and (s.why = 'not_ticked'
            or s.why = 'not_at_spot' and s.judged_with = brand_rule_news.judged_with))
      union
      select r.scope_id
      from public.rules r
      join public.rule_labels l on l.rule_id = r.id and l.barcode = r.scope_id
      left join lateral public.current_ingredient_list(r.scope_id) cur on true
      where r.brand_rule_id = parent.id and r.status = 'active'
        and r.scope_id > coalesce(after_barcode, '')
        and (cur.fingerprint is distinct from l.fingerprint
          or (public.brand_rule_refuses(parent, r.scope_id)
              or exists (
                select from public.brand_rule_exceptions x
                where x.brand_rule_id = parent.id
                  and (x.barcode = r.scope_id
                    or x.words is not null and public.may_have_words(r.scope_id, x.words))))
            and not exists (
              select from public.brand_rule_seen s
              where s.brand_rule_id = parent.id and s.barcode = r.scope_id and s.why = 'kept'
                and s.fingerprint = l.fingerprint
                and s.facts_key = public.brand_facts_key(r.scope_id)))
    ) f
    order by f.code
    limit max_rows + 1);
  mine := array(
    select r.scope_id from public.rules r
    where r.brand_rule_id = parent.id and r.status = 'active'
      and r.scope_id = any (page[1:max_rows]));

  return jsonb_build_object(
    'products', public.brand_product_facts(
      array(select c from unnest(page[1:max_rows]) c where c <> all (mine)), true),
    'members', coalesce((
      select jsonb_agg(jsonb_build_object(
        'rule_id', r.id,
        'added_by', r.added_by,
        'checked_at', l.checked_at,
        'checked_fingerprint', l.fingerprint,
        'checked_text', l.list_text,
        'facts_key', public.brand_facts_key(r.scope_id),
        'facts', f.facts) order by r.scope_id)
      from jsonb_array_elements(public.brand_product_facts(mine, true)) as f (facts)
      join public.rules r on r.scope_id = f.facts ->> 'barcode' and r.status = 'active'
        and r.brand_rule_id = parent.id
      join public.rule_labels l on l.rule_id = r.id and l.barcode = r.scope_id
    ), '[]'::jsonb),
    'put_away', (
      select count(*) from public.brand_rule_seen s
      join lateral public.current_ingredient_list(s.barcode) cur on cur.fingerprint = s.fingerprint
      where s.brand_rule_id = parent.id and s.why = 'not_ticked'
        and not exists (
          select from public.rules r
          where r.scope = 'product' and r.scope_id = s.barcode and r.status = 'active'
            and r.brand_rule_id = parent.id)
        and not exists (
          select from public.brand_rule_exceptions x
          where x.brand_rule_id = parent.id and x.barcode = s.barcode)),
    'next', case when cardinality(page) > max_rows then page[max_rows] end);
end;
$$;

create function public.admin_brand_rule_news(
  brand_rule uuid,
  judged_with text default null,
  after_barcode text default null,
  max_rows integer default 200
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.require_admin();
  return public.brand_rule_news(brand_rule, judged_with, after_barcode, max_rows);
end;
$$;

-- 6. What was looked at

-- The products in [{"barcode", "fingerprint"}], each once, for the functions below.
create function public.looked_at(products jsonb)
returns table (barcode text, fingerprint text)
language plpgsql
immutable
set search_path = ''
as $$
begin
  if jsonb_typeof(products) is distinct from 'array'
    or jsonb_array_length(products) not between 1 and 500 then
    raise exception using errcode = '22023', message = 'Send 1 to 500 products at a time.';
  end if;
  if exists (
    select from jsonb_array_elements(products) p
    where jsonb_typeof(p) <> 'object' or coalesce(p ->> 'barcode', '') !~ '^[0-9]{14}$'
      or nullif(p ->> 'fingerprint', '') is null
  ) or (select count(*) <> count(distinct p ->> 'barcode') from jsonb_array_elements(products) p) then
    raise exception using
      errcode = '22023', message = 'Name each product once, with the list you saw.';
  end if;
  return query select p ->> 'barcode', p ->> 'fingerprint' from jsonb_array_elements(products) p;
end;
$$;

-- Records the products the engine says don't have the ingredient at the brand rule's spot, so the
-- page doesn't read them all again each time it opens. It only saves work: the engine looks again
-- when their list or judged_with changes, and nothing about a verdict reads it. So it isn't logged.
-- Answers how many it recorded.
create function public.admin_note_not_at_spot(brand_rule uuid, judged_with text, products jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  noted integer;
begin
  perform public.require_admin();
  if nullif(btrim(judged_with), '') is null or char_length(judged_with) > 100 then
    raise exception using errcode = '22023', message = 'Say what they were judged with.';
  end if;
  insert into public.brand_rule_seen as seen (brand_rule_id, barcode, fingerprint, judged_with, why)
  select b.id, p.barcode, p.fingerprint, admin_note_not_at_spot.judged_with, 'not_at_spot'
  from public.looked_at(products) p
  join public.brand_rules b on b.id = admin_note_not_at_spot.brand_rule and b.status = 'active'
  join lateral public.current_ingredient_list(p.barcode) cur on cur.fingerprint = p.fingerprint
  where not exists (
    select from public.rules r
    where r.scope = 'product' and r.scope_id = p.barcode and r.status = 'active'
      and r.brand_rule_id = b.id)
  on conflict (brand_rule_id, barcode) do update
    set fingerprint = excluded.fingerprint, judged_with = excluded.judged_with, why = excluded.why,
      facts_key = null, seen_at = now()
    where (seen.fingerprint, seen.judged_with)
        is distinct from (excluded.fingerprint, excluded.judged_with)
      -- The owner put it away with this list, which stands.
      and not (seen.why = 'not_ticked' and seen.fingerprint = excluded.fingerprint);
  get diagnostics noted = row_count;
  return noted;
end;
$$;

-- Puts away products the owner looked at and didn't tick: they come back when their list changes, or
-- when the owner asks (below). Each with the fingerprint of the list they saw: one whose list has
-- changed since stays. Logged with the products. Answers {"put_away": how many now, "changed": [the
-- barcodes whose list isn't the one seen]}.
create function public.admin_put_away_products(brand_rule uuid, products jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  reviewer constant uuid := public.require_admin();
  parent public.brand_rules;
  away jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended('rules', 0));
  select * into parent from public.brand_rules b where b.id = admin_put_away_products.brand_rule;
  if not found then
    raise exception using errcode = 'P0002', message = 'That brand rule isn''t there any more.';
  end if;
  if parent.status <> 'active' then
    raise exception using errcode = 'PT409', message = 'That brand rule isn''t in use.';
  end if;

  with put as (
    insert into public.brand_rule_seen as seen (brand_rule_id, barcode, fingerprint, why)
    select parent.id, p.barcode, p.fingerprint, 'not_ticked'
    from public.looked_at(products) p
    join lateral public.current_ingredient_list(p.barcode) cur on cur.fingerprint = p.fingerprint
    where not exists (
      select from public.rules r
      where r.scope = 'product' and r.scope_id = p.barcode and r.status = 'active'
        and r.brand_rule_id = parent.id)
    on conflict (brand_rule_id, barcode) do update
      set fingerprint = excluded.fingerprint, judged_with = null, why = excluded.why,
        facts_key = null, seen_at = now()
      where (seen.fingerprint, seen.why) is distinct from (excluded.fingerprint, excluded.why)
    returning seen.barcode, seen.fingerprint
  )
  select coalesce(jsonb_agg(jsonb_build_object('barcode', t.barcode, 'fingerprint', t.fingerprint)
    order by t.barcode), '[]') into away
  from put t;
  -- Sent again after a lost answer, there's nothing left to do.
  if jsonb_array_length(away) > 0 then
    insert into public.admin_actions (admin_id, action, brand_rule_id, details)
    values (reviewer, 'put_away_products', parent.id, jsonb_build_object('products', away));
  end if;

  return jsonb_build_object(
    'put_away', jsonb_array_length(away),
    'changed', (
      select coalesce(jsonb_agg(p.barcode order by p.barcode), '[]')
      from public.looked_at(products) p
      left join lateral public.current_ingredient_list(p.barcode) cur on true
      where cur.fingerprint is distinct from p.fingerprint));
end;
$$;

-- Puts the products the owner didn't tick back in the queue. Logged. Answers how many.
create function public.admin_show_products_again(brand_rule uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  reviewer constant uuid := public.require_admin();
  back jsonb;
begin
  with gone as (
    delete from public.brand_rule_seen s
    where s.brand_rule_id = admin_show_products_again.brand_rule and s.why = 'not_ticked'
    returning s.barcode
  )
  select coalesce(jsonb_agg(g.barcode order by g.barcode), '[]') into back from gone g;
  if jsonb_array_length(back) > 0 then
    insert into public.admin_actions (admin_id, action, brand_rule_id, details)
    values (reviewer, 'show_products_again', admin_show_products_again.brand_rule,
      jsonb_build_object('barcodes', back));
  end if;
  return jsonb_array_length(back);
end;
$$;

-- Keeps one of a brand rule's products that it wouldn't take in now, because an import changed its
-- brand, maker or name. Its rule counts as before, since its barcode and its list are the same.
-- facts_key is what the owner saw (brand_rule_news). Logged.
create function public.admin_keep_member(rule uuid, facts_key text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  reviewer constant uuid := public.require_admin();
  item public.rules;
  checked text;
begin
  perform pg_advisory_xact_lock(hashtextextended('rules', 0));
  select * into item from public.rules r where r.id = admin_keep_member.rule;
  if not found or item.status <> 'active' then
    raise exception using errcode = 'PT409', message = 'That rule isn''t active any more.';
  end if;
  if item.brand_rule_id is null then
    raise exception using errcode = '22023', message = 'That rule isn''t in a brand rule.';
  end if;
  select l.fingerprint into checked
  from public.rule_labels l
  join lateral public.current_ingredient_list(l.barcode) cur on cur.fingerprint = l.fingerprint
  where l.rule_id = item.id and l.barcode = item.scope_id;
  if checked is null
    or public.brand_facts_key(item.scope_id) is distinct from admin_keep_member.facts_key then
    raise exception using
      errcode = 'PT409', message = 'This product has changed since you looked. Look at it again.';
  end if;

  insert into public.brand_rule_seen as seen (brand_rule_id, barcode, fingerprint, facts_key, why)
  values (item.brand_rule_id, item.scope_id, checked, admin_keep_member.facts_key, 'kept')
  on conflict (brand_rule_id, barcode) do update
    set fingerprint = excluded.fingerprint, judged_with = null, facts_key = excluded.facts_key,
      why = excluded.why, seen_at = now();
  insert into public.admin_actions (admin_id, action, rule_id, brand_rule_id, details)
  select reviewer, 'keep_member', item.id, item.brand_rule_id,
    (f.facts - '{ingredients,found}'::text[]) || jsonb_build_object('fingerprint', checked)
  from jsonb_array_elements(public.brand_product_facts(array[item.scope_id], false)) as f (facts);
end;
$$;

revoke execute on function
  public.brand_rule_news(uuid, text, text, integer),
  public.looked_at(jsonb)
  from public, anon, authenticated, service_role;
revoke execute on function
  public.admin_brand_rule_news(uuid, text, text, integer),
  public.admin_note_not_at_spot(uuid, text, jsonb),
  public.admin_put_away_products(uuid, jsonb),
  public.admin_show_products_again(uuid),
  public.admin_keep_member(uuid, text)
  from public, anon;
grant execute on function
  public.admin_brand_rule_news(uuid, text, text, integer),
  public.admin_note_not_at_spot(uuid, text, jsonb),
  public.admin_put_away_products(uuid, jsonb),
  public.admin_show_products_again(uuid),
  public.admin_keep_member(uuid, text)
  to authenticated;

-- 7. Taking an exception out

-- As in 20261215120000_brand_rule_members.sql, and forgets that the products it kept out were looked
-- at, so they come back to the queue even if they were put away before it was added. create or
-- replace keeps its grants.
create or replace function public.admin_remove_brand_rule_exception(exception_id uuid, note text)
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
  delete from public.brand_rule_seen s
  where s.brand_rule_id = gone.brand_rule_id
    and (s.barcode = gone.barcode
      or gone.words is not null and public.may_have_words(s.barcode, gone.words));
  insert into public.admin_actions (admin_id, action, brand_rule_id, note, details)
  values (reviewer, 'remove_exception', gone.brand_rule_id, why, jsonb_build_object(
    'exception', jsonb_build_object('id', gone.id, 'barcode', gone.barcode, 'words', gone.words,
      'why', gone.why, 'note', gone.note, 'added_by', gone.added_by, 'added_at', gone.added_at)));
end;
$$;

-- 8. Label changes leaves a brand rule's products to the queue

-- As in 20261126120000_label_photo_safeguards.sql, without brand rules' products among the rules to
-- check again: they're on their brand rule's card in the queue, with its evidence, and an import can
-- change hundreds of them. create or replace keeps its grants.
create or replace function public.admin_label_changes()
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
      join public.rules r on r.id = c.rule_id and r.brand_rule_id is null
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
        and p.created_at > now() - interval '180 days'
    ), '[]'::jsonb),
    'list_changes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id,
        'barcode', c.barcode,
        'changed_at', c.changed_at,
        'seen_at', c.seen_at,
        'before', case when c.before_text is not null then jsonb_build_object(
          'text', c.before_text, 'fingerprint', c.before_fingerprint,
          'source', c.before_source, 'source_date', c.before_source_date) end,
        'text', c.after_text,
        'fingerprint', c.after_fingerprint,
        'photos', coalesce((
          select jsonb_agg(r.photo_path order by r.created_at, r.id)
          from public.label_reads r
          where r.id in (c.read_id, c.second_read_id)
            and exists (select from storage.objects o
              where o.bucket_id = 'label-photos' and o.name = r.photo_path)), '[]'::jsonb),
        'lookup', public.lookup_product(c.barcode),
        'rules', (select count(*) from public.rule_labels l
          join public.rules r on r.id = l.rule_id and r.status = 'active'
          where l.barcode = c.barcode and l.fingerprint <> c.after_fingerprint))
        order by c.seen_at desc nulls first, c.changed_at desc, c.id)
      from (
        (select * from public.label_list_changes u where u.seen_at is null)
        union all
        (select * from public.label_list_changes v where v.seen_at is not null
         order by v.seen_at desc limit 20)
      ) c
    ), '[]'::jsonb),
    'photos_overdue', public.label_photos_overdue());
end;
$$;
