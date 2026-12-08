import "server-only";
import type { TurnoContext } from "@/lib/turno/server";
import { diaLabel, horaCorta } from "@/lib/pagos/barista";
import { cuentasBaristas } from "@/lib/pagos/server";
import { celdas, hoyDe, solicitudes, type Solicitud } from "@/lib/turnos-agente/server";
import { diaCorto, yaEmpezo } from "@/lib/turnos-agente/reglas";

export type FilaTurno = { fecha: string; dia: string; corto: string; templateId: string; turno: string; horario: string; persona: string | null; mio: boolean; pasado: boolean; empezo: boolean };
export type TarjetaSolicitud = Pick<Solicitud, "id" | "solicitante" | "motivo" | "estado" | "cubiertoPor" | "noPuede"> & { dia: string; turno: string; horario: string; mia: boolean };
/** What the barista has earned and not been paid yet (lib/pagos, AC-10). */
export type DineroPayo = { monto: number; horas: number; turnos: number; tarifa: number; ultimo: { turno: string; dia: string; monto: number } | null };
export type PanelPayo = { saludo: string; semana: FilaTurno[]; solicitudes: TarjetaSolicitud[]; dinero: DineroPayo };

/** What the Payo home shows: the next 7 days of the schedule and the cover requests. */
export async function panelPayo(ctx: TurnoContext): Promise<PanelPayo> {
  const { hoy, ahora } = hoyDe(ctx);
  const [cs, sols, cuentas] = await Promise.all([
    celdas(ctx, hoy, 7),
    solicitudes(ctx, 3),
    cuentasBaristas(ctx.admin, ctx.organizationId, [ctx.actor.profileId]),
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
