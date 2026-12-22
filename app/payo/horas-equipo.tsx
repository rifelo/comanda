"use client";

import * as React from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { minutosEnCurso } from "@/lib/pagos/en-curso";
import type { HistorialHoras, PersonaHoras, SemanaHoras } from "@/lib/pagos/historial";
import { horasEquipo } from "./actions";

const CREMA = "#f9f7e8";
const PAPEL = "#fffdf2";
const CAFE = "#502b1c";
const AMARILLO = "#f1a900";

const cop = (n: number) => `${n < 0 ? "−" : ""}$${String(Math.abs(Math.round(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;
const horasTxt = (h: number) => `${String(Math.round(h * 100) / 100).replace(".", ",")} h`;
/** Marked time, one decimal: it is a reference, not what gets paid. */
const marcadasTxt = (h: number) => `${String(Math.round(h * 10) / 10).replace(".", ",")} h`;
const durTxt = (min: number) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}`);

/**
 * Admin's Payo home: the team's hours as they add up. The running turnos tick
 * with the phone's clock; every minute (and when coming back to the app) the
 * numbers are read again. Past weeks open to what each receipt paid.
 */
export function HorasEquipo({ inicial }: { inicial: HistorialHoras }) {
  const [h, setH] = React.useState(inicial);
  // null until mounted: the server's clock would not match the phone's.
  const [ahora, setAhora] = React.useState<number | null>(null);
  const [sinRed, setSinRed] = React.useState(false);

  React.useEffect(() => {
    let vivo = true;
    const leer = () => {
      if (document.visibilityState !== "visible") return;
      setAhora(Date.now());
      horasEquipo()
        .then((r) => {
          if (!vivo) return;
          if (r) setH(r);
          setSinRed(!r);
        })
        .catch(() => vivo && setSinRed(true));
    };
    const primero = setTimeout(() => setAhora(Date.now()), 0);
    const t = setInterval(leer, 60_000);
    document.addEventListener("visibilitychange", leer);
    return () => {
      vivo = false;
      clearTimeout(primero);
      clearInterval(t);
      document.removeEventListener("visibilitychange", leer);
    };
  }, []);

  const [actual, ...pasadas] = h.semanas;
  return (
    <>
      <section className="flex flex-col gap-2 mt-1" aria-label="Horas del equipo">
        <h2 className="m-0 font-slab text-[13px] leading-[17px] uppercase font-normal">Horas del equipo · esta semana</h2>
        <div className="rounded-[24px] border-2 border-[#502b1c] p-4 flex flex-col gap-1" style={{ background: PAPEL }}>
          <p className="m-0 text-[15px] leading-[21px]">{actual.texto}</p>
          <p className="m-0 font-slab text-[34px] leading-[40px] tabular-nums">{horasTxt(actual.horas)}</p>
          <p className="m-0 text-[15px] leading-[21px]">
            Van <b className="ui-money">{cop(actual.neto)}</b> por pagar el lunes
          </p>
          <div className="mt-2 flex flex-col">
            {actual.personas.length === 0 && <p className="m-0 text-[15px] leading-[21px]">Todavía nadie ha trabajado esta semana.</p>}
            {actual.personas.map((p) => (
              <Persona key={p.id} p={p} ahora={ahora} actual />
            ))}
          </div>
          <p className="m-0 mt-2 text-[13px] leading-[18px]">
            {sinRed ? "Sin conexión: estas son las últimas horas que se leyeron." : "Se actualiza cada minuto. Un turno en curso suma cuando la persona lo termina. Se pagan las horas del turno; las marcadas son para comparar."}
          </p>
        </div>
      </section>
      {pasadas.length > 0 && (
        <section className="flex flex-col gap-2 mt-1" aria-label="Semanas anteriores">
          <h2 className="m-0 font-slab text-[13px] leading-[17px] uppercase font-normal">Semanas anteriores</h2>
          {pasadas.map((s) => (
            <Pasada key={s.lunes} s={s} />
          ))}
        </section>
      )}
    </>
  );
}

function Pasada({ s }: { s: SemanaHoras }) {
  const [abierta, setAbierta] = React.useState(false);
  const faltan = s.personas.filter((p) => !p.pagado).length;
  return (
    <div className="rounded-[21px] border-2 border-[#502b1c] overflow-hidden" style={{ background: PAPEL }}>
      <button type="button" aria-expanded={abierta} onClick={() => setAbierta((v) => !v)} className="w-full text-left p-3.5 flex items-center gap-3">
        <span className="flex-1 min-w-0">
          <span className="block font-slab text-[16px] leading-[21px]">{s.texto}</span>
          <span className="block text-[15px] leading-[21px] tabular-nums">
            {horasTxt(s.horas)} · <span className="ui-money">{cop(s.neto)}</span>
          </span>
        </span>
        <Estado pagado={faltan === 0} texto={faltan === 0 ? "Pagada" : faltan === s.personas.length ? "Por pagar" : `Faltan ${faltan}`} />
        <ChevronDown size={20} className={cn("shrink-0 transition-transform", abierta && "rotate-180")} />
      </button>
      {abierta && (
        <div className="px-3.5 pb-3 flex flex-col">
          {s.personas.map((p) => (
            <Persona key={p.id} p={p} ahora={null} />
          ))}
        </div>
      )}
    </div>
  );
}

function Estado({ pagado, texto }: { pagado: boolean; texto: string }) {
  return (
    <span className="shrink-0 rounded-full border-2 border-[#502b1c] px-2.5 text-[13px] leading-6 font-bold" style={{ background: pagado ? CREMA : AMARILLO }}>
      {texto}
    </span>
  );
}

function Persona({ p, ahora, actual }: { p: PersonaHoras; ahora: number | null; actual?: boolean }) {
  const [abierta, setAbierta] = React.useState(false);
  return (
    <div className="border-t-2 border-[#502b1c]/15 first:border-t-0">
      <button type="button" aria-expanded={abierta} onClick={() => setAbierta((v) => !v)} className="w-full min-h-14 py-2 text-left flex items-center gap-3">
        <span className="flex-1 min-w-0">
          <span className="block text-[17px] leading-6 font-bold truncate">{p.nombre}</span>
          {p.enCurso.map((e) => (
            <span key={e.desdeMs + e.turno} className="flex items-center gap-1.5 text-[14px] leading-5">
              <span className="size-2.5 shrink-0 rounded-full border border-[#502b1c]" style={{ background: AMARILLO }} />
              {ahora === null ? `En turno: ${e.turno}` : ahora >= e.hastaMs ? `${e.turno}: ya acabó, falta que lo termine` : `${e.turno}: lleva ${durTxt(minutosEnCurso(e, ahora))} de ${horasTxt(e.horas)}`}
            </span>
          ))}
          {!actual && <span className="block text-[14px] leading-5">{p.pagado ? "Pagado" : "Por pagar"}</span>}
          {p.marcadas !== null && <span className="block text-[14px] leading-5 tabular-nums text-[#606060]">Marcó {marcadasTxt(p.marcadas)}</span>}
        </span>
        <span className="shrink-0 text-right tabular-nums">
          <span className="block font-slab text-[17px] leading-6">{horasTxt(p.horas)}</span>
          <span className="block text-[14px] leading-5 ui-money">{cop(p.neto)}</span>
        </span>
        <ChevronDown size={18} className={cn("shrink-0 transition-transform", abierta && "rotate-180")} />
      </button>
      {abierta && (
        <div className="pb-3 flex flex-col gap-1.5 text-[14px] leading-5">
          {p.turnos.length === 0 && <p className="m-0">Aún no ha terminado turnos esta semana.</p>}
          {p.turnos.map((t, i) => (
            <Linea key={i} a={`${t.dia} ${t.fecha.split(" ")[0]} · ${t.turno}`} b={t.horario} c={t.marca ? `${t.marca.texto}${t.marca.horas ? ` · ${marcadasTxt(t.marca.horas).replace(" ", "\u00a0")}` : ""}` : undefined} horas={horasTxt(t.horas)} monto={cop(t.monto)} />
          ))}
          {p.comision > 0 && <Linea a="Comisiones del equipo" b={actual ? "Cambia hasta el domingo" : undefined} monto={cop(p.comision)} />}
          {p.adelantos > 0 && <Linea a="Adelantos" monto={cop(-p.adelantos)} />}
          {p.comprobanteId && (
            <a href={`/api/pagos/comprobante/${p.comprobanteId}`} target="_blank" rel="noopener" className="mt-1 self-start inline-flex items-center rounded-full px-4 min-h-11 text-[15px] font-bold" style={{ background: CAFE, color: CREMA }}>
              Ver PDF
            </a>
          )}
        </div>
      )}
    </div>
  );
}

function Linea({ a, b, c, horas, monto }: { a: string; b?: string; c?: string; horas?: string; monto: string }) {
  return (
    <div className="flex items-start gap-3">
      <span className="flex-1 min-w-0">
        <span className="block">{a}</span>
        {b && <span className="block text-[13px] leading-[18px] text-[#606060]">{b}</span>}
        {c && <span className="block text-[13px] leading-[18px] text-[#606060]">{c}</span>}
      </span>
      {horas && <span className="shrink-0 tabular-nums">{horas}</span>}
      <span className="shrink-0 min-w-[84px] text-right whitespace-nowrap tabular-nums ui-money">{monto}</span>
    </div>
  );
}
