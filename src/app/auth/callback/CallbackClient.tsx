"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { authEnabled } from "@/lib/auth/config";
import { getSupabase } from "@/lib/auth/client";

// o React em desenvolvimento roda o efeito duas vezes; o código do link só pode ser trocado uma vez
const inflight = new Map<string, ReturnType<SupabaseClient["auth"]["exchangeCodeForSession"]>>();

function explain(message: string): string {
  if (/code verifier|verifier/i.test(message)) return "Abra o link de acesso no mesmo navegador em que você o pediu. Em outro navegador ou aparelho ele não funciona.";
  if (/expired|invalid|already|not found/i.test(message)) return "Esse link expirou ou já foi usado. Peça um novo na página Conta.";
  return "Não foi possível concluir o acesso. Tente pedir um novo link.";
}

export default function CallbackClient() {
  const params = useSearchParams();
  const router = useRouter();
  const [failure, setFailure] = useState<string | null>(null);
  const code = params.get("code");
  const urlError = params.get("error_description") ?? params.get("error");

  useEffect(() => {
    const sb = getSupabase();
    if (!sb || !code || urlError) return;
    let alive = true;
    let p = inflight.get(code);
    if (!p) { p = sb.auth.exchangeCodeForSession(code); inflight.set(code, p); }
    p.then(({ error }) => { if (!alive) return; if (error) setFailure(explain(error.message)); else router.replace("/conta"); });
    return () => { alive = false; };
  }, [code, urlError, router]);

  const problem = !authEnabled ? "As contas não estão ativas neste site." : urlError ? "O provedor de login recusou o acesso. Tente de novo." : !code ? "Link de acesso inválido." : failure;
  return (
    <div className="mx-auto max-w-md px-4 py-24 text-center">
      {problem ? (
        <>
          <h1 className="font-display text-2xl font-bold text-foreground">Não deu para entrar</h1>
          <p role="alert" className="mt-3 text-sm leading-relaxed text-muted">{problem}</p>
          <p className="mt-6"><Link href="/conta" className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-on-accent">Voltar para a página Conta</Link></p>
        </>
      ) : (
        <p role="status" className="text-sm text-muted">Entrando…</p>
      )}
    </div>
  );
}
