-- The ingredient database as the app downloads it (build plan step 3.7): each release holds the
-- knowledge base from packages/engine/data and the active rules, as the engine's buildRelease
-- packages them, with a version that changes whenever either does.
--
-- scripts/publish-knowledge-base.ts writes releases with a database connection. The app asks for
-- the newest one with knowledge_base_update(), sending the version it has and the release format
-- it reads; it gets the release only when it has changed, and keeps using the copy it has (or the
-- one it ships with) otherwise, offline included.

create table public.knowledge_base_releases (
  -- The content's fingerprint, from buildRelease.
  version text primary key,
  -- RELEASE_FORMAT: an app only gets releases in a format it reads.
  format integer not null check (format > 0),
  release jsonb not null,
  ingredients integer not null,
  rules integer not null,
  published_at timestamptz not null default now()
);

create index knowledge_base_releases_newest
  on public.knowledge_base_releases (format, published_at desc);

-- The newest release in a format the app reads, if it's not the one the app has. Returns
-- {"version", "published_at", "changed": true, "release": {...}} when it has changed,
-- {"version", "published_at", "changed": false} when it hasn't, and {"version": null,
-- "changed": false} when nothing has been published in that format.
create function public.knowledge_base_update(have text, supported_format integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  newest public.knowledge_base_releases;
begin
  select * into newest
  from public.knowledge_base_releases r
  where r.format = knowledge_base_update.supported_format
  order by r.published_at desc
  limit 1;

  if newest.version is null then
    return jsonb_build_object('version', null, 'changed', false);
  end if;
  if newest.version = knowledge_base_update.have then
    return jsonb_build_object(
      'version', newest.version, 'published_at', newest.published_at, 'changed', false);
  end if;
  return jsonb_build_object(
    'version', newest.version, 'published_at', newest.published_at, 'changed', true,
    'release', newest.release);
end;
$$;

-- Access: signed-in users get releases only through knowledge_base_update(). Only the publish
-- script, connected as the database owner, writes them.

alter table public.knowledge_base_releases enable row level security;
revoke all on table public.knowledge_base_releases from anon, authenticated;

revoke execute on function public.knowledge_base_update(text, integer) from public, anon;
grant execute on function public.knowledge_base_update(text, integer) to authenticated;
