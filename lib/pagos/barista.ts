/**
 * «Mis turnos» / «Pagos»: what a barista has earned. Each turno the person
 * closed with «Cerrar turno» pays its scheduled hours (inicio → fin, past
 * midnight allowed) × the org's hourly rate, from the day counting started
 * until the owner marks it paid. Pure functions, shared by both screens.
 */

/** Counting starts here (owner, 2026-12-02): earlier closes are not owed. */
export const PAGOS_DESDE = "2026-12-02T05:00:00.000Z"; // 00:00 in Yopal (UTC-5)

/**
 * Schedule a closed turno is paid with: the one copied onto it when it closed
 * (mig 0127), so editing the template never changes hours already worked.
 */
export const horarioTrabajado = (r: { inicio?: string | null; fin?: string | null; template: { inicio: string; fin: string } }) => ({
  inicio: r.inicio ?? r.template.inicio,
  fin: r.fin ?? r.template.fin,
});

/** Scheduled hours of a turno from its "HH:MM[:SS]" times; a fin before inicio runs past midnight. */
export function horasTurno(inicio: string, fin: string): number {
  const min = (t: string) => {
    const [h, m] = t.split(":").map(Number);
    return h * 60 + (m || 0);
  };
  let d = min(fin) - min(inicio);
  if (d <= 0) d += 24 * 60;
  return Math.round((d / 60) * 100) / 100;
}

export type TurnoCerrado = {
  id: string;
  date: string;
  nombre: string;
  inicio: string;
  fin: string;
  closedAt: string;
};

export type LineaPago = TurnoCerrado & { horas: number; monto: number };

export type Acumulado = { lineas: LineaPago[]; horas: number; monto: number; desde: string };

/**
 * The turnos not yet paid: closed after the last payment (or after
 * PAGOS_DESDE when there was none), each priced at `tarifa` per hour.
 */
export function acumulado(turnos: ReadonlyArray<TurnoCerrado>, ultimoPagoHasta: string | null, tarifa: number): Acumulado {
  const desde = ultimoPagoHasta && ultimoPagoHasta > PAGOS_DESDE ? ultimoPagoHasta : PAGOS_DESDE;
  const lineas = turnos
    .filter((t) => new Date(t.closedAt).getTime() > new Date(desde).getTime())
    .map((t) => {
      const horas = horasTurno(t.inicio, t.fin);
      return { ...t, horas, monto: Math.round(horas * tarifa) };
    })
    .sort((a, b) => (a.closedAt < b.closedAt ? 1 : -1));
  return {
    lineas,
    horas: Math.round(lineas.reduce((s, l) => s + l.horas, 0) * 100) / 100,
    monto: lineas.reduce((s, l) => s + l.monto, 0),
    desde,
  };
}

export type Asignacion = { weekStart: string; diaIdx: number; templateId: string };
export type TurnoPlantilla = { id: string; nombre: string; inicio: string; fin: string; dias: boolean[] };
export type ProximoTurno = { date: string; nombre: string; inicio: string; fin: string };

export function addDays(yyyyMMdd: string, n: number): string {
  const [y, m, d] = yyyyMMdd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Monday (YYYY-MM-DD) of the week and 0 = Monday … 6 = Sunday. */
export function semanaDe(yyyyMMdd: string): { weekStart: string; diaIdx: number } {
  const [y, m, d] = yyyyMMdd.split("-").map(Number);
  const diaIdx = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
  return { weekStart: addDays(yyyyMMdd, -diaIdx), diaIdx };
}

/**
 * The person's next assigned turno from `hoy` (local date) and `ahora`
 * ("HH:MM" local): today's counts until it ends and isn't closed yet.
 */
export function proximoTurno(
  asignaciones: ReadonlyArray<Asignacion>,
  plantillas: ReadonlyArray<TurnoPlantilla>,
  hoy: string,
  ahora: string,
  cerradosHoy: ReadonlySet<string>,
  dias = 21,
): ProximoTurno | null {
  const porId = new Map(plantillas.map((p) => [p.id, p]));
  for (let i = 0; i < dias; i++) {
    const date = addDays(hoy, i);
    const { weekStart, diaIdx } = semanaDe(date);
    const delDia = asignaciones
      .filter((a) => a.weekStart === weekStart && a.diaIdx === diaIdx)
      .map((a) => porId.get(a.templateId))
      .filter((p): p is TurnoPlantilla => !!p && p.dias[diaIdx] !== false)
      .sort((a, b) => a.inicio.localeCompare(b.inicio));
    for (const p of delDia) {
      if (i === 0) {
        const terminaHoy = p.fin > p.inicio;
        if (cerradosHoy.has(p.id) || (terminaHoy && p.fin.slice(0, 5) <= ahora)) continue;
      }
      return { date, nombre: p.nombre, inicio: p.inicio, fin: p.fin };
    }
  }
  return null;
}

/** "$65.625" — pesos with dots, no decimals. */
export function pesos(n: number): string {
  return `$${Math.round(n).toLocaleString("es-CO").replace(/,/g, ".")}`;
}

/** "6:00 a. m." from "06:00:00". */
export function horaCorta(t: string): string {
  const [h, m] = t.split(":").map(Number);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m || 0).padStart(2, "0")} ${h < 12 ? "a. m." : "p. m."}`;
}

const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

/** «Hoy», «Mañana» or «jueves 4 dic» for a local date (deterministic: no Intl, same on server and browser). */
export function diaLabel(date: string, hoy: string): string {
  if (date === hoy) return "Hoy";
  if (date === addDays(hoy, 1)) return "Mañana";
  const [y, m, d] = date.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${DIAS[dow]} ${d} ${MESES[m - 1]}`;
}

/**
 * «Tus horas de la semana» (Payo): hours of the week Monday → Sunday.
 * `trabajadas` = turnos the person already handed over (and extra hours),
 * by the turno's date; `porTrabajar` = their assigned turnos still ahead
 * (today's until it ends, unless already closed). Pure.
 */
export type TurnoSemana = { fecha: string; nombre: string; inicio: string; fin: string };
export type DiaHoras = { fecha: string; trabajadas: number; porTrabajar: number };
export type HorasSemana = { weekStart: string; dias: DiaHoras[]; trabajadas: number; porTrabajar: number; turnos: number };

const r2 = (n: number) => Math.round(n * 100) / 100;

export function horasSemana(
  cerrados: ReadonlyArray<TurnoCerrado>,
  programados: ReadonlyArray<TurnoSemana>,
  weekStart: string,
  hoy: string,
  ahora: string,
): HorasSemana {
  const fechas = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const dentro = new Set(fechas);
  const hechos = cerrados.filter((c) => dentro.has(String(c.date).slice(0, 10)));
  const hecho = new Set(hechos.map((c) => `${String(c.date).slice(0, 10)}|${c.nombre}`));
  const dias = fechas.map((fecha) => {
    const trabajadas = hechos.filter((c) => String(c.date).slice(0, 10) === fecha).reduce((s, c) => s + horasTurno(c.inicio, c.fin), 0);
    const porTrabajar = programados
      .filter((p) => p.fecha === fecha && p.fecha >= hoy && !hecho.has(`${p.fecha}|${p.nombre}`))
      .filter((p) => !(p.fecha === hoy && p.fin > p.inicio && p.fin.slice(0, 5) <= ahora))
      .reduce((s, p) => s + horasTurno(p.inicio, p.fin), 0);
    return { fecha, trabajadas: r2(trabajadas), porTrabajar: r2(porTrabajar) };
  });
  return {
    weekStart,
    dias,
    trabajadas: r2(dias.reduce((s, d) => s + d.trabajadas, 0)),
    porTrabajar: r2(dias.reduce((s, d) => s + d.porTrabajar, 0)),
    turnos: hechos.length,
  };
}
