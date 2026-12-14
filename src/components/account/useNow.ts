"use client";
import { useEffect, useState } from "react";

/** Relógio que atualiza a cada `ms` (para textos como "há 2 min" sem chamar Date.now() durante a renderização). */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(0);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = window.setTimeout(tick, 0);
    const id = window.setInterval(tick, ms);
    return () => { window.clearTimeout(first); window.clearInterval(id); };
  }, [ms]);
  return now;
}
