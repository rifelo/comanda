import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * «¿Quién cuenta?» on the shared tablet (docs/independizar/PLAN.md): the
 * person types their Payo code once, while online, and the server answers a
 * signature that names them for a few hours. The count or the «Recibir la
 * caja» carries the signature, so it can still go out later from the
 * offline queue (the 4-digit code itself expires in a minute or two).
 *
 * Format: `<profileId>.<restaurantId>.<expMs>.<mac>` — tied to the sede so a
 * signature from one sede never signs in another.
 */
export const FIRMA_VIGENTE_MS = 12 * 3600_000;

function mac(secreto: Buffer | string, cuerpo: string): string {
  return createHmac("sha256", secreto).update(`caja-firma:${cuerpo}`).digest("base64url");
}

export function firmar(secreto: Buffer | string, profileId: string, restaurantId: string, ahoraMs: number): string {
  const cuerpo = `${profileId}.${restaurantId}.${ahoraMs + FIRMA_VIGENTE_MS}`;
  return `${cuerpo}.${mac(secreto, cuerpo)}`;
}

/** The profileId the signature names, or null (forged, other sede, expired). */
export function leerFirma(secreto: Buffer | string, firma: string, restaurantId: string, ahoraMs: number): string | null {
  const partes = firma.split(".");
  if (partes.length !== 4) return null;
  const [profileId, sede, exp, firmaMac] = partes;
  if (sede !== restaurantId || !/^\d+$/.test(exp) || Number(exp) < ahoraMs) return null;
  const esperado = Buffer.from(mac(secreto, `${profileId}.${sede}.${exp}`));
  const dado = Buffer.from(firmaMac);
  if (esperado.length !== dado.length || !timingSafeEqual(esperado, dado)) return null;
  return /^[0-9a-f-]{36}$/i.test(profileId) ? profileId : null;
}
