"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireTurnoContext } from "@/lib/turno/server";
import { errorRecepcion } from "@/lib/compras/recepcion";
import { recibirCompra, RecibirSchema } from "@/lib/compras/recibir";

const BUCKET = "compras-fotos";
const MAX_BYTES = 4 * 1024 * 1024;

/**
 * One photo of a reception (what arrived, or the invoice) from the tablet,
 * through the service role. The screen shrinks it first; the path is kept
 * and only turned into a signed URL when someone looks at it.
 */
export async function subirFotoCompra(formData: FormData): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  const file = formData.get("file");
  const compraId = String(formData.get("compra_id") ?? "");
  const kind = String(formData.get("kind") ?? "");
  if (!(file instanceof Blob) || !z.string().uuid().safeParse(compraId).success || (kind !== "recibido" && kind !== "factura")) return { ok: false, error: "Datos inválidos." };
  if (file.size > MAX_BYTES) return { ok: false, error: "La foto es muy pesada; tómala otra vez." };
  let ctx;
  try {
    ctx = await requireTurnoContext();
  } catch {
    return { ok: false, error: "Sin acceso. Inicia sesión otra vez en el tablet." };
  }
  const { data: compra } = await ctx.admin.from("compras").select("id").eq("organization_id", ctx.organizationId).eq("id", compraId).eq("status", "pedido").maybeSingle();
  if (!compra) return { ok: false, error: "Ese pedido ya no está por llegar." };
  const path = `${ctx.organizationId}/${compraId}/${kind}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.jpg`;
  const { error } = await ctx.admin.storage.from(BUCKET).upload(path, file, { contentType: "image/jpeg", upsert: false });
  if (error) {
    console.error("[subirFotoCompra]", error);
    return { ok: false, error: "No se pudo subir la foto. Intenta de nuevo." };
  }
  return { ok: true, path };
}

export type RecibirResult = { ok: true; folio: number; salida: number | null } | { ok: false; error: string };

/**
 * Receive an order from the tablet, signed by whoever is logged in. The work
 * is `recibirCompra` (lib/compras/recibir), shared with Payo's chat.
 */
export async function recibirPedido(input: unknown): Promise<RecibirResult> {
  const parsed = RecibirSchema.safeParse(input);
  if (!parsed.success || !parsed.data.compraId || parsed.data.lineas.some((l) => !l.itemId)) return { ok: false, error: "Revisa los datos de la recepción." };
  const d = parsed.data;
  const invalid = errorRecepcion({ lineas: d.lineas, fotoRecibido: d.fotoRecibido, fotoFactura: d.fotoFactura, facturaTotal: d.facturaTotal, pago: d.pago });
  if (invalid) return { ok: false, error: invalid };
  let ctx;
  try {
    ctx = await requireTurnoContext();
  } catch {
    return { ok: false, error: "Sin acceso. Inicia sesión otra vez en el tablet." };
  }
  const r = await recibirCompra(ctx, d, { origen: "tablet" });
  revalidarRecepcion();
  return r.ok ? { ok: true, folio: r.folio, salida: r.salida } : r;
}

function revalidarRecepcion() {
  revalidatePath("/turno/inventario", "layout");
  revalidatePath("/turno/pedidos");
  revalidatePath("/turno/caja", "layout");
  revalidatePath("/inventario/pedidos");
  revalidatePath("/caja");
  revalidatePath("/inventario", "layout");
}
