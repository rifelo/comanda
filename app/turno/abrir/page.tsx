import { redirect } from "next/navigation";
import { ensureTodayInstances, getTurnoBoard } from "@/lib/turno/server";
import { loadCajaEstado } from "@/lib/caja/estado";
import { cajaDelTurno } from "@/lib/turno/reads";
import { bloques, faltanLabel, hhmm, horaApertura, pasosAbrir, siguientePaso, tareaApertura, tareasApertura, turnoActual } from "@/lib/turno/hoy";
import { assignedFor } from "@/lib/turno/state";
import { nowInTz, todayInTz } from "@/lib/utils";
import { ahoraMs, param, requireEquipo, withQuery, type SearchParams } from "../_components/gate";
import { FlowFrame } from "../_components/flow";
import { conteoApertura } from "../inventario/verificar/plan";
import { AbrirStep } from "./abrir-step";
import { deEstados, porSeccion } from "@/lib/jornada/agrupar";
import type { Bloque } from "@/lib/turno/hoy";
import type { TemplateTask } from "@/lib/types";

export const dynamic = "force-dynamic";
export const metadata = { title: "Abrir el turno · Comanda" };

/**
 * «Abrir el turno» (reference boards 5 + 6): 1 · validate the base the last
 * close left (the caja screen, embedded) → 2 · count today's inventory
 * verification (required: «Abrir al público» stays locked until nothing is
 * left) → the opening tasks in blocks cut from their due times → «Abrir al
 * público». `?paso=` picks a step; without
 * it the first unfinished one opens.
 */
export default async function AbrirPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const ctx = await requireEquipo(withQuery("/turno/abrir", sp, ["turno", "paso"]));
  const today = todayInTz(ctx.sede.tz);
  await ensureTodayInstances(ctx, today);
  const [data, estadoSede, conteo] = await Promise.all([
    getTurnoBoard(ctx),
    loadCajaEstado(ctx.admin, { orgId: ctx.organizationId, restaurantId: ctx.restaurantId, tz: ctx.sede.tz, today }),
    conteoApertura(ctx, today),
  ]);
  const now = nowInTz(ctx.sede.tz);
  const shift = turnoActual(data.turnos, now, {
    preferId: param(sp, "turno"),
    asignado: (t) => assignedFor(data.assignments, t.template.id, data.todayIdx, null) === ctx.actor.profileId,
  });
  if (!shift) redirect("/turno");
  const estado = await cajaDelTurno(ctx, estadoSede, shift.instance.id);
  const q = `?turno=${shift.instance.id}`;
  if (shift.instance.status === "closed") redirect(`/turno${q}`);

  const { inicio, fin } = shift.template;
  // The local's «Alistamiento» tasks, one step per section (mig 0115), while the local is not open yet.
  const local = data.local && data.local.shift.tasks.length ? data.local : null;
  const tareas = local ? local.shift : shift;
  const done = (id: string) => !!tareas.completions[id];
  const abrirTask = tareaApertura(tareas.tasks);
  let bl: Bloque<TemplateTask>[];
  if (local) {
    const antesDeAbrir = local.estado.estado === "cerrado" || local.estado.estado === "alistamiento";
    const alist = antesDeAbrir ? deEstados(local.shift.tasks, ["alistamiento"]).filter((t) => t.id !== abrirTask?.id) : [];
    bl = porSeccion(alist, local.secciones).map((g, i) => ({ key: `s${i + 1}`, titulo: g.nombre, tasks: g.tasks }));
  } else {
    bl = bloques(tareasApertura(shift.tasks, inicio, fin), 6);
  }
  const apertura = local?.horas.abrir ? hhmm(local.horas.abrir) : horaApertura(shift.tasks, inicio);
  const blocksDone = bl.every((b) => b.tasks.every((t) => done(t.id)));
  const abierto = local ? !!shift.instance.opened_by : abrirTask ? done(abrirTask.id) : !!shift.instance.opened_by && blocksDone;
  const pasos = pasosAbrir({
    baseLista: !estado.porValidar,
    bloques: bl.map((b) => ({ key: b.key, titulo: b.titulo, total: b.tasks.length, hechas: b.tasks.filter((t) => done(t.id)).length })),
    apertura,
    abierto,
    actual: param(sp, "paso"),
    // Once the doors are open the count is no longer an opening step.
    conteo: abierto && conteo.pendientes === 0 && conteo.hechas === 0 ? null : conteo,
  });
  const actual = pasos.find((p) => p.state === "now")?.key ?? "abrir";
  const href = (key: string) => `/turno/abrir${q}&paso=${key}`;
  // Pin the step in the URL: a refresh after a tick must not move the person to another step.
  if (param(sp, "paso") !== actual) redirect(href(actual));
  const next = siguientePaso(pasos, actual);

  return (
    <FlowFrame
      title="Abrir el turno"
      sub={`${shift.template.name} · abres al público a las ${apertura}`}
      pasos={pasos}
      actual={actual}
      backHref={`/turno${q}`}
      hrefFor={href}
      falta={faltanLabel(now, apertura)}
      tz={ctx.sede.tz}
      serverNow={ahoraMs()}
      ancho={actual === "base" && !!estado.porValidar}
    >
      <AbrirStep
        paso={actual}
        titulo={pasos.find((p) => p.key === actual)?.title ?? ""}
        shift={shift}
        tareasShift={tareas}
        presentes={data.presentes}
        por={local ? ctx.actor.profileId : null}
        tz={ctx.sede.tz}
        restaurantId={ctx.restaurantId}
        bloque={bl.find((b) => b.key === actual) ?? null}
        abrirTask={abrirTask}
        pendientesApertura={bl.reduce((n, b) => n + b.tasks.filter((t) => !done(t.id)).length, 0)}
        estado={actual === "base" ? estado : null}
        conteo={conteo}
        conteoHref={`/turno/inventario/verificar?volver=${encodeURIComponent(href("conteo"))}`}
        actor={{ name: ctx.actor.fullName, isAdmin: ctx.actor.role === "admin" && !ctx.actor.viaDevice }}
        next={next ? { href: href(next.key), label: `Siguiente: ${next.title.toLowerCase()}` } : null}
        hoyHref={`/turno${q}`}
      />
    </FlowFrame>
  );
}
