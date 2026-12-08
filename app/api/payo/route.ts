import { z } from "zod";
import { requireTurnoContext } from "@/lib/turno/server";
import { conversacionPropia, crearConversacion, guardarMensaje, mensajesDe } from "@/lib/asistente/db";
import { tituloDe } from "@/lib/asistente/tipos";
import { responderPayo } from "@/lib/turnos-agente/agente";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const Body = z.object({
  conversacionId: z.string().uuid().nullable(),
  pregunta: z.string().trim().min(1).max(4000),
});

/**
 * Payo (shift agent) question → streamed answer as plain text, like
 * /api/asistente. Tools run server-side between rounds; the chat id comes
 * back in `x-conversacion-id`.
 */
export async function POST(req: Request) {
  let ctx;
  try {
    ctx = await requireTurnoContext();
  } catch {
    return Response.json({ error: "Inicia sesión otra vez." }, { status: 401 });
  }
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Pregunta inválida." }, { status: 400 });
  const { pregunta } = parsed.data;

  let conversacionId = parsed.data.conversacionId;
  if (conversacionId && !(await conversacionPropia(ctx, conversacionId))) {
    return Response.json({ error: "Esa conversación no existe." }, { status: 404 });
  }
  const historial = conversacionId ? await mensajesDe(ctx, conversacionId) : [];
  conversacionId ??= await crearConversacion(ctx, tituloDe(pregunta), "payo");
  await guardarMensaje(ctx, conversacionId, "user", pregunta);

  const id = conversacionId;
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      let texto = "";
      try {
        for await (const delta of responderPayo(ctx, historial, pregunta, req.signal)) {
          texto += delta;
          controller.enqueue(enc.encode(delta));
        }
      } catch (e) {
        console.error("[payo]", e);
        const aviso = texto ? "\n\n…(se cortó la respuesta, pregunta otra vez)" : "No pude responder ahora. Intenta otra vez en un momento.";
        texto += aviso;
        controller.enqueue(enc.encode(aviso));
      } finally {
        if (texto.trim()) await guardarMensaje(ctx, id, "assistant", texto).catch((e) => console.error("[payo] guardar", e));
        controller.close();
      }
    },
  });
  return new Response(body, {
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-conversacion-id": id },
  });
}
