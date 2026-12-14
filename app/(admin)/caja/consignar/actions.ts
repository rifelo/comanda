"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { getActiveSede } from "@/lib/data/sede";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { CAJA_FOTOS } from "@/lib/caja/movimientos-db";
import { registrarConsignacion } from "@/lib/caja/consignaciones-db";

export type ConsignarResult = { ok: true; numero: number } | { ok: false; error: string };

const MAX_FOTO = 4 * 1024 * 1024;

/** Photo of the corresponsal's receipt, shrunk by the phone first. */
export async function subirReciboConsignacion(formData: FormData): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  const file = formData.get("file");
  if (!(file instanceof Blob)) return { ok: false, error: "Datos inválidos." };
  if (file.size > MAX_FOTO) return { ok: false, error: "La foto es muy pesada; tómala otra vez." };
  const { profile } = await requireAdmin();
  const path = `${profile.organization_id}/consignaciones/${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.jpg`;
  const { error } = await createSupabaseAdminClient().storage.from(CAJA_FOTOS).upload(path, file, { contentType: "image/jpeg", upsert: false });
  if (error) return { ok: false, error: "No se pudo subir la foto. Intenta de nuevo." };
  return { ok: true, path };
}

const Schema = z.object({
  cierreIds: z.array(z.string().uuid()).min(1).max(200),
  monto: z.number().int().positive().max(100_000_000),
  nota: z.string().max(300).default(""),
  fotoPath: z.string().min(10).max(300).nullable(),
});

export async function consignar(input: unknown): Promise<ConsignarResult> {
  const p = Schema.safeParse(input);
  if (!p.success) return { ok: false, error: "Datos inválidos." };
  const [{ user, profile }, sede] = await Promise.all([requireAdmin(), getActiveSede()]);
  if (!sede) return { ok: false, error: "Sin sede." };
  if (p.data.fotoPath && !p.data.fotoPath.startsWith(`${profile.organization_id}/`)) return { ok: false, error: "Toma la foto otra vez." };
  const r = await registrarConsignacion(createSupabaseAdminClient(), {
    orgId: profile.organization_id,
    restaurantId: sede.id,
    by: user.id,
    cierreIds: p.data.cierreIds,
    monto: p.data.monto,
    nota: p.data.nota,
    fotoPath: p.data.fotoPath,
  });
  if (r.ok) {
    revalidatePath("/caja");
    revalidatePath("/caja/consignar");
  }
  return r;
}
