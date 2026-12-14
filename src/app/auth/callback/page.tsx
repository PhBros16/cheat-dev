import type { Metadata } from "next";
import { Suspense } from "react";
import CallbackClient from "./CallbackClient";

export const metadata: Metadata = { title: "Entrando…", robots: { index: false, follow: false } };

export default function CallbackPage() {
  return (
    <Suspense fallback={<p role="status" className="px-4 py-24 text-center text-sm text-muted">Entrando…</p>}>
      <CallbackClient />
    </Suspense>
  );
}
