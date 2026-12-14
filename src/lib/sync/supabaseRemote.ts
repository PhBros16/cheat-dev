import type { Json } from "./merge";
import type { RemoteRow, RemoteStore } from "./engine";

/** O pedaço do cliente do Supabase que usamos (facilita testar com um falso). */
type Result<T> = PromiseLike<{ data?: T | null; error: { message: string; code?: string } | null; status?: number }>;
export type DbClient = {
  from(table: "user_data"): {
    select(columns: string): Result<RemoteRow[]>;
    upsert(rows: { user_id: string; key: string; value: Json; version: number }[], opts: { onConflict: string }): Result<unknown>;
  };
};

function fail(error: { message: string; code?: string }, status?: number): never {
  // 401/403 (sessão vencida ou sem permissão) e 400 (dado recusado) não melhoram com nova tentativa: o motor trata como fatal
  throw Object.assign(new Error(error.message), { status, code: error.code });
}

/** Liga o motor de sincronização à tabela public.user_data (supabase/migrations). A RLS garante que só vemos as linhas da própria pessoa. */
export function createSupabaseRemote(client: DbClient, userId: string): RemoteStore {
  return {
    async pull() {
      const { data, error, status } = await client.from("user_data").select("key,value,version,updated_at");
      if (error) fail(error, status);
      return (data ?? []) as RemoteRow[];
    },
    async push(rows) {
      if (!rows.length) return;
      const { error, status } = await client.from("user_data").upsert(rows.map((r) => ({ user_id: userId, key: r.key, value: r.value, version: r.version })), { onConflict: "user_id,key" });
      if (error) fail(error, status);
    },
  };
}
