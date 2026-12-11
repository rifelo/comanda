/**
 * Automatic backup close of turnos (pure; unit-tested in cierre-auto.test.ts).
 * A turno nobody handed over closes by itself an hour after its end, in the
 * name of whoever there is evidence worked it — so it still counts for their
 * pay — and is marked «cierre automático» for the owner. Task lists
 * («Mise en place», «Regar las plantas»…) don't pay: they close at the end of
 * the day with nobody's name.
 */

/** How long after the end a turno waits for «Entregar el turno». */
export const CIERRE_AUTO_MIN = 60;
/** Nothing older closes by itself: past turnos need the owner's OK. */
export const CIERRE_AUTO_DESDE = "2026-12-08";

const minutos = (hhmm: string) => {
  const [h, m] = hhmm.slice(0, 5).split(":").map(Number);
  return h * 60 + (m || 0);
};

/** Minutes from midnight of `date` to the turno's end (past midnight when fin ≤ inicio). */
export function finMinutos(inicio: string, fin: string): number {
  const f = minutos(fin);
  return f <= minutos(inicio) ? f + 24 * 60 : f;
}

export interface TurnoAbierto {
  date: string;
  inicio: string;
  fin: string;
  nombre: string;
  /** checklist_templates.cuenta_pago — false = a task list. */
  cuentaPago: boolean;
  /** Holds the drawer (mig 0115). Undefined on old callers → the «auxiliar» name rule. */
  manejaCaja?: boolean;
  openedBy: string | null;
  /** Who counted the arqueo of this turno, if any. */
  contoArqueo: string | null;
  /** The person scheduled on it, when they marked «Llegué» today. */
  llegoAsignado: string | null;
}

export type Decision = { cerrar: false } | { cerrar: true; by: string | null };

/**
 * `hoy` is today in the sede, `ahoraMin` minutes since its midnight.
 * Paid turnos close at fin + CIERRE_AUTO_MIN with the person who counted the
 * arqueo, else who opened it, else the scheduled person who arrived; with no
 * evidence of anyone they stay open for the owner. Task lists close the day after.
 */
export function decidirCierre(t: TurnoAbierto, hoy: string, ahoraMin: number): Decision {
  if (t.date < CIERRE_AUTO_DESDE) return { cerrar: false };
  if (!t.cuentaPago) return t.date < hoy ? { cerrar: true, by: t.openedBy } : { cerrar: false };
  const dias = t.date < hoy ? Math.round((Date.parse(hoy) - Date.parse(t.date)) / 86_400_000) : 0;
  const pasaron = dias * 24 * 60 + ahoraMin - finMinutos(t.inicio, t.fin);
  if (pasaron < CIERRE_AUTO_MIN) return { cerrar: false };
  const caja = t.manejaCaja ?? !/auxiliar/i.test(t.nombre);
  const by = caja ? t.contoArqueo ?? t.openedBy ?? t.llegoAsignado : t.openedBy ?? t.llegoAsignado;
  return by ? { cerrar: true, by } : { cerrar: false };
}

/** Minutes past the end of a paid turno still open (negative = not yet), for the reminder. */
export function minutosVencido(t: Pick<TurnoAbierto, "date" | "inicio" | "fin">, hoy: string, ahoraMin: number): number {
  const dias = t.date < hoy ? Math.round((Date.parse(hoy) - Date.parse(t.date)) / 86_400_000) : 0;
  return dias * 24 * 60 + ahoraMin - finMinutos(t.inicio, t.fin);
}
