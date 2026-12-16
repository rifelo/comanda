/**
 * Pure helpers for the owner's Hoy (docs/redesign/PLAN.md §2.3): the date
 * label, each turno's state and late tasks, and the «Por atender» list.
 * No I/O — tested in hoy.test.ts; the data comes from hoy-db.ts.
 */

const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"] as const;
const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"] as const;

/** "viernes 31 de octubre" — deterministic (no locale APIs), SSR-safe. */
export function fechaLarga(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${DIAS[dow]} ${d} de ${MESES[m - 1]}`;
}

/** "Viernes 31 oct" — title for a past day. */
export function fechaTitulo(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const dia = DIAS[dow];
  return `${dia[0].toUpperCase()}${dia.slice(1)} ${d} ${MESES[m - 1].slice(0, 3)}`;
}

// ── turnos ─────────────────────────────────────────────────────────

export type EstadoTurno = "por_abrir" | "en_curso" | "por_revisar" | "revisado";

export const ESTADO_TURNO: Record<EstadoTurno, { label: string; tone: "neutral" | "ok" | "late" | "brand" }> = {
  por_abrir: { label: "Por abrir", tone: "neutral" },
  en_curso: { label: "En curso", tone: "ok" },
  por_revisar: { label: "Por revisar", tone: "brand" },
  revisado: { label: "Revisado", tone: "ok" },
};

/** The state of one turno on the day (no instance yet = por abrir). */
export function estadoTurno(i: { status: "open" | "closed" | null; reviewedAt: string | null }): EstadoTurno {
  if (i.status === "open") return "en_curso";
  if (i.status === "closed") return i.reviewedAt ? "revisado" : "por_revisar";
  return "por_abrir";
}

/** "HH:MM[:SS]" → minutes since midnight. */
function minutos(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

/**
 * Tasks of an open turno whose time already passed and are not done.
 * `now` is the sede's wall clock "HH:MM"; tasks without a time never count.
 */
export function atrasadas(
  tasks: ReadonlyArray<{ id: string; due_time: string | null }>,
  done: ReadonlySet<string>,
  now: string,
): number {
  const t = minutos(now);
  return tasks.filter((k) => k.due_time && !done.has(k.id) && minutos(k.due_time) < t).length;
}

// ── por atender ────────────────────────────────────────────────────

export interface PorAtenderInput {
  date: string;
  turnosPorRevisar: number;
  arqueosPorAprobar: number;
  /** Latest cash close: did the next turno find the base it left? */
  base: { estado: "ok" | "por_validar" | "no_cuadro" | null; turno: string | null };
  agotado: number;
  bajo: number;
  conteosPorAprobar: number;
  costosPorRevisar: number;
  sugerencias: number;
  /** Discount requests from the POS waiting for the owner (mig 0085). */
  descuentosPorAprobar?: number;
  /** WhatsApp deliveries waiting for the admin to approve the transfer. */
  pagosWhatsappPorAprobar?: number;
  pedidosAbiertos: number;
  pedidosViejos: number;
  porCobrar: number;
  /** Inventory verification lines waiting for the admin's second check. */
  segundaRevision?: number;
  /** Payo (mig 0109): covers accepted in the last 24 h and requests nobody took yet. */
  reemplazos?: { cubiertos: number; ultimo: string | null; abiertos: number };
  /** Today's turnos at the register that ended without a count by their person («Pipe · Matutino»). */
  sinArqueo?: string[];
  /** Weekly pay receipts made in the last 3 days (mig 0111): how many and the total to pay. */
  comprobantes?: { personas: number; total: number };
}

export interface PorAtenderItem {
  id: string;
  title: string;
  sub: string;
  href: string;
  tone: "late" | "neutral";
}

const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;

/**
 * What the owner should look at, most urgent first (red before neutral).
 * Only items with something pending are returned; empty = «todo al día».
 */
export function porAtender(c: PorAtenderInput, fmt: (cop: number) => string): PorAtenderItem[] {
  const late: PorAtenderItem[] = [];
  const rest: PorAtenderItem[] = [];
  if ((c.pagosWhatsappPorAprobar ?? 0) > 0) {
    late.push({ id: "pagos-whatsapp", title: n(c.pagosWhatsappPorAprobar ?? 0, "domicilio de WhatsApp sin pago registrado", "domicilios de WhatsApp sin pago registrado"), sub: "Ya se están preparando: confirma la transferencia cuando llegue", href: "/whatsapp/pagos", tone: "late" });
  }
  if ((c.descuentosPorAprobar ?? 0) > 0) {
    late.push({ id: "descuentos", title: n(c.descuentosPorAprobar ?? 0, "descuento por aprobar", "descuentos por aprobar"), sub: "La caja está esperando tu respuesta", href: "/descuentos", tone: "late" });
  }
  if ((c.segundaRevision ?? 0) > 0) {
    late.push({ id: "segunda-revision", title: n(c.segundaRevision ?? 0, "conteo necesita segunda revisión", "conteos necesitan segunda revisión"), sub: "Pide otro conteo o cuéntalo tú", href: "/inventario/conteos?estado=revisar", tone: "late" });
  }
  if (c.base.estado === "no_cuadro") {
    late.push({ id: "base", title: "La caja no cuadró al recibirla", sub: `${c.base.turno ? `La dejó ${c.base.turno}` : "Último conteo"}: revisa la caja`, href: "/caja", tone: "late" });
  }
  if (c.sinArqueo?.length) {
    late.push({ id: "sin-arqueo", title: n(c.sinArqueo.length, "turno terminó sin contar la caja", "turnos terminaron sin contar la caja"), sub: c.sinArqueo.join(" · "), href: "/caja", tone: "late" });
  }
  if (c.agotado > 0) {
    late.push({
      id: "agotado",
      title: `${n(c.agotado, "cosa se acabó", "cosas se acabaron")}`,
      sub: c.bajo > 0 ? `y ${n(c.bajo, "queda poco de otra", "quedan pocas de otras")}` : "Reportado por el equipo",
      href: "/inventario?vista=acabando",
      tone: "late",
    });
  } else if (c.bajo > 0) {
    rest.push({ id: "agotado", title: `${n(c.bajo, "se está acabando", "se están acabando")}`, sub: "Reportado por el equipo", href: "/inventario?vista=acabando", tone: "neutral" });
  }
  if (c.pedidosViejos > 0) {
    late.push({ id: "pedidos-viejos", title: n(c.pedidosViejos, "pedido de otro día sin cobrar", "pedidos de otros días sin cobrar"), sub: "Cóbralos o cancélalos en el POS", href: "/pos", tone: "late" });
  }
  if (c.turnosPorRevisar > 0) {
    rest.push({ id: "turnos", title: n(c.turnosPorRevisar, "turno por revisar", "turnos por revisar"), sub: "Tareas, fotos y novedades del cierre", href: `/hoy/${c.date}/turnos`, tone: "neutral" });
  }
  if (c.arqueosPorAprobar > 0) {
    rest.push({ id: "arqueos", title: n(c.arqueosPorAprobar, "arqueo por aprobar", "arqueos por aprobar"), sub: "Lo que contó el equipo al cerrar", href: "/caja", tone: "neutral" });
  }
  if (c.base.estado === "por_validar") {
    rest.push({ id: "base", title: "Caja por recibir", sub: `${c.base.turno ? `La dejó ${c.base.turno}` : "La dejó el último conteo"}; la recibe quien sigue, con su código`, href: "/caja", tone: "neutral" });
  }
  if (c.conteosPorAprobar > 0) {
    rest.push({ id: "conteos", title: n(c.conteosPorAprobar, "conteo por aprobar", "conteos por aprobar"), sub: "Conteo de inventario del equipo", href: "/inventario/conteos", tone: "neutral" });
  }
  if (c.costosPorRevisar > 0) {
    rest.push({ id: "costos", title: n(c.costosPorRevisar, "costo por revisar", "costos por revisar"), sub: "Insumos sin costo, precios en 0 o margen bajo", href: "/productos?vista=revisar", tone: "neutral" });
  }
  if (c.sugerencias > 0) {
    rest.push({ id: "sugerencias", title: n(c.sugerencias, "sugerencia del equipo", "sugerencias del equipo"), sub: "Ítems que faltan o van en otra zona", href: "/inventario/sugerencias", tone: "neutral" });
  }
  if (c.comprobantes && c.comprobantes.personas > 0) {
    rest.push({ id: "comprobantes", title: `Pagos de la semana: ${fmt(c.comprobantes.total)}`, sub: `${n(c.comprobantes.personas, "comprobante listo", "comprobantes listos")} en PDF (también en Payo)`, href: "/equipo/pagos", tone: "neutral" });
  }
  if (c.reemplazos && c.reemplazos.abiertos > 0) {
    rest.push({ id: "reemplazos-abiertos", title: n(c.reemplazos.abiertos, "turno pide reemplazo", "turnos piden reemplazo"), sub: "Nadie del equipo lo ha cubierto todavía (Payo)", href: "/equipo/horario", tone: "neutral" });
  }
  if (c.reemplazos && c.reemplazos.cubiertos > 0) {
    rest.push({ id: "reemplazos", title: n(c.reemplazos.cubiertos, "cambio de turno", "cambios de turno"), sub: c.reemplazos.ultimo ?? "Ya quedó en el horario", href: "/equipo/horario", tone: "neutral" });
  }
  if (c.pedidosAbiertos > c.pedidosViejos) {
    const hoy = c.pedidosAbiertos - c.pedidosViejos;
    rest.push({ id: "pedidos", title: n(hoy, "pedido abierto", "pedidos abiertos"), sub: `${fmt(c.porCobrar)} por cobrar`, href: "/pos", tone: "neutral" });
  }
  return [...late, ...rest];
}

/** Base state of the latest cash close, for «Por atender». */
export function estadoBase(c: { base_validada_at: string | null; base_validada_ok: boolean | null } | null): PorAtenderInput["base"]["estado"] {
  if (!c) return null;
  if (c.base_validada_at) return c.base_validada_ok === false ? "no_cuadro" : "ok";
  return "por_validar";
}
