"use client";
// The register runs /pos in full screen all day and never reloads, so after a
// deploy it would keep printing labels and tickets with the old code. This
// polls the deploy id every 5 minutes and, once a new one is out, reloads the
// page the first time the register is idle (empty ticket, nothing waiting to
// be sent, main screen, 2 minutes untouched). Offline it just keeps trying.
import * as React from "react";
import { debeRecargar } from "@/lib/pos/actualizar";
import { posStore } from "./pos-store";

const CADA_MS = 5 * 60_000;
const REVISAR_MS = 30_000;

async function versionServidor(): Promise<string | null> {
  try {
    const r = await fetch("/api/version", { cache: "no-store" });
    if (!r.ok) return null;
    const j = (await r.json()) as { v?: unknown };
    return typeof j.v === "string" ? j.v : null;
  } catch {
    return null;
  }
}

export function usePosAutoUpdate(): void {
  React.useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    let cargada: string | null = null;
    let servidor: string | null = null;
    let ultimoToque = Date.now();
    const toque = () => {
      ultimoToque = Date.now();
    };
    const eventos = ["pointerdown", "keydown", "wheel"] as const;
    eventos.forEach((e) => window.addEventListener(e, toque, { passive: true }));

    const consultar = async () => {
      const v = await versionServidor();
      if (!v) return;
      if (cargada === null) cargada = v;
      else servidor = v;
    };
    const revisar = () => {
      const st = posStore.get();
      if (
        debeRecargar({
          cargada,
          servidor,
          carritoVacio: st.order.length === 0,
          outboxVacio: st.outbox.length === 0,
          enPantallaPrincipal: st.view === "sale" && !st.sheet,
          quietoMs: Date.now() - ultimoToque,
        })
      ) {
        window.location.reload();
      }
    };
    void consultar();
    const a = window.setInterval(() => void consultar(), CADA_MS);
    const b = window.setInterval(revisar, REVISAR_MS);
    return () => {
      window.clearInterval(a);
      window.clearInterval(b);
      eventos.forEach((e) => window.removeEventListener(e, toque));
    };
  }, []);
}
