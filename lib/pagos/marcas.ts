import { horaTxt } from "./comprobante";

/**
 * What a person marked on the tablet for one turno: arrival, exit and the time
 * between them. Shown next to the paid hours in «Horas del equipo»; pay still
 * counts the turno's schedule. Pure.
 */
export type Marca = { texto: string; /** null = the marks don't give a usable time. */ horas: number | null };

/** Longer than this is a turno somebody forgot to close, not time worked. */
const MAX_HORAS = 16;

/** "HH:MM" in Colombia (UTC-5 all year). */
const hhmm = (ms: number) => new Date(ms - 5 * 3600_000).toISOString().slice(11, 16);

export function marcaDe(t: { abierto: string | null; cerrado: string | null; auto: boolean }): Marca {
  const a = t.abierto ? Date.parse(t.abierto) : NaN;
  const c = t.cerrado ? Date.parse(t.cerrado) : NaN;
  // The automatic close of a turno nobody started opens and closes it at the same moment.
  if (Number.isNaN(a) || (t.auto && c - a < 60_000)) return { texto: "No marcó llegada", horas: 0 };
  if (Number.isNaN(c) || c < a) return { texto: `Llegó ${horaTxt(hhmm(a))}`, horas: null };
  const horas = (c - a) / 3600_000;
  if (horas > MAX_HORAS) return { texto: `Llegó ${horaTxt(hhmm(a))} · salida sin marcar a tiempo`, horas: null };
  return { texto: `Marcó ${horaTxt(hhmm(a))} – ${horaTxt(hhmm(c))}${t.auto ? " (salida automática)" : ""}`, horas };
}

/** Total marked hours, or null when some turno has no usable marks (a partial sum would mislead). */
export function horasMarcadas(marcas: ReadonlyArray<Marca | null>): number | null {
  if (!marcas.length) return null;
  let s = 0;
  for (const m of marcas) {
    if (!m || m.horas === null) return null;
    s += m.horas;
  }
  return Math.round(s * 100) / 100;
}
