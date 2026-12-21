/**
 * Live hours of a turno still open («Horas del equipo» in Payo). Pay counts the
 * schedule, not the clock, so the time runs from the scheduled start (or from
 * the arrival when the person came late) and stops at the scheduled end.
 * Pure: the phone calls it every minute with its own clock.
 */
export type EnCurso = { turno: string; desdeMs: number; hastaMs: number; /** Hours it will pay when handed over. */ horas: number };

/** Colombia is UTC-5 all year. */
const ms = (fecha: string, hora: string) => Date.parse(`${fecha}T${hora.slice(0, 5)}:00-05:00`);

export function enCurso(t: { fecha: string; nombre: string; inicio: string; fin: string; abiertoAt: string | null }, horas: number): EnCurso {
  const inicio = ms(t.fecha, t.inicio);
  let fin = ms(t.fecha, t.fin);
  if (fin <= inicio) fin += 24 * 3600_000;
  const llego = t.abiertoAt ? Date.parse(t.abiertoAt) : inicio;
  return { turno: t.nombre, desdeMs: Math.min(Math.max(inicio, llego), fin), hastaMs: fin, horas };
}

/** Minutes worked so far, between 0 and the end of the turno. */
export function minutosEnCurso(e: Pick<EnCurso, "desdeMs" | "hastaMs">, ahoraMs: number): number {
  return Math.max(0, Math.floor((Math.min(ahoraMs, e.hastaMs) - e.desdeMs) / 60_000));
}
