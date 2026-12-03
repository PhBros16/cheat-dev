// Testa as migrações e a RLS com Postgres real (PGlite), emulando o Supabase:
// papéis anon/authenticated e auth.uid() lendo request.jwt.claim.sub.
import { PGlite } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";

const db = new PGlite();
let fails = 0;
const ok = (nome: string, cond: boolean, det = "") => { console.log((cond ? "✓ " : "✗ ") + nome + (cond ? "" : "  → " + det)); if (!cond) fails++; };
const A = "11111111-1111-1111-1111-111111111111", B = "22222222-2222-2222-2222-222222222222";

// ---- emulação mínima do Supabase ----
await db.exec(`
  create role anon nologin; create role authenticated nologin;
  create schema auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text);
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to anon, authenticated;
  grant usage on schema public to anon, authenticated;
`);
for (const f of readdirSync(process.env.MIG_DIR ?? "supabase/migrations").sort()) await db.exec(readFileSync((process.env.MIG_DIR ?? "supabase/migrations") + "/" + f, "utf8"));

// executa como um papel (e uma pessoa), voltando ao superusuário depois
async function como<T>(papel: "anon" | "authenticated" | "postgres", uid: string | null, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${papel}; select set_config('request.jwt.claim.sub', '${uid ?? ""}', false);`);
  try { return await fn(); } finally { await db.exec("reset role;"); }
}
const falha = async (fn: () => Promise<unknown>) => { try { await fn(); return null; } catch (e: any) { return String(e.message || e); } };

await db.exec(`insert into auth.users (id, email) values ('${A}', 'a@x.com'), ('${B}', 'b@x.com');`);

// ---- perfis criados pelo gatilho ----
const perfis = (await db.query("select id from public.profiles order by id")).rows as any[];
ok("o gatilho cria um perfil para cada conta nova", perfis.length === 2);

// ---- A grava e lê os próprios dados ----
await como("authenticated", A, async () => {
  await db.query("insert into public.user_data (user_id, key, value) values ($1, 'desafios', '{\"solved\":{\"html-titulos\":1}}')", [A]);
  await db.query("insert into public.user_data (user_id, key, value) values ($1, 'favoritos', '[\"css:flex\"]')", [A]);
});
await como("authenticated", B, async () => { await db.query("insert into public.user_data (user_id, key, value) values ($1, 'desafios', '{\"solved\":{}}')", [B]); });
const lidoA = await como("authenticated", A, async () => (await db.query("select key from public.user_data order by key")).rows as any[]);
ok("A lê só as próprias chaves (2)", lidoA.length === 2 && lidoA.map((r) => r.key).join() === "desafios,favoritos");

// ---- isolamento entre pessoas ----
const espiar = await como("authenticated", A, async () => (await db.query("select * from public.user_data where user_id = $1", [B])).rows);
ok("A não enxerga os dados de B", espiar.length === 0);
const upd = await como("authenticated", A, async () => await db.query("update public.user_data set value = '{\"hack\":1}' where user_id = $1", [B]));
ok("A não consegue alterar os dados de B (0 linhas)", upd.affectedRows === 0);
const del = await como("authenticated", A, async () => await db.query("delete from public.user_data where user_id = $1", [B]));
ok("A não consegue apagar os dados de B (0 linhas)", del.affectedRows === 0);
const ins = await como("authenticated", A, async () => falha(() => db.query("insert into public.user_data (user_id, key, value) values ($1, 'x', '1')", [B])));
ok("A não consegue inserir linha em nome de B (RLS)", !!ins && /row-level security/i.test(ins), String(ins));
const roubo = await como("authenticated", A, async () => falha(() => db.query("update public.user_data set user_id = $1 where user_id = $2", [B, A])));
ok("A não consegue 'doar' linhas para B mudando o user_id", !!roubo, String(roubo));
const intacto = (await db.query("select value from public.user_data where user_id = $1 and key = 'desafios'", [B])).rows as any[];
ok("os dados de B continuam intactos", JSON.stringify(intacto[0].value) === '{"solved":{}}');

// ---- anônimo e sem login ----
const anon = await como("anon", null, async () => falha(() => db.query("select * from public.user_data")));
ok("anônimo não lê user_data (sem permissão)", !!anon && /permission denied/i.test(anon), String(anon));
const anonP = await como("anon", null, async () => falha(() => db.query("select * from public.profiles")));
ok("anônimo não lê profiles", !!anonP && /permission denied/i.test(anonP), String(anonP));
const semUid = await como("authenticated", null, async () => (await db.query("select * from public.user_data")).rows);
ok("logado sem uid (token inválido) não lê nada", semUid.length === 0);

// ---- limites e formato ----
const grande = await como("authenticated", A, async () => falha(() => db.query("insert into public.user_data (user_id, key, value) values ($1, 'grande', to_jsonb(repeat('x', 262200)))", [A])));
ok("valor acima de 256 KB é recusado", !!grande && /user_data_value_size/.test(grande), String(grande));
const noLimite = await como("authenticated", A, async () => falha(() => db.query("insert into public.user_data (user_id, key, value) values ($1, 'limite', to_jsonb(repeat('x', 262000)))", [A])));
ok("valor abaixo do limite é aceito", noLimite === null, String(noLimite));
for (const k of ["", "Maiúscula", "com espaço", "a".repeat(65), "x/y", "x'; drop table user_data;--"]) {
  const e = await como("authenticated", A, async () => falha(() => db.query("insert into public.user_data (user_id, key, value) values ($1, $2, '1')", [A, k])));
  ok(`chave inválida recusada: ${JSON.stringify(k).slice(0, 32)}`, !!e && /user_data_key_check/.test(e), String(e));
}

// ---- updated_at é do servidor ----
await como("authenticated", A, async () => { await db.query("update public.user_data set updated_at = '2000-01-01', value = '[\"css:grid\"]' where key = 'favoritos'"); });
const t = (await db.query("select updated_at from public.user_data where user_id = $1 and key = 'favoritos'", [A])).rows as any[];
ok("o cliente não consegue forjar updated_at", new Date(t[0].updated_at).getFullYear() >= 2026, String(t[0].updated_at));

// ---- perfis ----
const meuPerfil = await como("authenticated", A, async () => (await db.query("select id from public.profiles")).rows as any[]);
ok("A enxerga só o próprio perfil", meuPerfil.length === 1 && meuPerfil[0].id === A);
await como("authenticated", A, async () => { await db.query("update public.profiles set display_name = 'Ana' where id = $1", [A]); });
const nome = (await db.query("select display_name from public.profiles where id = $1", [A])).rows as any[];
ok("A altera o próprio nome", nome[0].display_name === "Ana");
const outroNome = await como("authenticated", A, async () => await db.query("update public.profiles set display_name = 'x' where id = $1", [B]));
ok("A não altera o perfil de B (0 linhas)", outroNome.affectedRows === 0);
const muda = await como("authenticated", A, async () => falha(() => db.query("update public.profiles set id = $1 where id = $2", [B, A])));
ok("A não consegue trocar o id do próprio perfil (sem permissão na coluna)", !!muda && /permission denied/i.test(muda), String(muda));
const insP = await como("authenticated", A, async () => falha(() => db.query("insert into public.profiles (id) values (gen_random_uuid())")));
ok("ninguém cria perfil pelo cliente", !!insP, String(insP));
const nomeLongo = await como("authenticated", A, async () => falha(() => db.query("update public.profiles set display_name = repeat('a', 81) where id = $1", [A])));
ok("nome com mais de 80 caracteres é recusado", !!nomeLongo, String(nomeLongo));

// ---- excluir conta ----
const sem = await como("anon", null, async () => falha(() => db.query("select public.delete_my_account()")));
ok("anônimo não executa delete_my_account", !!sem && /permission denied/i.test(sem), String(sem));
await como("authenticated", A, async () => { await db.query("select public.delete_my_account()"); });
const resto = (await db.query("select (select count(*) from auth.users) u, (select count(*) from public.user_data where user_id = $1) d, (select count(*) from public.profiles where id = $1) p, (select count(*) from public.user_data where user_id = $2) db_b, (select count(*) from auth.users where id = $2) ub", [A, B])).rows as any[];
ok("excluir a conta apaga o usuário, o perfil e todos os dados de A", Number(resto[0].d) === 0 && Number(resto[0].p) === 0 && Number(resto[0].u) === 1);
ok("... e não encosta em nada de B", Number(resto[0].db_b) === 1 && Number(resto[0].ub) === 1);
const semLogin = await como("authenticated", null, async () => falha(() => db.query("select public.delete_my_account()")));
ok("sem uid, delete_my_account falha em vez de apagar alguém", !!semLogin && /não autenticado/.test(semLogin), String(semLogin));

// ---- análise estática das políticas (cada comando precisa ter a própria regra, sem depender de outra política) ----
const pol = (await db.query("select tablename, cmd, qual, with_check from pg_policies where schemaname = 'public'")).rows as any[];
ok("nenhuma política é aberta (true)", pol.length > 0 && pol.every((p) => p.qual !== "true" && p.with_check !== "true"), JSON.stringify(pol.filter((p) => p.qual === "true" || p.with_check === "true")));
ok("toda política depende de auth.uid()", pol.every((p) => /auth\.uid\(\)/.test((p.qual ?? "") + (p.with_check ?? ""))));
ok("user_data tem política própria para SELECT, INSERT, UPDATE e DELETE", ["SELECT", "INSERT", "UPDATE", "DELETE"].every((c) => pol.some((p) => p.tablename === "user_data" && p.cmd === c)));
ok("toda política de UPDATE declara WITH CHECK explícito (não herda o USING)", pol.filter((p) => p.cmd === "UPDATE").every((p) => /auth\.uid\(\)/.test(p.with_check ?? "")));
ok("toda política de DELETE e de SELECT usa USING com auth.uid()", pol.filter((p) => p.cmd === "DELETE" || p.cmd === "SELECT").every((p) => /auth\.uid\(\)/.test(p.qual ?? "")));

// ---- a própria migração: tudo com RLS ligada e forçada ----
const semRls = (await db.query("select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and not (c.relrowsecurity and c.relforcerowsecurity)")).rows as any[];
ok("toda tabela do schema public tem RLS ligada e forçada", semRls.length === 0, JSON.stringify(semRls));
const fnPub = (await db.query("select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prosecdef and has_function_privilege('anon', p.oid, 'execute')")).rows as any[];
ok("nenhuma função security definer executável por anônimo", fnPub.length === 0, JSON.stringify(fnPub));

console.log(fails ? `\n${fails} FALHA(S)` : "\ntodos os testes passaram");
process.exit(fails ? 1 : 0);
