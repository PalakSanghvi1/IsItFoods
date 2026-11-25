-- Publishing rules from the admin app: a new release with the rules that are active now, on the
-- ingredient database that's already published. `npm run kb:publish` still does both, and is the only
-- way to publish ingredient data. The admin-review Edge Function has the rules engine check the new
-- release first, and then calls publish_rules.

alter table public.admin_actions drop constraint admin_actions_action_check;
alter table public.admin_actions add constraint admin_actions_action_check check (action in (
  'approve', 'reject', 'ask_for_info', 'close', 'reopen', 'check_again',
  'add_rule', 'retire_rule', 'recheck_rule', 'publish_label', 'dismiss_label',
  'review_word', 'unreview_word', 'publish_rules'));

-- Releases are written by kb:publish, connected as the database owner, and by publish_rules. Nothing
-- else the backend runs with the service role can, by mistake, send phones something unchecked.
revoke insert, update, delete, truncate on table public.knowledge_base_releases from service_role;

-- Every active rule as the engine has it (SourceRule), by id, each with its labels by barcode. The
-- same as scripts/publish-knowledge-base.ts reads them.
create function public.release_rules()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', r.id,
      'scope', r.scope,
      'scopeId', r.scope_id,
      'market', r.market,
      'ingredient', r.ingredient_id,
      'comesFrom', to_jsonb(r.comes_from),
      'verifiedLabels', coalesce((
        select jsonb_agg(
          jsonb_build_object('product', l.barcode, 'fingerprint', l.fingerprint)
          order by l.barcode collate "C")
        from public.rule_labels l
        where l.rule_id = r.id), '[]'),
      'evidence', jsonb_build_object(
        'kind', r.evidence_kind, 'date', to_char(r.evidence_date, 'YYYY-MM-DD')))
    || case when r.within_ingredient_id is null then '{}'::jsonb
         else jsonb_build_object('within', r.within_ingredient_id) end
    order by r.id), '[]')
  from public.rules r
  where r.status = 'active';
$$;

-- Publishes the active rules on the newest release's ingredient database, as a release of its own.
-- The engine has worked out new_version from exactly that, and checked it (admin-review); this checks
-- that nothing has changed since, with nothing able to change in between.
--
-- based_on: the release the owner was looking at. checked_rules: the rules the engine checked, as
-- release_rules answers them. The release itself is put together here: only its version, which phones
-- check against its content, comes from the caller.
-- Errors: 42501 not an admin, PT409 things have changed, 22023 anything else wrong, each with a message
-- the page can show.
create function public.publish_rules(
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
  keep constant integer := 20;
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

revoke execute on function public.release_rules() from public, anon, authenticated, service_role;
revoke execute on function public.publish_rules(uuid, uuid, text, integer, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.publish_rules(uuid, uuid, text, integer, text, jsonb)
  to service_role;
