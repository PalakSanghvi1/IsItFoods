/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly EXPO_PUBLIC_SUPABASE_URL: string;
  readonly EXPO_PUBLIC_SUPABASE_KEY: string;
  /** A hash of the rules engine's source (engine-sources.ts). */
  readonly ENGINE_SOURCES: string;
}
