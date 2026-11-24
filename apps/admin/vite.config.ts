import { defineConfig, loadEnv } from 'vite';
import { settingsProblem } from './src/env.ts';

/** The page's port. The admin-review function answers pages on this port only. */
const PORT = 5190;

export default defineConfig(({ mode }) => {
  // Only these two, so nothing else in a .env file can end up in the page.
  const env = loadEnv(mode, import.meta.dirname, 'EXPO_PUBLIC_SUPABASE_');
  const url = env.EXPO_PUBLIC_SUPABASE_URL?.replace(/\/$/, '');
  const key = env.EXPO_PUBLIC_SUPABASE_KEY;
  const problem = settingsProblem(url, key);
  if (problem !== null) throw new Error(problem);

  // Scripts, styles and fonts from the page itself only; requests to Supabase only; photos as blobs
  // the page fetched itself. Styles are set by React on elements, which this allows.
  const policy = [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "font-src 'self'",
    "img-src 'self' blob:",
    `connect-src ${url} 'self'`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');

  return {
    envPrefix: 'EXPO_PUBLIC_SUPABASE_',
    // Never as data in the page: the policy above doesn't allow it.
    build: { assetsInlineLimit: 0, sourcemap: false },
    // This computer, or this Codespace, only.
    server: { host: '127.0.0.1', port: PORT, strictPort: true },
    preview: {
      host: '127.0.0.1',
      port: PORT,
      strictPort: true,
      // A Codespace's forwarded port.
      allowedHosts: ['.app.github.dev'],
      headers: {
        'Content-Security-Policy': `${policy}; frame-ancestors 'none'`,
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      },
    },
    plugins: [
      {
        name: 'content-security-policy',
        apply: 'build',
        transformIndexHtml: () => [
          {
            tag: 'meta',
            attrs: { 'http-equiv': 'Content-Security-Policy', content: policy },
            injectTo: 'head-prepend',
          },
        ],
      },
    ],
  };
});
