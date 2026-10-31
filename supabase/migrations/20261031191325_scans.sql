-- What each shopper scanned, for their history and, later, "this verdict changed" alerts. Every
-- install signs in anonymously, so the user is the install until accounts exist.

create table public.scans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  product_id uuid not null references public.products (id) on delete cascade,
  -- The ingredient list the verdict was based on.
  snapshot_id uuid references public.ingredient_snapshots (id) on delete set null,
  scanned_at timestamptz not null default now()
);

create index scans_user_scanned_at on public.scans (user_id, scanned_at desc);
create index scans_product_id on public.scans (product_id);
create index scans_snapshot_id on public.scans (snapshot_id);

-- Access: shoppers can record, read and delete only their own scans.

alter table public.scans enable row level security;
revoke all on table public.scans from anon, authenticated;
grant select, delete on table public.scans to authenticated;
grant insert (product_id, snapshot_id) on table public.scans to authenticated;
create policy "Shoppers can read their own scans"
  on public.scans for select to authenticated
  using (user_id = (select auth.uid()));
create policy "Shoppers can record their own scans"
  on public.scans for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy "Shoppers can delete their own scans"
  on public.scans for delete to authenticated
  using (user_id = (select auth.uid()));
