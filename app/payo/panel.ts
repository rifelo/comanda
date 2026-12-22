import "server-only";
import type { TurnoContext } from "@/lib/turno/server";
import { diaLabel, horaCorta } from "@/lib/pagos/barista";
import { cuentasBaristas } from "@/lib/pagos/server";
import { listarComprobantes, type Comprobante } from "@/lib/pagos/comprobantes";
import { historialHoras, type HistorialHoras } from "@/lib/pagos/historial";
import { semanaAnterior, semanaTxt } from "@/lib/pagos/comprobante";
import { listarReportes, ORG_REPORTE, type ReporteSemanal } from "@/lib/reportes/semanal";
import { celdas, horasSemanaDe, hoyDe, solicitudes, type Solicitud } from "@/lib/turnos-agente/server";
import type { HorasSemana } from "@/lib/pagos/barista";
import { diaCorto, yaEmpezo } from "@/lib/turnos-agente/reglas";

export type FilaTurno = { fecha: string; dia: string; corto: string; templateId: string; turno: string; horario: string; persona: string | null; mio: boolean; pasado: boolean; empezo: boolean };
export type TarjetaSolicitud = Pick<Solicitud, "id" | "solicitante" | "motivo" | "estado" | "cubiertoPor" | "noPuede"> & { dia: string; turno: string; horario: string; mia: boolean };
/** What the barista has earned and not been paid yet (lib/pagos, AC-10). */
export type DineroPayo = { monto: number; horas: number; turnos: number; tarifa: number; ultimo: { turno: string; dia: string; monto: number } | null };
/** A weekly pay receipt as Payo shows it (card with the total and «Ver PDF»). */
export type TarjetaComprobante = { id: string; persona: string; semana: string; turnos: number; horas: number; bruto: number; adelantos: number; neto: number; mio: boolean; nuevo: boolean };
/** Admin only: the team's weekly reports; `ultima` is the week that just ended, with or without its PDF. */
export type ReportesPayo = { ultima: { lunes: string; semana: string }; lista: ReporteSemanal[] };
export type PanelPayo = { reportes: ReportesPayo | null; saludo: string; semana: FilaTurno[]; solicitudes: TarjetaSolicitud[]; dinero: DineroPayo; /** Barista: their last receipts (the admin sees `equipo` instead). */ comprobantes: TarjetaComprobante[]; /** Admin only: everyone's hours, live, and the past weeks. */ equipo: HistorialHoras | null; horas: HorasSemana & { hoy: string }; esAdmin: boolean; /** On the shop tablet the code card stays hidden (it would sign in whoever is there). */ enTablet: boolean };

export const tarjetaComprobante = (c: Comprobante, yo: string): TarjetaComprobante => ({
  id: c.id,
  persona: c.persona,
  semana: semanaTxt(c.semanaInicio),
  turnos: c.turnos,
  horas: c.horas,
  bruto: c.bruto,
  adelantos: c.adelantos,
  neto: c.neto,
  mio: c.profileId === yo,
  nuevo: c.profileId === yo && !c.visto,
});

/** The barista's last receipts. */
export async function comprobantesPayo(ctx: TurnoContext): Promise<TarjetaComprobante[]> {
  const cs = await listarComprobantes(ctx.admin, ctx.organizationId, { profileId: ctx.actor.profileId, limite: 3 });
  return cs.map((c) => tarjetaComprobante(c, ctx.actor.profileId));
}

/** What the Payo home shows: the next 7 days of the schedule and the cover requests. */
export async function panelPayo(ctx: TurnoContext): Promise<PanelPayo> {
  const { hoy, ahora } = hoyDe(ctx);
  const esAdmin = ctx.actor.role === "admin";
  const ultima = semanaAnterior(hoy);
  const [cs, sols, cuentas, comprobantes, horas, equipo, reportes] = await Promise.all([
    celdas(ctx, hoy, 7),
    solicitudes(ctx, 3),
    cuentasBaristas(ctx.admin, ctx.organizationId, [ctx.actor.profileId]),
    esAdmin ? Promise.resolve([]) : comprobantesPayo(ctx),
    horasSemanaDe(ctx, ctx.actor.profileId),
    esAdmin ? historialHoras(ctx.admin, ctx.organizationId) : Promise.resolve(null),
    esAdmin && ctx.organizationId === ORG_REPORTE
      ? listarReportes(ctx.admin, ctx.organizationId)
          .catch(() => [])
          .then((lista) => ({ ultima: { lunes: ultima, semana: semanaTxt(ultima) }, lista }))
      : Promise.resolve(null),
  ]);
  const cuenta = cuentas.get(ctx.actor.profileId);
  const ult = cuenta?.acumulado.lineas[0];
  const dinero: DineroPayo = {
    monto: cuenta?.acumulado.monto ?? 0,
    horas: cuenta?.acumulado.horas ?? 0,
    turnos: cuenta?.acumulado.lineas.length ?? 0,
    tarifa: cuenta?.tarifa ?? 8750,
    ultimo: ult ? { turno: ult.nombre, dia: diaLabel(String(ult.date).slice(0, 10), hoy), monto: ult.monto } : null,
  };
  const h = Number(ahora.slice(0, 2));
  return {
    saludo: h < 12 ? "Buenos días" : h < 18 ? "Buenas tardes" : "Buenas noches",
    dinero,
    comprobantes,
    equipo,
    reportes,
    horas: { ...horas, hoy },
    esAdmin,
    enTablet: ctx.actor.viaDevice,
    semana: cs.map((c) => ({
      fecha: c.fecha,
      dia: diaLabel(c.fecha, hoy),
      corto: diaCorto(c.fecha),
      templateId: c.templateId,
      turno: c.turno,
      horario: `${horaCorta(c.inicio)} – ${horaCorta(c.fin)}`,
      persona: c.persona,
      mio: c.personaId === ctx.actor.profileId,
      // Already over: the turno ended earlier today (overnight ones end tomorrow).
      pasado: c.fecha === hoy && c.fin > c.inicio && c.fin.slice(0, 5) <= ahora,
      empezo: yaEmpezo(c, hoy, ahora),
    })),
    solicitudes: sols
      .filter((s) => s.estado === "abierta" || s.estado === "aceptada")
      .map((s) => ({
        id: s.id,
        solicitante: s.solicitante,
        motivo: s.motivo,
        estado: s.estado,
        cubiertoPor: s.cubiertoPor,
        noPuede: s.noPuede,
        dia: diaLabel(s.fecha, hoy),
        turno: s.turno,
        horario: `${horaCorta(s.inicio)} – ${horaCorta(s.fin)}`,
        mia: s.solicitanteId === ctx.actor.profileId,
      })),
  };
}

export type DiaCalendario = { fecha: string; turnos: { turno: string; horario: string; persona: string | null; mio: boolean }[] };
export type CalendarioPayo = { mes: string; hoy: string; dias: DiaCalendario[] };

/** One month of the schedule ("YYYY-MM", default this month) for the chat's calendar card. */
export async function calendarioMes(ctx: TurnoContext, mes?: string): Promise<CalendarioPayo> {
  const { hoy } = hoyDe(ctx);
  const m = mes && /^\d{4}-\d{2}$/.test(mes) ? mes : hoy.slice(0, 7);
  const [y, mm] = m.split("-").map(Number);
  const n = new Date(Date.UTC(y, mm, 0)).getUTCDate();
  const cs = await celdas(ctx, `${m}-01`, n);
  const porDia = new Map<string, DiaCalendario>();
  for (let d = 1; d <= n; d++) {
    const f = `${m}-${String(d).padStart(2, "0")}`;
    porDia.set(f, { fecha: f, turnos: [] });
  }
  for (const c of cs) {
    porDia.get(c.fecha)?.turnos.push({ turno: c.turno, horario: `${horaCorta(c.inicio)} – ${horaCorta(c.fin)}`, persona: c.persona, mio: c.personaId === ctx.actor.profileId });
  }
  return { mes: m, hoy, dias: [...porDia.values()] };
}
