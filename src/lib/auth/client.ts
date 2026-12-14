import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { AUTH_STORAGE_KEY, SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL, authEnabled } from "./config";

let client: SupabaseClient | null = null;
/** Cliente único do navegador; null quando as variáveis de ambiente não existem. */
export function getSupabase(): SupabaseClient | null {
  if (!authEnabled) return null;
  client ??= createClient(SUPABASE_URL as string, SUPABASE_PUBLISHABLE_KEY as string, {
    auth: { flowType: "pkce", persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: AUTH_STORAGE_KEY },
  });
  return client;
}
