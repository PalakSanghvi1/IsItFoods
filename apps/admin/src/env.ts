/**
 * The two settings the page is built with, both public: the Supabase project's URL and its
 * publishable key. Everything built into the page can be read by anyone who opens it, so a secret
 * key is refused: vite.config.ts checks this before it builds anything.
 */
export interface Settings {
  url: string;
  key: string;
}

/** What's wrong with the settings, or null. Never repeats the key. */
export function settingsProblem(url: string | undefined, key: string | undefined): string | null {
  if (!url || !key) {
    return (
      'Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_KEY: in apps/admin/.env on a ' +
      'computer, or as Codespaces secrets (see .env.example).'
    );
  }
  const local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(url);
  if (!local && !/^https:\/\/[a-z0-9.-]+$/.test(url)) {
    return 'EXPO_PUBLIC_SUPABASE_URL isn’t an address like https://example.supabase.co.';
  }
  if (isSecret(key)) {
    return (
      'EXPO_PUBLIC_SUPABASE_KEY is a secret key, which must never be built into a page. Use the ' +
      'publishable key. If this secret key was shared anywhere, replace it in the dashboard.'
    );
  }
  return null;
}

/** A new secret key, or an old key whose role is anything but the public one. */
function isSecret(key: string): boolean {
  if (key.startsWith('sb_secret_')) return true;
  const payload = key.split('.')[1];
  if (payload === undefined) return false;
  try {
    const claims = JSON.parse(atob(payload.replaceAll('-', '+').replaceAll('_', '/'))) as unknown;
    return (claims as { role?: unknown } | null)?.role !== 'anon';
  } catch {
    return true;
  }
}
