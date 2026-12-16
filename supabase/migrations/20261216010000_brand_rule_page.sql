-- What the admin page reads to write and look after brand rules (build plan step 5.6d;
-- docs/architecture.md, "Brand rules with a list of products"). Step 5.6b's functions store, retire
-- and check their products; these only read, for the owner alone.

-- 1. The brand's names and makers in our data

-- The brand names that have every word typed, the last as the start of a word, so similar names show
-- beside the brand's own: [{"brand", "maker", "products", "examples"}], one for each name and maker,
-- those with the most products first. A product's brand is read as the engine's productBrands reads
-- it: USDA's brand, or its maker where it prints none, or else each of Open Food Facts'
-- comma-separated brands. maker is USDA's, or null where it names none. Both are in lower case and
-- trimmed, as a brand rule keeps them. examples are up to three of the products' names.
create function public.admin_brand_names(search text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  most constant integer := 200;
  -- Only letters and digits are kept, so nothing typed can change the query's syntax.
  words text[] := (array_remove(
    regexp_split_to_array(lower(coalesce(search, '')), '[^[:alnum:]]+'), ''))[1:8];
  terms tsquery;
begin
  perform public.require_admin();
  if cardinality(words) > 0 and length(words[cardinality(words)]) >= 3 then
    words[cardinality(words)] := words[cardinality(words)] || ':*';
  end if;
  if cardinality(words) > 0 then
    terms := to_tsquery('english', array_to_string(words, ' & '));
  end if;
  if terms is null or numnode(terms) = 0 then
    raise exception using errcode = '22023', message = 'Type the brand''s name.';
  end if;

  return (
    with found as (
      -- Found by the search indexes, whose text has the brand in it. The brand is compared after.
      select p.barcode, p.name,
        coalesce(nullif(public.brand_text(p.brand_name), ''), public.brand_text(p.brand_owner)) as brand,
        nullif(public.brand_text(p.brand_owner), '') as maker
      from public.products p
      where to_tsvector('english', coalesce(p.brand_name, p.brand_owner, '') || ' ' || coalesce(p.name, ''))
          @@ terms
      union all
      select o.barcode, o.name, public.brand_text(b.one), null
      from public.off_products o
      cross join lateral unnest(string_to_array(o.brands, ',')) as b (one)
      where to_tsvector('english', coalesce(o.brands, '') || ' ' || coalesce(o.name, '')) @@ terms
        and not exists (
          select from public.products p
          where p.barcode = o.barcode
            and coalesce(nullif(public.brand_text(p.brand_name), ''),
              nullif(public.brand_text(p.brand_owner), '')) is not null)
    ),
    grouped as (
      select f.brand, f.maker, count(distinct f.barcode) as products,
        (array_agg(distinct f.name) filter (where nullif(btrim(f.name), '') is not null))[1:3] as examples
      from found f
      where nullif(f.brand, '') is not null and to_tsvector('english', f.brand) @@ terms
      group by f.brand, f.maker
      order by count(distinct f.barcode) desc, f.brand, f.maker
      limit most
    )
    select coalesce(jsonb_agg(jsonb_build_object(
        'brand', g.brand, 'maker', g.maker, 'products', g.products,
        'examples', coalesce(to_jsonb(g.examples), '[]'))
      order by g.products desc, g.brand, g.maker), '[]')
    from grouped g);
end;
$$;

-- 2. The brand rules, for their cards

-- Every brand rule, newest first, with its evidence and its exceptions. Its products are the rules
-- that point at it (admin_rules). Not a draft the owner dropped: one that's retired and was never
-- approved.
create function public.admin_brand_rules()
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

-- 3. A brand rule's products, a page at a time in barcode order: {"members": [{"rule_id",
-- "added_by", "checked_at", "checked_fingerprint", "checked_text" (the list it was checked against),
-- "facts" (as brand_product_facts)}], "next": the barcode to send as after_barcode for the next page,
-- or null}. Its active products by membership, not by name, so one whose brand or name an import
-- changed is still here.
create function public.admin_brand_rule_members(
  brand_rule uuid,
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
  page text[];
begin
  perform public.require_admin();
  if max_rows is null or max_rows not between 1 and 500 then
    raise exception using errcode = '22023', message = 'Ask for 1 to 500 products at a time.';
  end if;
  page := array(
    select r.scope_id from public.rules r
    where r.brand_rule_id = admin_brand_rule_members.brand_rule and r.status = 'active'
      and r.scope_id > coalesce(after_barcode, '')
    order by r.scope_id
    limit max_rows + 1);
  return jsonb_build_object(
    'members', coalesce((
      select jsonb_agg(jsonb_build_object(
        'rule_id', r.id,
        'added_by', r.added_by,
        'checked_at', l.checked_at,
        'checked_fingerprint', l.fingerprint,
        'checked_text', l.list_text,
        'facts', f.facts) order by r.scope_id)
      from jsonb_array_elements(public.brand_product_facts(page[1:max_rows], true)) as f (facts)
      join public.rules r on r.scope_id = f.facts ->> 'barcode' and r.status = 'active'
        and r.brand_rule_id = admin_brand_rule_members.brand_rule
      join public.rule_labels l on l.rule_id = r.id and l.barcode = r.scope_id
    ), '[]'::jsonb),
    'next', case when cardinality(page) > max_rows then page[max_rows] end);
end;
$$;

-- 4. The rules, with the brand rule each is in

-- As in 20261125030000_admin.sql, with brand_rule_id and added_by. A product whose evidence is its
-- brand rule's own row doesn't repeat it (null): admin_brand_rules has it, and a brand can have
-- thousands. create or replace keeps its grants.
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

revoke execute on function
  public.admin_brand_names(text),
  public.admin_brand_rules(),
  public.admin_brand_rule_members(uuid, text, integer)
  from public, anon;
grant execute on function
  public.admin_brand_names(text),
  public.admin_brand_rules(),
  public.admin_brand_rule_members(uuid, text, integer)
  to authenticated;
