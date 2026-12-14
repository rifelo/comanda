/**
 * The local's state of the day (pure, unit-tested in estado.test.ts).
 *
 *   cerrado → alistamiento → abierto → último pedido → cierre → cerrado
 *
 * · A person moves it with a button (first arrival, «Abrir al público»,
 *   «Último pedido», «Empezar cierre», the day's last arqueo).
 * · When nobody does, the sede's hours move it (restaurants.hora_abrir /
 *   hora_ultimo_pedido / hora_cierre) and it is marked automatic.
 * · It never goes back during the day.
 * · «Cambio de turno» is not a state: it is the overlap of two consecutive
 *   turnos that hold the drawer (12:30–13:30 at PAYO), inside «abierto».
 */
import type { EstadoLocal, EstadoTarea } from "@/lib/types";

export const ORDEN: Record<EstadoLocal, number> = { cerrado: 0, alistamiento: 1, abierto: 2, ultimo_pedido: 3, cierre: 4 };
/** Where «cerrado» goes after the day has started. */
const FIN_DEL_DIA = 5;

export const NOMBRE_ESTADO: Record<EstadoLocal | "cambio_turno", string> = {
  cerrado: "Cerrado",
  alistamiento: "Alistamiento",
  abierto: "Abierto",
  ultimo_pedido: "Último pedido",
  cierre: "Cierre",
  cambio_turno: "Cambio de turno",
};

/** The button that moves the local to the next state, by current state. */
export const SIGUIENTE: Partial<Record<EstadoLocal, { a: EstadoLocal; boton: string }>> = {
  alistamiento: { a: "abierto", boton: "Abrir al público" },
  abierto: { a: "ultimo_pedido", boton: "Último pedido" },
  ultimo_pedido: { a: "cierre", boton: "Empezar cierre" },
  cierre: { a: "cerrado", boton: "Cerrar el local" },
};

export type HorasSede = { abrir: string | null; ultimoPedido: string | null; cierre: string | null };

type HoraFila = { hora_abrir?: unknown; hora_ultimo_pedido?: unknown; hora_cierre?: unknown; horas_por_dia?: unknown } | null | undefined;
const t5 = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 5) : null);

/**
 * The sede's hours for one weekday (0 = Monday … 6 = Sunday): the row's
 * hora_* columns, overridden by horas_por_dia[dia] where it sets a value
 * (e.g. {"5": {"abrir": "08:00"}} → Saturdays open at 8:00).
 */
export function horasDelDia(r: HoraFila, dia: number): HorasSede {
  const base: HorasSede = { abrir: t5(r?.hora_abrir), ultimoPedido: t5(r?.hora_ultimo_pedido), cierre: t5(r?.hora_cierre) };
  const por = r?.horas_por_dia;
  const o = por && typeof por === "object" ? (por as Record<string, Partial<Record<keyof HorasSede, unknown>>>)[String(dia)] : undefined;
  if (!o || typeof o !== "object") return base;
  return {
    abrir: t5(o.abrir) ?? base.abrir,
    ultimoPedido: t5(o.ultimoPedido) ?? base.ultimoPedido,
    cierre: t5(o.cierre) ?? base.cierre,
  };
}

export type JornadaRow = {
  estado_local: EstadoLocal | null;
  abierto_at?: string | null;
  ultimo_pedido_at?: string | null;
  cierre_at?: string | null;
  cerrado_at?: string | null;
  estado_auto?: Record<string, boolean> | null;
};

export type Estado = {
  estado: EstadoLocal;
  /** «HH:MM» when it started; null when unknown (before anybody arrived). */
  desde: string | null;
  /** The clock moved it, nobody pressed the button. */
  auto: boolean;
  /** The day is over (the last arqueo was handed in). */
  terminado: boolean;
};

export const minutos = (hhmm: string | null | undefined): number => {
  if (!hhmm) return NaN;
  const [h, m] = hhmm.slice(0, 5).split(":").map(Number);
  return h * 60 + (m || 0);
};
const hhmm = (min: number) => `${String(Math.floor(min / 60) % 24).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

/** «HH:MM» of an ISO time in the sede's zone. */
export function horaLocal(iso: string | null | undefined, tz: string): string | null {
  if (!iso) return null;
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso));
  return `${p.find((x) => x.type === "hour")?.value ?? "00"}:${p.find((x) => x.type === "minute")?.value ?? "00"}`;
}

/**
 * The state now: the stored one, moved forward by the clock where a button
 * was not pressed in time. `stored` times are «HH:MM» in the sede's zone.
 */
export function estadoActual(
  j: { estado: EstadoLocal | null; abierto?: string | null; ultimoPedido?: string | null; cierre?: string | null; cerrado?: string | null; auto?: Record<string, boolean> | null; llegada?: string | null },
  horas: HorasSede,
  ahora: string,
): Estado {
  const n = minutos(ahora);
  if (j.estado === "cerrado" && j.cerrado) return { estado: "cerrado", desde: j.cerrado, auto: !!j.auto?.cerrado, terminado: true };
  let estado: EstadoLocal = j.estado ?? "cerrado";
  let desde: string | null = j.estado === "abierto" ? (j.abierto ?? null) : j.estado === "ultimo_pedido" ? (j.ultimoPedido ?? null) : j.estado === "cierre" ? (j.cierre ?? null) : j.estado === "alistamiento" ? (j.llegada ?? null) : null;
  let auto = !!(j.estado && j.auto?.[j.estado]);
  const pasos: Array<[EstadoLocal, string | null]> = [
    ["abierto", horas.abrir],
    ["ultimo_pedido", horas.ultimoPedido],
    ["cierre", horas.cierre],
  ];
  for (const [e, h] of pasos) {
    if (ORDEN[e] <= ORDEN[estado]) continue;
    const m = minutos(h);
    if (Number.isFinite(m) && n >= m) {
      estado = e;
      desde = hhmm(m);
      auto = true;
    }
  }
  return { estado, desde, auto, terminado: false };
}

/** Can the local move from `de` to `a`? Only forward; a stored «cerrado» ends the day for good. */
export function puedeAvanzar(de: EstadoLocal | null, a: EstadoLocal): boolean {
  const x = de ? (de === "cerrado" ? FIN_DEL_DIA : ORDEN[de]) : 0;
  const y = a === "cerrado" ? FIN_DEL_DIA : ORDEN[a];
  return y > x;
}

export type Ventana = { desde: string; hasta: string };

/**
 * The «cambio de turno» windows of the day: where a turno that holds the
 * drawer starts before the previous one ends (Noche 12:30 < Matutino 13:30).
 */
export function ventanasCambioTurno(turnosCaja: readonly { inicio: string; fin: string }[]): Ventana[] {
  const ts = [...turnosCaja].filter((t) => t.inicio && t.fin).sort((a, b) => minutos(a.inicio) - minutos(b.inicio));
  const out: Ventana[] = [];
  for (let i = 1; i < ts.length; i++) {
    const prev = ts[i - 1];
    const cur = ts[i];
    const a = minutos(cur.inicio);
    const b = minutos(prev.fin);
    if (a < b && minutos(cur.fin) > b) out.push({ desde: cur.inicio.slice(0, 5), hasta: prev.fin.slice(0, 5) });
  }
  return out;
}

/** The window we are in now (or null). */
export function enCambioTurno(ventanas: readonly Ventana[], ahora: string): Ventana | null {
  const n = minutos(ahora);
  return ventanas.find((v) => n >= minutos(v.desde) && n < minutos(v.hasta)) ?? null;
}

/** Is this task showing now? Its state is the current one, or it is a «cambio de turno» task inside the window. */
export function tareaDelMomento(t: { estado?: EstadoTarea | null }, e: Estado, cambio: Ventana | null): boolean {
  if (!t.estado) return false;
  if (t.estado === "cambio_turno") return !!cambio && e.estado === "abierto";
  return t.estado === e.estado;
}

/**
 * Is the task late? With a «hora límite» (due_time): after it. Without one:
 * when the local has left the task's state (a «cambio de turno» task: when
 * the window closed). Tasks of a state still ahead are never late.
 */
export function tareaVencida(
  t: { estado?: EstadoTarea | null; due_time?: string | null },
  e: Estado,
  ahora: string,
  ventanas: readonly Ventana[] = [],
): boolean {
  const n = minutos(ahora);
  if (t.due_time && Number.isFinite(minutos(t.due_time)) && n > minutos(t.due_time)) {
    // A deadline counts only once the local reached the task's state.
    if (!t.estado || t.estado === "cambio_turno" || e.terminado || ORDEN[e.estado] >= ORDEN[t.estado]) return true;
  }
  if (!t.estado) return false;
  if (t.estado === "cambio_turno") return ventanas.length > 0 && ventanas.every((v) => n >= minutos(v.hasta));
  if (e.terminado) return true;
  return ORDEN[e.estado] > ORDEN[t.estado];
}
