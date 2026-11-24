-- label_text_key, which decides whether two label photos show the same list, now tidies spacing
-- exactly as the parser and the label fingerprint do (tidySpacing in packages/engine, build plan
-- step 4.8f): every run of the characters JavaScript's \s matches becomes one space, and none is
-- left at either end.
--
-- Before, it trimmed only spaces, and before collapsing, so a list ending in a line break kept a
-- space there; and Postgres's \s depends on the locale: on the hosted project it skips no-break
-- spaces (U+00A0) but takes U+0085, the reverse of JavaScript. The characters are now listed, and
-- the regular expression runs in the C collation, so the key doesn't depend on the locale.
--
-- create or replace keeps the function's owner and grants: only the service role can call it.

create or replace function public.label_text_key(list text)
returns text
language sql
immutable
set search_path = ''
as $$
  select btrim(regexp_replace(
    coalesce(list, '') collate "C",
    '[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+',
    ' ',
    'g'));
$$;
