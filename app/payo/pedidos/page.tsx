import type { Metadata, Viewport } from "next";
import { requireEquipo } from "@/app/turno/_components/gate";
import { body, display } from "@/app/menu/fonts";
import { cargarPedidos } from "@/app/(admin)/inventario/pedidos/cargar";
import { cargarPedidosEquipo, vistaEquipo } from "@/app/turno/pedidos/cargar";
import { PedidosPayo } from "./pedidos-payo";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Pedidos · Payo",
  manifest: "/payo/manifest.webmanifest",
  icons: { icon: "/payo/icon.svg", apple: "/payo/apple-touch-icon.png" },
};
export const viewport: Viewport = { themeColor: "#f9f7e8" };

/**
 * «Pedidos» inside Payo, with Payo's own look. The admin (on their own phone)
 * gets «Por pedir», «Confirmados» and «Recibidos»; the rest of the team (and
 * anyone on the shared tablet) only the last two.
 */
export default async function PayoPedidosPage() {
  const ctx = await requireEquipo("/payo/pedidos");
  const { tz, name } = ctx.sede;
  const esAdmin = ctx.actor.role === "admin" && !ctx.actor.viaDevice;
  let datos: React.ComponentProps<typeof PedidosPayo>;
  if (esAdmin) {
    const { raw, movil } = await cargarPedidos(ctx.admin, ctx.organizationId, tz, name);
    const { grupos, unidades, nuevos, porConfirmar, proveedores, today } = movil;
    datos = { ...vistaEquipo(raw.pedidos, raw.recibidos, raw.chats, tz), pedir: { grupos, unidades, nuevos, porConfirmar, proveedores, today } };
  } else datos = { ...(await cargarPedidosEquipo(ctx)), pedir: null };
  return (
    <div className={`${display.variable} ${body.variable}`} data-payo-pedidos={esAdmin ? "admin" : "equipo"}>
      <PedidosPayo {...datos} />
    </div>
  );
}
