import "server-only";
import type { TurnoContext } from "@/lib/turno/server";
import type { ConversacionResumen, MensajeChat } from "./tipos";

/** Every read and write is scoped to the signed-in person: their chats only. */
type Ctx = Pick<TurnoContext, "admin" | "organizationId" | "actor">;

/** «ayuda» = the Hoy/Ayuda chat; «payo» = the shift agent (payo.co-manda.com). */
export type Canal = "ayuda" | "payo";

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
    .select("id, rol, contenido, util")
    .eq("conversacion_id", conversacionId)
    .order("created_at", { ascending: true });
  return (data ?? []) as MensajeChat[];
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

export async function guardarMensaje(ctx: Ctx, conversacionId: string, rol: "user" | "assistant", contenido: string): Promise<string> {
  const { data, error } = await ctx.admin
    .from("asistente_mensajes")
    .insert({ conversacion_id: conversacionId, rol, contenido })
    .select("id")
    .single();
  if (error || !data) throw new Error(`guardarMensaje: ${error?.message ?? "sin fila"}`);
  await ctx.admin.from("asistente_conversaciones").update({ updated_at: new Date().toISOString() }).eq("id", conversacionId);
  return (data as { id: string }).id;
}
