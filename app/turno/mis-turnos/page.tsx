import { cuentasBaristas, proximoTurnoDe } from "@/lib/pagos/server";
import { nowInTz, todayInTz } from "@/lib/utils";
import { actorOf, ahoraMs, requireEquipo, soloEnCelular } from "../_components/gate";
import { MisTurnosScreen } from "./mis-turnos-screen";

export const dynamic = "force-dynamic";
export const metadata = { title: "Mis turnos · Comanda" };

/** «Mis turnos»: the signed-in barista's next turno and what they've earned since the last payment. */
export default async function MisTurnosPage() {
  const ctx = await requireEquipo("/turno/mis-turnos");
  soloEnCelular(ctx);
  const hoy = todayInTz(ctx.sede.tz);
  const [cuentas, proximo] = await Promise.all([
    cuentasBaristas(ctx.admin, ctx.organizationId, [ctx.actor.profileId]),
    proximoTurnoDe(ctx.admin, ctx.restaurantId, ctx.actor.profileId, hoy, nowInTz(ctx.sede.tz)),
  ]);
  const cuenta = cuentas.get(ctx.actor.profileId)!;
  return (
    <MisTurnosScreen
      actor={actorOf(ctx)}
      tz={ctx.sede.tz}
      serverNow={ahoraMs()}
      hoy={hoy}
      proximo={proximo}
      cuenta={cuenta}
    />
  );
}
