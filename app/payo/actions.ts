"use server";

import { z } from "zod";
import { requireTurnoContext } from "@/lib/turno/server";
import { listarConversaciones } from "@/lib/asistente/db";
import type { ConversacionResumen } from "@/lib/asistente/tipos";
import { aceptar, cancelar } from "@/lib/turnos-agente/server";
import { panelPayo, type PanelPayo } from "./panel";

const uuid = z.string().uuid();

export async function refrescarPanel(): Promise<PanelPayo> {
  return panelPayo(await requireTurnoContext());
}

export async function conversacionesPayo(): Promise<ConversacionResumen[]> {
  return listarConversaciones(await requireTurnoContext(), "payo");
}

/** «Cubrir» on a request card: the turno moves to me right away. */
export async function cubrirTurno(id: string): Promise<{ ok: boolean; error?: string }> {
  if (!uuid.safeParse(id).success) return { ok: false, error: "Solicitud inválida." };
  const r = await aceptar(await requireTurnoContext(), id);
  return r.ok ? { ok: true } : { ok: false, error: r.error };
}

export async function cancelarSolicitud(id: string): Promise<{ ok: boolean; error?: string }> {
  if (!uuid.safeParse(id).success) return { ok: false, error: "Solicitud inválida." };
  const r = await cancelar(await requireTurnoContext(), id);
  return r.ok ? { ok: true } : { ok: false, error: r.error };
}
