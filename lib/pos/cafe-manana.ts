/**
 * «Café de la mañana» (dueño, 14-dic-2026): hot coffee costs $1.000 less
 * before 9:00 a. m. (Bogotá). It is a real modifier group on the eligible
 * products — single, optional, one option with −$1.000 — so the discount is
 * stored in each line's mods and survives edits, splits, combines and the
 * owner-approved discounts, which all re-price from the mods.
 *
 * The register selects it by default before 9; the server drops it from any
 * new order taken at 9:00 or later (and from WhatsApp orders).
 */
import type { ModSelection, PosCatalog } from "./types";

export const CAFE_MANANA_GRUPO = "Café de la mañana";
export const CAFE_MANANA_OPCION = "Antes de las 9";
export const CAFE_MANANA_HORA_FIN = 9;

const GRACIA_MS = 10 * 60_000;

/** Hour of the day in Bogotá (UTC−5, no DST). */
function horaBogota(at: Date): number {
  return (at.getUTCHours() + 24 - 5) % 24;
}

export function esHoraCafeManana(at: Date): boolean {
  return horaBogota(at) < CAFE_MANANA_HORA_FIN;
}

/** Id of the «Café de la mañana» group in this catalog, if it exists. */
export function grupoCafeManana(catalog: Pick<PosCatalog, "modGroups">): string | null {
  for (const gid in catalog.modGroups) {
    if (catalog.modGroups[gid]?.name?.trim() === CAFE_MANANA_GRUPO) return gid;
  }
  return null;
}

/** The selection without the morning price when it does not apply at `at` (null = never). */
export function sinCafeMananaFueraDeHora(
  mods: ModSelection | undefined,
  gid: string | null,
  at: Date | null,
): ModSelection | undefined {
  if (!mods || !gid || !(gid in mods) || !mods[gid]) return mods;
  // 10 minutes of grace: a ticket started at 8:58 and charged at 9:03 keeps its price.
  if (at && esHoraCafeManana(new Date(at.getTime() - GRACIA_MS))) return mods;
  return { ...mods, [gid]: null };
}
