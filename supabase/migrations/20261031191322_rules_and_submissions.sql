-- Brand and product rules, the evidence behind them, and the claims shoppers submit for review.
--
-- An admin writes rules with the service role. Shoppers can submit claims and evidence, and see
-- only their own; they can't change them once submitted, or set how they were decided.

-- A screenshot, photo, link or note offered as evidence. An admin sets its kind on review.
create table public.evidence (
  id uuid primary key default gen_random_uuid(),
  kind text check (
    kind in ('manufacturer_statement', 'certification', 'label_qualifier', 'community_report')
  ),
  -- A screenshot or photo in storage.
  file_path text,
  link text,
  note text,
  -- When the evidence is from, like the date of the manufacturer's email.
  evidence_date date,
  ai_summary text,
  submitted_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint evidence_has_content check (
    file_path is not null or link is not null or note is not null
  )
);

create index evidence_submitted_by on public.evidence (submitted_by);

-- A verified fact: in this scope, this ingredient comes from these source categories. It stores a
-- fact, never a verdict; each diet decides what the categories mean. The shape matches the
-- engine's SourceRule (packages/engine/src/rules).
create table public.rules (
  id uuid primary key default gen_random_uuid(),
  scope text not null check (scope in ('product', 'product_line', 'brand', 'manufacturer')),
  -- The product's barcode (GTIN-14), or the product line's, brand's or manufacturer's id.
  scope_id text not null,
  market text not null default 'US',
  ingredient_id text not null references public.ingredients (id) on update cascade,
  -- Only where the ingredient appears inside this one, like the enzymes in the cheese.
  within_ingredient_id text references public.ingredients (id) on update cascade,
  -- Where the ingredient comes from in this scope. It replaces the ingredient's "may come from"
  -- list.
  comes_from text[] not null check (cardinality(comes_from) > 0),
  evidence_kind text not null check (
    evidence_kind in ('manufacturer_statement', 'certification', 'label_qualifier', 'community_report')
  ),
  evidence_date date not null,
  evidence_id uuid references public.evidence (id) on delete set null,
  -- Only active rules count in verdicts.
  status text not null default 'draft' check (status in ('draft', 'active', 'retired')),
  verified_by uuid references auth.users (id) on delete set null,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint rules_active_are_verified check (status <> 'active' or verified_at is not null)
);

create index rules_active_scope on public.rules (scope, scope_id) where status = 'active';
create index rules_ingredient_id on public.rules (ingredient_id);
create index rules_within_ingredient_id on public.rules (within_ingredient_id);
create index rules_evidence_id on public.rules (evidence_id);

create trigger rules_set_updated_at
  before update on public.rules
  for each row execute function public.set_updated_at();

-- The labels a rule was checked against. When a product's label text changes, the rule stops
-- applying to that product until someone checks again.
create table public.rule_labels (
  rule_id uuid not null references public.rules (id) on delete cascade,
  barcode text not null check (barcode ~ '^[0-9]{14}$'),
  fingerprint text not null,
  checked_at timestamptz not null default now(),
  primary key (rule_id, barcode)
);

create index rule_labels_barcode on public.rule_labels (barcode);

-- A shopper's claim, like "the enzymes in these crackers are microbial", waiting for an admin.
create table public.submissions (
  id uuid primary key default gen_random_uuid(),
  submitted_by uuid not null default auth.uid() references auth.users (id) on delete cascade,
  claim text not null check (char_length(claim) between 1 and 2000),
  product_id uuid references public.products (id) on delete set null,
  requested_scope text check (
    requested_scope in ('product', 'product_line', 'brand', 'manufacturer')
  ),
  requested_scope_id text,
  evidence_id uuid references public.evidence (id) on delete set null,
  -- Set by the AI pre-check: would approving it make verdicts stricter or safer?
  direction text check (direction in ('stricter', 'safer')),
  status text not null default 'pending' check (
    status in ('pending', 'approved', 'rejected', 'needs_info')
  ),
  reviewed_by uuid references auth.users (id) on delete set null,
  decision_notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index submissions_submitted_by on public.submissions (submitted_by);
create index submissions_status on public.submissions (status);
create index submissions_product_id on public.submissions (product_id);
create index submissions_evidence_id on public.submissions (evidence_id);

create trigger submissions_set_updated_at
  before update on public.submissions
  for each row execute function public.set_updated_at();

-- Access.

alter table public.evidence enable row level security;
revoke all on table public.evidence from anon, authenticated;
grant select on table public.evidence to authenticated;
grant insert (file_path, link, note, evidence_date) on table public.evidence to authenticated;
create policy "Shoppers can read their own evidence"
  on public.evidence for select to authenticated
  using (submitted_by = (select auth.uid()));
create policy "Shoppers can add their own evidence"
  on public.evidence for insert to authenticated
  with check (submitted_by = (select auth.uid()));

alter table public.rules enable row level security;
revoke all on table public.rules from anon, authenticated;
grant select on table public.rules to authenticated;
create policy "Signed-in users can read active rules"
  on public.rules for select to authenticated
  using (status = 'active');

alter table public.rule_labels enable row level security;
revoke all on table public.rule_labels from anon, authenticated;
grant select on table public.rule_labels to authenticated;
create policy "Signed-in users can read the labels behind active rules"
  on public.rule_labels for select to authenticated
  using (exists (select 1 from public.rules r where r.id = rule_id and r.status = 'active'));

alter table public.submissions enable row level security;
revoke all on table public.submissions from anon, authenticated;
grant select on table public.submissions to authenticated;
grant insert (claim, product_id, requested_scope, requested_scope_id, evidence_id)
  on table public.submissions to authenticated;
create policy "Shoppers can read their own submissions"
  on public.submissions for select to authenticated
  using (submitted_by = (select auth.uid()));
create policy "Shoppers can submit claims with their own evidence"
  on public.submissions for insert to authenticated
  with check (
    submitted_by = (select auth.uid())
    and (
      evidence_id is null
      or exists (
        select 1 from public.evidence e
        where e.id = evidence_id and e.submitted_by = (select auth.uid())
      )
    )
  );
