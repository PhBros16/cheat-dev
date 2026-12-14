import type { Metadata } from "next";
import AccountPanel from "@/components/account/AccountPanel";

export const metadata: Metadata = { title: "Conta", description: "Entre (opcional) para sincronizar seu progresso entre aparelhos.", robots: { index: false, follow: false } };

export default function ContaPage() {
  return (
    <div className="mx-auto max-w-2xl px-4 py-10 sm:px-6">
      <h1 className="font-display text-3xl font-bold tracking-tight text-foreground">Conta</h1>
      <div className="mt-6"><AccountPanel /></div>
    </div>
  );
}
