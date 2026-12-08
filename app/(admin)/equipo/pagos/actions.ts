"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { cuentasBaristas } from "@/lib/pagos/server";
import { borrarAdelanto, generarComprobantes, registrarAdelanto } from "@/lib/pagos/comprobantes";

/**
 * «Marcar pagado»: settles everything the person has accumulated right now
 * (recomputed here, not trusted from the screen). `esperado` is the amount the
 * owner saw; if it changed meanwhile (a turno closed), nothing is saved.
 */
export async function marcarPagado(input: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  const parsed = z.object({ profileId: z.string().uuid(), esperado: z.number().int().min(0) }).safeParse(input);
  if (!parsed.success) return { ok: false, error: "Datos inválidos." };
  const { profile } = await requireAdmin();
  const admin = createSupabaseAdminClient();
  const orgId = profile.organization_id;
  const cuenta = (await cuentasBaristas(admin, orgId, [parsed.data.profileId])).get(parsed.data.profileId);
  if (!cuenta || cuenta.acumulado.lineas.length === 0) return { ok: false, error: "No tiene nada por pagar." };
  if (cuenta.acumulado.monto !== parsed.data.esperado) return { ok: false, error: "El acumulado cambió (se cerró otro turno). Revisa y vuelve a marcar." };
  const { error } = await admin.from("barista_pagos").insert({
    organization_id: orgId,
    profile_id: parsed.data.profileId,
    monto_cop: cuenta.acumulado.monto,
    horas: cuenta.acumulado.horas,
    turnos: cuenta.acumulado.lineas.length,
    // Up to the last turno counted, so one closed while paying stays owed.
    pagado_hasta: cuenta.acumulado.lineas[0].closedAt,
    created_by: profile.id,
  });
  if (error) return { ok: false, error: "No se pudo guardar el pago." };
  revalidatePath("/equipo/pagos");
  return { ok: true };
}

const Fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** Money already given to a barista; deducted from their next weekly receipt. */
export async function guardarAdelanto(input: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  const p = z
    .object({ profileId: z.string().uuid(), monto: z.number().int().positive().max(5_000_000), concepto: z.string().max(80), fecha: Fecha })
    .safeParse(input);
  if (!p.success) return { ok: false, error: "Revisa la persona, el monto y la fecha." };
  const { profile } = await requireAdmin();
  try {
    await registrarAdelanto(createSupabaseAdminClient(), profile.organization_id, { ...p.data, creadoPor: profile.id });
  } catch {
    return { ok: false, error: "No se pudo guardar el adelanto." };
  }
  revalidatePath("/equipo/pagos");
  return { ok: true };
}

export async function quitarAdelanto(id: string): Promise<{ ok: boolean }> {
  if (!z.string().uuid().safeParse(id).success) return { ok: false };
  const { profile } = await requireAdmin();
  const ok = await borrarAdelanto(createSupabaseAdminClient(), profile.organization_id, id);
  revalidatePath("/equipo/pagos");
  return { ok };
}

/** Builds (or rebuilds) the receipts of a week now, instead of waiting for Monday. */
export async function generarSemana(input: unknown): Promise<{ ok: true; generados: number; omitidos: number } | { ok: false; error: string }> {
  const p = z.object({ semana: Fecha, rehacer: z.boolean() }).safeParse(input);
  if (!p.success) return { ok: false, error: "Semana inválida." };
  const { profile } = await requireAdmin();
  try {
    const r = await generarComprobantes(createSupabaseAdminClient(), profile.organization_id, p.data.semana, { rehacer: p.data.rehacer });
    revalidatePath("/equipo/pagos");
    return { ok: true, generados: r.generados.length, omitidos: r.omitidos.length };
  } catch (e) {
    console.error("[pagos] generarSemana", e);
    return { ok: false, error: "No se pudieron generar los comprobantes." };
  }
}
