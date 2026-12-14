import { requireAdmin } from "@/lib/auth";
import { getActiveSede } from "@/lib/data/sede";
import { listRoster } from "@/lib/db/roster";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { cuentasBaristas } from "@/lib/pagos/server";
import { pesos } from "@/lib/pagos/barista";
import { EmptyState, PageHeader } from "@/components/ui";
import { todayInTz } from "@/lib/utils";
import { PagosClient, type FilaPago } from "./pagos-client";
import { ComprobantesAdmin, type SemanaComprobantes } from "./comprobantes-client";
import { listarAdelantos, listarComprobantes, turnosDeLaSemana } from "@/lib/pagos/comprobantes";
import { semanaAnterior, semanaTxt } from "@/lib/pagos/comprobante";
import { semanaDe } from "@/lib/pagos/barista";
import { comisionesSemana } from "@/lib/pagos/comisiones-server";
import { Comisiones } from "./comisiones";

export const dynamic = "force-dynamic";
// «Generar» renders the PDFs in this function.
export const maxDuration = 120;
export const metadata = { title: "Pagos · Comanda" };

/** Equipo › Pagos: what each barista has accumulated (closed turnos × hours × rate) and «Marcar pagado». */
export default async function PagosPage() {
  const [{ profile }, sede] = await Promise.all([requireAdmin(), getActiveSede()]);
  if (!sede) return <EmptyState title="Sin sede todavía" text="Crea la sede en Ajustes para ver los pagos." />;
  const roster = await listRoster(sede.id);
  const admin = createSupabaseAdminClient();
  const [cuentas, comprobantes, adelantos] = await Promise.all([
    cuentasBaristas(admin, profile.organization_id, roster.map((m) => m.id)),
    listarComprobantes(admin, profile.organization_id, { limite: 60 }),
    listarAdelantos(admin, profile.organization_id),
  ]);
  const hoy = todayInTz(sede.tz);
  const lunes = semanaDe(hoy).weekStart;
  const pasada = semanaAnterior(hoy);
  const [comEsta, comPasada, eqEsta, eqPasada] = await Promise.all([
    comisionesSemana(admin, [sede.id], lunes),
    comisionesSemana(admin, [sede.id], pasada),
    turnosDeLaSemana(admin, profile.organization_id, lunes),
    turnosDeLaSemana(admin, profile.organization_id, pasada),
  ]);
  const semanas: SemanaComprobantes[] = [];
  for (const c of comprobantes) {
    const s = semanas.find((x) => x.lunes === c.semanaInicio);
    if (s) s.comprobantes.push(c);
    else if (semanas.length < 4) semanas.push({ lunes: c.semanaInicio, texto: semanaTxt(c.semanaInicio), comprobantes: [c] });
  }
  const filas: FilaPago[] = roster
    .map((m) => ({ id: m.id, nombre: m.name, cuenta: cuentas.get(m.id)!, activo: m.active }))
    .filter((f) => f.activo || f.cuenta.acumulado.lineas.length > 0 || f.cuenta.pagos.length > 0)
    .sort((a, b) => b.cuenta.acumulado.monto - a.cuenta.acumulado.monto || a.nombre.localeCompare(b.nombre, "es"))
    .map(({ id, nombre, cuenta }) => ({ id, nombre, cuenta }));
  const tarifa = filas[0]?.cuenta.tarifa ?? 8750;
  return (
    <div className="mx-auto w-full max-w-[880px] pb-12">
      <PageHeader title="Pagos" sub={`Turnos que cada persona cerró × horas del turno × ${pesos(tarifa)} la hora · cuenta desde el 2 de diciembre`} />
      <div className="px-4 sm:px-7">
        <PagosClient filas={filas} hoy={hoy} />
        <Comisiones
          hoy={hoy}
          nombres={new Map(roster.map((m) => [m.id, m.name]))}
          semanas={[
            { titulo: `Esta semana · ${semanaTxt(lunes)}`, resultado: comEsta, equipo: [...eqEsta.keys()] },
            { titulo: `Semana pasada · ${semanaTxt(pasada)}`, resultado: comPasada, equipo: [...eqPasada.keys()] },
          ]}
        />
        <ComprobantesAdmin
          semanas={semanas}
          adelantos={adelantos}
          personas={roster.filter((m) => m.active).map((m) => ({ id: m.id, nombre: m.name }))}
          hoy={hoy}
          semanaPasada={pasada}
          semanaPasadaTxt={semanaTxt(pasada)}
        />
      </div>
    </div>
  );
}
