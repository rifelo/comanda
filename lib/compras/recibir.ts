import "server-only";
import { z } from "zod";
import type { TurnoContext } from "@/lib/turno/server";
import { piezaDe } from "@/lib/inventario/niveles";
import { todayInTz } from "@/lib/utils";
import { justificacionPago, PAGOS_RECEPCION } from "@/lib/compras/recepcion";
import { crearMovimiento, turnoAbierto } from "@/lib/caja/movimientos-db";
import { unitCostFromPack } from "@/lib/cost";
import { recomputeProductosForIngrediente } from "@/lib/db/recetas";

/**
 * Receiving a supplier order, shared by the tablet («Pedidos») and Payo's chat.
 *
 * - `compraId`: an order waiting to arrive. Without it, `proveedorId` makes a
 *   new direct purchase (origen «directa») that is received in the same step.
 * - Each line is an order line (`itemId`) or something extra that came on the
 *   invoice (`ingredienteId`, or free `nombre` for what isn't in inventory).
 *   Order lines left out arrived as 0.
 * - `montoPagado`: how much was paid now (defaults to what is still owed).
 *   Less than owed → the rest stays owed; from the drawer → that exact cash out.
 */
export const LineaRecibida = z
  .object({
    itemId: z.string().uuid().optional(),
    ingredienteId: z.string().uuid().optional(),
    nombre: z.string().trim().min(1).max(120).optional(),
    /** Pieces when the item is counted in pieces, else its stock unit. */
    recibida: z.number().min(0).max(10_000_000),
    /** What the invoice charged for the whole line (COP). */
    costo: z.number().int().min(0).max(100_000_000).nullable().optional(),
  })
  .refine((l) => l.itemId || l.ingredienteId || l.nombre, "Cada línea necesita un ítem.");

export const RecibirSchema = z
  .object({
    compraId: z.string().uuid().optional(),
    proveedorId: z.string().uuid().optional(),
    lineas: z.array(LineaRecibida).min(1).max(200),
    fotoRecibido: z.string().min(10).max(300),
    fotoFactura: z.string().min(10).max(300),
    facturaTotal: z.number().int().positive().max(100_000_000),
    pago: z.enum(PAGOS_RECEPCION),
    montoPagado: z.number().int().min(0).max(100_000_000).optional(),
    nota: z.string().trim().max(300).optional(),
  })
  .refine((d) => d.compraId || d.proveedorId, "Falta el pedido o el proveedor.");

export type RecibirInput = z.infer<typeof RecibirSchema>;
export type RecibirResultado =
  | { ok: true; compraId: string; folio: number; proveedor: string | null; salida: number | null; pagado: number; debe: number; lineas: number }
  | { ok: false; error: string };

type Ing = { unit: string; pack_qty: number | null; pieza_qty: number | null; cost_cop: number };
const one = <T,>(v: unknown) => (Array.isArray(v) ? v[0] : v) as T | null;

/** Photos may come from the order's folder or from folders this caller owns (e.g. its Payo chat). */
function fotoValida(path: string, orgId: string, compraId: string | null, extra: string[]): boolean {
  if (path.includes("..")) return false;
  if (compraId && path.startsWith(`${orgId}/${compraId}/`)) return true;
  return extra.some((p) => path.startsWith(p));
}

export async function recibirCompra(ctx: TurnoContext, d: RecibirInput, opts: { fotoPrefijos?: string[]; origen: "tablet" | "payo" }): Promise<RecibirResultado> {
  const { admin, organizationId: orgId } = ctx;
  if (d.pago !== "pendiente" && d.pago !== "dueno" && d.montoPagado != null && d.montoPagado > d.facturaTotal) return { ok: false, error: "Lo pagado no puede ser más que el total de la factura." };
  for (const f of [d.fotoRecibido, d.fotoFactura]) if (!fotoValida(f, orgId, d.compraId ?? null, opts.fotoPrefijos ?? [])) return { ok: false, error: "Toma las fotos otra vez." };

  // A direct purchase: the order is born here, then received like any other.
  let compraId = d.compraId ?? null;
  let creada = false;
  if (!compraId) {
    const { data: prov } = await admin.from("proveedores").select("id").eq("organization_id", orgId).eq("id", d.proveedorId!).maybeSingle();
    if (!prov) return { ok: false, error: "Ese proveedor no existe." };
    for (let intento = 0; intento < 3 && !compraId; intento++) {
      const { data: last } = await admin.from("compras").select("folio").eq("organization_id", orgId).order("folio", { ascending: false }).limit(1).maybeSingle();
      const { data, error } = await admin
        .from("compras")
        .insert({ organization_id: orgId, restaurant_id: ctx.restaurantId, folio: Number(last?.folio ?? 0) + 1, proveedor_id: d.proveedorId, origen: "directa", status: "pedido", pedido_by: ctx.actor.profileId, note: opts.origen === "payo" ? "Registrada al recibir, desde Payo" : "Registrada al recibir" })
        .select("id")
        .single();
      if (data) compraId = data.id as string;
      else if (error?.code !== "23505") {
        console.error("[recibirCompra] compra:", error);
        break;
      }
    }
    if (!compraId) return { ok: false, error: "No se pudo registrar la compra." };
    creada = true;
  }
  const deshacerCreada = async () => {
    if (creada) await admin.from("compras").delete().eq("id", compraId!);
  };

  // Extra lines (not on the order) become order lines first, ordered 0.
  const extras = d.lineas.filter((l) => !l.itemId);
  const extraIds: string[] = [];
  if (extras.length) {
    const { data, error } = await admin
      .from("compra_items")
      .insert(extras.map((l) => ({ organization_id: orgId, compra_id: compraId, ingrediente_id: l.ingredienteId ?? null, nombre: l.ingredienteId ? null : l.nombre, qty_pedida: 0 })))
      .select("id");
    if (error || !data || data.length !== extras.length) {
      console.error("[recibirCompra] extras:", error);
      await deshacerCreada();
      return { ok: false, error: "No se pudieron guardar las líneas de la factura." };
    }
    extraIds.push(...data.map((r) => r.id as string));
  }
  const lineas = d.lineas.map((l) => (l.itemId ? l : { ...l, itemId: extraIds[extras.indexOf(l)] })) as Array<RecibirInput["lineas"][number] & { itemId: string }>;
  const borrarExtras = async () => {
    if (extraIds.length && !creada) await admin.from("compra_items").delete().in("id", extraIds);
  };

  const { data: compra } = await admin
    .from("compras")
    .select("id, folio, status, proveedor:proveedores(name), compra_items(id, ingrediente_id, ingrediente:ingredientes(unit, pack_qty, pieza_qty, cost_cop))")
    .eq("organization_id", orgId)
    .eq("id", compraId)
    .maybeSingle();
  if (!compra) return { ok: false, error: "Ese pedido no existe." };
  const proveedor = one<{ name: string }>(compra.proveedor)?.name ?? null;
  const items = (compra.compra_items ?? []) as Array<{ id: string; ingrediente_id: string | null; ingrediente: unknown }>;
  const byId = new Map(items.map((i) => [i.id, i]));
  if (lineas.some((l) => !byId.has(l.itemId)) || new Set(lineas.map((l) => l.itemId)).size !== lineas.length) {
    await borrarExtras();
    await deshacerCreada();
    return { ok: false, error: "El pedido cambió. Ábrelo otra vez." };
  }

  // Lock it: only one receiver gets past this.
  const ahora = new Date().toISOString();
  const { data: flipped } = await admin
    .from("compras")
    .update({ status: "recibido", recibido_by: ctx.actor.profileId, recibido_at: ahora })
    .eq("id", compraId)
    .eq("status", "pedido")
    .select("id");
  if (!flipped?.length) {
    await borrarExtras();
    return { ok: false, error: "Este pedido ya se recibió o se canceló." };
  }
  const revert = async () => {
    await admin.from("compras").update({ status: "pedido", recibido_by: null, recibido_at: null }).eq("id", compraId);
    await borrarExtras();
    await deshacerCreada();
  };

  const folio = Number(compra.folio);
  const note = `Recepción pedido n.º ${folio}${proveedor ? ` · ${proveedor}` : ""}`;
  const movs: Record<string, unknown>[] = [];
  const recostear: { ingredienteId: string; unitCost: number; packQty: number | null }[] = [];
  const recibidas = new Map(lineas.map((l) => [l.itemId, l]));
  for (const it of items) {
    const l = recibidas.get(it.id) ?? { recibida: 0, costo: null };
    const ing = one<Ing>(it.ingrediente);
    const pieza = ing ? piezaDe({ unit: ing.unit, pack_qty: ing.pack_qty === null ? null : Number(ing.pack_qty), pieza_qty: ing.pieza_qty === null ? null : Number(ing.pieza_qty) }) : null;
    const qty = Math.round(l.recibida * (pieza ?? 1) * 1000) / 1000;
    const costoLinea = l.costo != null && l.costo > 0 && qty > 0 ? l.costo : null;
    const unitCost = costoLinea != null ? unitCostFromPack(costoLinea, qty) : Number(ing?.cost_cop ?? 0);
    const { error } = await admin.from("compra_items").update({ qty_recibida: qty, ...(costoLinea != null ? { costo_total_cop: costoLinea } : {}) }).eq("id", it.id);
    if (error) {
      console.error("[recibirCompra] item:", error);
      await revert();
      return { ok: false, error: "No se pudo guardar el conteo. Intenta de nuevo." };
    }
    if (it.ingrediente_id && ing && qty > 0) {
      movs.push({ organization_id: orgId, ingrediente_id: it.ingrediente_id, type: "import", delta: qty, unit_cost_cop: unitCost, note, created_by: ctx.actor.profileId, compra_id: compraId });
      if (costoLinea != null && unitCost !== Number(ing.cost_cop ?? 0)) recostear.push({ ingredienteId: it.ingrediente_id, unitCost, packQty: ing.pack_qty === null ? null : Number(ing.pack_qty) });
    }
  }
  if (movs.length) {
    const { error } = await admin.from("ingrediente_movements").insert(movs);
    if (error) {
      console.error("[recibirCompra] movements:", error);
      await admin.from("compra_items").update({ qty_recibida: null, costo_total_cop: null }).eq("compra_id", compraId);
      await revert();
      return { ok: false, error: "No se pudo sumar al inventario. Intenta de nuevo." };
    }
  }
  // Último costo: the goods are in, so a failure here is logged, not rolled back.
  for (const r of recostear) {
    const { error } = await admin
      .from("ingredientes")
      .update({ cost_cop: r.unitCost, ...(r.packQty && r.packQty > 0 ? { pack_cost_cop: Math.round(r.unitCost * r.packQty) } : {}) })
      .eq("organization_id", orgId)
      .eq("id", r.ingredienteId);
    if (error) console.error("[recibirCompra] costo:", error);
    else await recomputeProductosForIngrediente(admin, orgId, r.ingredienteId).catch((e) => console.error("[recibirCompra] recompute:", e));
  }

  // What the owner already paid for it (online, before it came): now only the rest is owed.
  const { data: previos } = await admin.from("compra_pagos").select("monto_cop").eq("organization_id", orgId).eq("compra_id", compraId);
  const yaPagado = (previos ?? []).reduce((a, r) => a + Number(r.monto_cop), 0);
  const resta = Math.max(0, d.facturaTotal - yaPagado);
  const pagaAhora = d.pago === "efectivo_caja" || d.pago === "transferencia";
  const monto = pagaAhora ? Math.min(resta, d.montoPagado ?? resta) : 0;

  let movimientoId: string | null = null;
  if (d.pago === "efectivo_caja" && monto > 0) {
    const shiftInstanceId = await turnoAbierto(admin, ctx.restaurantId, todayInTz(ctx.sede.tz));
    const r = await crearMovimiento(admin, {
      orgId,
      restaurantId: ctx.restaurantId,
      shiftInstanceId,
      tipo: "salida",
      monto,
      motivo: "pago_pedido",
      justificacion: justificacionPago({ folio, proveedor, nota: d.nota }),
      compraId,
      by: ctx.actor.profileId,
    });
    if (r.ok) movimientoId = r.id;
    else console.error("[recibirCompra] salida de caja no registrada para el pedido", folio);
  }
  const pagado = d.pago === "efectivo_caja" ? (movimientoId ? monto : 0) : d.pago === "transferencia" ? monto : 0;
  const debe = d.pago === "dueno" ? 0 : Math.max(0, resta - pagado);

  await admin
    .from("compras")
    .update({
      recibido_foto_path: d.fotoRecibido,
      factura_foto_path: d.fotoFactura,
      factura_total_cop: d.facturaTotal,
      total_cop: d.facturaTotal,
      // Nothing left to pay: the owner had paid it all.
      pago_metodo: resta === 0 && yaPagado > 0 && d.pago !== "pendiente" ? "dueno" : d.pago,
      // What is still owed after a partial payment is total − compra_pagos (lib/compras/pagos).
      caja_movimiento_id: movimientoId,
      recibido_nota: d.nota || null,
    })
    .eq("id", compraId);
  if (pagado > 0) {
    const { error } = await admin.from("compra_pagos").insert({
      organization_id: orgId,
      compra_id: compraId,
      fecha: todayInTz(ctx.sede.tz),
      monto_cop: pagado,
      medio: d.pago,
      caja_movimiento_id: movimientoId,
      registered_by: ctx.actor.profileId,
      note: opts.origen === "payo" ? "Registrado al recibir, desde Payo" : "Registrado al recibir en la tablet",
    });
    if (error) console.error("[recibirCompra] compra_pagos:", error);
  }
  await admin
    .from("inventario_faltantes")
    .update({ resolved_at: ahora, resolved_by: ctx.actor.profileId, resolved_note: `Llegó en el pedido n.º ${folio}` })
    .eq("organization_id", orgId)
    .eq("compra_id", compraId)
    .is("resolved_at", null);

  if (d.pago === "efectivo_caja" && monto > 0 && !movimientoId) return { ok: false, error: `El pedido n.º ${folio} quedó recibido, pero la salida de caja no se guardó: regístrala en Caja → Ingresos y salidas.` };
  return { ok: true, compraId: compraId!, folio, proveedor, salida: movimientoId ? monto : null, pagado, debe, lineas: items.length };
}
