import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { seccionLecciones, type Leccion } from "@/lib/whatsapp/aprendizajes";

/**
 * What Payo («PA'YO · Turnos») has learned: lessons the nightly review
 * proposed and the owner approved (agente_lecciones, agente = 'turnos').
 */

/** Bumped by hand when Payo's fixed rules (reglasPayo in agente.ts) change. */
export const PROMPT_BASE_TURNOS = "turnos-2026-12-08c";

/** Base version plus the approved set, e.g. «turnos-2026-12-08c·L3-a1f0». */
export function versionTurnos(aprobadas: Leccion[]): string {
  if (!aprobadas.length) return `${PROMPT_BASE_TURNOS}·L0`;
  const ids = aprobadas.map((l) => l.id).sort().join(",");
  let h = 0;
  for (let i = 0; i < ids.length; i++) h = (h * 31 + ids.charCodeAt(i)) >>> 0;
  return `${PROMPT_BASE_TURNOS}·L${aprobadas.length}-${h.toString(16).slice(-4).padStart(4, "0")}`;
}

export type LeccionesTurnos = { lecciones: Leccion[]; texto: string; version: string };

export async function leccionesTurnos(db: SupabaseClient, orgId: string): Promise<LeccionesTurnos> {
  const { data } = await db
    .from("agente_lecciones")
    .select("id, texto")
    .eq("organization_id", orgId)
    .eq("agente", "turnos")
    .eq("estado", "aprobada")
    .order("created_at", { ascending: true });
  const lecciones = (data ?? []) as Leccion[];
  return { lecciones, texto: seccionLecciones(lecciones), version: versionTurnos(lecciones) };
}
