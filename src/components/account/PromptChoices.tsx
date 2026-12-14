"use client";

import type { Prompt } from "./AccountProvider";
import { useAccount } from "./AccountProvider";

const primary = "rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-on-accent hover:opacity-90";
const secondary = "rounded-lg border border-border bg-surface px-4 py-2 text-sm font-semibold text-foreground hover:border-muted";

const sum = (s: { solved: number; favs: number; essencial: number }) => `${s.solved} desafio${s.solved === 1 ? "" : "s"} resolvido${s.solved === 1 ? "" : "s"}, ${s.favs} favorito${s.favs === 1 ? "" : "s"} e ${s.essencial} passo${s.essencial === 1 ? "" : "s"} do Essencial`;

export function promptTitle(p: Prompt) { return p.kind === "first-login" ? "Encontramos progresso neste navegador" : "Este navegador tem dados de outra conta"; }

/** As escolhas do primeiro login e da troca de conta (usadas no diálogo e na página Conta). */
export default function PromptChoices({ prompt, headingId }: { prompt: Prompt; headingId?: string }) {
  const a = useAccount();
  return (
    <div>
      <h2 id={headingId} className="font-display text-lg font-bold text-foreground">{promptTitle(prompt)}</h2>
      {prompt.kind === "first-login" ? (
        <>
          <p className="mt-2 text-sm leading-relaxed text-muted">Neste navegador: <b className="text-foreground">{sum(prompt.local)}</b>. Na sua conta: <b className="text-foreground">{sum(prompt.remote)}</b>.</p>
          <p className="mt-2 text-sm leading-relaxed text-muted">Importar junta os dois: você <b className="text-foreground">não perde nada</b>. Nada foi enviado ainda.</p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" className={primary} onClick={() => a.resolvePrompt("import")}>Importar e juntar com a conta</button>
            <button type="button" className={secondary} onClick={() => a.resolvePrompt("discard-local")}>Usar só os dados da conta (apaga o progresso deste navegador)</button>
          </div>
        </>
      ) : (
        <>
          <p className="mt-2 text-sm leading-relaxed text-muted">Por privacidade, <b className="text-foreground">nada foi enviado</b> para esta conta. Você pode juntar esses dados com os desta conta ou descartá-los deste navegador.</p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" className={primary} onClick={() => a.resolvePrompt("merge")}>Juntar com esta conta</button>
            <button type="button" className={secondary} onClick={() => a.resolvePrompt("discard-local")}>Descartar os dados deste navegador</button>
          </div>
        </>
      )}
    </div>
  );
}
