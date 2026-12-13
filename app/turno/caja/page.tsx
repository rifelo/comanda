import { todayInTz } from "@/lib/utils";
import { loadCajaEstado } from "@/lib/caja/estado";
import { contarAtrasadas } from "@/lib/turno/reads";
import { presentes } from "@/lib/turno/presencia";
import { listRosterForSede } from "@/lib/auth-person";
import { ahoraMs, actorOf, param, requireEquipo, withQuery, type SearchParams } from "../_components/gate";
import { EquipoShell } from "../_components/equipo";
import { CajaApp } from "./_components/caja-app";

export const dynamic = "force-dynamic";
export const metadata = { title: "Caja · Comanda" };

/**
 * Caja on the team app (reference board 7), signed by whoever is logged in:
 * what the drawer should hold, every cash in and out with its «¿por qué?»,
 * the blind arqueo and the base check — one client screen
 * (./_components/caja-app.tsx) so it keeps working without internet. The
 * owner reviews it all at /caja. `?mov=entrada|salida` opens a new movement
 * straight away (Hoy's buttons), `?mov=contar` a count. The caja is the
 * sede's, not a turno's (docs/independizar/PLAN.md).
 */
export default async function CajaPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const ctx = await requireEquipo(withQuery("/turno/caja", sp, ["mov"]));
  const sede = { orgId: ctx.organizationId, restaurantId: ctx.restaurantId, tz: ctx.sede.tz };
  const [estado, atrasadas, enLocal, equipo] = await Promise.all([
    loadCajaEstado(ctx.admin, { ...sede, today: todayInTz(ctx.sede.tz) }),
    contarAtrasadas(ctx),
    presentes(ctx.admin, sede),
    listRosterForSede(ctx.admin, ctx.organizationId, ctx.restaurantId),
  ]);
  // Who can sign a count: the people in the local first, then the rest of the team.
  const aqui = new Set(enLocal.map((p) => p.profileId));
  const personas = [
    ...enLocal.map((p) => ({ id: p.profileId, name: equipo.find((e) => e.id === p.profileId)?.name ?? p.nombre, presente: true })),
    ...equipo.filter((e) => !aqui.has(e.id)).map((e) => ({ id: e.id, name: e.name, presente: false })),
  ];
  const mov = param(sp, "mov");
  const ultimo = estado.base.cierre;
  const sub = [estado.porValidar ? "Falta recibir la caja" : null, ultimo ? `último conteo · ${ultimo.counted_by_name?.split(" ")[0] ?? "—"}` : null].filter(Boolean).join(" · ") || ctx.sede.name;
  return (
    <EquipoShell title="Caja" sub={sub} actor={actorOf(ctx)} tz={ctx.sede.tz} serverNow={ahoraMs()} atrasadas={atrasadas}>
      <CajaApp
        estado={estado}
        tz={ctx.sede.tz}
        actor={{ name: ctx.actor.fullName, isAdmin: ctx.actor.role === "admin" && !ctx.actor.viaDevice }}
        inicial={mov === "entrada" ? "entrada" : mov === "salida" ? "salida" : mov === "contar" ? "arqueo" : "inicio"}
        personas={personas}
        enTablet={ctx.actor.viaDevice}
      />
    </EquipoShell>
  );
}
