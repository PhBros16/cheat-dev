"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useAccount } from "./AccountProvider";
import PromptChoices from "./PromptChoices";

const NAMES: Record<string, { art: string; plain: string }> = {
  "cheatdev:lab:v1": { art: "o projeto do Lab", plain: "Projeto do Lab" },
  "cheatdev:sqllab:v1": { art: "o SQL Lab", plain: "SQL Lab" },
  "cheatdev:hub:wheel:v1": { art: "as opções da roleta de desafios", plain: "Opções da roleta de desafios" },
};
export const conflictName = (key: string) => NAMES[key] ?? { art: "um dado", plain: "Outro dado" };

/** Diálogo do primeiro login / troca de conta e aviso de conflito. Não ocupa espaço quando não há nada a mostrar. */
export default function AccountOverlays() {
  const a = useAccount();
  const ref = useRef<HTMLDialogElement>(null);
  const [dismissed, setDismissed] = useState(false);
  const open = !!a.prompt && !dismissed;

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal(); // <dialog> nativo: foco preso, Esc fecha
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <>
      {a.conflicts.length > 0 && (
        <div role="status" className="border-b border-border bg-warn-bg px-4 py-2 text-sm text-warn-fg sm:px-6">
          Você alterou {a.conflicts.map((k) => conflictName(k).art).join(", ")} em dois aparelhos ao mesmo tempo. Mantivemos a versão mais recente e guardamos a outra.{" "}
          <Link href="/conta" className="font-semibold underline">Ver na página Conta</Link>
        </div>
      )}
      <dialog ref={ref} aria-labelledby="account-prompt-title" onClose={() => setDismissed(true)} className="m-auto w-[min(92vw,34rem)] rounded-2xl border border-border bg-surface p-5 text-foreground backdrop:bg-black/50">
        {a.prompt && <PromptChoices prompt={a.prompt} headingId="account-prompt-title" />}
        <p className="mt-3 text-xs text-muted">Para decidir depois, feche esta janela: a escolha fica esperando na página <Link href="/conta" className="underline">Conta</Link> e nada é sincronizado até lá.</p>
      </dialog>
    </>
  );
}
