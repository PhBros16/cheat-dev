import type { SyncStatus } from "./engine";

export function timeAgo(then: number | null, now: number): string {
  if (then === null) return "ainda não sincronizou";
  const s = Math.max(0, Math.round((now - then) / 1000));
  if (s < 10) return "agora há pouco";
  if (s < 60) return `há ${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `há ${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `há ${h} h`;
  return `há ${Math.round(h / 24)} d`;
}

export type Tone = "ok" | "info" | "warn" | "err";
/** Texto e tom do indicador de sincronização (curto, sem jargão). */
export function describeStatus(status: SyncStatus, lastSyncAt: number | null, now: number): { label: string; tone: Tone } {
  switch (status) {
    case "idle": return { label: lastSyncAt === null ? "Pronto para sincronizar" : `Sincronizado ${timeAgo(lastSyncAt, now)}`, tone: "ok" };
    case "syncing": return { label: "Sincronizando…", tone: "info" };
    case "offline": return { label: "Sem conexão: seus dados estão salvos aqui e vão subir quando voltar", tone: "warn" };
    case "error": return { label: "Não foi possível sincronizar (seus dados continuam salvos neste aparelho)", tone: "err" };
    case "blocked": return { label: "Aguardando a sua escolha", tone: "warn" };
    default: return { label: "Sincronização pausada", tone: "info" };
  }
}
