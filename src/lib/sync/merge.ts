/**
 * Mesclagem pura dos dados sincronizados (sem rede, sem localStorage, sem relógio): fácil de testar.
 * Regras (Etapa 2.2 do doc mestre):
 *  - Desafios: `solved` = união (vale a data mais antiga), `tries` = máximo, `days` = união.
 *  - Favoritos e Essencial: união.
 *  - Roleta, Lab e SQL Lab: a última gravação vence, por chave.
 * "Mesclagem de 3 vias": guardamos a última versão sincronizada (`base`). Assim, o que uma ponta REMOVEU
 * desde a última sincronização também some na outra (senão a união ressuscitaria itens apagados).
 */

export const SYNC_FORMAT = 1;
/** Mesmo limite da coluna no banco (supabase/migrations): 256 KB de texto JSON por chave. */
export const MAX_VALUE_BYTES = 262144;
const MAX_ITEMS = 5000;

export type Kind = "hub" | "favs" | "ids" | "lww";
/** O que é sincronizado. Tema, "recentes" e chaves temporárias ficam de fora de propósito (são do aparelho). */
export const SYNC_KEYS: Record<string, Kind> = {
  "cheatdev:hub:v1": "hub",
  "cheatdev:favs": "favs",
  "cheatdev:essencial:v1": "ids",
  "cheatdev:hub:wheel:v1": "lww",
  "cheatdev:sqllab:v1": "lww",
  "cheatdev:lab:v1": "lww",
};
export const isSyncKey = (k: string) => Object.prototype.hasOwnProperty.call(SYNC_KEYS, k);

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/* ---------- utilidades ---------- */
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>, out: Record<string, unknown> = {};
    for (const k of Object.keys(o).sort()) out[k] = sortKeys(o[k]);
    return out;
  }
  return v;
}
/** JSON canônico (chaves em ordem): o Postgres (jsonb) reordena chaves, então comparar texto cru daria diferenças falsas. */
export const canon = (v: unknown): string => JSON.stringify(sortKeys(v));
export const byteLen = (s: string) => new TextEncoder().encode(s).length;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DANGEROUS = new Set(["__proto__", "constructor", "prototype"]);
const okId = (k: string) => ID_RE.test(k) && !DANGEROUS.has(k);
const validDate = (s: unknown): s is string => typeof s === "string" && s.length <= 40 && !Number.isNaN(Date.parse(s));

/* ---------- desafios (hub) ---------- */
export type Hub = { solved: Record<string, string>; tries: Record<string, number>; days: string[] };
export const emptyHub = (): Hub => ({ solved: {}, tries: {}, days: [] });

/** Valida e limpa. Devolve null se nem objeto for. Entradas inválidas são descartadas (nunca lançam). */
export function sanitizeHub(v: unknown): Hub | null {
  if (!isObj(v)) return null;
  const h = emptyHub();
  if (isObj(v.solved)) for (const [k, d] of Object.entries(v.solved)) { if (Object.keys(h.solved).length >= MAX_ITEMS) break; if (okId(k) && validDate(d)) h.solved[k] = d; }
  if (isObj(v.tries)) for (const [k, n] of Object.entries(v.tries)) { if (Object.keys(h.tries).length >= MAX_ITEMS) break; if (okId(k) && typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 1_000_000) h.tries[k] = n; }
  if (Array.isArray(v.days)) h.days = [...new Set(v.days.filter((d): d is string => typeof d === "string" && DAY_RE.test(d)))].sort().slice(0, MAX_ITEMS);
  return h;
}

/** Mescla dois mapas. Com `base`, uma chave que sumiu de um lado (e não mudou no outro) é tratada como removida. */
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
function mergeMap<V>(base: Record<string, V> | undefined, l: Record<string, V>, r: Record<string, V>, combine: (a: V, b: V) => V): Record<string, V> {
  const out: Record<string, V> = {};
  const keys = new Set([...Object.keys(l), ...Object.keys(r)]);
  for (const k of keys) {
    const inL = has(l, k), inR = has(r, k), inB = !!base && has(base, k);
    if (inL && inR) out[k] = combine(l[k], r[k]);
    else if (inL) { if (!(inB && canon(base![k]) === canon(l[k]))) out[k] = l[k]; } // removido no remoto, a menos que o local tenha mexido nele
    else if (inR) { if (!(inB && canon(base![k]) === canon(r[k]))) out[k] = r[k]; }
  }
  return out;
}
const earlier = (a: string, b: string) => (Date.parse(a) <= Date.parse(b) ? a : b);

export function mergeHub(base: Hub | null, l: Hub, r: Hub): Hub {
  const days = mergeMap(base ? Object.fromEntries(base.days.map((d) => [d, 1])) : undefined, Object.fromEntries(l.days.map((d) => [d, 1])), Object.fromEntries(r.days.map((d) => [d, 1])), () => 1);
  return {
    solved: mergeMap(base?.solved, l.solved, r.solved, earlier),
    tries: mergeMap(base?.tries, l.tries, r.tries, Math.max),
    days: Object.keys(days).sort(),
  };
}

/* ---------- listas por identidade (favoritos e Essencial) ---------- */
const idOfFav = (x: unknown) => (isObj(x) && typeof x.href === "string" ? x.href : null);
const idOfId = (x: unknown) => (typeof x === "string" && okId(x) ? x : null);

export function sanitizeList(kind: "favs" | "ids", v: unknown): Json[] | null {
  if (!Array.isArray(v)) return null;
  const idOf = kind === "favs" ? idOfFav : idOfId, seen = new Set<string>(), out: Json[] = [];
  for (const x of v) {
    const id = idOf(x);
    if (id === null || id.length > 300 || seen.has(id)) continue;
    if (kind === "favs") { const o = x as Record<string, unknown>; if (canon(o).length > 4000) continue; }
    seen.add(id); out.push(x as Json);
    if (out.length >= MAX_ITEMS) break;
  }
  return out;
}

/**
 * União de listas com ORDEM CANÔNICA: a ordem do servidor manda e os itens que só existem aqui vão para o fim
 * (para os favoritos, que mostram o mais novo primeiro, vão para o começo). Sem isso, dois aparelhos com a mesma lista
 * em ordens diferentes reenviariam a lista um ao outro para sempre.
 * Com `base`, um item removido de um lado desde a última sincronização (e igual no outro) é removido.
 */
export function mergeList(kind: "favs" | "ids", base: Json[] | null, l: Json[], r: Json[]): Json[] {
  const idOf = kind === "favs" ? idOfFav : idOfId;
  const index = (a: Json[]) => new Map(a.map((x) => [idOf(x) as string, x]));
  const B = base ? index(base) : null, L = index(l), R = index(r);
  const removedLocally = (id: string) => !!B && B.has(id) && !L.has(id) && R.has(id) && canon(B.get(id)) === canon(R.get(id));
  const removedRemotely = (id: string) => !!B && B.has(id) && !R.has(id) && L.has(id) && canon(B.get(id)) === canon(L.get(id));
  const remoteKept = r.filter((x) => !removedLocally(idOf(x) as string));
  const localOnly = l.filter((x) => { const id = idOf(x) as string; return !R.has(id) && !removedRemotely(id); });
  return kind === "favs" ? [...localOnly, ...remoteKept] : [...remoteKept, ...localOnly];
}

/* ---------- última gravação vence ---------- */
export type Pick = "local" | "remote" | "same";
export function pickLww(base: string | null, local: string, remote: string, localAt: number, remoteAt: number): Pick {
  if (local === remote) return "same";
  if (base !== null) { if (local === base) return "remote"; if (remote === base) return "local"; }
  // os dois mudaram (ou nunca sincronizou): o mais recente vence. Empate: o remoto (todos os aparelhos convergem).
  return localAt > remoteAt ? "local" : "remote";
}

/* ---------- reconciliação de UMA chave ---------- */
export type Note = "same" | "merged" | "took-remote" | "kept-local" | "repaired-remote" | "local-corrupt" | "remote-corrupt" | "too-large" | "newer-format" | "unknown-key";
export type Reconciled = { note: Note; /** texto a gravar no aparelho, se mudou */ writeLocal?: string; /** valor a enviar ao servidor, se mudou */ push?: Json; /** nova base (valor canônico sincronizado) */ base?: string };

type Parsed = { ok: true; value: Json } | { ok: false; reason: "corrupt" | "large" } | { ok: "none" };
function validate(kind: Kind, v: unknown): Json | null {
  if (kind === "hub") return sanitizeHub(v) as unknown as Json | null;
  if (kind === "favs" || kind === "ids") return sanitizeList(kind, v);
  return isObj(v) || Array.isArray(v) ? (v as Json) : null;
}
function parseLocal(kind: Kind, raw: string | null): Parsed {
  if (raw === null) return { ok: "none" };
  if (byteLen(raw) > MAX_VALUE_BYTES) return { ok: false, reason: "large" };
  try { const v = validate(kind, JSON.parse(raw)); return v === null ? { ok: false, reason: "corrupt" } : { ok: true, value: v }; } catch { return { ok: false, reason: "corrupt" }; }
}
function parseRemote(kind: Kind, value: unknown): Parsed {
  if (value === undefined) return { ok: "none" };
  let size: number; try { size = byteLen(JSON.stringify(value) ?? ""); } catch { return { ok: false, reason: "corrupt" }; }
  if (size > MAX_VALUE_BYTES) return { ok: false, reason: "large" };
  const v = validate(kind, value);
  return v === null ? { ok: false, reason: "corrupt" } : { ok: true, value: v };
}

export type ReconcileIn = {
  key: string;
  local: string | null;                                   // texto cru do localStorage
  remote: { value: unknown; version: number } | null;     // linha do servidor (ou null se não existe)
  base: string | null;                                    // JSON canônico da última sincronização
  localAt: number;                                        // quando detectamos a mudança local (ms)
  remoteAt: number;                                       // updated_at do servidor (ms)
};

export function reconcile(inp: ReconcileIn): Reconciled {
  const kind = SYNC_KEYS[inp.key];
  if (!kind) return { note: "unknown-key" };
  if (inp.remote && inp.remote.version > SYNC_FORMAT) return { note: "newer-format" }; // um site mais novo escreveu: não mexemos
  const L = parseLocal(kind, inp.local), R = parseRemote(kind, inp.remote ? inp.remote.value : undefined);
  const lv = L.ok === true ? L.value : undefined, rv = R.ok === true ? R.value : undefined;
  const baseV: Json | null = inp.base ? (JSON.parse(inp.base) as Json) : null;

  if (lv === undefined && rv === undefined) return { note: L.ok === false && L.reason === "large" ? "too-large" : R.ok === false ? "remote-corrupt" : "same" };
  if (lv === undefined) { // só o remoto presta: traz para cá
    return { note: L.ok === false ? "local-corrupt" : "took-remote", writeLocal: JSON.stringify(rv), base: canon(rv) };
  }
  if (rv === undefined) { // só o local presta: envia (repara um remoto corrompido)
    if (byteLen(canon(lv)) > MAX_VALUE_BYTES) return { note: "too-large" };
    return { note: R.ok === false ? "repaired-remote" : "kept-local", push: lv, base: canon(lv) };
  }

  let merged: Json;
  if (kind === "hub") merged = mergeHub(baseV as unknown as Hub | null, lv as unknown as Hub, rv as unknown as Hub) as unknown as Json;
  else if (kind === "favs" || kind === "ids") merged = mergeList(kind, baseV as Json[] | null, lv as Json[], rv as Json[]);
  else {
    const pick = pickLww(inp.base, canon(lv), canon(rv), inp.localAt, inp.remoteAt);
    merged = pick === "local" ? lv : rv;
  }
  const mc = canon(merged);
  if (byteLen(mc) > MAX_VALUE_BYTES) return { note: "too-large" };
  const out: Reconciled = { note: mc === canon(lv) && mc === canon(rv) ? "same" : "merged", base: mc };
  if (mc !== canon(lv)) out.writeLocal = JSON.stringify(merged);
  if (mc !== canon(rv)) out.push = merged;
  if (out.note === "merged" && !out.writeLocal) out.note = "kept-local";
  if (out.note === "merged" && !out.push) out.note = "took-remote";
  return out;
}
