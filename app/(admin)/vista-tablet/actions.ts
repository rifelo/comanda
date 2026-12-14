"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { getPosDeviceFromCookie, hashToken, newDeviceToken, setDeviceCookie, unlinkCurrentPosDevice } from "@/lib/pos/devices";
import { esVistaDueno, VISTA_PREFIX } from "@/lib/pos/vista";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/** Pair this browser as a temporary tablet of the chosen sede and open «Turnos de hoy». */
export async function entrarVistaTablet(formData: FormData): Promise<void> {
  const { profile } = await requireAdmin();
  const sedeId = z.string().uuid().parse(formData.get("sede"));
  const admin = createSupabaseAdminClient();
  const { data: sede } = await admin.from("restaurants").select("id").eq("id", sedeId).eq("organization_id", profile.organization_id).maybeSingle();
  if (!sede) redirect("/vista-tablet");
  if (esVistaDueno(await getPosDeviceFromCookie())) redirect("/turno/equipo");
  const nombre = `${VISTA_PREFIX} · ${(profile.full_name || "").trim().split(/\s+/)[0] || "admin"}`;
  // One live view per person: earlier ones (another browser, a lost cookie) are revoked.
  await admin.from("pos_devices").update({ revoked_at: new Date().toISOString() }).eq("organization_id", profile.organization_id).eq("name", nombre).is("revoked_at", null);
  const token = newDeviceToken();
  const { error } = await admin.from("pos_devices").insert({ organization_id: profile.organization_id, restaurant_id: sedeId, name: nombre, token_hash: hashToken(token) });
  if (error) throw new Error("No se pudo abrir la vista de la tablet.");
  await setDeviceCookie(token);
  redirect("/turno/equipo");
}

/** Leave the view: revoke the temporary device and go back to the panel. Only a view device is touched. */
export async function salirVistaTablet(): Promise<void> {
  if (esVistaDueno(await getPosDeviceFromCookie())) await unlinkCurrentPosDevice();
  redirect("/hoy");
}
