// The photo clean-up function's entry point on Supabase (Deno). It only wires in Supabase; what it
// does is in handler.ts. The database's scheduler calls it once a day (request_photo_cleanup), with
// the secret it has in Vault as photo_cleanup_secret, which must equal this function's
// PHOTO_CLEANUP_SECRET. Deploy it with `npx supabase functions deploy photo-cleanup --use-api`;
// verify_jwt is off for it in supabase/config.toml, since it checks that secret instead.
import { handleCleanup } from './handler.ts';
import { serviceKeyFrom, supabaseDeps } from './supabase-rest.ts';

const env = (name: string) => Deno.env.get(name);

const deps = {
  secret: env('PHOTO_CLEANUP_SECRET') || null,
  ...supabaseDeps({ url: env('SUPABASE_URL') ?? '', serviceKey: serviceKeyFrom(env) ?? '' }),
};

Deno.serve((req) => handleCleanup(req, deps));
