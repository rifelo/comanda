import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { requireEquipo } from "@/app/turno/_components/gate";
import { body, display } from "@/app/menu/fonts";
import { cargarPedidos } from "@/app/(admin)/inventario/pedidos/cargar";
import { PorPedirMobile } from "@/app/(admin)/inventario/pedidos/por-pedir-mobile";
import { cargarPedidosEquipo } from "@/app/turno/pedidos/cargar";
import { PedidosScreen } from "@/app/turno/pedidos/pedidos-screen";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Pedidos · Payo",
  manifest: "/payo/manifest.webmanifest",
  icons: { icon: "/payo/icon.svg", apple: "/payo/apple-touch-icon.png" },
};
export const viewport: Viewport = { themeColor: "#f9f7e8" };

/**
 * «Pedidos» inside Payo. The admin (on their own phone) gets the three tabs
 * of Inventario › Pedidos: «Por pedir», «Confirmados» and «Recibidos»; the
 * rest of the team (and anyone on the shared tablet) only «Confirmados» and
 * «Recibidos», where they receive what arrives — same screen as the tablet.
 */
export default async function PayoPedidosPage() {
  const ctx = await requireEquipo("/payo/pedidos");
  const esAdmin = ctx.actor.role === "admin" && !ctx.actor.viaDevice;
  const volver = (
    <Link href="/payo" className="inline-flex items-center gap-1 text-[15px] font-medium text-[#502b1c] no-underline px-4 pt-3.5" aria-label="Volver a Payo">
      <ChevronLeft size={18} /> Payo
    </Link>
  );
  if (esAdmin) {
    const { movil } = await cargarPedidos(ctx.admin, ctx.organizationId, ctx.sede.tz, ctx.sede.name);
    return (
      <div className={`${display.variable} ${body.variable}`} data-payo-pedidos="admin">
        {volver}
        <PorPedirMobile {...movil} />
      </div>
    );
  }
  const { pedidos, recibidos } = await cargarPedidosEquipo(ctx);
  return (
    <div className={`${display.variable} ${body.variable} min-h-dvh`} style={{ background: "#f9f7e8" }} data-payo-pedidos="equipo">
      {volver}
      <div className="max-w-2xl mx-auto px-4 pb-8">
        <h1 className="font-slab text-[28px] leading-9 m-0 pt-2 pb-1 text-[#502b1c]">Pedidos</h1>
        <p className="m-0 pb-3 text-[15px] text-[#606060]">Confirmados y recibidos</p>
        <PedidosScreen pedidos={pedidos} recibidos={recibidos} />
      </div>
    </div>
  );
}
