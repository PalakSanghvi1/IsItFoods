// The database connection the import scripts share.
import { readFileSync } from 'node:fs';
import process from 'node:process';
import pg from 'pg';

/**
 * A client for DATABASE_URL or DB_URL (from `npx supabase status -o env`), or else for the linked
 * project's pooler with SUPABASE_DB_PASSWORD from .env. The hosted connection is encrypted, but
 * its certificate isn't checked, because Supabase signs it with its own certificate authority.
 */
export function databaseClient(): pg.Client {
  return new pg.Client(connection());
}

function connection(): pg.ClientConfig {
  const local = process.env.DATABASE_URL ?? process.env.DB_URL;
  if (local) {
    const url = new URL(local);
    const isLocal = ['127.0.0.1', 'localhost'].includes(url.hostname);
    return { connectionString: local, ssl: isLocal ? false : { rejectUnauthorized: false } };
  }
  const password = process.env.SUPABASE_DB_PASSWORD;
  if (!password) throw new Error('Add SUPABASE_DB_PASSWORD to .env, or set DATABASE_URL.');
  let pooler: string;
  try {
    pooler = readFileSync('supabase/.temp/pooler-url', 'utf8').trim();
  } catch {
    throw new Error('Link the project first: npx supabase link --project-ref <ref>');
  }
  const url = new URL(pooler);
  url.password = password;
  return { connectionString: url.toString(), ssl: { rejectUnauthorized: false } };
}
