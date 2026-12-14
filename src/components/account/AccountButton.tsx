"use client";

import Link from "next/link";
import { useAccount } from "./AccountProvider";
import { describeStatus } from "@/lib/sync/status";
import { useNow } from "./useNow";

const dot = { ok: "bg-ok-fg", info: "bg-info-fg", warn: "bg-warn-fg", err: "bg-err-fg" } as const;

/** Botão da barra do topo. Some por completo quando as contas não estão ativas (variáveis de ambiente ausentes). */
export default function AccountButton() {
  const a = useAccount();
  const now = useNow();
  if (!a.enabled || !a.ready) return null;
  const base = "flex h-9 shrink-0 items-center gap-2 rounded-lg border border-border px-2.5 text-sm font-medium text-foreground hover:border-muted";
  if (!a.user) {
    return (
      <Link href="/conta" className={base} aria-label="Entrar na conta (opcional)">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="8" r="4" stroke="currentColor" strokeWidth="2" /><path d="M4 21c1.2-4 4.2-6 8-6s6.8 2 8 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
        <span className="hidden sm:inline">Entrar</span>
      </Link>
    );
  }
  const st = describeStatus(a.sync.status, a.sync.lastSyncAt, now);
  const initial = (a.user.email ?? "?").charAt(0).toUpperCase();
  return (
    <Link href="/conta" className={base} aria-label={`Minha conta. ${st.label}`} title={st.label}>
      <span className="relative grid h-6 w-6 place-items-center rounded-full bg-accent text-xs font-bold text-on-accent" aria-hidden="true">
        {initial}
        <span className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-background ${dot[st.tone]}`} />
      </span>
      <span className="hidden sm:inline">Conta</span>
    </Link>
  );
}
