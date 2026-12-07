import "server-only";
import type { TurnoContext } from "@/lib/turno/server";
import { cuentasBaristas, proximoTurnoDe } from "@/lib/pagos/server";
import { diaLabel, horaCorta, pesos } from "@/lib/pagos/barista";
import { nowInTz, todayInTz } from "@/lib/utils";

const horas = (h: number) => `${String(h).replace(".", ",")} h`;

/**
 * What the chat may tell this person about themselves: their next turno and
 * what they have accumulated (AC-10). Plain text for the system prompt, so
 * «¿Cuánto llevo?» and «¿Cuándo me toca?» get real answers. Never other people's.
 */
export async function contextoPersona(ctx: TurnoContext): Promise<string> {
  const hoy = todayInTz(ctx.sede.tz);
  const [cuentas, proximo] = await Promise.all([
    cuentasBaristas(ctx.admin, ctx.organizationId, [ctx.actor.profileId]),
    proximoTurnoDe(ctx.admin, ctx.restaurantId, ctx.actor.profileId, hoy, nowInTz(ctx.sede.tz)),
  ]);
  const cuenta = cuentas.get(ctx.actor.profileId);
  const lineas = ["# Datos de esta persona (solo de ella; úsalos si pregunta por sus turnos o su pago)"];
  lineas.push(
    proximo
      ? `- Próximo turno: ${diaLabel(proximo.date, hoy)} (${proximo.date}) · ${proximo.nombre} · ${horaCorta(proximo.inicio)} – ${horaCorta(proximo.fin)}.`
      : "- Próximo turno: no tiene turnos asignados en el horario (que le pregunte al administrador).",
  );
  if (cuenta) {
    const acc = cuenta.acumulado;
    lineas.push(`- Tarifa: ${pesos(cuenta.tarifa)} la hora. Cada turno que ELLA entrega con «Entregar el turno» paga las horas del turno en el horario.`);
    lineas.push(`- Acumulado por pagar: ${pesos(acc.monto)} (${acc.lineas.length} turnos · ${horas(acc.horas)}).`);
    for (const l of acc.lineas.slice(0, 10)) {
      lineas.push(`  - ${diaLabel(l.date, hoy)} (${l.date}) · ${l.nombre} · ${horaCorta(l.inicio)} – ${horaCorta(l.fin)} · ${horas(l.horas)} · ${pesos(l.monto)}`);
    }
    const ultimo = cuenta.pagos[0];
    lineas.push(ultimo ? `- Último pago recibido: ${pesos(ultimo.monto)} por ${ultimo.turnos} turnos (${ultimo.createdAt.slice(0, 10)}).` : "- Aún no ha recibido pagos registrados.");
  }
  lineas.push("- Detalle completo en «Mis turnos» (ícono de billetera). Si falta un turno, que avise al administrador el mismo día [AC-10].");
  return lineas.join("\n");
}
