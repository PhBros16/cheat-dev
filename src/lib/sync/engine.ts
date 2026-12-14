/**
 * Motor de sincronização (Etapa 2.2): puxa do servidor, mescla (merge.ts), grava no aparelho e envia o que mudou.
 * Tudo que toca o mundo (armazenamento, rede, relógio, timers) entra por parâmetro, então os testes
 * (scripts/validate/sync.mts) rodam sem navegador e sem Supabase.
 * A integração com o Supabase real e com a interface é a Etapa 2.3.
 */
import { SYNC_FORMAT, SYNC_KEYS, canon, reconcile, type Json, type Note } from "./merge";

export type StorageLike = { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void };
export type RemoteRow = { key: string; value: unknown; version: number; updated_at: string };
export interface RemoteStore {
  pull(): Promise<RemoteRow[]>;
  push(rows: { key: string; value: Json; version: number }[]): Promise<void>;
}
export type SyncStatus = "disabled" | "idle" | "syncing" | "offline" | "error" | "blocked";
export type Report = { ok: boolean; skipped?: "disabled" | "blocked"; wrote: string[]; pushed: string[]; notes: Record<string, Note>; conflicts: string[]; error?: string };

export type Summary = { solved: number; favs: number; essencial: number };
export const META_KEY = "cheatdev:sync:meta";
export const CONFLICT_PREFIX = "cheatdev:sync:conflict:";
type KeyMeta = { base: string | null; changedAt: number | null };
type Meta = { v: 1; userId: string | null; keys: Record<string, KeyMeta>; lastSyncAt: number | null };

export type Options = {
  storage: StorageLike;
  remote: RemoteStore;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
  isOnline?: () => boolean;
  /** chamado depois de gravar chaves no aparelho (para a interface reler o estado) */
  onLocalChange?: (keys: string[]) => void;
  /** chamado ao fim de cada rodada (com ou sem erro): a interface mostra conflitos e o estado */
  onReport?: (r: Report) => void;
  debounceMs?: number;
  backoffMs?: number[];
  maxAutoRetries?: number;
};

const emptyMeta = (userId: string | null = null): Meta => ({ v: 1, userId, keys: {}, lastSyncAt: null });
const safeGet = (s: StorageLike, k: string) => { try { return s.getItem(k); } catch { return null; } };
function safeCanon(raw: string | null): string | null { if (raw === null) return null; try { return canon(JSON.parse(raw)); } catch { return "\u0000corrupt"; } }

export class SyncEngine {
  private o: Required<Omit<Options, "onLocalChange" | "onReport">> & Pick<Options, "onLocalChange" | "onReport">;
  private status: SyncStatus = "disabled";
  private userId: string | null = null;
  private meta: Meta = emptyMeta();
  private running: Promise<Report> | null = null;
  private again = false;
  private debounceTimer: unknown = null;
  private retryTimer: unknown = null;
  private attempts = 0;
  private error: string | null = null;
  private subs = new Set<() => void>();

  constructor(o: Options) {
    this.o = {
      now: () => Date.now(),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      isOnline: () => (typeof navigator === "undefined" ? true : navigator.onLine),
      debounceMs: 2000,
      backoffMs: [1000, 2000, 4000, 8000, 16000, 32000, 60000],
      maxAutoRetries: 7,
      ...o,
    };
  }

  /* ---------- estado observável ---------- */
  getState() { return { status: this.status, lastSyncAt: this.meta.lastSyncAt, error: this.error, userId: this.userId }; }
  subscribe(cb: () => void) { this.subs.add(cb); return () => { this.subs.delete(cb); }; }
  private set(status: SyncStatus, error: string | null = null) { this.status = status; this.error = error; this.subs.forEach((f) => f()); }

  private loadMeta(): Meta {
    try {
      const j = JSON.parse(safeGet(this.o.storage, META_KEY) ?? "null");
      if (j && j.v === 1 && typeof j.keys === "object" && j.keys) return { v: 1, userId: typeof j.userId === "string" ? j.userId : null, keys: j.keys, lastSyncAt: typeof j.lastSyncAt === "number" ? j.lastSyncAt : null };
    } catch { /* meta corrompida: recomeça (os dados do usuário não dependem dela) */ }
    return emptyMeta();
  }
  private saveMeta() { try { this.o.storage.setItem(META_KEY, JSON.stringify(this.meta)); } catch { /* sem espaço: tenta de novo na próxima */ } }

  /** Há dados sincronizáveis neste aparelho? (usado para detectar troca de conta) */
  private localHasData() {
    return Object.keys(SYNC_KEYS).some((k) => { const c = safeCanon(safeGet(this.o.storage, k)); return c !== null && !["[]", "{}", '{"days":[],"solved":{},"tries":{}}'].includes(c); });
  }

  /* ---------- sessão ---------- */
  /** Chamar quando há uma pessoa logada. Se for OUTRA conta que a anterior neste navegador, bloqueia até a pessoa decidir. */
  bind(userId: string): { firstLogin: boolean; accountSwitch: boolean } {
    this.meta = this.loadMeta();
    this.userId = userId;
    if (this.meta.userId && this.meta.userId !== userId && this.localHasData()) {
      this.set("blocked");
      return { firstLogin: false, accountSwitch: true };
    }
    if (this.meta.userId !== userId) this.meta = emptyMeta(userId);
    this.saveMeta();
    this.set("idle");
    return { firstLogin: this.meta.lastSyncAt === null, accountSwitch: false };
  }

  /** Dados de outra conta estão neste navegador: 'merge' junta tudo na conta nova; 'discard-local' apaga o que é daqui. */
  resolveAccountSwitch(choice: "merge" | "discard-local") {
    if (this.status !== "blocked" || !this.userId) return;
    if (choice === "discard-local") {
      for (const k of Object.keys(SYNC_KEYS)) { try { this.o.storage.removeItem(k); } catch { /* ignora */ } }
      this.o.onLocalChange?.(Object.keys(SYNC_KEYS));
    }
    this.meta = emptyMeta(this.userId);
    this.saveMeta();
    this.set("idle");
  }

  /** Segura a sincronização enquanto a pessoa decide algo (ex.: importar o progresso deste navegador). Nada é lido nem enviado. */
  hold() { if (this.status === "idle") this.set("blocked"); }
  release() { if (this.status === "blocked" && this.userId) this.set("idle"); }

  /** 'Usar só os dados da conta': apaga o que é sincronizável neste aparelho e recomeça do zero (a próxima rodada traz tudo do servidor). */
  discardLocal() {
    for (const k of Object.keys(SYNC_KEYS)) { try { this.o.storage.removeItem(k); } catch { /* ignora */ } }
    this.meta = emptyMeta(this.userId);
    this.saveMeta();
    this.o.onLocalChange?.(Object.keys(SYNC_KEYS));
  }

  /** Ao sair da conta. `clearLocal` apaga os dados deste aparelho (recomendado em computador compartilhado). */
  unbind(opts: { clearLocal?: boolean } = {}) {
    this.stop();
    if (opts.clearLocal) {
      for (const k of Object.keys(SYNC_KEYS)) { try { this.o.storage.removeItem(k); } catch { /* ignora */ } }
      this.o.onLocalChange?.(Object.keys(SYNC_KEYS));
    }
    this.meta = emptyMeta(opts.clearLocal ? null : this.meta.userId);
    this.saveMeta();
    this.userId = null;
  }

  stop() {
    if (this.debounceTimer !== null) this.o.clearTimer(this.debounceTimer);
    if (this.retryTimer !== null) this.o.clearTimer(this.retryTimer);
    this.debounceTimer = this.retryTimer = null;
    this.set("disabled");
  }

  /* ---------- gatilhos ---------- */
  /** O app gravou algo localmente: marca quando mudou (para "última gravação vence") e agenda o envio. */
  notifyLocalChange() {
    if (this.status === "disabled" || this.status === "blocked") return;
    const now = this.o.now();
    for (const key of Object.keys(SYNC_KEYS)) {
      const m = this.meta.keys[key] ?? { base: null, changedAt: null };
      const c = safeCanon(safeGet(this.o.storage, key));
      if (c !== null && c !== m.base && m.changedAt === null) { m.changedAt = now; this.meta.keys[key] = m; }
    }
    this.saveMeta();
    if (this.debounceTimer !== null) this.o.clearTimer(this.debounceTimer);
    this.debounceTimer = this.o.setTimer(() => { this.debounceTimer = null; void this.flush(); }, this.o.debounceMs);
  }

  /** O que a conta e este aparelho têm (sem alterar nada): alimenta o diálogo do primeiro login. */
  async inspect(): Promise<{ local: Summary; remote: Summary }> {
    const rows = await this.o.remote.pull();
    const count = (key: string, v: unknown) => {
      if (key === "cheatdev:hub:v1") return v && typeof v === "object" ? Object.keys((v as { solved?: object }).solved ?? {}).length : 0;
      return Array.isArray(v) ? v.length : v ? 1 : 0;
    };
    const parse = (raw: string | null) => { try { return raw === null ? null : JSON.parse(raw); } catch { return null; } };
    const summary = (get: (k: string) => unknown) => ({ solved: count("cheatdev:hub:v1", get("cheatdev:hub:v1")), favs: count("cheatdev:favs", get("cheatdev:favs")), essencial: count("cheatdev:essencial:v1", get("cheatdev:essencial:v1")) });
    const remote = new Map(rows.map((r) => [r.key, r.value]));
    return { local: summary((k) => parse(safeGet(this.o.storage, k))), remote: summary((k) => remote.get(k)) };
  }

  /* ---------- sincronizar ---------- */
  flush(): Promise<Report> {
    if (this.status === "disabled") return Promise.resolve({ ok: false, skipped: "disabled", wrote: [], pushed: [], notes: {}, conflicts: [] });
    if (this.status === "blocked") return Promise.resolve({ ok: false, skipped: "blocked", wrote: [], pushed: [], notes: {}, conflicts: [] });
    if (this.running) { this.again = true; return this.running; } // uma de cada vez; se pediram de novo, roda mais uma ao terminar
    // sincronizar agora já leva o que estava esperando o debounce ou a nova tentativa
    if (this.retryTimer !== null) { this.o.clearTimer(this.retryTimer); this.retryTimer = null; }
    if (this.debounceTimer !== null) { this.o.clearTimer(this.debounceTimer); this.debounceTimer = null; }
    this.running = this.run().finally(() => { this.running = null; });
    return this.running;
  }

  private async run(): Promise<Report> {
    this.set("syncing");
    const report: Report = { ok: true, wrote: [], pushed: [], notes: {}, conflicts: [] };
    try {
      const rows = new Map((await this.o.remote.pull()).map((r) => [r.key, r]));
      const now = this.o.now();
      const bases: Record<string, string> = {};
      const pushes: { key: string; value: Json; version: number }[] = [];
      for (const key of Object.keys(SYNC_KEYS)) {
        const row = rows.get(key) ?? null, m = this.meta.keys[key] ?? { base: null, changedAt: null }, local = safeGet(this.o.storage, key);
        const res = reconcile({ key, local, remote: row ? { value: row.value, version: row.version } : null, base: m.base, localAt: m.changedAt ?? (m.base === null ? 0 : now), remoteAt: row ? Date.parse(row.updated_at) || 0 : 0 });
        report.notes[key] = res.note;
        if (res.writeLocal !== undefined) {
          // um conflito de "última gravação vence" que sobrescreve algo local guarda uma cópia (a interface pode oferecer restaurar)
          if (SYNC_KEYS[key] === "lww" && local !== null && safeCanon(local) !== null && safeCanon(local) !== canon(JSON.parse(res.writeLocal))) {
            try { this.o.storage.setItem(CONFLICT_PREFIX + key, local); report.conflicts.push(key); } catch { /* sem espaço: segue */ }
          }
          this.o.storage.setItem(key, res.writeLocal);
          report.wrote.push(key);
        }
        if (res.push !== undefined) pushes.push({ key, value: res.push, version: SYNC_FORMAT });
        if (res.base !== undefined) bases[key] = res.base;
      }
      if (pushes.length) { await this.o.remote.push(pushes); report.pushed = pushes.map((p) => p.key); }
      for (const [key, base] of Object.entries(bases)) this.meta.keys[key] = { base, changedAt: null }; // só depois de o servidor aceitar
      this.meta.lastSyncAt = this.o.now();
      this.saveMeta();
      this.attempts = 0;
      this.set("idle");
      if (report.wrote.length) this.o.onLocalChange?.(report.wrote);
      this.o.onReport?.(report);
    } catch (e) {
      report.ok = false;
      report.error = e instanceof Error ? e.message : String(e);
      const fatal = !!e && typeof e === "object" && ("fatal" in e && (e as { fatal?: boolean }).fatal === true || [400, 401, 403].includes((e as { status?: number }).status ?? 0));
      const offline = !this.o.isOnline() || e instanceof TypeError || /failed to fetch|network|offline/i.test(report.error);
      this.set(offline ? "offline" : "error", report.error);
      if (!fatal) this.scheduleRetry(); // erro de autenticação ou de dados não melhora com nova tentativa
      this.o.onReport?.(report);
      return report;
    }
    if (this.again) { this.again = false; return this.run(); } // pediram outra rodada durante esta
    return report;
  }

  private scheduleRetry() {
    if (this.attempts >= this.o.maxAutoRetries) return; // para de insistir; volta quando o app chamar flush() (ex.: evento "online")
    const delay = this.o.backoffMs[Math.min(this.attempts, this.o.backoffMs.length - 1)];
    this.attempts++;
    this.retryTimer = this.o.setTimer(() => { this.retryTimer = null; void this.flush(); }, delay);
  }
}
