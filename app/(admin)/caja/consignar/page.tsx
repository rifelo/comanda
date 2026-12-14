import { requireAdmin } from "@/lib/auth";
import { getActiveSede } from "@/lib/data/sede";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { CAJA_FOTOS } from "@/lib/caja/movimientos-db";
import { listConsignaciones, numeroSiguiente, sobresPendientes } from "@/lib/caja/consignaciones-db";
import { CONSIGNACION } from "@/lib/caja/consignaciones";
import { EmptyState, PageHeader } from "@/components/ui";
import { ConsignarClient } from "./consignar-client";

export const dynamic = "force-dynamic";
export const metadata = { title: "Consignar · Comanda" };

/**
 * «Consignar» for the barista admin: the day-close sobres not deposited yet,
 * the consignación form #N (amount, where, to which account) and the history.
 */
export default async function ConsignarPage() {
  const [{ profile }, sede] = await Promise.all([requireAdmin(), getActiveSede()]);
  if (!sede) return <EmptyState title="Sin sede todavía" text="Crea la sede en Ajustes." />;
  const admin = createSupabaseAdminClient();
  const scope = { orgId: profile.organization_id, restaurantId: sede.id };
  const [sobres, numero, historial] = await Promise.all([sobresPendientes(admin, scope), numeroSiguiente(admin, scope.orgId), listConsignaciones(admin, scope.orgId)]);
  const paths = historial.map((c) => c.fotoPath).filter((p): p is string => !!p);
  const { data: signed } = paths.length ? await admin.storage.from(CAJA_FOTOS).createSignedUrls(paths, 3600) : { data: [] };
  const fotos = Object.fromEntries((signed ?? []).filter((s) => s.path && s.signedUrl).map((s) => [s.path as string, s.signedUrl as string]));

  return (
    <div className="mx-auto w-full max-w-[760px]">
      <PageHeader title="Consignar" sub={`Sobres del cierre → ${CONSIGNACION.cuenta} ${CONSIGNACION.numero}`} back="/caja" />
      <div className="px-4 sm:px-7 pb-12">
        <ConsignarClient sede={sede.name} numero={numero} sobres={sobres} historial={historial} fotos={fotos} />
      </div>
    </div>
  );
}
