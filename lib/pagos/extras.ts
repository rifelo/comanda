/**
 * «Extra»: someone who started in «Turnos» without a turno of their own
 * (sede_presencias.extra, mig 0115) is paid their real hours, rounded to 15
 * minutes, at the sede's hourly rate. As a pay line it reads like a turno
 * named «Extra» from the arrival time to arrival + those hours, so
 * acumulado(), Payo and the weekly receipt need nothing new (pure).
 *
 * A presence the app closed by itself (salida_auto: nobody pressed
 * «Terminar») is not paid until the owner writes the real exit time.
 */

export const NOMBRE_EXTRA = "Extra";

/** Minutes between two ISO times, rounded to the nearest 15. */
export function minutosExtra(llegoAt: string, salioAt: string): number {
  const min = (new Date(salioAt).getTime() - new Date(llegoAt).getTime()) / 60_000;
  return Math.max(0, Math.round(min / 15) * 15);
}

function hhmmEn(iso: string, tz: string): string {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso));
  return `${p.find((x) => x.type === "hour")?.value ?? "00"}:${p.find((x) => x.type === "minute")?.value ?? "00"}`;
}

export type PresenciaExtra = { id: string; fecha: string; llego_at: string; salio_at: string };

/** The pay line of an extra presence: «Extra», arrival → arrival + rounded hours. */
export function lineaExtra(p: PresenciaExtra, tz: string): { id: string; date: string; nombre: string; inicio: string; fin: string; closedAt: string } | null {
  const min = minutosExtra(p.llego_at, p.salio_at);
  if (min <= 0) return null;
  const inicio = hhmmEn(p.llego_at, tz);
  const [h, m] = inicio.split(":").map(Number);
  const f = (h * 60 + m + min) % (24 * 60);
  const fin = `${String(Math.floor(f / 60)).padStart(2, "0")}:${String(f % 60).padStart(2, "0")}`;
  return { id: p.id, date: p.fecha, nombre: NOMBRE_EXTRA, inicio, fin, closedAt: p.salio_at };
}
