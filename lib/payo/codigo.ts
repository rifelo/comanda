import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * «Tu código para la tablet»: a 4-digit code that changes every minute, shown
 * in Payo on the barista's own phone and typed on the shop tablet to sign in
 * (the «Llegué»). Like an authenticator app (HOTP truncation over a time
 * window), keyed by a server secret and the person's id, so only a phone
 * signed in as that person can show it. The tablet accepts the current and
 * the previous window (up to ~2 min to type it) and each window only once.
 */
export const VENTANA_MS = 60_000;

export function ventanaDe(ms: number): number {
  return Math.floor(ms / VENTANA_MS);
}

export function codigoPara(secreto: Buffer | string, profileId: string, ventana: number): string {
  const mac = createHmac("sha256", secreto).update(`${profileId}:${ventana}`).digest();
  const off = mac[mac.length - 1] & 0x0f;
  const n = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(n % 10_000).padStart(4, "0");
}

/** The window the code belongs to (current or previous), or null. */
export function verificarCodigo(secreto: Buffer | string, profileId: string, codigo: string, ahoraMs: number): number | null {
  if (!/^\d{4}$/.test(codigo)) return null;
  const actual = ventanaDe(ahoraMs);
  for (const v of [actual, actual - 1]) {
    const esperado = codigoPara(secreto, profileId, v);
    if (timingSafeEqual(Buffer.from(esperado), Buffer.from(codigo))) return v;
  }
  return null;
}

/** What Payo shows: the code and how long until it changes. */
export function codigoActual(secreto: Buffer | string, profileId: string, ahoraMs: number): { codigo: string; cambiaEnMs: number } {
  const v = ventanaDe(ahoraMs);
  return { codigo: codigoPara(secreto, profileId, v), cambiaEnMs: (v + 1) * VENTANA_MS - ahoraMs };
}

/** The key: derived from the auth secret, so there is no new env var to keep. */
export function secretoCodigos(): Buffer {
  const base = process.env.BETTER_AUTH_SECRET;
  if (!base) throw new Error("BETTER_AUTH_SECRET no está configurado");
  return createHmac("sha256", base).update("payo-codigo-tablet-v1").digest();
}
