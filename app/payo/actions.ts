"use server";

import { z } from "zod";
import { requireTurnoContext } from "@/lib/turno/server";
import { carpetaFotosPayo, FOTOS_BUCKET, listarConversaciones } from "@/lib/asistente/db";
import type { ConversacionResumen } from "@/lib/asistente/tipos";
import { aceptar, cancelar } from "@/lib/turnos-agente/server";
import { MissingSttKeyError, RateLimitError, transcribeSegment } from "@/lib/ai/transcribe";
import { calendarioMes, panelPayo, tarjetaComprobante, type CalendarioPayo, type PanelPayo, type TarjetaComprobante } from "./panel";
import { listarComprobantes } from "@/lib/pagos/comprobantes";
import { historialHoras, type HistorialHoras } from "@/lib/pagos/historial";
import { codigoActual, secretoCodigos } from "@/lib/payo/codigo";

const uuid = z.string().uuid();

export async function refrescarPanel(): Promise<PanelPayo> {
  return panelPayo(await requireTurnoContext());
}

/** «Horas del equipo», read again every minute; null when the person is not an admin. */
export async function horasEquipo(): Promise<HistorialHoras | null> {
  const ctx = await requireTurnoContext();
  return ctx.actor.role === "admin" ? historialHoras(ctx.admin, ctx.organizationId) : null;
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

/** One receipt card for a [[comprobante:<id>]] marker: only the admin or its own barista. */
export async function comprobantePayo(id: string): Promise<TarjetaComprobante | null> {
  if (!z.string().uuid().safeParse(id).success) return null;
  const ctx = await requireTurnoContext();
  const [c] = await listarComprobantes(ctx.admin, ctx.organizationId, { id, limite: 1, ...(ctx.actor.role === "admin" ? {} : { profileId: ctx.actor.profileId }) });
  return c ? tarjetaComprobante(c, ctx.actor.profileId) : null;
}

/**
 * «Tu código para la tablet»: the 4 digits that sign this person in on the shop
 * tablet («Llegué»). Never on the tablet itself — there it would let whoever is
 * standing there sign in as the last person.
 */
export async function miCodigo(): Promise<{ ok: true; codigo: string; cambiaEnMs: number } | { ok: false; error: string }> {
  const ctx = await requireTurnoContext();
  if (ctx.actor.viaDevice) return { ok: false, error: "El código se ve en Payo en tu celular, no en la tablet." };
  return { ok: true, ...codigoActual(secretoCodigos(), ctx.actor.profileId, Date.now()) };
}

/**
 * A photo for Payo's chat (an invoice, what arrived). The phone shrinks it
 * first; it goes to the person's own folder and the path rides with the
 * message, so tools (recibir_pedido) can keep it with the order.
 */
export async function subirFotoPayo(formData: FormData): Promise<{ ok: true; path: string; url: string } | { ok: false; error: string }> {
  const file = formData.get("file");
  if (!(file instanceof Blob) || file.size === 0) return { ok: false, error: "Foto inválida." };
  if (file.size > 4 * 1024 * 1024) return { ok: false, error: "La foto es muy pesada; tómala otra vez." };
  const ctx = await requireTurnoContext();
  const path = `${carpetaFotosPayo(ctx)}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.jpg`;
  const { error } = await ctx.admin.storage.from(FOTOS_BUCKET).upload(path, file, { contentType: "image/jpeg", upsert: false });
  if (error) {
    console.error("[subirFotoPayo]", error);
    return { ok: false, error: "No se pudo subir la foto. Intenta de nuevo." };
  }
  const { data } = await ctx.admin.storage.from(FOTOS_BUCKET).createSignedUrl(path, 60 * 60);
  return { ok: true, path, url: data?.signedUrl ?? "" };
}
