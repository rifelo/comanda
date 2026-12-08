import type { Metadata, Viewport } from "next";
import { listarConversaciones, mensajesDe } from "@/lib/asistente/db";
import { param, requireEquipo, withQuery, type SearchParams } from "@/app/turno/_components/gate";
import { body, display } from "@/app/menu/fonts";
import { panelPayo } from "./panel";
import { PayoScreen } from "./payo-screen";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Payo · turnos PA'YO",
  manifest: "/payo/manifest.webmanifest",
  icons: { icon: "/payo/icon.svg", apple: "/payo/apple-touch-icon.png" },
  appleWebApp: { capable: true, title: "Payo", statusBarStyle: "default" },
};
export const viewport: Viewport = { themeColor: "#f9f7e8" };

/**
 * Payo (payo.co-manda.com): the team's shift agent. Home = the cover
 * requests and the next 7 days of the schedule; underneath, a chat with the
 * agent that can read the schedule and move turnos (lib/turnos-agente).
 */
export default async function PayoPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const ctx = await requireEquipo(withQuery("/payo", sp, ["c"]));
  const pedida = param(sp, "c");
  const [panel, conversaciones, mensajes] = await Promise.all([
    panelPayo(ctx),
    listarConversaciones(ctx, "payo"),
    pedida ? mensajesDe(ctx, pedida) : Promise.resolve([]),
  ]);
  const abierta = pedida && conversaciones.some((c) => c.id === pedida) ? pedida : null;
  return (
    <div className={`${display.variable} ${body.variable}`}>
      <PayoScreen
        nombre={ctx.actor.fullName.trim().split(/\s+/)[0] ?? ""}
        nombreCompleto={ctx.actor.fullName}
        sede={ctx.sede.name}
        panel={panel}
        conversaciones={conversaciones}
        inicial={{ id: abierta, mensajes: abierta ? mensajes : [] }}
      />
    </div>
  );
}
