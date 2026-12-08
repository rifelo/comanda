import "server-only";
import type { TurnoContext } from "@/lib/turno/server";
import { diaLabel, horaCorta } from "@/lib/pagos/barista";
import { celdas, hoyDe, solicitudes, type Solicitud } from "@/lib/turnos-agente/server";
import { diaCorto, yaEmpezo } from "@/lib/turnos-agente/reglas";

export type FilaTurno = { fecha: string; dia: string; corto: string; templateId: string; turno: string; horario: string; persona: string | null; mio: boolean; pasado: boolean; empezo: boolean };
export type TarjetaSolicitud = Pick<Solicitud, "id" | "solicitante" | "motivo" | "estado" | "cubiertoPor" | "noPuede"> & { dia: string; turno: string; horario: string; mia: boolean };
export type PanelPayo = { saludo: string; semana: FilaTurno[]; solicitudes: TarjetaSolicitud[] };

/** What the Payo home shows: the next 7 days of the schedule and the cover requests. */
export async function panelPayo(ctx: TurnoContext): Promise<PanelPayo> {
  const { hoy, ahora } = hoyDe(ctx);
  const [cs, sols] = await Promise.all([celdas(ctx, hoy, 7), solicitudes(ctx, 3)]);
  const h = Number(ahora.slice(0, 2));
  return {
    saludo: h < 12 ? "Buenos días" : h < 18 ? "Buenas tardes" : "Buenas noches",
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
