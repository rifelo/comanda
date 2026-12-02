"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { cuentasBaristas } from "@/lib/pagos/server";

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
