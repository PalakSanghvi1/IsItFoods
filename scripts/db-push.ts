// Applies new migrations in supabase/migrations to the linked Supabase project.
//
// Usage:
//   npm run db:push
//   npm run db:push -- --dry-run
//
// The Supabase CLI reads the database password from SUPABASE_DB_PASSWORD, which `npm run db:push`
// loads from .env, so it never goes on the command line. Link the project first with
// `npx supabase link --project-ref <ref>`.
import { spawnSync } from 'node:child_process';

if (!process.env.SUPABASE_DB_PASSWORD) {
  console.error('Add SUPABASE_DB_PASSWORD to .env first (see .env.example).');
  process.exit(1);
}

const args = ['db', 'push', ...process.argv.slice(2)];
const result = spawnSync('supabase', args, { stdio: 'inherit', shell: true });
process.exit(result.status ?? 1);
