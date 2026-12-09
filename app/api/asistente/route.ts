import { z } from "zod";
import { requireTurnoContext } from "@/lib/turno/server";
import { getPosCatalog } from "@/lib/pos/catalog";
import { responder } from "@/lib/asistente/claude";
import { conversacionPropia, crearConversacion, guardarMensaje, mensajesDe } from "@/lib/asistente/db";
import { tituloDe } from "@/lib/asistente/tipos";
import { contextoPersona } from "@/lib/asistente/persona";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const Body = z.object({
  conversacionId: z.string().uuid().nullable(),
  pregunta: z.string().trim().min(1).max(4000),
});

/**
 * «Ayuda» question → streamed answer (plain text chunks). The chat id comes
 * back in `x-conversacion-id` (a new one when the question opens a chat).
 * The question is saved before asking; the answer when the stream ends.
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
  const [historial, catalog, org, contexto] = await Promise.all([
    conversacionId ? mensajesDe(ctx, conversacionId) : Promise.resolve([]),
    getPosCatalog({ organizationId: ctx.organizationId, userId: null, orgName: "", client: ctx.admin }),
    ctx.admin.from("organizations").select("name").eq("id", ctx.organizationId).maybeSingle(),
    // On the shared tablet the answer must not carry this person's pay or turnos.
    (ctx.actor.viaDevice ? Promise.resolve(undefined) : contextoPersona(ctx)).catch((e) => {
      console.error("[asistente] contexto", e);
      return undefined;
    }),
  ]);
  conversacionId ??= await crearConversacion(ctx, tituloDe(pregunta));
  await guardarMensaje(ctx, conversacionId, "user", pregunta);

  const id = conversacionId;
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      let texto = "";
      try {
        for await (const delta of responder(
          {
            nombreLocal: (org.data as { name?: string } | null)?.name || "la cafetería",
            nombrePersona: ctx.actor.fullName,
            catalog,
            historial,
            pregunta,
            contexto,
          },
          req.signal,
        )) {
          texto += delta;
          controller.enqueue(enc.encode(delta));
        }
      } catch (e) {
        console.error("[asistente]", e);
        const aviso = texto ? "\n\n…(se cortó la respuesta, pregunta otra vez)" : "No pude responder ahora. Intenta otra vez en un momento.";
        texto += aviso;
        controller.enqueue(enc.encode(aviso));
      } finally {
        if (texto.trim()) await guardarMensaje(ctx, id, "assistant", texto).catch((e) => console.error("[asistente] guardar", e));
        controller.close();
      }
    },
  });
  return new Response(body, {
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-conversacion-id": id },
  });
}
