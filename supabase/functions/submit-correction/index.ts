// The correction function's entry point on Supabase (Deno). It only wires in Supabase; what it
// does is in handler.ts. Deploy it with `npx supabase functions deploy submit-correction --use-api`,
// which bundles the engine files it imports from packages/engine. Keep verify_jwt on for it in
// supabase/config.toml: the gateway refuses a request without a valid session before it runs,
// and the handler checks the token with Supabase Auth too, since it acts with the service role.
import { serviceKeyFrom } from '../_shared/supabase-rest.ts';
import { handleSubmitCorrection } from './handler.ts';
import { supabaseDeps } from './supabase-rest.ts';

const env = (name: string) => Deno.env.get(name);

const deps = supabaseDeps({
  url: env('SUPABASE_URL') ?? '',
  serviceKey: serviceKeyFrom(env) ?? '',
  anonKey: env('SUPABASE_ANON_KEY'),
});

Deno.serve((req) => handleSubmitCorrection(req, deps));
