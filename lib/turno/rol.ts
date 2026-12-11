/**
 * What a turno is for (pure, unit-tested in rol.test.ts).
 *
 * · `esLocal` — the sede's own task list (checklist_templates.tipo = 'local',
 *   mig 0115): its daily instance is the «jornada», never a person's turno.
 * · `manejaCaja` — the turno answers for the drawer (arqueo, relevo, base).
 *   Uses checklist_templates.maneja_caja when the row has it; older rows fall
 *   back to the rule it replaced: not «auxiliar» and at least 2 h long.
 */

export type TurnoLike = {
  tipo?: string | null;
  maneja_caja?: boolean | null;
  manejaCaja?: boolean | null;
  name?: string | null;
  nombre?: string | null;
  template_name?: string | null;
  inicio?: string | null;
  fin?: string | null;
};

/** Under this a turno is a task slot, not a shift at the register (legacy rule). */
export const TURNO_CAJA_MIN_HORAS = 2;

const minutos = (hhmm: string) => {
  const [h, m] = hhmm.slice(0, 5).split(":").map(Number);
  return h * 60 + (m || 0);
};

/** «06:30»–«07:30» → short. Unknown times count as a real turno. */
export function esCorto(t: { inicio?: string | null; fin?: string | null }): boolean {
  if (!t.inicio || !t.fin) return false;
  let d = minutos(t.fin) - minutos(t.inicio);
  if (d <= 0) d += 24 * 60;
  return d < TURNO_CAJA_MIN_HORAS * 60;
}

export function esLocal(t: TurnoLike): boolean {
  return t.tipo === "local";
}

export function manejaCaja(t: TurnoLike): boolean {
  if (esLocal(t)) return false;
  const v = t.maneja_caja ?? t.manejaCaja;
  if (typeof v === "boolean") return v;
  const nombre = t.nombre ?? t.name ?? t.template_name ?? "";
  return !/auxiliar/i.test(nombre) && !esCorto(t);
}
