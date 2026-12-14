import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { CONSIGNACION, DESTINO_TXT, errorConsignacion, montoSobre, siguienteNumero, totalSobres, type Consignacion, type Sobre } from "./consignaciones";

const desdeUtc = () => `${CONSIGNACION.desde}T05:00:00.000Z`; // Colombia midnight (UTC-5)
const fechaLocal = (iso: string) => new Date(Date.parse(iso) - 5 * 3600_000).toISOString().slice(0, 10);

/** Day-close sobres of the sede not deposited yet (oldest first). */
export async function sobresPendientes(db: SupabaseClient, scope: { orgId: string; restaurantId: string }): Promise<Sobre[]> {
  const { data, error } = await db
    .from("caja_cierres")
    .select("id, ventana_hasta, contado_cop, base_dejada_cop, quien:profiles!caja_cierres_counted_by_fkey(full_name)")
    .eq("organization_id", scope.orgId)
    .eq("restaurant_id", scope.restaurantId)
    .eq("tipo", "cierre")
    .neq("status", "rechazado")
    .is("consignacion_id", null)
    .gte("ventana_hasta", desdeUtc())
    .order("ventana_hasta", { ascending: true });
  if (error) throw new Error(`sobres: ${error.message}`);
  return ((data ?? []) as unknown as Array<{ id: string; ventana_hasta: string; contado_cop: number; base_dejada_cop: number; quien: { full_name: string | null } | { full_name: string | null }[] | null }>)
    .map((r) => {
      const q = Array.isArray(r.quien) ? r.quien[0] : r.quien;
      return { cierreId: r.id, fecha: fechaLocal(r.ventana_hasta), hasta: r.ventana_hasta, quien: q?.full_name ?? null, monto: montoSobre(r.contado_cop, r.base_dejada_cop) };
    })
    .filter((s) => s.monto > 0);
}

export async function listConsignaciones(db: SupabaseClient, orgId: string, limit = 30): Promise<Consignacion[]> {
  const { data } = await db
    .from("consignaciones")
    .select("id, numero, sobres_cop, monto_cop, destino, donde, foto_path, nota, hecha_at, quien:profiles!consignaciones_hecha_por_fkey(full_name), cierres:caja_cierres(id)")
    .eq("organization_id", orgId)
    .order("numero", { ascending: false })
    .limit(limit);
  return ((data ?? []) as unknown as Array<Record<string, unknown>>).map((r) => {
    const q = (Array.isArray(r.quien) ? r.quien[0] : r.quien) as { full_name: string | null } | null;
    return {
      id: r.id as string,
      numero: r.numero as number,
      sobres: r.sobres_cop as number,
      monto: r.monto_cop as number,
      destino: r.destino as string,
      donde: r.donde as string,
      fotoPath: (r.foto_path as string | null) ?? null,
      nota: (r.nota as string | null) ?? null,
      quien: q?.full_name ?? null,
      hechaAt: r.hecha_at as string,
      cantidadSobres: Array.isArray(r.cierres) ? r.cierres.length : 0,
    };
  });
}

export async function numeroSiguiente(db: SupabaseClient, orgId: string): Promise<number> {
  const { data } = await db.from("consignaciones").select("numero").eq("organization_id", orgId).order("numero", { ascending: false }).limit(1).maybeSingle();
  return siguienteNumero((data as { numero: number } | null)?.numero ?? null);
}

/**
 * Saves the consignación of exactly the sobres the person saw (`cierreIds`).
 * If one of them was deposited meanwhile, nothing is saved.
 */
export async function registrarConsignacion(
  db: SupabaseClient,
  input: { orgId: string; restaurantId: string; by: string; cierreIds: string[]; monto: number; nota: string; fotoPath: string | null },
): Promise<{ ok: true; numero: number } | { ok: false; error: string }> {
  const pendientes = await sobresPendientes(db, input);
  const elegidos = pendientes.filter((s) => input.cierreIds.includes(s.cierreId));
  if (elegidos.length !== new Set(input.cierreIds).size) return { ok: false, error: "Algún sobre ya fue consignado. Recarga la página." };
  const sobres = totalSobres(elegidos);
  const err = errorConsignacion({ sobres, monto: input.monto, nota: input.nota, cantidad: elegidos.length });
  if (err) return { ok: false, error: err };

  for (let intento = 0; intento < 3; intento++) {
    const numero = await numeroSiguiente(db, input.orgId);
    const { data, error } = await db
      .from("consignaciones")
      .insert({
        organization_id: input.orgId,
        restaurant_id: input.restaurantId,
        numero,
        sobres_cop: sobres,
        monto_cop: Math.round(input.monto),
        destino: DESTINO_TXT,
        donde: CONSIGNACION.donde,
        foto_path: input.fotoPath,
        nota: input.nota.trim() || null,
        hecha_por: input.by,
      })
      .select("id")
      .single();
    if (error) {
      if (/duplicate|unique/i.test(error.message)) continue; // someone took this number a moment ago
      return { ok: false, error: error.message };
    }
    const id = (data as { id: string }).id;
    const { data: upd } = await db.from("caja_cierres").update({ consignacion_id: id }).in("id", elegidos.map((s) => s.cierreId)).is("consignacion_id", null).select("id");
    if ((upd ?? []).length !== elegidos.length) {
      await db.from("caja_cierres").update({ consignacion_id: null }).eq("consignacion_id", id);
      await db.from("consignaciones").delete().eq("id", id);
      return { ok: false, error: "Algún sobre ya fue consignado. Recarga la página." };
    }
    return { ok: true, numero };
  }
  return { ok: false, error: "No se pudo numerar la consignación. Intenta de nuevo." };
}
