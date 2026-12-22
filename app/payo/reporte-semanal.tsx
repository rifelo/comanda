"use client";

import * as React from "react";
import { ChevronDown, Download, Loader2, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import type { ReportesPayo } from "./panel";

const CREMA = "#f9f7e8";
const PAPEL = "#fffdf2";
const CAFE = "#502b1c";
const AMARILLO = "#f1a900";
const url = (lunes: string) => `/api/reportes/semanal?semana=${lunes}`;

/** Admin's Payo home: the team's weekly report, ready every Monday to download and share. */
export function ReporteSemanal({ inicial }: { inicial: ReportesPayo }) {
  const [lista, setLista] = React.useState(inicial.lista);
  const [estado, setEstado] = React.useState<"listo" | "generando" | "hecho">("listo");
  const [error, setError] = React.useState<string | null>(null);
  const [abierta, setAbierta] = React.useState(false);

  // The week that just ended goes first, even when its report isn't there yet.
  const ultimo = lista.find((r) => r.lunes === inicial.ultima.lunes) ?? null;
  const pasados = lista.filter((r) => r.lunes !== inicial.ultima.lunes);
  const generando = estado === "generando";

  const generar = async () => {
    setEstado("generando");
    setError(null);
    try {
      const res = await fetch(url(inicial.ultima.lunes), { method: "POST" });
      const j = (await res.json().catch(() => null)) as { reporte?: ReportesPayo["lista"][number]; error?: string } | null;
      if (!res.ok || !j?.reporte) throw new Error(j?.error ?? "No se pudo generar el reporte.");
      const nuevo = j.reporte;
      setLista((l) => [nuevo, ...l.filter((r) => r.lunes !== nuevo.lunes)]);
      setEstado("hecho");
    } catch (e) {
      setError(e instanceof TypeError ? "Sin conexión. Intenta otra vez." : (e as Error).message);
      setEstado("listo");
    }
  };

  return (
    <section aria-label="Reporte de la semana" className="rounded-[24px] border-2 border-[#502b1c] p-4 flex flex-col gap-3" style={{ background: PAPEL, color: CAFE }}>
      <div>
        <h2 className="m-0 font-slab text-[18px] leading-6 font-normal">Reporte de la semana</h2>
        <p className="m-0 text-base">{inicial.ultima.semana}</p>
      </div>
      {ultimo ? (
        <a href={url(ultimo.lunes)} className="min-h-12 rounded-full border-2 border-[#502b1c] px-5 flex items-center justify-center gap-2 text-[17px] font-bold no-underline" style={{ background: AMARILLO, color: CAFE }}>
          <Download size={20} /> Descargar PDF
        </a>
      ) : (
        <p className="m-0 text-base">Todavía no está listo. Sale solo cada lunes en la mañana.</p>
      )}
      <button
        type="button"
        onClick={() => void generar()}
        disabled={generando}
        className="min-h-12 rounded-full border-2 border-[#502b1c] px-5 flex items-center justify-center gap-2 text-base font-bold disabled:opacity-60"
        style={{ background: ultimo ? CREMA : AMARILLO }}
      >
        {generando ? <Loader2 size={18} className="animate-spin" /> : <RefreshCw size={18} />}
        {generando ? "Generando, tarda un minuto…" : ultimo ? "Volver a generar" : "Generar ahora"}
      </button>
      <p role="status" className={cn("m-0 text-[15px]", !error && estado !== "hecho" && "sr-only")}>
        {error ?? (estado === "hecho" ? "Listo, ya tiene las cifras de ahora." : "")}
      </p>
      {pasados.length > 0 && (
        <div className="border-t-2 border-[#502b1c]/15 pt-1">
          <button type="button" aria-expanded={abierta} onClick={() => setAbierta((v) => !v)} className="w-full min-h-12 flex items-center justify-between text-left text-base font-bold">
            Reportes anteriores
            <ChevronDown size={20} className={cn("shrink-0 transition-transform", abierta && "rotate-180")} />
          </button>
          {abierta &&
            pasados.map((r) => (
              <a key={r.lunes} href={url(r.lunes)} className="min-h-12 flex items-center justify-between gap-3 text-base" style={{ color: CAFE }}>
                {r.semana}
                <Download size={18} className="shrink-0" aria-label="Descargar" />
              </a>
            ))}
        </div>
      )}
    </section>
  );
}
