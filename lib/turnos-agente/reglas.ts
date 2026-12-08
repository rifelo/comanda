/**
 * Payo: pure rules for the weekly schedule and cover requests. No DB here,
 * so the same logic is unit-tested and used by the server and the agent.
 * Dates are local "YYYY-MM-DD", times "HH:MM[:SS]", weeks start Monday
 * (dia_idx 0 = Monday), like weekly_assignments.
 */

export type Plantilla = { id: string; nombre: string; inicio: string; fin: string };

/** One cell of the schedule: a turno on a date and who works it (null = nobody yet). */
export type Celda = {
  fecha: string;
  weekStart: string;
  diaIdx: number;
  templateId: string;
  turno: string;
  inicio: string;
  fin: string;
  personaId: string | null;
  persona: string | null;
};

export type Persona = { id: string; nombre: string };

export function addDays(yyyyMMdd: string, n: number): string {
  const [y, m, d] = yyyyMMdd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Monday of the week and 0 = Monday … 6 = Sunday. */
export function semanaDe(yyyyMMdd: string): { weekStart: string; diaIdx: number } {
  const [y, m, d] = yyyyMMdd.split("-").map(Number);
  const diaIdx = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
  return { weekStart: addDays(yyyyMMdd, -diaIdx), diaIdx };
}

const minutos = (t: string) => {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + (m || 0);
};

/** [start, end) in minutes since the epoch day of `fecha`; a fin ≤ inicio runs past midnight. */
export function rango(fecha: string, inicio: string, fin: string): [number, number] {
  const [y, m, d] = fecha.split("-").map(Number);
  const base = Date.UTC(y, m - 1, d) / 60000;
  const a = base + minutos(inicio);
  let b = base + minutos(fin);
  if (b <= a) b += 24 * 60;
  return [a, b];
}

export function seCruzan(x: { fecha: string; inicio: string; fin: string }, y: { fecha: string; inicio: string; fin: string }): boolean {
  const [a1, b1] = rango(x.fecha, x.inicio, x.fin);
  const [a2, b2] = rango(y.fecha, y.inicio, y.fin);
  return a1 < b2 && a2 < b1;
}

/** True once the turno has started (hoy/ahora are the sede's local date and "HH:MM"). */
export function yaEmpezo(celda: { fecha: string; inicio: string }, hoy: string, ahora: string): boolean {
  if (celda.fecha !== hoy) return celda.fecha < hoy;
  return celda.inicio.slice(0, 5) <= ahora;
}

/** Why `personaId` can't cover `celda`, or null when they can. */
export function porQueNoPuede(celdas: ReadonlyArray<Celda>, celda: Celda, personaId: string): string | null {
  if (celda.personaId === personaId) return "Ese turno ya es tuyo.";
  const choca = celdas.find(
    (c) => c.personaId === personaId && !(c.templateId === celda.templateId && c.fecha === celda.fecha) && seCruzan(c, celda),
  );
  return choca ? `Ese día ya tienes ${choca.turno} (${choca.inicio.slice(0, 5)}–${choca.fin.slice(0, 5)}), se cruza.` : null;
}

/** Teammates who could cover `celda`: not on it and not on an overlapping turno. */
export function disponibles(celdas: ReadonlyArray<Celda>, celda: Celda, equipo: ReadonlyArray<Persona>): Persona[] {
  return equipo.filter((p) => porQueNoPuede(celdas, celda, p.id) === null);
}

/** «Lun 8», «Sáb 13» — short day for tables (deterministic). */
const DIAS_CORTOS = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
export function diaCorto(fecha: string): string {
  const [y, m, d] = fecha.split("-").map(Number);
  return `${DIAS_CORTOS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d}`;
}
