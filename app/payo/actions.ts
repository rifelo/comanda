"use server";

import { z } from "zod";
import { requireTurnoContext } from "@/lib/turno/server";
import { listarConversaciones } from "@/lib/asistente/db";
import type { ConversacionResumen } from "@/lib/asistente/tipos";
import { aceptar, cancelar } from "@/lib/turnos-agente/server";
import { MissingSttKeyError, RateLimitError, transcribeSegment } from "@/lib/ai/transcribe";
import { calendarioMes, panelPayo, type CalendarioPayo, type PanelPayo } from "./panel";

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

/** The month shown by a calendar card in the chat (live, not frozen in the message). */
export async function calendarioPayo(mes?: string): Promise<CalendarioPayo> {
  return calendarioMes(await requireTurnoContext(), mes && /^\d{4}-\d{2}$/.test(mes) ? mes : undefined);
}

/** The mic in the composer: one voice note → text (Groq Whisper, Spanish). */
export async function transcribirVoz(form: FormData): Promise<{ ok: true; texto: string } | { ok: false; error: string }> {
  await requireTurnoContext();
  const audio = form.get("audio");
  if (!(audio instanceof File) || audio.size === 0) return { ok: false, error: "No se grabó nada." };
  if (audio.size > 7 * 1024 * 1024) return { ok: false, error: "El audio es muy largo." };
  try {
    const texto = await transcribeSegment(audio, "Turnos de un café: Matutino, Noche, reemplazo, cubrir, lunes, martes, miércoles, jueves, viernes, sábado, domingo.");
    return texto ? { ok: true, texto } : { ok: false, error: "No te escuché, intenta otra vez." };
  } catch (e) {
    if (e instanceof RateLimitError) return { ok: false, error: "Muchos audios seguidos, espera unos segundos." };
    if (e instanceof MissingSttKeyError) return { ok: false, error: "El micrófono no está configurado." };
    return { ok: false, error: "No pude entender el audio." };
  }
}
