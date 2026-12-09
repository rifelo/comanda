import { redirect } from "next/navigation";
import { getSessionPerson } from "@/lib/auth";
import { listRosterForSede, resolveSedeId, safeNext } from "@/lib/auth-person";
import { getPosDeviceFromCookie } from "@/lib/pos/devices";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { equipoDeHoy, sedeRef } from "@/lib/turno/llegada";
import { nowInTz } from "@/lib/utils";
import { param, type SearchParams } from "../_components/gate";
import { TurnosTablet } from "./turnos-tablet";

export const dynamic = "force-dynamic";
export const metadata = { title: "Turnos · Comanda" };

/**
 * «Turnos»: the shop tablet's front door. Today's schedule, one row per
 * person, «Empezar turno» / «Terminar turno» with the Payo code. Paired
 * devices only — on a phone there is nothing to start here.
 */
export default async function TurnosPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const device = await getPosDeviceFromCookie();
  if (!device) redirect("/turno");
  const admin = createSupabaseAdminClient();
  const sedeId = await resolveSedeId(admin, device.organizationId, device.restaurantId);
  if (!sedeId) redirect("/emparejar");
  const sede = await sedeRef(admin, device.organizationId, sedeId);
  const [filas, roster, sesion, { data: r }] = await Promise.all([
    equipoDeHoy(admin, sede),
    listRosterForSede(admin, device.organizationId, device.restaurantId),
    getSessionPerson(),
    admin.from("restaurants").select("name").eq("id", sedeId).maybeSingle<{ name: string }>(),
  ]);
  return (
    <TurnosTablet
      sede={r?.name ?? device.orgName}
      tz={sede.tz}
      ahora={nowInTz(sede.tz)}
      filas={filas}
      equipo={roster.map(({ id, name, initials }) => ({ id, name, initials }))}
      enTablet={sesion ? (sesion.profile.full_name || "").trim().split(/\s+/)[0] || "alguien" : null}
      next={safeNext(param(sp, "next")) ?? undefined}
      error={param(sp, "error")?.slice(0, 300) ?? null}
    />
  );
}
