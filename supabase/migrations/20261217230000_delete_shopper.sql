-- "Delete my data" in the app (build plan step 7.2). Apple counts our automatic sign-in as a guest
-- account, which people must be able to delete in the app (App Review Guideline 5.1.1(v)).
--
-- delete_shopper deletes everything we have from one shopper, for the delete-my-data Edge Function.
-- Only the Storage API can remove the photo files themselves, so the two take turns: while any of the
-- shopper's photos is still there, this changes nothing and names them, and once none is, it deletes
-- the rest in one transaction, the user last. So only this says when it's done, and a run that
-- stopped anywhere is finished by running it again.
--
-- What stays, and no longer says who it came from:
-- - the ingredient lists published from their photos, without the photo
-- - the rules the owner approved on their evidence, with its kind and date but not the evidence
-- - a copy of a link or a maker's words that the owner stored as their own evidence when using it for
--   more products or a brand rule, which those rules rest on
-- - the owner's log (admin_actions), without the copy of the evidence that an approval put there

-- Deletes what we have from a shopper. Answers {"deleted": true}, or while there are photos to delete
-- first, {"deleted": false, "photos": {"label-photos": [...], "evidence-photos": [...]}}, at most 500
-- of each. A shopper who's already gone, and has no photos left, is deleted.
-- Errors: 42501 for the owner's account, 22023 without a shopper.
create function public.delete_shopper(shopper uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  labels text[];
  proofs text[];
begin
  if shopper is null then
    raise exception using errcode = '22023', message = 'Say whose data to delete.';
  end if;

  -- The rules lock first, as approve_submission takes it before any row, so an approval that rests on
  -- this shopper's evidence either finishes first or finds the suggestion gone.
  perform pg_advisory_xact_lock(hashtextextended('rules', 0));
  -- Then the user's row. Everything a shopper adds has a foreign key to it, so what's being added
  -- right now finishes first, and is found below, and what comes later fails.
  perform from auth.users u where u.id = shopper for update;
  if exists (select from public.admins a where a.user_id = shopper) then
    raise exception using
      errcode = '42501', message = 'The owner''s account can''t be deleted from the app.';
  end if;
  -- Reads before lists, as label_photos_deleted takes them.
  perform from public.label_reads r where r.user_id = shopper for update;

  labels := array(
    select r.photo_path
    from public.label_reads r
    where r.user_id = shopper and exists (
      select from storage.objects o where o.bucket_id = 'label-photos' and o.name = r.photo_path)
    limit 500);
  -- By folder, so also the photos no evidence points to: another try's, or one that died.
  proofs := array(
    select o.name
    from storage.objects o
    where o.bucket_id = 'evidence-photos' and o.name like shopper::text || '/%'
    limit 500);
  if cardinality(labels) > 0 or cardinality(proofs) > 0 then
    return jsonb_build_object('deleted', false, 'photos', jsonb_build_object(
      'label-photos', to_jsonb(labels), 'evidence-photos', to_jsonb(proofs)));
  end if;

  update public.ingredient_snapshots s set photo_path = null
  where s.photo_path in (
    select r.photo_path from public.label_reads r
    where r.user_id = shopper and r.photo_path is not null);

  -- An approval logs the evidence as the owner saw it: the photo's path, which has the shopper's id in
  -- it, the link and the note. The only change anything makes to the log.
  update public.admin_actions a
  set details = jsonb_set(a.details, '{checked,evidence}', '{"deleted": true}')
  where a.submission_id in (select s.id from public.submissions s where s.submitted_by = shopper)
    and jsonb_typeof(a.details #> '{checked,evidence}') = 'object';

  -- Its foreign key to the user would only forget whose it was.
  delete from public.evidence e where e.submitted_by = shopper;
  -- Supabase Auth's own log, in case it's ever turned on to write here. It has no foreign key.
  delete from auth.audit_log_entries l where l.payload ->> 'actor_id' = shopper::text;
  -- The rest goes with the user: sign-ins, label reads, suggestions, uses and scans.
  delete from auth.users u where u.id = shopper;
  return jsonb_build_object('deleted', true);
end;
$$;

revoke execute on function public.delete_shopper(uuid) from public, anon, authenticated;
grant execute on function public.delete_shopper(uuid) to service_role;
