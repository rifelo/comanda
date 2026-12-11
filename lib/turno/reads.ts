import "server-only";
import { esperadoCaja } from "@/lib/caja/arqueo";
import { loadCajaEstado, recentrarCaja, type CajaEstado } from "@/lib/caja/estado";
import { loadAcabando } from "@/lib/inventario/acabando-db";
import { buildInsumos, marcado } from "@/lib/inventario/acabando";
import { tareasDelDia } from "@/lib/turno/dias-tarea";
import { nowInTz, todayInTz } from "@/lib/utils";
import type { AdHocTask, TemplateTask } from "@/lib/types";
import { listaTareas, turnoActual } from "./hoy";
import { assignedFor, todayIdxOf } from "./state";
import { manejaCaja } from "./rol";
import { estadoActual, horaLocal, minutos, tareaVencida, ventanasCambioTurno } from "@/lib/jornada/estado";
import type { EstadoLocal } from "@/lib/types";
import type { TurnoBoardData, TurnoContext, TurnoShift } from "./server";

/**
 * Extra reads for the team app (P1). lib/turno/server.ts stays the gate +
 * board loader (F2/P3 own it); everything new the screens need lives here.
 */

/** «Debería haber en caja» exactly as /turno/caja computes it (server rows only, no offline queue). */
export function esperadoDe(estado: CajaEstado): number {
  const t0 = estado.ventana?.desde ? Date.parse(estado.ventana.desde) : 0;
  let ingresos = 0;
  let salidas = 0;
  for (const m of estado.movimientos) {
    if (m.anuladoAt || Date.parse(m.createdAt) < t0) continue;
    if (m.tipo === "ingreso") ingresos += m.monto;
    else salidas += m.monto;
  }
  return esperadoCaja(estado.baseInicial, estado.pagos.efectivo, ingresos, salidas);
}

/**
 * The caja state re-centred on one turno — the one the person is on
 * (lib/caja/estado `recentrarCaja`). Without it the caja would guess «the
 * open turno that started last», which on a day with overlapping turnos or
 * task-only ones («Limpieza semanal máquina») is not the drawer in play.
 */
export function cajaDelTurno(ctx: TurnoContext, estado: CajaEstado, instanceId: string | null): Promise<CajaEstado> {
  return recentrarCaja(ctx.admin, { orgId: ctx.organizationId, restaurantId: ctx.restaurantId, tz: ctx.sede.tz, today: estado.today }, estado, instanceId);
}

/** The turno the person is on (same pick as Hoy, Abrir and Cerrar). */
export function turnoDeLaPersona(ctx: TurnoContext, data: TurnoBoardData, preferId?: string | null): TurnoShift | null {
  return turnoActual(data.turnos, nowInTz(ctx.sede.tz), {
    preferId,
    asignado: (t) => assignedFor(data.assignments, t.template.id, data.todayIdx, null) === ctx.actor.profileId,
  });
}

export interface HoyExtras {
  caja: { esperado: number; porValidar: boolean };
  acabando: { n: number; nombres: string[] };
}

/**
 * Caja + «se están acabando» for the Hoy screen. Loads in parallel with the
 * board; `enfocar(instanceId)` then centres the cash on the turno Hoy shows.
 */
export async function loadHoyExtras(ctx: TurnoContext): Promise<{ enfocar: (instanceId: string | null) => Promise<HoyExtras> }> {
  const today = todayInTz(ctx.sede.tz);
  const [estado, acab] = await Promise.all([
    loadCajaEstado(ctx.admin, { orgId: ctx.organizationId, restaurantId: ctx.restaurantId, tz: ctx.sede.tz, today }),
    loadAcabando(ctx.admin, ctx.organizationId),
  ]);
  const marcados = buildInsumos({ ...acab, today })
    .filter(marcado)
    .sort((a, b) => (a.marca === b.marca ? a.name.localeCompare(b.name, "es") : a.marca === "agotado" ? -1 : 1));
  return {
    enfocar: async (instanceId) => {
      const e = instanceId ? await cajaDelTurno(ctx, estado, instanceId) : estado;
      return {
        caja: { esperado: esperadoDe(e), porValidar: !!e.porValidar },
        acabando: { n: marcados.length, nombres: marcados.map((x) => x.name) },
      };
    },
  };
}

/**
 * The turno in play right now and its task list (pending/done), in two light
 * queries — shared by the «Tareas» badge and the register's reminder.
 */
async function listaEnJuego(admin: TurnoContext["admin"], restaurantId: string, tz: string) {
  const date = todayInTz(tz);
  const { data: rows } = await admin
    .from("shift_instances")
    .select("id, status, opened_by, template:checklist_templates!inner(id, inicio, fin, active, tipo, template_tasks(id, title, due_time, order_index, dias, archived_at))")
    .eq("restaurant_id", restaurantId)
    .eq("date", date);
  type Row = { id: string; status: string; opened_by: string | null; template: { id: string; inicio: string; fin: string; active: boolean; template_tasks: TemplateTask[] } | { id: string; inicio: string; fin: string; active: boolean; template_tasks: TemplateTask[] }[] };
  const list = ((rows ?? []) as unknown as Row[])
    .map((r) => {
      const t = Array.isArray(r.template) ? r.template[0] : r.template;
      return t && t.active !== false && (t as { tipo?: string }).tipo !== "local" ? { instance: { id: r.id, status: r.status, opened_by: r.opened_by }, template: { id: t.id, inicio: (t.inicio ?? "").slice(0, 5), fin: (t.fin ?? "").slice(0, 5) }, tasks: t.template_tasks ?? [] } : null;
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => a.template.inicio.localeCompare(b.template.inicio));
  const now = nowInTz(tz);
  const cur = turnoActual(list, now);
  if (!cur || cur.instance.status === "closed") return null;
  const [{ data: comps }, { data: adHoc }] = await Promise.all([
    admin.from("task_completions").select("template_task_id").eq("shift_instance_id", cur.instance.id),
    admin.from("ad_hoc_tasks").select("id, title, due_time, status, created_at").eq("shift_instance_id", cur.instance.id).eq("status", "pending"),
  ]);
  const done = new Set((comps ?? []).map((c) => c.template_task_id as string));
  const tasks = tareasDelDia(cur.tasks.filter((x) => !x.archived_at || done.has(x.id)), date, done);
  return listaTareas({
    tasks,
    done: (t) => done.has(t.id),
    adHoc: (adHoc ?? []) as AdHocTask[],
    now,
    inicio: cur.template.inicio,
    fin: cur.template.fin,
  });
}

/**
 * Late items of the turno in play — the red badge on the «Tareas» tab — in
 * two light queries (pages other than Hoy/Tareas don't load the board).
 */
export async function contarAtrasadas(ctx: TurnoContext): Promise<number> {
  const [l, local] = await Promise.all([listaEnJuego(ctx.admin, ctx.restaurantId, ctx.sede.tz), localVencidas(ctx.admin, ctx.restaurantId, ctx.sede.tz)]);
  return (l?.atrasadas ?? 0) + local.length;
}

/**
 * The local's undone tasks that are late now (lib/jornada/estado tareaVencida:
 * their state passed, or their «hora límite»), read-only and light.
 */
export async function localVencidas(admin: TurnoContext["admin"], restaurantId: string, tz: string): Promise<{ id: string; titulo: string; tarde: number }[]> {
  const date = todayInTz(tz);
  const { data: local } = await admin.from("checklist_templates").select("id").eq("restaurant_id", restaurantId).eq("tipo", "local").maybeSingle();
  if (!local) return [];
  const [{ data: inst }, { data: rest }] = await Promise.all([
    admin
      .from("shift_instances")
      .select("id, estado_local, abierto_at, ultimo_pedido_at, cierre_at, cerrado_at, estado_auto, template:checklist_templates!inner(tipo, template_tasks(id, title, due_time, estado, dias, archived_at, vinculo))")
      .eq("restaurant_id", restaurantId)
      .eq("template_id", local.id as string)
      .eq("date", date)
      .maybeSingle(),
    admin.from("restaurants").select("hora_abrir, hora_ultimo_pedido, hora_cierre").eq("id", restaurantId).maybeSingle(),
  ]);
  if (!inst) return [];
  const t = (Array.isArray(inst.template) ? inst.template[0] : inst.template) as { tipo: string; template_tasks: Array<TemplateTask> } | null;
  if (!t) return [];
  const { data: comps } = await admin.from("task_completions").select("template_task_id").eq("shift_instance_id", inst.id as string);
  const done = new Set((comps ?? []).map((c) => c.template_task_id as string));
  const now = nowInTz(tz);
  const r = (rest ?? {}) as Record<string, string | null>;
  const e = estadoActual(
    {
      estado: (inst.estado_local as EstadoLocal | null) ?? null,
      abierto: horaLocal(inst.abierto_at as string | null, tz),
      ultimoPedido: horaLocal(inst.ultimo_pedido_at as string | null, tz),
      cierre: horaLocal(inst.cierre_at as string | null, tz),
      cerrado: horaLocal(inst.cerrado_at as string | null, tz),
    },
    { abrir: r.hora_abrir?.slice(0, 5) ?? null, ultimoPedido: r.hora_ultimo_pedido?.slice(0, 5) ?? null, cierre: r.hora_cierre?.slice(0, 5) ?? null },
    now,
  );
  // Nobody has started the day: nothing is late yet.
  if (e.estado === "cerrado" && !e.terminado) return [];
  const { data: tpls } = await admin.from("checklist_templates").select("inicio, fin, dias, tipo, maneja_caja, name").eq("restaurant_id", restaurantId).eq("active", true).neq("tipo", "local");
  const idx = todayIdxOf(date);
  const ventanas = ventanasCambioTurno(
    ((tpls ?? []) as Array<{ inicio: string; fin: string; dias: boolean[] | null; tipo: string | null; maneja_caja: boolean | null; name: string }>).filter(
      (x) => (Array.isArray(x.dias) ? x.dias[idx] !== false : true) && manejaCaja(x),
    ),
  );
  const n = minutos(now);
  return tareasDelDia(t.template_tasks.filter((x) => !x.archived_at && !x.vinculo), date, done)
    .filter((x) => !done.has(x.id) && tareaVencida(x, e, now, ventanas))
    .map((x) => ({ id: x.id, titulo: x.title, tarde: x.due_time && Number.isFinite(minutos(x.due_time)) ? Math.max(0, n - minutos(x.due_time)) : 0 }));
}

/**
 * The turno's late, undone tasks (most overdue first) for the register's
 * reminder: id, title and minutes past their time.
 */
export async function tareasAtrasadas(
  admin: TurnoContext["admin"],
  restaurantId: string,
  tz: string,
): Promise<{ id: string; titulo: string; tarde: number }[]> {
  const [l, local] = await Promise.all([listaEnJuego(admin, restaurantId, tz), localVencidas(admin, restaurantId, tz)]);
  return [
    ...(l?.pendientes ?? []).filter((x) => x.estado === "atrasada").map((x) => ({ id: x.id, titulo: x.task.title, tarde: x.tarde })),
    ...local,
  ].sort((a, b) => b.tarde - a.tarde);
}
