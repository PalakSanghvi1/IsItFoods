-- What the label-reading function (build plan step 3.6) needs: a private place for label photos,
-- a way to store a list read from a photo as the product's newest list, a log of every read, and
-- the rules whose label has changed since someone checked them.
--
-- The function writes all of these with the service role, after Claude has read the photo and the
-- read has passed its checks. Shoppers never write them directly.

-- Label photos, kept so an admin can see what a stored list was read from. The bucket is private
-- (the default): only the service role reads or writes it. The function limits size and type.
insert into storage.buckets (id, name)
values ('label-photos', 'label-photos')
on conflict (id) do nothing;

-- Stores a list read from a label photo as the product's newest list, and creates the product if
-- we didn't have it. Returns the new list's id, the product's id, whether the product is new, and
-- how many active rules were checked against a different version of this label: those stop
-- applying to the product (the engine's rulesForProduct) and show up in rules_to_recheck.
create function public.store_label_snapshot(
  barcode text,
  raw_text text,
  parsed jsonb,
  fingerprint text,
  photo_path text,
  source_date date
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  wanted constant text := store_label_snapshot.barcode;
  new_fingerprint constant text := store_label_snapshot.fingerprint;
  product uuid;
  created boolean;
  snapshot uuid;
  stale integer;
begin
  if wanted is null or wanted !~ '^[0-9]{14}$' then
    raise exception using
      errcode = '22023',
      message = 'Store a barcode as the 14-digit form normalizeBarcode() gives.';
  end if;

  insert into public.products (barcode) values (wanted)
  on conflict on constraint products_barcode_key do nothing
  returning id into product;
  created := product is not null;

  if product is null then
    select p.id into product from public.products p where p.barcode = wanted;
  end if;

  insert into public.ingredient_snapshots
    (product_id, source, source_date, raw_text, parsed, fingerprint, photo_path)
  values
    (product, 'label_photo', store_label_snapshot.source_date, store_label_snapshot.raw_text,
     store_label_snapshot.parsed, new_fingerprint, store_label_snapshot.photo_path)
  returning id into snapshot;

  select count(*) into stale
  from public.rule_labels rl
  join public.rules r on r.id = rl.rule_id
  where rl.barcode = wanted and r.status = 'active' and rl.fingerprint <> new_fingerprint;

  return jsonb_build_object(
    'snapshot_id', snapshot,
    'product_id', product,
    'new_product', created,
    'rules_to_recheck', stale);
end;
$$;

revoke execute on function public.store_label_snapshot(text, text, jsonb, text, text, date)
  from public, anon, authenticated;
grant execute on function public.store_label_snapshot(text, text, jsonb, text, text, date)
  to service_role;

-- Every label read: what Claude was asked, whether its read was trusted, and what it cost. It
-- shows how often Haiku is unsure in real use, which decides what label reading costs.
create table public.label_reads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users (id) on delete cascade,
  barcode text check (barcode ~ '^[0-9]{14}$'),
  -- stored: trusted and stored as the product's list. read: trusted, but not stored (no barcode,
  -- or storing failed). unclear: the app asks for a clearer photo. no_list: the photo shows no
  -- ingredient list. failed: Claude couldn't be reached.
  outcome text not null check (outcome in ('stored', 'read', 'unclear', 'no_list', 'failed')),
  snapshot_id uuid references public.ingredient_snapshots (id) on delete set null,
  prompt_version text not null,
  -- Each call to Claude in order: the model, why its read was or wasn't trusted, how it compared
  -- with the phone's own reading of the label, tokens, cost and time.
  attempts jsonb not null,
  cost_usd numeric(10, 6) not null,
  created_at timestamptz not null default now()
);

create index label_reads_created_at on public.label_reads (created_at);
create index label_reads_user_id on public.label_reads (user_id);
create index label_reads_snapshot_id on public.label_reads (snapshot_id);

-- Active rules checked against a version of a product's label that is no longer its newest list,
-- for an admin to check again. Until then the rule doesn't apply to that product.
create view public.rules_to_recheck
with (security_invoker = true)
as
select
  rl.rule_id,
  rl.barcode,
  rl.fingerprint as checked_fingerprint,
  rl.checked_at,
  newest.id as snapshot_id,
  newest.fingerprint as current_fingerprint,
  newest.source,
  newest.source_date
from public.rule_labels rl
join public.rules r on r.id = rl.rule_id and r.status = 'active'
join public.products p on p.barcode = rl.barcode
cross join lateral (
  select s.id, s.fingerprint, s.source, s.source_date
  from public.ingredient_snapshots s
  where s.product_id = p.id
  order by s.source_date desc, s.created_at desc
  limit 1
) as newest
where newest.fingerprint <> rl.fingerprint;

-- Access: only the service role. Shoppers can't read the log or the view.

alter table public.label_reads enable row level security;
revoke all on table public.label_reads from anon, authenticated;

revoke all on table public.rules_to_recheck from anon, authenticated;
