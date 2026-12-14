// Testes unitários da camada de conta: adaptador do Supabase, gancho de armazenamento, textos de status e sessão fora do backup.
import { createSupabaseRemote, type DbClient } from "@/lib/sync/supabaseRemote";
import { hookStorage } from "@/lib/sync/storageHook";
import { describeStatus, timeAgo } from "@/lib/sync/status";
import { AUTH_STORAGE_KEY } from "@/lib/auth/config";
import { isSyncKey } from "@/lib/sync/merge";
import { buildBackup } from "@/lib/backup";

let fails = 0, total = 0;
const ok = (n: string, c: boolean, d = "") => { total++; console.log((c ? "✓ " : "✗ ") + n + (c ? "" : "  → " + d)); if (!c) fails++; };

/* ---- adaptador ---- */
{
  const calls: { sel?: string; up?: { rows: unknown[]; opts: unknown } }[] = [];
  const mk = (over: Partial<{ data: unknown; error: { message: string; code?: string } | null; status: number }> = {}): DbClient => ({
    from: () => ({
      select: (c) => { calls.push({ sel: c }); return Promise.resolve({ data: [{ key: "cheatdev:favs", value: [], version: 1, updated_at: "2026-01-01T00:00:00Z" }], error: null, status: 200, ...over }) as never; },
      upsert: (rows, opts) => { calls.push({ up: { rows, opts } }); return Promise.resolve({ error: null, status: 201, ...over }) as never; },
    }),
  });
  const r = createSupabaseRemote(mk(), "u-1");
  const rows = await r.pull();
  ok("pull pede só as colunas necessárias e devolve as linhas", calls[0].sel === "key,value,version,updated_at" && rows.length === 1 && rows[0].key === "cheatdev:favs");
  await r.push([{ key: "cheatdev:hub:v1", value: { solved: {} }, version: 1 }]);
  const up = calls[1].up as { rows: { user_id: string; key: string; version: number }[]; opts: { onConflict: string } };
  ok("push faz upsert com o user_id da sessão e onConflict user_id,key", up.rows[0].user_id === "u-1" && up.rows[0].key === "cheatdev:hub:v1" && up.rows[0].version === 1 && up.opts.onConflict === "user_id,key");
  const antes = calls.length; await r.push([]);
  ok("push sem linhas não chama o servidor", calls.length === antes);
  type Err = Error & { status?: number; code?: string };
  const e401 = (await createSupabaseRemote(mk({ data: null, error: { message: "JWT expired", code: "PGRST301" }, status: 401 }), "u").pull().then(() => null, (e) => e)) as Err | null;
  ok("erro do servidor vira exceção com o status (o motor decide se tenta de novo)", e401 instanceof Error && e401.status === 401 && e401.code === "PGRST301" && /JWT/.test(e401.message));
  const eNull = await createSupabaseRemote(mk({ data: null }), "u").pull();
  ok("data nula vira lista vazia", Array.isArray(eNull) && eNull.length === 0);
  const eUp = (await createSupabaseRemote(mk({ error: { message: "violates check constraint user_data_value_size", code: "23514" }, status: 400 }), "u").push([{ key: "cheatdev:lab:v1", value: {}, version: 1 }]).then(() => null, (e) => e)) as Err | null;
  ok("dado recusado pelo banco (400) vira exceção com status 400", eUp instanceof Error && eUp.status === 400);
}

/* ---- gancho de armazenamento ---- */
{
  class FakeStorage { m = new Map<string, string>();
    getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null; } setItem(k: string, v: string) { this.m.set(k, v); }
    removeItem(k: string) { this.m.delete(k); } clear() { this.m.clear(); } }
  const ls = new FakeStorage() as unknown as Storage, other = new FakeStorage() as unknown as Storage; // mesmo protótipo, instâncias diferentes
  const seen: string[] = [];
  const h = hookStorage(ls, (k) => seen.push(k));
  ls.setItem("cheatdev:hub:v1", "{}"); ls.setItem("theme", "dark"); ls.setItem("cheatdev:recent", "[]"); ls.removeItem("cheatdev:favs");
  ok("avisa as chaves sincronizadas (gravar e remover) e ignora as demais", seen.join() === "cheatdev:hub:v1,cheatdev:favs", seen.join());
  other.setItem("cheatdev:hub:v1", "{}");
  ok("não avisa sobre outra instância de Storage", seen.length === 2);
  h.raw.setItem("cheatdev:lab:v1", "{}"); h.raw.removeItem("cheatdev:lab:v1");
  ok("o acesso `raw` grava sem se auto-notificar", seen.length === 2 && ls.getItem("cheatdev:lab:v1") === null);
  ls.clear();
  ok("clear() avisa (qualquer chave pode ter sumido)", seen.at(-1) === "*");
  ok("os dados continuam funcionando normalmente com o gancho ativo", (ls.setItem("x", "1"), ls.getItem("x") === "1"));
  h.unhook(); const n = seen.length; ls.setItem("cheatdev:hub:v1", "1");
  ok("depois de unhook() nada mais é avisado e o protótipo volta ao original", seen.length === n);
  const h2 = hookStorage(ls, (k) => seen.push(k)); h2.unhook(); h2.unhook();
  ok("unhook é idempotente", (ls.setItem("cheatdev:favs", "[]"), seen.length === n));
}

/* ---- textos de status ---- */
{
  const now = 1_000_000_000;
  ok("timeAgo: agora, segundos, minutos, horas, dias", timeAgo(now - 3000, now) === "agora há pouco" && timeAgo(now - 30_000, now) === "há 30 s" && timeAgo(now - 5 * 60_000, now) === "há 5 min" && timeAgo(now - 3 * 3600_000, now) === "há 3 h" && timeAgo(now - 2 * 86_400_000, now) === "há 2 d");
  ok("timeAgo: nunca sincronizou", timeAgo(null, now) === "ainda não sincronizou");
  ok("status: sincronizado mostra o tempo e tom ok", describeStatus("idle", now - 120_000, now).label === "Sincronizado há 2 min" && describeStatus("idle", now - 1, now).tone === "ok");
  ok("status: offline avisa que os dados estão salvos aqui", /salvos aqui/.test(describeStatus("offline", null, now).label) && describeStatus("offline", null, now).tone === "warn");
  ok("status: erro tranquiliza (dados continuam salvos)", /continuam salvos/.test(describeStatus("error", null, now).label) && describeStatus("error", null, now).tone === "err");
  ok("status: todos os estados têm texto", (["disabled", "idle", "syncing", "offline", "error", "blocked"] as const).every((s) => describeStatus(s, null, now).label.length > 5));
}

/* ---- a sessão nunca entra no backup nem na sincronização ---- */
{
  const m = new Map<string, string>([[AUTH_STORAGE_KEY, '{"access_token":"segredo"}'], [AUTH_STORAGE_KEY + "-code-verifier", "v"], ["cheatdev:hub:v1", "{}"]]);
  const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); }, get length() { return m.size; }, key: (i: number) => [...m.keys()][i] ?? null };
  const keys = Object.keys(buildBackup(store).data);
  ok("o backup não leva a sessão do login (tokens)", keys.join() === "cheatdev:hub:v1", keys.join());
  ok("a chave da sessão não é sincronizada", !isSyncKey(AUTH_STORAGE_KEY) && !isSyncKey(AUTH_STORAGE_KEY + "-code-verifier"));
  ok("a chave da sessão está fora do prefixo cheatdev:", !AUTH_STORAGE_KEY.startsWith("cheatdev:"));
}

console.log(fails ? `\n${fails} FALHA(S) de ${total}` : `\ntodos os ${total} testes passaram`);
process.exit(fails ? 1 : 0);
