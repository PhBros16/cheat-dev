"use client";

import Link from "next/link";
import { useState } from "react";
import { useAccount } from "./AccountProvider";
import { conflictName } from "./AccountOverlays";
import PromptChoices from "./PromptChoices";
import { describeStatus } from "@/lib/sync/status";
import { useNow } from "./useNow";

const card = "rounded-2xl border border-border bg-surface p-5";
const primary = "rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-on-accent hover:opacity-90 disabled:opacity-60";
const secondary = "rounded-lg border border-border bg-surface px-4 py-2 text-sm font-semibold text-foreground hover:border-muted disabled:opacity-60";
const tone = { ok: "bg-ok-bg text-ok-fg", info: "bg-info-bg text-info-fg", warn: "bg-warn-bg text-warn-fg", err: "bg-err-bg text-err-fg" } as const;

function SignIn() {
  const a = useAccount();
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const run = async (fn: () => Promise<{ ok: boolean; message: string }>) => { setBusy(true); setMsg(null); const r = await fn(); setMsg({ ok: r.ok, text: r.message }); setBusy(false); };
  return (
    <div className="space-y-4">
      <section className={card} aria-labelledby="conta-entrar">
        <h2 id="conta-entrar" className="font-display text-lg font-bold text-foreground">Entrar (opcional)</h2>
        <p className="mt-2 text-sm leading-relaxed text-muted">O cheat/dev <b className="text-foreground">funciona sem conta</b>. Entrando, seu progresso nos desafios, favoritos, passos do Essencial e projetos do Lab ficam sincronizados entre os seus aparelhos, e você não perde nada ao trocar de navegador.</p>
        <form className="mt-4" onSubmit={(e) => { e.preventDefault(); void run(() => a.signInWithEmail(email.trim())); }}>
          <label htmlFor="conta-email" className="text-sm font-semibold text-foreground">E-mail</label>
          <div className="mt-1 flex flex-wrap gap-2">
            <input id="conta-email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="voce@exemplo.com" className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted" />
            <button type="submit" disabled={busy} className={primary}>Enviar link de acesso</button>
          </div>
          <p className="mt-2 text-xs text-muted">Sem senha: você recebe um link por e-mail. Abra-o <b>neste mesmo navegador</b>.</p>
        </form>
        <div className="my-4 flex items-center gap-3 text-xs text-muted" aria-hidden="true"><span className="h-px flex-1 bg-border" />ou<span className="h-px flex-1 bg-border" /></div>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy} className={secondary} onClick={() => void run(() => a.signInWithProvider("google"))}>Entrar com Google</button>
          <button type="button" disabled={busy} className={secondary} onClick={() => void run(() => a.signInWithProvider("github"))}>Entrar com GitHub</button>
        </div>
        {msg && <p role="status" className={`mt-4 rounded-lg p-3 text-sm ${msg.ok ? tone.ok : tone.err}`}>{msg.text}</p>}
      </section>
      <p className="text-xs leading-relaxed text-muted">Guardamos apenas o seu e-mail e os dados listados acima. Você pode excluir a conta e tudo o que foi guardado, a qualquer momento, nesta página.</p>
    </div>
  );
}

function Signed() {
  const a = useAccount();
  const now = useNow();
  const [clearLocal, setClearLocal] = useState(false);
  const [confirm, setConfirm] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const st = describeStatus(a.sync.status, a.sync.lastSyncAt, now);
  return (
    <div className="space-y-4">
      <section className={card} aria-labelledby="conta-status">
        <h2 id="conta-status" className="font-display text-lg font-bold text-foreground">Sua conta</h2>
        <p className="mt-1 text-sm text-muted">Conectado como <b className="text-foreground">{a.user?.email ?? "sua conta"}</b></p>
        <p role="status" aria-live="polite" className={`mt-3 rounded-lg p-3 text-sm ${tone[st.tone]}`} data-testid="sync-status">{st.label}</p>
        <div className="mt-3"><button type="button" className={secondary} onClick={() => void a.syncNow()} disabled={a.sync.status === "syncing" || a.sync.status === "blocked"}>Sincronizar agora</button></div>
      </section>

      {a.prompt && <section className={`${card} border-accent`} aria-label="Escolha pendente"><PromptChoices prompt={a.prompt} /></section>}

      {a.conflicts.length > 0 && (
        <section className={card} aria-labelledby="conta-conflitos">
          <h2 id="conta-conflitos" className="font-display text-lg font-bold text-foreground">Versões guardadas</h2>
          <p className="mt-1 text-sm text-muted">Quando duas versões do mesmo dado se encontram, mantemos a mais recente e guardamos a outra para você.</p>
          <ul className="mt-3 space-y-2">
            {a.conflicts.map((k) => (
              <li key={k} className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-3 text-sm">
                <span className="flex-1 text-foreground">Outra versão: {conflictName(k).plain}</span>
                <button type="button" className={secondary} onClick={() => a.restoreConflict(k)}>Restaurar esta versão</button>
                <button type="button" className={secondary} onClick={() => a.dismissConflict(k)}>Descartar</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className={card} aria-labelledby="conta-sair">
        <h2 id="conta-sair" className="font-display text-lg font-bold text-foreground">Sair</h2>
        <label className="mt-2 flex items-start gap-2 text-sm text-muted"><input type="checkbox" checked={clearLocal} onChange={(e) => setClearLocal(e.target.checked)} className="mt-1" /> <span>Apagar os dados deste aparelho ao sair <span className="text-xs">(recomendado em computador compartilhado; os dados da conta continuam guardados)</span></span></label>
        <div className="mt-3"><button type="button" className={secondary} onClick={() => void a.signOut(clearLocal)}>Sair da conta</button></div>
      </section>

      <section className={card} aria-labelledby="conta-excluir">
        <h2 id="conta-excluir" className="font-display text-lg font-bold text-foreground">Excluir conta</h2>
        <p className="mt-1 text-sm leading-relaxed text-muted">Apaga a conta e <b className="text-foreground">todos os dados guardados na nuvem</b>. Não dá para desfazer. Os dados que estão neste navegador permanecem.</p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <label htmlFor="conta-confirma" className="text-sm text-foreground">Digite <b>EXCLUIR</b> para confirmar</label>
          <input id="conta-confirma" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" className="w-32 rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground" />
          <button type="button" disabled={confirm !== "EXCLUIR"} className="rounded-lg bg-err-bg px-4 py-2 text-sm font-semibold text-err-fg hover:opacity-90 disabled:opacity-50" onClick={async () => { const r = await a.deleteAccount(); setMsg({ ok: r.ok, text: r.message }); }}>Excluir minha conta</button>
        </div>
        {msg && <p role="status" className={`mt-3 rounded-lg p-3 text-sm ${msg.ok ? tone.ok : tone.err}`}>{msg.text}</p>}
      </section>
    </div>
  );
}

export default function AccountPanel() {
  const a = useAccount();
  if (!a.enabled) {
    return <p className={`${card} text-sm leading-relaxed text-muted`}>As contas ainda não estão disponíveis neste site. Seus dados continuam sendo guardados <b className="text-foreground">neste navegador</b>; use <Link href="/" className="underline">o backup</Link> para levá-los a outro aparelho.</p>;
  }
  if (!a.ready) return <p className="text-sm text-muted" role="status">Carregando…</p>;
  return a.user ? <Signed /> : <SignIn />;
}
