// Servidor Supabase FALSO (só para testes): implementa o mínimo de Auth e PostgREST que o site usa.
// Não valida PKCE nem JWT de verdade (o isolamento por usuário é testado de verdade em rls.mts, com Postgres).
import http from "node:http";

export function startMock(port = 54321) {
  const state = {
    users: new Map(),           // id -> { id, email }
    tokens: new Map(),          // access_token -> userId
    refresh: new Map(),         // refresh_token -> userId
    codes: new Map(),           // code -> email
    rows: new Map(),            // `${userId}|${key}` -> { user_id, key, value, version, updated_at }
    log: [],                    // { method, path }
    otpRequests: [],
    failRest: 0,                // quantas respostas 500 dar no PostgREST
    nextEmailForOAuth: "oauth@exemplo.com",
    deleted: [],
  };
  let seq = 0;
  const uid = (email) => { for (const u of state.users.values()) if (u.email === email) return u.id; const id = `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`; state.users.set(id, { id, email }); return id; };
  const session = (userId) => {
    const at = `at-${userId}-${Date.now()}-${Math.random().toString(36).slice(2)}`, rt = `rt-${Math.random().toString(36).slice(2)}`;
    state.tokens.set(at, userId); state.refresh.set(rt, userId);
    const u = state.users.get(userId);
    return { access_token: at, token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: rt, user: { id: u.id, aud: "authenticated", role: "authenticated", email: u.email, app_metadata: { provider: "email" }, user_metadata: {}, created_at: new Date().toISOString() } };
  };
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS", "access-control-expose-headers": "*" };
  const json = (res, code, body, extra = {}) => { res.writeHead(code, { "content-type": "application/json", ...cors, ...extra }); res.end(body === undefined ? "" : JSON.stringify(body)); };
  const body = (req) => new Promise((r) => { let s = ""; req.on("data", (c) => (s += c)); req.on("end", () => { try { r(s ? JSON.parse(s) : {}); } catch { r({}); } }); });
  const userOf = (req) => state.tokens.get((req.headers.authorization || "").replace(/^Bearer /, ""));

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    cors["access-control-allow-headers"] = req.headers["access-control-request-headers"] || "authorization, apikey, content-type, x-client-info, prefer"; // o curinga * não cobre Authorization
    if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
    state.log.push({ method: req.method, path: url.pathname });
    const p = url.pathname;
    // ---- Auth ----
    if (p === "/auth/v1/otp" && req.method === "POST") { const b = await body(req); state.otpRequests.push(b); const code = `code-${Math.random().toString(36).slice(2)}`; state.codes.set(code, b.email); state.lastCode = code; return json(res, 200, {}); }
    if (p === "/auth/v1/authorize") { const code = `code-${Math.random().toString(36).slice(2)}`; state.codes.set(code, state.nextEmailForOAuth); const to = new URL(url.searchParams.get("redirect_to")); to.searchParams.set("code", code); res.writeHead(302, { location: to.toString(), ...cors }); return res.end(); }
    if (p === "/auth/v1/token" && req.method === "POST") {
      const b = await body(req); const grant = url.searchParams.get("grant_type");
      if (grant === "pkce") { const email = state.codes.get(b.auth_code); if (!email) return json(res, 400, { code: 400, error_code: "bad_code_verifier", msg: "invalid flow state, no valid flow state found" }); state.codes.delete(b.auth_code); return json(res, 200, session(uid(email))); }
      if (grant === "refresh_token") { const id = state.refresh.get(b.refresh_token); if (!id || !state.users.has(id)) return json(res, 400, { code: 400, error_code: "refresh_token_not_found", msg: "Invalid Refresh Token" }); return json(res, 200, session(id)); }
      return json(res, 400, { msg: "grant não suportado" });
    }
    if (p === "/auth/v1/user") { const id = userOf(req); if (!id || !state.users.has(id)) return json(res, 401, { code: 401, msg: "invalid JWT" }); const u = state.users.get(id); return json(res, 200, { id: u.id, email: u.email, aud: "authenticated", role: "authenticated", app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() }); }
    if (p === "/auth/v1/logout") { res.writeHead(204, cors); return res.end(); }
    // ---- PostgREST ----
    if (p.startsWith("/rest/v1/")) {
      const id = userOf(req); if (!id || !state.users.has(id)) return json(res, 401, { code: "PGRST301", message: "JWT expired" });
      if (state.failRest > 0) { state.failRest--; return json(res, 500, { message: "erro interno simulado" }); }
      if (p === "/rest/v1/user_data" && req.method === "GET") return json(res, 200, [...state.rows.values()].filter((r) => r.user_id === id).map(({ key, value, version, updated_at }) => ({ key, value, version, updated_at })));
      if (p === "/rest/v1/user_data" && req.method === "POST") {
        const rows = await body(req); const arr = Array.isArray(rows) ? rows : [rows];
        for (const r of arr) { if (r.user_id !== id) return json(res, 403, { code: "42501", message: "new row violates row-level security policy for table \"user_data\"" }); state.rows.set(`${id}|${r.key}`, { user_id: id, key: r.key, value: r.value, version: r.version ?? 1, updated_at: new Date().toISOString() }); }
        res.writeHead(201, cors); return res.end();
      }
      if (p === "/rest/v1/rpc/delete_my_account" && req.method === "POST") { for (const k of [...state.rows.keys()]) if (k.startsWith(id + "|")) state.rows.delete(k); state.deleted.push(state.users.get(id).email); state.users.delete(id); for (const [t, u] of state.tokens) if (u === id) state.tokens.delete(t); res.writeHead(204, cors); return res.end(); }
    }
    json(res, 404, { message: "rota não implementada no mock: " + req.method + " " + p });
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ state, close: () => new Promise((r) => server.close(r)), url: `http://127.0.0.1:${port}` })));
}
if (process.argv[1] && process.argv[1].endsWith("mock-supabase.mjs")) { const m = await startMock(Number(process.env.PORT) || 54321); console.log("mock supabase em", m.url); }
