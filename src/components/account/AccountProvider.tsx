"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { authEnabled } from "@/lib/auth/config";
import { getSupabase } from "@/lib/auth/client";
import { CONFLICT_PREFIX, SyncEngine, type Summary, type SyncStatus } from "@/lib/sync/engine";
import { hookStorage } from "@/lib/sync/storageHook";
import { createSupabaseRemote, type DbClient } from "@/lib/sync/supabaseRemote";

export type AccountUser = { id: string; email: string | null };
export type Prompt = { kind: "first-login"; local: Summary; remote: Summary } | { kind: "account-switch" };
export type SyncView = { status: SyncStatus; lastSyncAt: number | null; error: string | null };
type Result = { ok: boolean; message: string };

export type Account = {
  enabled: boolean;
  ready: boolean;
  user: AccountUser | null;
  sync: SyncView;
  prompt: Prompt | null;
  conflicts: string[]; // chaves (ex.: "cheatdev:lab:v1") com uma cópia guardada da versão que perdeu
  signInWithEmail(email: string): Promise<Result>;
  signInWithProvider(provider: "google" | "github"): Promise<Result>;
  signOut(clearLocal: boolean): Promise<void>;
  deleteAccount(): Promise<Result>;
  syncNow(): Promise<void>;
  resolvePrompt(choice: "import" | "discard-local" | "merge"): void;
  restoreConflict(key: string): void;
  dismissConflict(key: string): void;
};

const idle: SyncView = { status: "disabled", lastSyncAt: null, error: null };
const noop = async () => ({ ok: false, message: "As contas não estão ativas neste site." });
const DISABLED: Account = { enabled: false, ready: true, user: null, sync: idle, prompt: null, conflicts: [], signInWithEmail: noop, signInWithProvider: noop, signOut: async () => {}, deleteAccount: noop, syncNow: async () => {}, resolvePrompt: () => {}, restoreConflict: () => {}, dismissConflict: () => {} };
const Ctx = createContext<Account>(DISABLED);
export const useAccount = () => useContext(Ctx);

const toUser = (s: Session | null): AccountUser | null => (s?.user ? { id: s.user.id, email: s.user.email ?? null } : null);
const same = (a: AccountUser | null, b: AccountUser | null) => a?.id === b?.id && a?.email === b?.email;

function friendly(error: { message: string; status?: number }): string {
  if (error.status === 429 || /rate limit|too many/i.test(error.message)) return "Muitas tentativas em pouco tempo. Espere alguns minutos e tente de novo.";
  if (/invalid.*email|email.*invalid|unable to validate email/i.test(error.message)) return "Esse e-mail não parece válido.";
  if (/failed to fetch|network/i.test(error.message)) return "Sem conexão com o servidor. Verifique sua internet e tente de novo.";
  return "Não foi possível concluir agora. Tente de novo em instantes.";
}

function scanConflicts(): string[] {
  try {
    const out: string[] = [];
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith(CONFLICT_PREFIX)) out.push(k.slice(CONFLICT_PREFIX.length)); }
    return out.sort();
  } catch { return []; }
}

export default function AccountProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AccountUser | null>(null);
  const [ready, setReady] = useState(!authEnabled);
  const [sync, setSync] = useState<SyncView>(idle);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [conflicts, setConflicts] = useState<string[]>([]);
  const engineRef = useRef<SyncEngine | null>(null);

  // sessão (o link mágico e o OAuth voltam por /auth/callback; aqui só acompanhamos o estado)
  useEffect(() => {
    const sb = getSupabase();
    if (!sb) return;
    let alive = true;
    sb.auth.getSession().then(({ data }) => { if (alive) { setUser((u) => (same(u, toUser(data.session)) ? u : toUser(data.session))); setReady(true); } });
    const { data: sub } = sb.auth.onAuthStateChange((_event, session) => { setUser((u) => (same(u, toUser(session)) ? u : toUser(session))); setReady(true); }); // só setState aqui (o supabase-js segura um lock)
    return () => { alive = false; sub.subscription.unsubscribe(); };
  }, []);

  // motor de sincronização: vive enquanto houver alguém logado
  const userId = user?.id ?? null;
  useEffect(() => {
    const sb = getSupabase();
    if (!sb || !userId) return;
    const ref: { engine?: SyncEngine } = {};
    const hook = hookStorage(window.localStorage, () => ref.engine?.notifyLocalChange());
    const engine = new SyncEngine({
      storage: hook.raw,
      remote: createSupabaseRemote(sb as unknown as DbClient, userId),
      onLocalChange: (keys) => keys.forEach((key) => window.dispatchEvent(new StorageEvent("storage", { key }))), // os stores já escutam este evento
      onReport: () => setConflicts(scanConflicts()),
    });
    ref.engine = engine;
    engineRef.current = engine;
    const off = engine.subscribe(() => setSync(engine.getState()));
    let alive = true;
    void Promise.resolve().then(() => { // fora do corpo do efeito: setState só em callback
      if (!alive) return;
      const info = engine.bind(userId);
      if (info.accountSwitch) setPrompt({ kind: "account-switch" });
      else if (info.firstLogin) {
        engine.hold(); // nada sobe nem desce antes de a pessoa decidir
        engine.inspect().then((s) => {
          if (!alive) return;
          if (s.local.solved + s.local.favs + s.local.essencial > 0) setPrompt({ kind: "first-login", local: s.local, remote: s.remote });
          else { engine.release(); void engine.flush(); }
        }).catch(() => { if (alive) { engine.release(); void engine.flush(); } });
      } else void engine.flush();
    });
    const online = () => void engine.flush();
    const visible = () => { if (document.visibilityState === "visible") void engine.flush(); };
    window.addEventListener("online", online);
    document.addEventListener("visibilitychange", visible);
    const timer = window.setInterval(visible, 5 * 60 * 1000);
    return () => {
      window.removeEventListener("online", online); document.removeEventListener("visibilitychange", visible); window.clearInterval(timer);
      alive = false; off(); engine.stop(); hook.unhook(); engineRef.current = null; setPrompt(null);
    };
  }, [userId]);

  const refreshConflicts = useCallback(() => setConflicts(scanConflicts()), []);

  const value = useMemo<Account>(() => {
    if (!authEnabled) return DISABLED;
    const origin = () => window.location.origin;
    return {
      enabled: true, ready, user, sync, prompt, conflicts,
      async signInWithEmail(email) {
        const sb = getSupabase(); if (!sb) return noop();
        const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: `${origin()}/auth/callback`, shouldCreateUser: true } });
        return error ? { ok: false, message: friendly(error) } : { ok: true, message: `Enviamos um link de acesso para ${email}. Abra-o neste mesmo navegador.` };
      },
      async signInWithProvider(provider) {
        const sb = getSupabase(); if (!sb) return noop();
        const { error } = await sb.auth.signInWithOAuth({ provider, options: { redirectTo: `${origin()}/auth/callback` } });
        return error ? { ok: false, message: friendly(error) } : { ok: true, message: "Redirecionando…" };
      },
      async signOut(clearLocal) {
        engineRef.current?.unbind({ clearLocal });
        await getSupabase()?.auth.signOut({ scope: "local" });
        refreshConflicts();
      },
      async deleteAccount() {
        const sb = getSupabase(); if (!sb) return noop();
        const { error } = await sb.rpc("delete_my_account");
        if (error) return { ok: false, message: "Não foi possível excluir agora. Tente de novo; seus dados continuam intactos." };
        engineRef.current?.unbind({ clearLocal: false }); // a conta e os dados na nuvem somem; o que está neste aparelho fica
        await sb.auth.signOut({ scope: "local" }).catch(() => undefined);
        return { ok: true, message: "Conta excluída. Os dados deste navegador foram mantidos." };
      },
      async syncNow() { await engineRef.current?.flush(); },
      resolvePrompt(choice) {
        const e = engineRef.current; if (!e) return;
        if (choice === "discard-local") { if (prompt?.kind === "account-switch") e.resolveAccountSwitch("discard-local"); else { e.discardLocal(); e.release(); } }
        else if (prompt?.kind === "account-switch") e.resolveAccountSwitch("merge");
        else e.release();
        setPrompt(null);
        void e.flush();
      },
      restoreConflict(key) {
        try { const copy = localStorage.getItem(CONFLICT_PREFIX + key); if (copy !== null) { localStorage.setItem(key, copy); localStorage.removeItem(CONFLICT_PREFIX + key); window.dispatchEvent(new StorageEvent("storage", { key })); } } catch { /* sem espaço */ }
        refreshConflicts();
      },
      dismissConflict(key) { try { localStorage.removeItem(CONFLICT_PREFIX + key); } catch { /* ignora */ } refreshConflicts(); },
    };
  }, [ready, user, sync, prompt, conflicts, refreshConflicts]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
