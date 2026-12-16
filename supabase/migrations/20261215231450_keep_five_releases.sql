-- Step 5.6c: both publishers keep the 5 newest releases of each format, instead of 20 (decided by the
-- owner on 2026-12-14). Phones are only ever sent the newest release in the format they read, and a
-- release with 5,000 product rules takes about 0.8 MB stored, so 20 of them wouldn't fit in the free
-- plan beside everything else. scripts/publish-knowledge-base.ts keeps 5 too.
--
-- publish_rules is as 20261125060000_publish_rules.sql defined it, with only `keep` changed. Releases
-- past the newest 5 stay until the next publish of either kind removes them.

-- Publishes the active rules on the newest release's ingredient database, as a release of its own.
-- The engine has worked out new_version from exactly that, and checked it (admin-review); this checks
-- that nothing has changed since, with nothing able to change in between.
--
-- based_on: the release the owner was looking at. checked_rules: the rules the engine checked, as
-- release_rules answers them. The release itself is put together here: only its version, which phones
-- check against its content, comes from the caller.
-- Errors: 42501 not an admin, PT409 things have changed, 22023 anything else wrong, each with a message
-- the page can show.
create or replace function public.publish_rules(
  reviewer uuid,
  request_id uuid,
  based_on text,
  release_format integer,
  new_version text,
  checked_rules jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  keep constant integer := 5;
  earlier public.admin_actions;
  newest public.knowledge_base_releases;
  same public.knowledge_base_releases;
  active jsonb;
  published jsonb;
begin
  if not public.is_admin_user(reviewer) then
    raise exception using errcode = '42501', message = 'Only the owner can do this.';
  end if;
  if publish_rules.request_id is null then
    raise exception using errcode = '22023', message = 'Send a request_id with each publish.';
  end if;
  if new_version is null or new_version !~ '^[0-9a-f]{16}$' then
    raise exception using errcode = '22023', message = 'Say which version.';
  end if;

  -- One change to the rules or the releases at a time: kb:publish holds it too.
  perform pg_advisory_xact_lock(hashtextextended('rules', 0));

  select * into earlier from public.admin_actions a where a.request_id = publish_rules.request_id;
  if found then
    if earlier.action <> 'publish_rules'
      or earlier.admin_id is distinct from reviewer
      or earlier.details ->> 'version' is distinct from new_version then
      raise exception using errcode = '22023', message = 'That request was for something else.';
    end if;
    return jsonb_build_object(
      'status', 'published', 'version', new_version, 'rules', earlier.details -> 'rules',
      'repeat', true);
  end if;

  select * into newest from public.knowledge_base_releases r
  where r.format = release_format
  order by r.published_at desc
  limit 1;
  if not found then
    raise exception using
      errcode = '22023', message = 'Nothing has been published yet. Run npm run kb:publish first.';
  end if;
  if newest.version is distinct from based_on then
    raise exception using
      errcode = 'PT409',
      message = 'Something was published since you opened this. Look at it again.';
  end if;
  active := public.release_rules();
  if active is distinct from checked_rules then
    raise exception using
      errcode = 'PT409', message = 'A rule has changed since you opened this. Look at it again.';
  end if;
  published := coalesce(newest.release -> 'rules', '[]');
  if active = published then
    raise exception using errcode = 'PT409', message = 'Phones already have every rule as it is.';
  end if;

  -- The same content always has the same version, so one that's there already is an older release
  -- with these rules, which becomes the newest again.
  select * into same from public.knowledge_base_releases r where r.version = new_version;
  if found and (same.format <> newest.format
    or same.release is distinct from
      newest.release || jsonb_build_object('version', new_version, 'rules', active)) then
    raise exception using errcode = '22023', message = 'That version is another release.';
  end if;

  -- Later than the one it's based on, whatever the clock says, and not now(): the transaction can have
  -- started before another publish ended.
  insert into public.knowledge_base_releases
    (version, format, release, ingredients, rules, published_at)
  values
    (new_version, newest.format,
     newest.release || jsonb_build_object('version', new_version, 'rules', active),
     newest.ingredients, jsonb_array_length(active),
     greatest(clock_timestamp(), newest.published_at + interval '1 microsecond'))
  on conflict (version) do update set published_at = excluded.published_at;

  delete from public.knowledge_base_releases r
  where r.format = newest.format and r.version not in (
    select k.version from public.knowledge_base_releases k
    where k.format = newest.format
    order by k.published_at desc
    limit keep);

  insert into public.admin_actions (admin_id, action, details, request_id)
  values
    (reviewer, 'publish_rules',
     jsonb_build_object(
       'version', new_version,
       'based_on', newest.version,
       'rules', jsonb_array_length(active),
       'added', (
         select coalesce(jsonb_agg(a -> 'id'), '[]') from jsonb_array_elements(active) a
         where not exists (
           select from jsonb_array_elements(published) p where p -> 'id' = a -> 'id')),
       'changed', (
         select coalesce(jsonb_agg(a -> 'id'), '[]') from jsonb_array_elements(active) a
         join jsonb_array_elements(published) p on p -> 'id' = a -> 'id'
         where p <> a),
       'removed', (
         select coalesce(jsonb_agg(p -> 'id'), '[]') from jsonb_array_elements(published) p
         where not exists (
           select from jsonb_array_elements(active) a where a -> 'id' = p -> 'id'))),
     publish_rules.request_id);

  return jsonb_build_object(
    'status', 'published', 'version', new_version, 'rules', jsonb_array_length(active),
    'repeat', false);
end;
$$;

revoke execute on function public.publish_rules(uuid, uuid, text, integer, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.publish_rules(uuid, uuid, text, integer, text, jsonb)
  to service_role;
