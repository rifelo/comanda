import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays } from "./barista";
import { comisiones, type LineaComision, type PedidoComision, type ResultadoComisiones, type VasoComision } from "./comisiones";

/** Local date (Colombia, UTC-5, no DST) of a timestamp. */
const fechaLocal = (iso: string) => new Date(Date.parse(iso) - 5 * 3600_000).toISOString().slice(0, 10);

/** Comisiones (torta/pastel + vasos calificados) of one sede for the week starting `lunes` (YYYY-MM-DD). */
export async function comisionesSemana(admin: SupabaseClient, restaurantId: string, lunes: string): Promise<ResultadoComisiones> {
  const desde = `${lunes}T05:00:00.000Z`;
  const hasta = `${addDays(lunes, 7)}T05:00:00.000Z`;
  const [{ data: ords }, { data: pres }] = await Promise.all([
    admin
      .from("ordenes")
      .select("id, created_at, orden_items(kind, producto_id, combo_id)")
      .eq("restaurant_id", restaurantId)
      .eq("status", "pagada")
      .gte("created_at", desde)
      .lt("created_at", hasta),
    admin
      .from("sede_presencias")
      .select("profile_id, llego_at, salio_at")
      .eq("restaurant_id", restaurantId)
      .lt("llego_at", hasta)
      .or(`salio_at.is.null,salio_at.gte.${desde}`),
  ]);
  type Item = { kind: string; producto_id: string | null; combo_id: string | null };
  const ordenes = (ords ?? []) as Array<{ id: string; created_at: string; orden_items: Item[] }>;
  const ordenIds = ordenes.map((o) => o.id);

  const comboIds = [...new Set(ordenes.flatMap((o) => o.orden_items.map((i) => i.combo_id).filter((x): x is string => !!x)))];
  const [{ data: cItems }, { data: califs }] = await Promise.all([
    comboIds.length ? admin.from("combo_items").select("combo_id, producto_id").in("combo_id", comboIds) : Promise.resolve({ data: [] }),
    ordenIds.length
      ? admin.from("calificaciones").select("orden_id, usada_at, estrellas, cliente_id").in("orden_id", ordenIds).not("usada_at", "is", null)
      : Promise.resolve({ data: [] }),
  ]);
  const porCombo = new Map<string, string[]>();
  for (const r of (cItems ?? []) as Array<{ combo_id: string; producto_id: string }>) {
    porCombo.set(r.combo_id, [...(porCombo.get(r.combo_id) ?? []), r.producto_id]);
  }

  const prodIds = [
    ...new Set([
      ...ordenes.flatMap((o) => o.orden_items.map((i) => i.producto_id).filter((x): x is string => !!x)),
      ...[...porCombo.values()].flat(),
    ]),
  ];
  const [{ data: prods }, { data: cats }] = await Promise.all([
    prodIds.length ? admin.from("productos").select("id, name, category_id").in("id", prodIds) : Promise.resolve({ data: [] }),
    admin.from("producto_categorias").select("id, label, parent_id"),
  ]);
  const cat = new Map(((cats ?? []) as Array<{ id: string; label: string; parent_id: string | null }>).map((c) => [c.id, c]));
  const info = new Map<string, LineaComision>();
  for (const p of (prods ?? []) as Array<{ id: string; name: string; category_id: string | null }>) {
    const c = p.category_id ? cat.get(p.category_id) : undefined;
    // Drinks live under «Café» / «Sin café» (Caliente, Frío, Jugos, Envasadas, Kombucha).
    const padre = (c?.parent_id ? cat.get(c.parent_id)?.label : "")?.toLowerCase() ?? "";
    info.set(p.id, { nombre: p.name, cat: padre === "café" || padre === "sin café" ? "bebida" : (c?.label ?? null) });
  }

  const at = new Map(ordenes.map((o) => [o.id, o.created_at]));
  const pedidos: PedidoComision[] = ordenes.map((o) => {
    const lineas: LineaComision[] = [];
    for (const it of o.orden_items) {
      const ids = it.kind === "combo" && it.combo_id ? (porCombo.get(it.combo_id) ?? []) : it.producto_id ? [it.producto_id] : [];
      for (const id of ids) {
        const l = info.get(id);
        if (l) lineas.push(l);
      }
    }
    return { id: o.id, at: o.created_at, fecha: fechaLocal(o.created_at), lineas };
  });
  const vasos: VasoComision[] = ((califs ?? []) as Array<{ orden_id: string; usada_at: string | null; estrellas: number | null; cliente_id: string | null }>).map(
    (c) => {
      const ordenAt = at.get(c.orden_id)!;
      return { ordenAt, fecha: fechaLocal(ordenAt), usadaAt: c.usada_at, estrellas: c.estrellas, clienteId: c.cliente_id };
    },
  );

  return comisiones(
    pedidos,
    vasos,
    ((pres ?? []) as Array<{ profile_id: string; llego_at: string; salio_at: string | null }>).map((p) => ({
      profileId: p.profile_id,
      desde: p.llego_at,
      hasta: p.salio_at,
    })),
  );
}
