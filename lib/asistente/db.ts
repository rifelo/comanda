import "server-only";
import type { TurnoContext } from "@/lib/turno/server";
import type { ConversacionResumen, MensajeChat } from "./tipos";

/** Every read and write is scoped to the signed-in person: their chats only. */
type Ctx = Pick<TurnoContext, "admin" | "organizationId" | "actor">;

/** «ayuda» = the Hoy/Ayuda chat; «payo» = the shift agent (payo.co-manda.com). */
export type Canal = "ayuda" | "payo";

/** Chat photos live with the purchase photos, under <org>/payo/<person>/. */
export const FOTOS_BUCKET = "compras-fotos";
export const carpetaFotosPayo = (ctx: Pick<Ctx, "organizationId" | "actor">) => `${ctx.organizationId}/payo/${ctx.actor.profileId}/`;

export async function listarConversaciones(ctx: Ctx, canal: Canal = "ayuda"): Promise<ConversacionResumen[]> {
  const { data } = await ctx.admin
    .from("asistente_conversaciones")
    .select("id, titulo, updated_at")
    .eq("organization_id", ctx.organizationId)
    .eq("profile_id", ctx.actor.profileId)
    .eq("canal", canal)
    .order("updated_at", { ascending: false })
    .limit(60);
  return (data ?? []).map((c: { id: string; titulo: string; updated_at: string }) => ({ id: c.id, titulo: c.titulo, updatedAt: c.updated_at }));
}

/** The chat if it belongs to this person, else null. */
export async function conversacionPropia(ctx: Ctx, id: string): Promise<{ id: string; titulo: string } | null> {
  const { data } = await ctx.admin
    .from("asistente_conversaciones")
    .select("id, titulo")
    .eq("organization_id", ctx.organizationId)
    .eq("profile_id", ctx.actor.profileId)
    .eq("id", id)
    .maybeSingle();
  return (data as { id: string; titulo: string } | null) ?? null;
}

export async function mensajesDe(ctx: Ctx, conversacionId: string): Promise<MensajeChat[]> {
  if (!(await conversacionPropia(ctx, conversacionId))) return [];
  const { data } = await ctx.admin
    .from("asistente_mensajes")
    .select("id, rol, contenido, util, adjuntos")
    .eq("conversacion_id", conversacionId)
    .order("created_at", { ascending: true });
  const filas = (data ?? []) as Array<MensajeChat & { adjuntos: string[] | null }>;
  // Photos travel as short-lived signed URLs (the bucket is private).
  const rutas = filas.flatMap((m) => m.adjuntos ?? []);
  const urls = new Map<string, string>();
  if (rutas.length) {
    const { data: firmadas } = await ctx.admin.storage.from(FOTOS_BUCKET).createSignedUrls(rutas, 60 * 60);
    for (const f of firmadas ?? []) if (f.path && f.signedUrl) urls.set(f.path, f.signedUrl);
  }
  return filas.map(({ adjuntos, ...m }) => (adjuntos?.length ? { ...m, adjuntos, fotos: adjuntos.map((r) => urls.get(r) ?? "") } : m));
}

export async function crearConversacion(ctx: Ctx, titulo: string, canal: Canal = "ayuda"): Promise<string> {
  const { data, error } = await ctx.admin
    .from("asistente_conversaciones")
    .insert({ organization_id: ctx.organizationId, profile_id: ctx.actor.profileId, titulo, canal })
    .select("id")
    .single();
  if (error || !data) throw new Error(`crearConversacion: ${error?.message ?? "sin fila"}`);
  return (data as { id: string }).id;
}

/** The Console session of a Payo conversation, if it is recent enough to continue. */
export async function sesionAgente(ctx: Ctx, conversacionId: string, maxMs: number): Promise<string | null> {
  const { data } = await ctx.admin.from("asistente_conversaciones").select("agente_sesion_id, agente_sesion_at").eq("id", conversacionId).maybeSingle();
  const f = data as { agente_sesion_id: string | null; agente_sesion_at: string | null } | null;
  if (!f?.agente_sesion_id || !f.agente_sesion_at) return null;
  return Date.now() - new Date(f.agente_sesion_at).getTime() < maxMs ? f.agente_sesion_id : null;
}

export async function guardarSesionAgente(ctx: Ctx, conversacionId: string, sesionId: string | null): Promise<void> {
  await ctx.admin
    .from("asistente_conversaciones")
    .update({ agente_sesion_id: sesionId, agente_sesion_at: sesionId ? new Date().toISOString() : null })
    .eq("id", conversacionId);
}

export async function guardarMensaje(ctx: Ctx, conversacionId: string, rol: "user" | "assistant", contenido: string, promptVersion?: string | null, adjuntos?: string[]): Promise<string> {
  const { data, error } = await ctx.admin
    .from("asistente_mensajes")
    .insert({ conversacion_id: conversacionId, rol, contenido, ...(promptVersion ? { prompt_version: promptVersion } : {}), ...(adjuntos?.length ? { adjuntos } : {}) })
    .select("id")
    .single();
  if (error || !data) throw new Error(`guardarMensaje: ${error?.message ?? "sin fila"}`);
  await ctx.admin.from("asistente_conversaciones").update({ updated_at: new Date().toISOString() }).eq("id", conversacionId);
  return (data as { id: string }).id;
}
