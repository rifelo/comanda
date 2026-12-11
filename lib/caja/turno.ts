import type { CajaCierre } from "@/lib/types";
import type { CajaInstance } from "./cierres";

import { esCorto, manejaCaja, type TurnoLike } from "@/lib/turno/rol";

export { TURNO_CAJA_MIN_HORAS } from "@/lib/turno/rol";
const minutos = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + (m || 0);
};
/** «06:30»–«07:30» → short. Unknown times count as a real turno. */
export const esTurnoCorto = (i: { inicio?: string; fin?: string }): boolean => esCorto(i);

/**
 * The turno whose drawer the Caja screen is about (pure).
 *  · `preferId` — the turno the person is on, chosen by the team app with
 *    lib/turno/hoy `turnoActual` — wins when it is one of today's;
 *  · else the open turno that started latest and has no live cierre;
 *  · else the latest one without a live cierre; else the last one.
 * Without `preferId` a task-only turno («Limpieza semanal máquina») or the
 * overlapping Noche can win, which is why the team app always passes it.
 */
export function elegirTurnoCaja(
  todas: readonly (Pick<CajaInstance, "id" | "status"> & Partial<Pick<CajaInstance, "inicio" | "fin" | "template_name" | "maneja_caja" | "tipo">>)[],
  existing: Record<string, Pick<CajaCierre, "status">>,
  preferId?: string | null,
): string | null {
  // Only turnos that hold the drawer (maneja_caja; mig 0115): an auxiliar, a
  // short task turno or the local's task list never gets the arqueo, even when
  // it is the person's own turno — that put the Noche's count on the auxiliar.
  const caja = todas.filter((i) => manejaCaja(i));
  const instances = caja.length ? caja : todas;
  if (preferId && instances.some((i) => i.id === preferId)) return preferId;
  const libre = (i: { id: string }) => !existing[i.id] || existing[i.id].status === "rechazado";
  const open = instances.filter((i) => i.status === "open" && libre(i));
  const pool = open.length ? open : instances.filter(libre);
  return pool.length ? pool[pool.length - 1].id : (instances[instances.length - 1]?.id ?? null);
}

/**
 * Relevo (pure): another real turno of the same day starts after this one and
 * ends later, so this turno hands the whole drawer to it instead of taking
 * money out (Matutino → Noche). Its arqueo is a «mini-arqueo de entrega»:
 * everything counted stays as the next turno's base and nothing leaves.
 */
export function esRelevo(
  todas: readonly ({ id?: string; instanceId?: string; inicio?: string; fin?: string } & TurnoLike)[],
  id: string,
): boolean {
  // Only turnos that hold the drawer take part (no auxiliar, task list or local).
  const caja = todas.filter((i) => manejaCaja(i)).map((i) => ({ id: i.id ?? i.instanceId, inicio: i.inicio ?? undefined, fin: i.fin ?? undefined }));
  const yo = caja.find((i) => i.id === id);
  if (!yo?.inicio || !yo.fin) return false;
  return caja.some((o) => o.id !== id && !!o.inicio && !!o.fin && minutos(o.inicio) > minutos(yo.inicio!) && minutos(o.fin) > minutos(yo.fin!));
}
