-- label_text_key tidies spacing exactly as the parser and the label fingerprint do (tidySpacing in
-- packages/engine): every run of what JavaScript's \s matches becomes one space, none at the ends.
-- Run with `npx supabase test db`, which needs a local database; CI runs it on every pull request.
begin;

create extension if not exists pgtap with schema extensions;

select plan(9);

select is(public.label_text_key(E'\n\t Salt,  Sugar \r\n'), 'Salt, Sugar',
  'spacing at the ends goes, and runs inside become one space');
select is(public.label_text_key(E'Salt\n'), public.label_text_key('Salt'),
  'a list ending in a line break is the same list');
select is(
  public.label_text_key(
    E'a\u00a0b\u1680c\u2000d\u2003e\u200af\u2028g\u2029h\u202fi\u205fj\u3000k\ufeffl\u000bm\u000cn'),
  'a b c d e f g h i j k l m n',
  'every character JavaScript''s \s matches counts as spacing');
select is(public.label_text_key(E'a\u0085b'), E'a\u0085b',
  'U+0085, which JavaScript''s \s doesn''t match, isn''t spacing');
select is(public.label_text_key(E'a\u200bb'), E'a\u200bb',
  'nor is a zero-width space');
select isnt(public.label_text_key('Salt. *Gelatin'), public.label_text_key('Salt. Gelatin'),
  'punctuation counts');
select isnt(public.label_text_key('CONTAINS MILK'), public.label_text_key('Contains milk'),
  'and so do capitals');
select is(public.label_text_key(null), '', 'no list keys as empty');

select ok(
  not has_function_privilege('authenticated', 'public.label_text_key(text)', 'execute')
    and not has_function_privilege('anon', 'public.label_text_key(text)', 'execute')
    and has_function_privilege('service_role', 'public.label_text_key(text)', 'execute'),
  'only the service role can call it, as before');

select * from finish();
rollback;
