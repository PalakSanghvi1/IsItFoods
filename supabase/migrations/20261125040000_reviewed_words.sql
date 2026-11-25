-- Words on labels that the ingredient database doesn't have, once the owner has looked at them (the
-- admin app's "Reviewed"). It takes a word off the owner's queue and nothing else: no verdict, rule or
-- release reads this, so a product with the word stays as it is until the published ingredient
-- database has it.
--
-- The page works out which words those are with the engine (admin_lists), so the key is the matcher's
-- spelling of the word, as the page sends it. A wrong one only leaves a word on the queue, or off it.

create table public.reviewed_words (
  id uuid primary key default gen_random_uuid(),
  word_key text not null unique check (char_length(word_key) between 1 and 500),
  word text not null check (char_length(word) between 1 and 500),
  -- For the owner only.
  note text check (char_length(note) between 1 and 2000),
  reviewed_by uuid references auth.users (id) on delete set null,
  reviewed_at timestamptz not null default now()
);

-- Only the functions below read or write it.
alter table public.reviewed_words enable row level security;
revoke all on table public.reviewed_words from public, anon, authenticated, service_role;

alter table public.admin_actions drop constraint admin_actions_action_check;
alter table public.admin_actions add constraint admin_actions_action_check check (action in (
  'approve', 'reject', 'ask_for_info', 'close', 'reopen', 'check_again',
  'retire_rule', 'recheck_rule', 'publish_label', 'dismiss_label',
  'review_word', 'unreview_word'));

create function public.admin_review_word(word_key text, word text, note text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  reviewer constant uuid := public.require_admin();
  wanted_key constant text := nullif(btrim(admin_review_word.word_key), '');
  wanted_word constant text := nullif(btrim(admin_review_word.word), '');
  why constant text := nullif(btrim(admin_review_word.note), '');
begin
  if wanted_key is null or wanted_word is null then
    raise exception using errcode = '22023', message = 'Say which word.';
  end if;
  if char_length(wanted_key) > 500 or char_length(wanted_word) > 500 then
    raise exception using errcode = '22023', message = 'That''s too long to be one ingredient.';
  end if;
  if char_length(why) > 2000 then
    raise exception using errcode = '22023', message = 'Keep the note to 2000 characters.';
  end if;

  insert into public.reviewed_words (word_key, word, note, reviewed_by)
  values (wanted_key, wanted_word, why, reviewer)
  on conflict on constraint reviewed_words_word_key_key do nothing;
  if not found then
    raise exception using errcode = 'PT409', message = 'That word is already marked reviewed.';
  end if;

  insert into public.admin_actions (admin_id, action, note, details)
  values (reviewer, 'review_word', why, jsonb_build_object('key', wanted_key, 'word', wanted_word));
end;
$$;

-- Puts a word back on the queue: this review of it, so one the owner hasn't seen isn't undone.
create function public.admin_unreview_word(review uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  reviewer constant uuid := public.require_admin();
  was public.reviewed_words;
begin
  delete from public.reviewed_words w where w.id = admin_unreview_word.review returning w.* into was;
  if not found then
    raise exception using errcode = 'PT409', message = 'That word has changed since you opened this.';
  end if;
  insert into public.admin_actions (admin_id, action, details)
  values (reviewer, 'unreview_word', jsonb_build_object(
    'key', was.word_key, 'word', was.word, 'note', was.note, 'reviewed_at', was.reviewed_at));
end;
$$;

create function public.admin_reviewed_words()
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
      'id', w.id, 'word_key', w.word_key, 'word', w.word, 'note', w.note,
      'reviewed_at', w.reviewed_at) order by w.reviewed_at desc, w.word_key)
    from public.reviewed_words w
  ), '[]'::jsonb);
end;
$$;

revoke execute on function
  public.admin_review_word(text, text, text),
  public.admin_unreview_word(uuid),
  public.admin_reviewed_words()
  from public, anon;
grant execute on function
  public.admin_review_word(text, text, text),
  public.admin_unreview_word(uuid),
  public.admin_reviewed_words()
  to authenticated;
