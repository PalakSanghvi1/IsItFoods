// Checks, through the real API of a local Supabase, that going over an AI limit returns a clear
// error: HTTP 429 with a message the app can show and the wait in seconds. It signs in
// anonymously, as every install will. CI runs it after `npx supabase start`.
//
// Usage:
//   npx supabase status -o env > supabase.env
//   npx tsx --env-file=supabase.env scripts/check-ai-limits.ts
//
// It sets up a test limit with the local service role key, so never point it at the hosted
// project.
import process from 'node:process';

const api = process.env.API_URL;
const publicKey = process.env.ANON_KEY ?? process.env.PUBLISHABLE_KEY;
const serviceKey = process.env.SERVICE_ROLE_KEY ?? process.env.SECRET_KEY;
if (!api || !publicKey || !serviceKey) {
  console.error('Run with the variables from `npx supabase status -o env`.');
  process.exit(1);
}
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(api)) {
  console.error(`This check only runs against a local Supabase, not ${api}.`);
  process.exit(1);
}

let failures = 0;
function check(ok: boolean, what: string, detail: unknown) {
  console.log(`${ok ? 'ok    ' : 'FAILED'} ${what}`);
  if (!ok) {
    console.log(`       got: ${JSON.stringify(detail)}`);
    failures++;
  }
}

async function request(path: string, init: { body?: unknown; token?: string; key?: string }) {
  const key = init.key ?? publicKey!;
  const res = await fetch(`${api}${path}`, {
    method: 'POST',
    headers: {
      apikey: key,
      'Content-Type': 'application/json',
      ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
      ...(init.key
        ? { Authorization: `Bearer ${init.key}`, Prefer: 'resolution=merge-duplicates' }
        : {}),
    },
    body: JSON.stringify(init.body ?? {}),
  });
  const text = await res.text();
  return { status: res.status, body: parseBody(text) };
}

function parseBody(text: string): Record<string, unknown> {
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { text };
  }
}

// A small limit to go over, set up as the service role.
const setup = await request('/rest/v1/ai_limits', {
  key: serviceKey,
  body: { action: 'ci_test', label: 'test reads', per_hour: 2, per_day: 5 },
});
check(setup.status === 201 || setup.status === 200, 'set up a test limit of 2 an hour', setup);

const signIn = await request('/auth/v1/signup', { body: {} });
const token = signIn.body.access_token as string | undefined;
check(signIn.status === 200 && typeof token === 'string', 'sign in anonymously', signIn.status);
if (!token) process.exit(1);

const use = () => request('/rest/v1/rpc/use_ai_quota', { token, body: { action: 'ci_test' } });

const first = await use();
check(
  first.status === 200 && first.body.remaining_this_hour === 1,
  'the first use is allowed, with one left this hour',
  first,
);
const second = await use();
check(second.status === 200, 'the second use is allowed', second);

const third = await use();
const details = JSON.parse(String(third.body.details ?? '{}')) as Record<string, unknown>;
check(third.status === 429, 'the third use returns HTTP 429', third.status);
// The wait depends on how long the requests took: "1 hour", or "59 minutes" on a slow run.
check(
  /^You've reached the limit of 2 test reads an hour\. Try again in (1 hour|\d+ minutes)\.$/.test(
    String(third.body.message),
  ),
  'with a message the app can show',
  third.body.message,
);
check(
  details.window === 'hour' && typeof details.retry_after_seconds === 'number',
  'and the wait in seconds',
  details,
);

// The same request sent many times at once, as two tries of one suggestion can be: one use.
const other = await request('/auth/v1/signup', { body: {} });
const otherToken = other.body.access_token as string;
const useFor = (requestId: string) =>
  request('/rest/v1/rpc/use_ai_quota', {
    token: otherToken,
    body: { action: 'ci_test', request_id: requestId },
  });
const requestId = crypto.randomUUID();
const atOnce = await Promise.all(Array.from({ length: 8 }, () => useFor(requestId)));
check(
  atOnce.every((r) => r.status === 200 && r.body.remaining_this_hour === 1),
  'one request sent eight times at once is one use',
  atOnce,
);
const nextRequest = await useFor(crypto.randomUUID());
check(
  nextRequest.status === 200 && nextRequest.body.remaining_this_hour === 0,
  'another request is another use',
  nextRequest,
);
check((await useFor(crypto.randomUUID())).status === 429, 'a third is over the limit', null);
const onceMore = await useFor(requestId);
check(onceMore.status === 200, 'the first request, sent again, isn’t refused', onceMore);

const anonymous = await request('/rest/v1/rpc/use_ai_quota', { body: { action: 'ci_test' } });
check(anonymous.status === 401, 'without a session, the request is refused', anonymous.status);

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log('\nAll checks passed.');
