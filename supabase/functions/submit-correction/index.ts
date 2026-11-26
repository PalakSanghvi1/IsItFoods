// The correction function's entry point on Supabase (Deno). It only wires in Supabase and Claude;
// what it does is in handler.ts, and the pre-check in ../_shared/pre-check.ts. Deploy it with
// `npx supabase functions deploy submit-correction --use-api`, which bundles the engine files it
// imports from packages/engine. Keep verify_jwt on for it in supabase/config.toml: the gateway
// refuses a request without a valid session before it runs, and the handler checks the token with
// Supabase Auth too, since it acts with the service role.
import Anthropic from '@anthropic-ai/sdk';
import { readEvidence } from '../_shared/claude-evidence-reader.ts';
import { preCheckRest } from '../_shared/pre-check-rest.ts';
import { runPreCheck, type PreCheckDeps } from '../_shared/pre-check.ts';
import { reserveAiBudget, serviceKeyFrom, settleAiSpend } from '../_shared/supabase-rest.ts';
import { handleSubmitCorrection } from './handler.ts';
import { supabaseDeps } from './supabase-rest.ts';

// Supabase keeps the function running after its answer until this work is done.
declare const EdgeRuntime: { waitUntil(work: Promise<unknown>): void };

const env = (name: string) => Deno.env.get(name);
const apiKey = env('ANTHROPIC_API_KEY');
const client = apiKey ? new Anthropic({ apiKey }) : null;
const supabase = {
  url: env('SUPABASE_URL') ?? '',
  serviceKey: serviceKeyFrom(env) ?? '',
  anonKey: env('SUPABASE_ANON_KEY'),
};

const preCheck: PreCheckDeps = {
  ready: client !== null,
  ...preCheckRest(supabase),
  read: (model, request, photo, release) =>
    readEvidence(client!, model, request, photo, release.knowledgeBase),
  // Each run reserves from the daily AI budget when it starts, so a spent budget skips the check.
  budget: {
    reserve: async () => {
      const reserved = await reserveAiBudget(supabase, 'check_submission');
      return reserved.ok ? reserved.spendId : null;
    },
    settle: (spendId, cost) => settleAiSpend(supabase, spendId, cost),
  },
  now: () => new Date(),
};

const deps = {
  ...supabaseDeps(supabase),
  startPreCheck: (submissionId: string) =>
    EdgeRuntime.waitUntil(runPreCheck(submissionId, preCheck)),
};

Deno.serve((req) => handleSubmitCorrection(req, deps));
