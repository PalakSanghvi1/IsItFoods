// The label-reading function's entry point on Supabase (Deno). It only wires in Claude and
// Supabase: reading a photo, and confirming a read (which needs no Claude API key); what it does
// is in handler.ts. Deploy it with `npx supabase functions deploy read-label --use-api`, which
// can bundle the engine files it imports from packages/engine. Keep verify_jwt on for it in
// supabase/config.toml: the handler trusts the token's shopper id because the gateway checked it.
import Anthropic from '@anthropic-ai/sdk';
import { readLabelPhoto, type LabelPhoto } from '../_shared/claude-label-reader.ts';
import { handleReadLabel } from './handler.ts';
import { serviceKeyFrom, supabaseDeps } from './supabase-rest.ts';

const env = (name: string) => Deno.env.get(name);
const apiKey = env('ANTHROPIC_API_KEY');
const client = apiKey ? new Anthropic({ apiKey, maxRetries: 2, timeout: 60_000 }) : null;

const deps = {
  ready: client !== null,
  ...supabaseDeps({
    url: env('SUPABASE_URL') ?? '',
    serviceKey: serviceKeyFrom(env) ?? '',
    anonKey: env('SUPABASE_ANON_KEY'),
  }),
  read: (model: string, photo: LabelPhoto) => readLabelPhoto(client!, model, photo),
  now: () => new Date(),
  newId: () => crypto.randomUUID(),
};

Deno.serve((req) => handleReadLabel(req, deps));
