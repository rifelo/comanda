import { z } from "zod";
import { requireTurnoContext } from "@/lib/turno/server";
import { carpetaFotosPayo, conversacionPropia, crearConversacion, guardarMensaje, guardarSesionAgente, mensajesDe, sesionAgente } from "@/lib/asistente/db";
import { tituloDe } from "@/lib/asistente/tipos";
import { responderPayo } from "@/lib/turnos-agente/agente";
import { consolaActiva, responderConsola, SESION_MAX_MS } from "@/lib/turnos-agente/consola";

export const dynamic = "force-dynamic";
export const maxDuration = 180;

const Body = z.object({
  conversacionId: z.string().uuid().nullable(),
  pregunta: z.string().trim().max(4000),
  /** Photo paths from subirFotoPayo (the person's own folder). */
  fotos: z.array(z.string().min(10).max(300)).max(4).optional(),
});

/**
 * Payo (shift agent) question → streamed answer as plain text, like
 * /api/asistente. With PAYO_AGENT_ID set it runs on the Console agent
 * «PA'YO · Turnos» (one session per conversation); if that fails before any
 * text, the in-app loop answers instead. Tools run here either way; the chat
 * id comes back in `x-conversacion-id`.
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
  const fotos = parsed.data.fotos ?? [];
  if (fotos.some((f) => !f.startsWith(carpetaFotosPayo(ctx)) || f.includes(".."))) return Response.json({ error: "Foto inválida." }, { status: 400 });
  const pregunta = parsed.data.pregunta || (fotos.length ? "(Te mando estas fotos.)" : "");
  if (!pregunta) return Response.json({ error: "Pregunta inválida." }, { status: 400 });

  let conversacionId = parsed.data.conversacionId;
  const propia = conversacionId ? await conversacionPropia(ctx, conversacionId) : null;
  if (conversacionId && !propia) return Response.json({ error: "Esa conversación no existe." }, { status: 404 });
  const historial = conversacionId ? await mensajesDe(ctx, conversacionId) : [];
  const titulo = propia?.titulo ?? tituloDe(pregunta);
  conversacionId ??= await crearConversacion(ctx, titulo, "payo");
  await guardarMensaje(ctx, conversacionId, "user", pregunta, null, fotos);
  // Photos (and the receiving they start) need the in-app loop: it sees images and has the receiving tools.
  const conFotos = fotos.length > 0 || historial.slice(-12).some((m) => m.adjuntos?.length);

  const id = conversacionId;
  const c = ctx;
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      let texto = "";
      let version: string | null = null;
      const emitir = (t: string) => {
        texto += t;
        controller.enqueue(enc.encode(t));
      };
      try {
        let hecho = false;
        if (consolaActiva() && !conFotos) {
          // A new session has no history: only continue one that is recent; else
          // start over with the last turns as part of the question.
          const sesion = await sesionAgente(c, id, SESION_MAX_MS);
          const previo = !sesion && historial.length ? `(Conversación hasta ahora:\n${historial.slice(-8).map((m) => `${m.rol === "user" ? "Barista" : "Payo"}: ${m.contenido}`).join("\n")})\n\n` : "";
          try {
            for await (const t of responderConsola(c, sesion, `${previo}${pregunta}`, titulo, (s) => void guardarSesionAgente(c, id, s), (v) => (version = `consola·${v}`), req.signal)) emitir(t);
            hecho = !!texto.trim();
          } catch (e) {
            console.error("[payo] consola falló, sigo en la app:", e);
            await guardarSesionAgente(c, id, null).catch(() => {});
            if (texto.trim()) hecho = true; // already answered part of it; don't repeat
          }
        }
        if (!hecho) {
          for await (const t of responderPayo(c, historial, { texto: pregunta, fotos }, req.signal, (v) => (version = `app·${v}`))) emitir(t);
        }
      } catch (e) {
        console.error("[payo]", e);
        emitir(texto ? "\n\n…(se cortó la respuesta, pregunta otra vez)" : "No pude responder ahora. Intenta otra vez en un momento.");
      } finally {
        if (texto.trim()) await guardarMensaje(c, id, "assistant", texto, version).catch((e) => console.error("[payo] guardar", e));
        controller.close();
      }
    },
  });
  return new Response(body, {
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-conversacion-id": id },
  });
}
