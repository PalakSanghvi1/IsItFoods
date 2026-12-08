// The admin function's entry point on Supabase (Deno). It only wires in Supabase and Claude; what it
// does is in handler.ts. Deploy it with `npx supabase functions deploy admin-review --use-api`, which
// bundles the engine files it imports from packages/engine. Keep verify_jwt on for it in
// supabase/config.toml: the gateway refuses a request without a valid session before it runs, and
// the handler checks that the session is the owner's.
import Anthropic from '@anthropic-ai/sdk';
import { readEvidence } from '../_shared/claude-evidence-reader.ts';
import { preCheckRest } from '../_shared/pre-check-rest.ts';
import { runPreCheck } from '../_shared/pre-check.ts';
import { serviceKeyFrom, settleAiSpend } from '../_shared/supabase-rest.ts';
import { handleAdminReview } from './handler.ts';
import { supabaseDeps } from './supabase-rest.ts';

const env = (name: string) => Deno.env.get(name);
const apiKey = env('ANTHROPIC_API_KEY');
const client = apiKey ? new Anthropic({ apiKey }) : null;
const supabase = {
  url: env('SUPABASE_URL') ?? '',
  serviceKey: serviceKeyFrom(env) ?? '',
  anonKey: env('SUPABASE_ANON_KEY'),
};

const deps = {
  ...supabaseDeps(supabase),
  // Within the request, so the owner sees how it went. The pre-check stays under an Edge Function's
  // 150 seconds.
  checkAgain: client
    ? (submissionId: string, reviewer: string, spendId: string) =>
        runPreCheck(submissionId, {
          ready: true,
          ...preCheckRest(supabase, { reviewer }),
          read: (model, request, photo, release) =>
            readEvidence(client, model, request, photo, release.knowledgeBase),
          // Reserved already, with the owner's quota, so a spent budget refused the request.
          budget: {
            reserve: async () => spendId,
            settle: (spend, cost) => settleAiSpend(supabase, spend, cost),
          },
          now: () => new Date(),
        })
    : null,
  now: () => new Date(),
};

Deno.serve((req) => handleAdminReview(req, deps));
