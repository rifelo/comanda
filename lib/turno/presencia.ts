import type { SupabaseClient } from "@supabase/supabase-js";
import { todayInTz } from "@/lib/utils";
import type { Sede } from "./llegada";

/**
 * Who is in the local now (sede_presencias, mig 0115): a presence opens at
 * «Empezar turno» with the Payo code and closes at «Terminar turno» (or when
 * the turno is handed over). Only people present can be named on a task.
 *
 * `extra` = arrived without a turno of their own: paid by real hours
 * (lib/pagos/extras.ts). A presence left open past midnight is closed with
 * `salida_auto` — its hours wait until the owner writes the real exit time.
 */

export type Presente = { id: string; profileId: string; nombre: string; llegoAt: string; extra: boolean; instanceId: string | null };

/** Close yesterday's presences nobody ended (salida_auto: not paid until the owner fixes the time). */
async function cerrarOlvidadas(admin: SupabaseClient, sede: Sede, hoy: string): Promise<void> {
  const { error } = await admin
    .from("sede_presencias")
    .update({ salio_at: new Date().toISOString(), salida_auto: true })
    .eq("restaurant_id", sede.restaurantId)
    .is("salio_at", null)
    .lt("fecha", hoy);
  if (error) console.error("[presencia] olvidadas", error.message);
}

/** People in the local now, earliest first. */
export async function presentes(admin: SupabaseClient, sede: Sede): Promise<Presente[]> {
  const hoy = todayInTz(sede.tz);
  await cerrarOlvidadas(admin, sede, hoy);
  const { data } = await admin
    .from("sede_presencias")
    .select("id, profile_id, llego_at, extra, shift_instance_id, persona:profiles!sede_presencias_profile_id_fkey(full_name)")
    .eq("restaurant_id", sede.restaurantId)
    .eq("fecha", hoy)
    .is("salio_at", null)
    .order("llego_at");
  const filas = ((data ?? []) as Array<Record<string, unknown>>).map((r) => {
    const p = (Array.isArray(r.persona) ? r.persona[0] : r.persona) as { full_name?: string | null } | null;
    return { r, partes: (p?.full_name ?? "").trim().split(/\s+/).filter(Boolean) };
  });
  // Two people with the same first name: add the last name's initial («Juan P.»).
  const cuantos = new Map<string, number>();
  for (const f of filas) cuantos.set(f.partes[0] ?? "", (cuantos.get(f.partes[0] ?? "") ?? 0) + 1);
  return filas.map(({ r, partes }) => {
    const primero = partes[0] || "—";
    return {
      id: r.id as string,
      profileId: r.profile_id as string,
      nombre: (cuantos.get(primero) ?? 0) > 1 && partes[1] ? `${primero} ${partes[1][0]}.` : primero,
      llegoAt: r.llego_at as string,
      extra: !!r.extra,
      instanceId: (r.shift_instance_id as string | null) ?? null,
    };
  });
}

export async function estaPresente(admin: SupabaseClient, sede: Sede, profileId: string): Promise<boolean> {
  const { data } = await admin
    .from("sede_presencias")
    .select("id")
    .eq("restaurant_id", sede.restaurantId)
    .eq("profile_id", profileId)
    .eq("fecha", todayInTz(sede.tz))
    .is("salio_at", null)
    .maybeSingle();
  return !!data;
}

/**
 * Arrival: open this person's presence (idempotent — one open presence per
 * person). An open presence that was `extra` becomes a turno presence when
 * the person later starts a scheduled turno.
 */
export async function registrarPresencia(
  admin: SupabaseClient,
  sede: Sede,
  profileId: string,
  opts: { instanceId?: string | null; extra?: boolean } = {},
): Promise<void> {
  const hoy = todayInTz(sede.tz);
  await cerrarOlvidadas(admin, sede, hoy);
  const { data: abierta } = await admin
    .from("sede_presencias")
    .select("id, extra, shift_instance_id")
    .eq("restaurant_id", sede.restaurantId)
    .eq("profile_id", profileId)
    .is("salio_at", null)
    .maybeSingle();
  if (abierta) {
    if (opts.instanceId && !abierta.shift_instance_id) {
      // Was here without a turno; the extra hours stop where the turno starts.
      if (abierta.extra) {
        await admin.from("sede_presencias").update({ salio_at: new Date().toISOString() }).eq("id", abierta.id);
      } else {
        await admin.from("sede_presencias").update({ shift_instance_id: opts.instanceId }).eq("id", abierta.id);
        return;
      }
    } else {
      return;
    }
  }
  const { error } = await admin.from("sede_presencias").insert({
    organization_id: sede.orgId,
    restaurant_id: sede.restaurantId,
    profile_id: profileId,
    fecha: hoy,
    shift_instance_id: opts.instanceId ?? null,
    extra: !!opts.extra && !opts.instanceId,
  });
  if (error && !/duplicate|23505/i.test(error.message)) console.error("[presencia] registrar", error.message);
}

/** «Terminar turno»: close this person's presence. Returns it (with its hours) or null. */
export async function cerrarPresencia(
  admin: SupabaseClient,
  sede: Sede,
  profileId: string,
  opts: { auto?: boolean } = {},
): Promise<{ llegoAt: string; salioAt: string; extra: boolean } | null> {
  const salioAt = new Date().toISOString();
  const { data } = await admin
    .from("sede_presencias")
    .update({ salio_at: salioAt, ...(opts.auto ? { salida_auto: true } : {}) })
    .eq("restaurant_id", sede.restaurantId)
    .eq("profile_id", profileId)
    .is("salio_at", null)
    .select("llego_at, extra");
  const r = ((data ?? []) as Array<{ llego_at: string; extra: boolean }>)[0];
  return r ? { llegoAt: r.llego_at, salioAt, extra: !!r.extra } : null;
}

/** A turno was handed over (by hand or by the app): close the presences tied to it. */
export async function cerrarPresenciasDeTurno(admin: SupabaseClient, instanceId: string, opts: { auto?: boolean; at?: string } = {}): Promise<void> {
  const { error } = await admin
    .from("sede_presencias")
    .update({ salio_at: opts.at ?? new Date().toISOString(), ...(opts.auto ? { salida_auto: true } : {}) })
    .eq("shift_instance_id", instanceId)
    .is("salio_at", null);
  if (error) console.error("[presencia] cerrar turno", error.message);
}
