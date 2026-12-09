import { listarConversaciones, mensajesDe } from "@/lib/asistente/db";
import { PROCEDIMIENTOS } from "@/lib/asistente/conocimiento.generated";
import { param, requireEquipo, withQuery, type SearchParams } from "../_components/gate";
import { AyudaScreen } from "./ayuda-screen";

export const dynamic = "force-dynamic";
export const metadata = { title: "Ayuda · Comanda" };

/** «Ayuda»: each barista's own ChatGPT-style chat about procedures and recipes. */
export default async function AyudaPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const ctx = await requireEquipo(withQuery("/turno/ayuda", sp, ["c"]));
  // On the shared tablet the history would show one person's chats to everybody: start blank there.
  const pedida = ctx.actor.viaDevice ? null : param(sp, "c");
  const [conversaciones, mensajes] = await Promise.all([
    ctx.actor.viaDevice ? Promise.resolve([]) : listarConversaciones(ctx),
    pedida ? mensajesDe(ctx, pedida) : Promise.resolve([]),
  ]);
  const abierta = pedida && conversaciones.some((c) => c.id === pedida) ? pedida : null;
  return (
    <AyudaScreen
      persona={ctx.actor.fullName}
      conversaciones={conversaciones}
      inicial={{ id: abierta, mensajes: abierta ? mensajes : [] }}
      fuentes={Object.fromEntries(PROCEDIMIENTOS.map((p) => [p.codigo, { titulo: p.titulo, driveId: p.driveId }]))}
    />
  );
}
