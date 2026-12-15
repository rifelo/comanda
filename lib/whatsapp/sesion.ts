/**
 * Pure helpers for how the agent paces a conversation. A chat that went quiet
 * for a while starts over (like a person at the counter greeting a customer
 * who comes back later); what we know of them lives in their client file.
 */
export const SILENCIO_NUEVA_SESION_MS = 60 * 60 * 1000;

/** Keep only the latest session: everything after the last silence longer than `silencioMs`. */
export function ultimaSesion<T extends { at: Date }>(turnos: T[], silencioMs = SILENCIO_NUEVA_SESION_MS): T[] {
  let desde = 0;
  for (let i = 1; i < turnos.length; i++) {
    if (turnos[i].at.getTime() - turnos[i - 1].at.getTime() > silencioMs) desde = i;
  }
  return turnos.slice(desde);
}

/** Structured output sometimes leaves JSON debris at the end («…Dra. Pilar.”,», «…saliera.}»). */
export function limpiarCampo(v: string | null | undefined): string | null {
  const t = (v ?? "").replace(/[\s"'“”{}\[\],;]+$/u, "").replace(/^[\s"'“”{}\[\],;]+/u, "").trim();
  return t && !/^(null|ninguno|—|-)$/i.test(t) ? t : null;
}

/** A past chat as lines for the client-file reader: «13-dic 7:40 cliente: …». */
export function chatComoTexto(mensajes: { autor: string; texto: string; at: Date }[], maxCaracteres = 400): string {
  const fmt = new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const quien: Record<string, string> = { cliente: "cliente", agente: "café (asistente)", equipo: "café (persona del equipo)" };
  return mensajes
    .filter((m) => m.texto !== "[mensaje del equipo]")
    .map((m) => `${fmt.format(m.at)} ${quien[m.autor] ?? m.autor}: ${m.texto.replace(/\s+/g, " ").slice(0, maxCaracteres)}`)
    .join("\n");
}

/** WhatsApp's per-recipient limit answers 429; Meta allows ~1 message every 6 s to the same person. */
export const esLimitePorNumero = (mensaje: string) => /\b429\b|131056|too many requests/i.test(mensaje);
export const ESPERA_LIMITE_MS = 6_500;

/** Midnight in Yopal (UTC−5, no daylight saving) of the day `d` falls in. */
export function inicioDiaBogota(d: Date): Date {
  const local = new Date(d.getTime() - 5 * 3600_000);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), 5));
}
