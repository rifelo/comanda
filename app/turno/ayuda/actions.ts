"use server";

import { z } from "zod";
import { requireTurnoContext } from "@/lib/turno/server";
import { conversacionPropia, listarConversaciones, mensajesDe } from "@/lib/asistente/db";
import type { ConversacionResumen, MensajeChat } from "@/lib/asistente/tipos";

const uuid = z.string().uuid();

export async function cargarConversacion(id: string): Promise<MensajeChat[]> {
  if (!uuid.safeParse(id).success) return [];
  const ctx = await requireTurnoContext();
  return mensajesDe(ctx, id);
}

/**
 * The chat list after a question. On the shared tablet only the chats this
 * screen already shows (`visibles`) come back, never the person's history.
 */
export async function refrescarConversaciones(visibles: string[] = []): Promise<ConversacionResumen[]> {
  const ctx = await requireTurnoContext();
  const todas = await listarConversaciones(ctx);
  if (!ctx.actor.viaDevice) return todas;
  const ok = new Set(visibles);
  return todas.filter((c) => ok.has(c.id));
}

export async function borrarConversacion(id: string): Promise<{ ok: boolean }> {
  if (!uuid.safeParse(id).success) return { ok: false };
  const ctx = await requireTurnoContext();
  if (!(await conversacionPropia(ctx, id))) return { ok: false };
  const { error } = await ctx.admin.from("asistente_conversaciones").delete().eq("id", id);
  return { ok: !error };
}

/** Thumbs up / down on an answer (null clears it). Only on this person's chats. */
export async function calificarRespuesta(conversacionId: string, mensajeId: string, util: 1 | -1 | null, nota?: string): Promise<{ ok: boolean }> {
  if (!uuid.safeParse(conversacionId).success || !uuid.safeParse(mensajeId).success) return { ok: false };
  const ctx = await requireTurnoContext();
  if (!(await conversacionPropia(ctx, conversacionId))) return { ok: false };
  const { error } = await ctx.admin
    .from("asistente_mensajes")
    // A 👎 may carry «what was missing» (Payo's nightly review reads it).
    .update({ util, ...(nota !== undefined ? { nota: nota.trim().slice(0, 500) || null } : util !== -1 ? { nota: null } : {}) })
    .eq("id", mensajeId)
    .eq("conversacion_id", conversacionId)
    .eq("rol", "assistant");
  return { ok: !error };
}
