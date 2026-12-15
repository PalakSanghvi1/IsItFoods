-- Brand rules with a list of products (build plan step 5.6a; docs/architecture.md, "Brand rules with
-- a list of products"): their tables, and two columns on rules. Nothing writes them yet. Step 5.6b
-- adds the functions that store, retire and check members, and step 5.6f folds today's rules in.
--
-- A brand rule is a maker's statement, or a certification, about all of a brand's products. Its
-- members are ordinary product rules (scope 'product'), each checked against its own list, that
-- point at it. So the engine, releases and phones don't change: release_rules lists the fields it
-- sends, and neither new column on rules is one of them.
--
-- Only the admin_* functions and admin-review read or write the new tables. Shoppers get nothing:
-- phones get the product rules.

-- 1. Brand rules

-- Brand names and makers as a brand rule keeps them: each in lower case, with no spacing at either
-- end, not empty, and once. The engine's brandTakesIn compares a product's with them exactly.
create function public.is_brand_text_list(texts text[])
returns boolean
language sql
immutable
set search_path = ''
as $$
  select texts is not null
    and not exists (
      select from unnest(texts) t
      where t is null or t !~ '^[^[:space:]](.*[^[:space:]])?$' or t <> lower(t))
    and cardinality(texts) = (select count(distinct t) from unnest(texts) t);
$$;

create table public.brand_rules (
  id uuid primary key default gen_random_uuid(),
  -- The brand as the admin page shows it: "Tillamook".
  name text not null check (btrim(name) <> '' and char_length(name) <= 200),
  -- The brand names it takes in, as the sources print them, in lower case: "tillamook". A product's
  -- brand is USDA's, or each of Open Food Facts' only when we have none (the engine's brandTakesIn).
  brand_texts text[] not null
    check (cardinality(brand_texts) > 0 and public.is_brand_text_list(brand_texts)),
  -- The makers it takes in, as USDA prints them (products.brand_owner), in lower case. A product
  -- whose maker USDA names must have one of these. Empty for a brand only Open Food Facts has.
  brand_owners text[] not null default '{}' check (public.is_brand_text_list(brand_owners)),
  market text not null default 'US',
  -- What it says, as a rule does: this ingredient (only inside that one, where within is set) comes
  -- from these source categories. Every member says the same.
  ingredient_id text not null references public.ingredients (id) on update cascade,
  within_ingredient_id text references public.ingredients (id) on update cascade,
  comes_from text[] not null check (cardinality(comes_from) > 0),
  -- Only a maker's statement (a company representative's answer is one, with who said it in the
  -- note) or a certification can make a brand rule: not a shopper's word, and not wording printed on
  -- one package. New members share this evidence row; folded ones keep their own.
  evidence_id uuid not null references public.evidence (id),
  evidence_kind text not null check (evidence_kind in ('manufacturer_statement', 'certification')),
  evidence_date date not null,
  -- Whether another size of a member the owner approved is covered without a click (step 5.6g).
  -- Off until the owner turns it on.
  covers_other_sizes boolean not null default false,
  -- Drafts are stored a batch at a time, then made active with their members in one transaction.
  status text not null default 'draft' check (status in ('draft', 'active', 'retired')),
  approved_by uuid references auth.users (id) on delete set null,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint brand_rules_active_are_approved check (status <> 'active' or approved_at is not null)
);

create trigger brand_rules_set_updated_at
  before update on public.brand_rules
  for each row execute function public.set_updated_at();

-- What a brand rule says, and the evidence it rests on, don't change once it's stored: its members
-- say the same (below), and the ids in the log lead to what was approved. Saying something else
-- takes a new brand rule. kb:publish never renames an ingredient, so the cascade from ingredients
-- doesn't run; renaming one by hand would need this trigger off.
create function public.brand_rule_keeps_its_statement()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.market, new.ingredient_id, new.within_ingredient_id, new.comes_from, new.evidence_id,
      new.evidence_kind, new.evidence_date)
    is distinct from (old.market, old.ingredient_id, old.within_ingredient_id, old.comes_from,
      old.evidence_id, old.evidence_kind, old.evidence_date) then
    raise exception using errcode = '23514',
      message = 'A brand rule can''t change what it says or its evidence. Write a new one.';
  end if;
  return new;
end;
$$;

create trigger brand_rules_keep_their_statement
  before update of market, ingredient_id, within_ingredient_id, comes_from, evidence_id,
    evidence_kind, evidence_date
  on public.brand_rules
  for each row execute function public.brand_rule_keeps_its_statement();

-- 2. Exceptions: products a brand rule doesn't take in, though their brand is one of its names

create table public.brand_rule_exceptions (
  id uuid primary key default gen_random_uuid(),
  brand_rule_id uuid not null references public.brand_rules (id) on delete cascade,
  -- A product, by barcode (GTIN-14), or words a product's name must not have all of: "Maker's
  -- Reserve".
  barcode text check (barcode ~ '^[0-9]{14}$'),
  words text check (words ~ '[[:alnum:]]' and words = btrim(words) and char_length(words) <= 200),
  -- From the maker's evidence, or the owner's own: a look-alike ("not this brand's"), or a product
  -- they left out (not ticked, or "Not this one").
  why text not null check (why in ('evidence', 'look_alike', 'left_out')),
  note text not null check (btrim(note) <> '' and char_length(note) <= 2000),
  added_by uuid references auth.users (id) on delete set null,
  added_at timestamptz not null default now(),
  constraint brand_rule_exceptions_barcode_or_words check (num_nonnulls(barcode, words) = 1),
  constraint brand_rule_exceptions_left_out_by_barcode check (why <> 'left_out' or barcode is not null)
);

create unique index brand_rule_exceptions_one_per_barcode
  on public.brand_rule_exceptions (brand_rule_id, barcode) where barcode is not null;
create unique index brand_rule_exceptions_one_per_words
  on public.brand_rule_exceptions (brand_rule_id, lower(words)) where words is not null;

-- 3. Products a brand rule looked at and didn't take in: the ingredient isn't at its spot on their
-- list, or the engine refused it. One comes back when its list changes, or the ingredient database
-- does (step 5.6e). A product with another rule for the spot isn't recorded: that's worked out each
-- time, so it comes back when that rule is retired.

create table public.brand_rule_seen (
  brand_rule_id uuid not null references public.brand_rules (id) on delete cascade,
  barcode text not null check (barcode ~ '^[0-9]{14}$'),
  -- The fingerprint of the list it looked at (labelFingerprint).
  fingerprint text not null,
  -- What it was judged with: a fingerprint of the release's ingredient database alone, so that
  -- publishing rules doesn't bring every product back, and the release itself, for the record.
  knowledge_base_version text not null,
  release_version text not null,
  why text not null check (why in ('not_at_spot', 'refused')),
  seen_at timestamptz not null default now(),
  primary key (brand_rule_id, barcode)
);

-- 4. Members: product rules that belong to a brand rule

-- added_by says how it joined: the owner approved it, it's another size of one they approved
-- (step 5.6g), or it was a product rule before brand rules, folded in (step 5.6f).
alter table public.rules
  add column brand_rule_id uuid references public.brand_rules (id),
  add column added_by text check (added_by in ('approved', 'automatic', 'folded')),
  add constraint rules_members_say_how_they_joined
    check ((brand_rule_id is null) = (added_by is null)),
  add constraint rules_members_are_product_rules
    check (brand_rule_id is null or scope = 'product');

create index rules_brand_rule_id on public.rules (brand_rule_id);

-- A member says what its brand rule says: the same market, ingredient, spot, sources (in any order),
-- and kind and date of evidence. Its evidence row can be its own: a folded rule keeps the one it had.
create function public.member_says_what_its_brand_rule_says()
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
  if found and (
    (new.market, new.ingredient_id, new.within_ingredient_id, new.evidence_kind, new.evidence_date)
      is distinct from (parent.market, parent.ingredient_id, parent.within_ingredient_id,
        parent.evidence_kind, parent.evidence_date)
    or not (new.comes_from @> parent.comes_from and parent.comes_from @> new.comes_from)) then
    raise exception using errcode = '23514',
      message = 'A brand rule''s product rule says what the brand rule says.';
  end if;
  return new;
end;
$$;

create trigger rules_members_say_what_their_brand_rule_says
  before insert or update of brand_rule_id, market, ingredient_id, within_ingredient_id, comes_from,
    evidence_kind, evidence_date
  on public.rules
  for each row execute function public.member_says_what_its_brand_rule_says();

-- 5. Access: nobody but the database owner and the functions it owns writes them. admin-review reads
-- them with the service role, as it reads rules.

alter table public.brand_rules enable row level security;
alter table public.brand_rule_exceptions enable row level security;
alter table public.brand_rule_seen enable row level security;
revoke all on table public.brand_rules, public.brand_rule_exceptions, public.brand_rule_seen
  from public, anon, authenticated, service_role;
grant select on table public.brand_rules, public.brand_rule_exceptions, public.brand_rule_seen
  to service_role;

revoke execute on function public.is_brand_text_list(text[])
  from public, anon, authenticated, service_role;
revoke execute on function public.brand_rule_keeps_its_statement()
  from public, anon, authenticated, service_role;
revoke execute on function public.member_says_what_its_brand_rule_says()
  from public, anon, authenticated, service_role;
