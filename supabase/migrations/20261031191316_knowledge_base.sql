-- The ingredient database: source categories, diets and their settings, ingredients and their
-- label spellings, and the qualifier and descriptor words the matcher reads.
--
-- It mirrors the JSON in packages/engine/data, which stays the source of truth: a sync script
-- loads it here after the engine's validator has checked it, so the category lists aren't
-- checked again in the database. `position` keeps the JSON's order.
--
-- Anyone signed in, including anonymous installs, can read it. Only the service role writes it.

create function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

revoke execute on function public.set_updated_at() from public, anon, authenticated;

create table public.source_categories (
  id text primary key,
  label text not null,
  position integer not null
);

create table public.ingredient_groups (
  id text primary key,
  label text not null,
  position integer not null
);

create table public.ingredients (
  id text primary key,
  name text not null,
  group_id text not null references public.ingredient_groups (id) on update cascade,
  -- Source categories it definitely involves.
  always_contains text[] not null default '{}',
  -- Possible origins, at least one of which applies; the label doesn't say which.
  may_come_from text[] not null default '{}',
  -- A mix like natural flavors: a qualifier never narrows it.
  mixture boolean not null default false,
  -- A food made from other ingredients, like cheese: a full list of sub-ingredients settles it.
  composite boolean not null default false,
  typical_source_us text,
  concern text,
  how_to_resolve text,
  common_in text,
  notes text,
  position integer not null,
  constraint ingredients_have_categories check (
    cardinality(always_contains) + cardinality(may_come_from) > 0
  )
);

create index ingredients_group_id on public.ingredients (group_id);

-- Spellings as they appear on labels, including E-numbers.
create table public.ingredient_aliases (
  ingredient_id text not null references public.ingredients (id) on update cascade on delete cascade,
  alias text not null,
  position integer not null,
  primary key (ingredient_id, alias)
);

create index ingredient_aliases_alias on public.ingredient_aliases (lower(alias));

-- Words that settle where an ingredient comes from, like "soy" in "soy lecithin".
create table public.qualifiers (
  id text primary key,
  label text not null,
  words text[] not null,
  only_from text[],
  not_from text[],
  -- The ingredients it applies to. Without it, it applies to every ingredient that isn't a mixture.
  applies_to text[],
  position integer not null
);

-- Words that describe form or processing without changing the source, like "natural".
create table public.descriptors (
  word text primary key,
  position integer not null
);

create table public.diets (
  id text primary key,
  label text not null,
  -- Preset ids, like `default`, or `standard` and `strict` for Jain.
  presets text[] not null check (cardinality(presets) > 0),
  -- Source categories the diet always excludes, whatever the settings.
  excluded text[] not null default '{}',
  position integer not null
);

create table public.diet_settings (
  id text primary key,
  diet_id text not null references public.diets (id) on update cascade on delete cascade,
  -- Phrased as "Avoid ...": when the setting is on, its categories are excluded.
  label text not null,
  categories text[] not null check (cardinality(categories) > 0),
  -- Whether the setting is on in each preset: {"standard": false, "strict": true}.
  defaults jsonb not null check (jsonb_typeof(defaults) = 'object'),
  position integer not null
);

create index diet_settings_diet_id on public.diet_settings (diet_id);

-- Access: read-only for signed-in users.

alter table public.source_categories enable row level security;
revoke all on table public.source_categories from anon, authenticated;
grant select on table public.source_categories to authenticated;
create policy "Signed-in users can read source categories"
  on public.source_categories for select to authenticated using (true);

alter table public.ingredient_groups enable row level security;
revoke all on table public.ingredient_groups from anon, authenticated;
grant select on table public.ingredient_groups to authenticated;
create policy "Signed-in users can read ingredient groups"
  on public.ingredient_groups for select to authenticated using (true);

alter table public.ingredients enable row level security;
revoke all on table public.ingredients from anon, authenticated;
grant select on table public.ingredients to authenticated;
create policy "Signed-in users can read ingredients"
  on public.ingredients for select to authenticated using (true);

alter table public.ingredient_aliases enable row level security;
revoke all on table public.ingredient_aliases from anon, authenticated;
grant select on table public.ingredient_aliases to authenticated;
create policy "Signed-in users can read ingredient spellings"
  on public.ingredient_aliases for select to authenticated using (true);

alter table public.qualifiers enable row level security;
revoke all on table public.qualifiers from anon, authenticated;
grant select on table public.qualifiers to authenticated;
create policy "Signed-in users can read qualifiers"
  on public.qualifiers for select to authenticated using (true);

alter table public.descriptors enable row level security;
revoke all on table public.descriptors from anon, authenticated;
grant select on table public.descriptors to authenticated;
create policy "Signed-in users can read descriptors"
  on public.descriptors for select to authenticated using (true);

alter table public.diets enable row level security;
revoke all on table public.diets from anon, authenticated;
grant select on table public.diets to authenticated;
create policy "Signed-in users can read diets"
  on public.diets for select to authenticated using (true);

alter table public.diet_settings enable row level security;
revoke all on table public.diet_settings from anon, authenticated;
grant select on table public.diet_settings to authenticated;
create policy "Signed-in users can read diet settings"
  on public.diet_settings for select to authenticated using (true);
