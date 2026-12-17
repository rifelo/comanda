import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays } from "./barista";
import { comisiones, tipoLinea, type ItemComision, type LineaComision, type PedidoComision, type ResultadoComisiones, type VasoComision } from "./comisiones";

/** Local date (Colombia, UTC-5, no DST) of a timestamp. */
const fechaLocal = (iso: string) => new Date(Date.parse(iso) - 5 * 3600_000).toISOString().slice(0, 10);

/** Team pool (torta/pastel + vasos calificados) of the given sedes for the week starting `lunes` (YYYY-MM-DD). */
export async function comisionesSemana(admin: SupabaseClient, restaurantIds: string[], lunes: string): Promise<ResultadoComisiones> {
  if (!restaurantIds.length) return { dias: [], torta: 0, vasos: 0, total: 0 };
  const desde = `${lunes}T05:00:00.000Z`;
  const hasta = `${addDays(lunes, 7)}T05:00:00.000Z`;
  const { data: ords } = await admin
    .from("ordenes")
    .select("id, folio, created_at, orden_items(kind, producto_id, combo_id, name, qty, position)")
    .in("restaurant_id", restaurantIds)
    .eq("status", "pagada")
    .gte("created_at", desde)
    .lt("created_at", hasta);
  type Item = { kind: string; producto_id: string | null; combo_id: string | null; name: string | null; qty: number | null; position: number | null };
  const ordenes = (ords ?? []) as Array<{ id: string; folio: string | null; created_at: string; orden_items: Item[] }>;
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
  const folio = new Map(ordenes.map((o) => [o.id, o.folio]));
  const pedidos: PedidoComision[] = ordenes.map((o) => {
    const lineas: LineaComision[] = [];
    const items: ItemComision[] = [];
    for (const it of [...o.orden_items].sort((a, b) => (a.position ?? 0) - (b.position ?? 0))) {
      const ids = it.kind === "combo" && it.combo_id ? (porCombo.get(it.combo_id) ?? []) : it.producto_id ? [it.producto_id] : [];
      const suyas: LineaComision[] = [];
      for (const id of ids) {
        const l = info.get(id);
        if (l) suyas.push(l);
      }
      lineas.push(...suyas);
      // A combo shows by its own name; it counts as torta if it carries one.
      const tipos = suyas.map(tipoLinea);
      const tipo = tipos.includes("torta") ? "torta" : tipos.includes("bebida") ? "bebida" : null;
      const nombre = it.name?.trim() || suyas.map((l) => l.nombre).join(" + ");
      const qty = Number(it.qty ?? 1) || 1;
      // Same thing twice (two Tintos for two people) reads as «2× Tinto».
      const igual = items.find((x) => x.nombre === nombre && x.tipo === tipo);
      if (igual) igual.qty += qty;
      else if (nombre) items.push({ nombre, qty, tipo });
    }
    return { id: o.id, folio: o.folio, at: o.created_at, fecha: fechaLocal(o.created_at), lineas, items };
  });
  const vasos: VasoComision[] = ((califs ?? []) as Array<{ orden_id: string; usada_at: string | null; estrellas: number | null; cliente_id: string | null }>).map(
    (c) => {
      const ordenAt = at.get(c.orden_id)!;
      return { ordenAt, fecha: fechaLocal(ordenAt), usadaAt: c.usada_at, estrellas: c.estrellas, clienteId: c.cliente_id, ordenId: c.orden_id, folio: folio.get(c.orden_id) ?? null };
    },
  );

  return comisiones(pedidos, vasos);
}
