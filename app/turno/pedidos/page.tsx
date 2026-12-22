import { ahoraMs, actorOf, requireEquipo } from "@/app/turno/_components/gate";
import { EquipoShell } from "@/app/turno/_components/equipo";
import { PedidosScreen } from "./pedidos-screen";
import { cargarPedidosEquipo } from "./cargar";

export const dynamic = "force-dynamic";
export const metadata = { title: "Pedidos · Comanda" };

/**
 * «Pedidos» on the shared tablet: the orders the owner confirmed and that
 * haven't arrived («Confirmados»), received with a checklist of what was
 * ordered against what came, plus the photos, the invoice and the payment;
 * and the orders received in the last two weeks («Recibidos») with that same
 * comparison, to check later what came short. Payo shows the same (/payo/pedidos).
 */
export default async function PedidosPage() {
  const ctx = await requireEquipo("/turno/pedidos");
  const { pedidos, recibidos } = await cargarPedidosEquipo(ctx);
  return (
    <EquipoShell title="Pedidos" sub="Confirmados y recibidos" actor={actorOf(ctx)} tz={ctx.sede.tz} serverNow={ahoraMs()}>
      <PedidosScreen recibidos={recibidos} pedidos={pedidos} />
    </EquipoShell>
  );
}
