import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cargarConfig, planificarDia } from "@/lib/inventario/agente/db";
import { tareaToca } from "./dias-tarea";
import { localToUtc } from "@/lib/caja/arqueo";
export { VINCULOS, esVinculo, type Vinculo } from "./vinculo-info";

/**
 * Turno tasks tied to other work (template_tasks.vinculo, mig 0084). They are
 * never ticked by hand: `sincronizarVinculadas` writes or removes their
 * completion from the real state, so the tablet, /hoy and the reports all see
 * the same thing.
 *
 * 'verificar_insumos' — done when no inventory verification (agente_tareas)
 * is pending for the org today; while one is pending the task stays open,
 * also if it had been completed earlier (the owner asked for another count).
 *
 * 'arqueo_entrega' — «Mini-arqueo»: done when today has a «Cambio de turno»
 * count in Caja (caja_cierres tipo 'entrega', not rejected); signed by
 * whoever counted it. The caja stands on its own (docs/independizar/PLAN.md).
 * 'base_verificada' — done when that count was received («Recibir la caja»,
 * caja_cierres.base_validada_at); signed by whoever received it.
 */

type Ctx = { admin: SupabaseClient; organizationId: string; restaurantId: string };

/** Pending verifications today (after making sure today is planned) and who did the last one. */
async function estadoVerificacion(ctx: Ctx, fecha: string): Promise<{ pendientes: number; ultimaPor: string | null }> {
  const config = await cargarConfig(ctx.admin, ctx.organizationId);
  if (config.ultimoPlan !== fecha) {
    try {
      await planificarDia(ctx.admin, ctx.organizationId, { fecha, restaurantId: ctx.restaurantId });
    } catch (e) {
      console.error("[vinculos] planificarDia", e);
    }
  }
  const [{ count }, { data: ultima }] = await Promise.all([
    ctx.admin
      .from("agente_tareas")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", ctx.organizationId)
      .eq("estado", "pendiente")
      .lte("fecha", fecha),
    ctx.admin
      .from("agente_tareas")
      .select("hecha_por")
      .eq("organization_id", ctx.organizationId)
      .not("hecha_por", "is", null)
      .gte("hecha_at", `${fecha}T00:00:00-05:00`)
      .order("hecha_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  return { pendientes: count ?? 0, ultimaPor: (ultima?.hecha_por as string | null) ?? null };
}

/**
 * Bring the completions of today's linked tasks (open turnos of the sede) in
 * line with the real state. Cheap when no turno has a linked task: two small queries.
 * Never throws — a failure only leaves the tablet as it was.
 */
export async function sincronizarVinculadas(ctx: Ctx & { actorId: string }, fecha: string): Promise<void> {
  try {
    const { data: insts } = await ctx.admin
      .from("shift_instances")
      .select("id, template_id")
      .eq("restaurant_id", ctx.restaurantId)
      .eq("date", fecha)
      .neq("status", "closed");
    if (!insts?.length) return;
    const { data: tasks } = await ctx.admin
      .from("template_tasks")
      .select("id, template_id, vinculo, dias")
      .in("template_id", [...new Set(insts.map((i) => i.template_id as string))])
      .in("vinculo", ["verificar_insumos", "arqueo_entrega", "base_verificada"])
      .is("archived_at", null);
    const linked: { instanceId: string; taskId: string; vinculo: string }[] = [];
    for (const i of insts) {
      for (const t of tasks ?? []) {
        if (t.template_id === i.template_id && tareaToca(t.dias, fecha)) linked.push({ instanceId: i.id as string, taskId: t.id as string, vinculo: t.vinculo as string });
      }
    }
    if (!linked.length) return;

    // Real state per link: { hecho, por, nota }.
    const estado = new Map<string, { hecho: boolean; por: string | null; nota: string }>();
    if (linked.some((l) => l.vinculo === "verificar_insumos")) {
      const { pendientes, ultimaPor } = await estadoVerificacion(ctx, fecha);
      estado.set("verificar_insumos", { hecho: pendientes === 0, por: ultimaPor, nota: ultimaPor ? "Verificación de insumos terminada" : "Sin insumos por verificar hoy" });
    }
    if (linked.some((l) => l.vinculo === "arqueo_entrega" || l.vinculo === "base_verificada")) {
      const r = await estadoRelevo(ctx, fecha);
      estado.set("arqueo_entrega", { hecho: r.arqueo, por: r.arqueoPor, nota: "Mini-arqueo hecho en Caja" });
      estado.set("base_verificada", { hecho: r.base, por: r.basePor, nota: "Base verificada en Caja" });
    }
    const { data: comps } = await ctx.admin
      .from("task_completions")
      .select("shift_instance_id, template_task_id")
      .in("shift_instance_id", [...new Set(linked.map((l) => l.instanceId))])
      .in("template_task_id", linked.map((l) => l.taskId));
    const done = new Set((comps ?? []).map((c) => `${c.shift_instance_id}:${c.template_task_id}`));

    for (const l of linked) {
      const e = estado.get(l.vinculo);
      if (!e) continue;
      const isDone = done.has(`${l.instanceId}:${l.taskId}`);
      if (e.hecho && !isDone) {
        const { error } = await ctx.admin.from("task_completions").upsert(
          { shift_instance_id: l.instanceId, template_task_id: l.taskId, completed_by: e.por ?? ctx.actorId, note: e.nota },
          { onConflict: "shift_instance_id,template_task_id" },
        );
        if (error) console.error("[vinculos] completar", error);
      } else if (!e.hecho && isDone) {
        await ctx.admin.from("task_completions").delete().eq("shift_instance_id", l.instanceId).eq("template_task_id", l.taskId);
      }
    }
  } catch (e) {
    console.error("[vinculos] sincronizar", e);
  }
}

/** Today's relevo at the register: the handing-over turno's arqueo and the receiving turno's base check. */
async function estadoRelevo(ctx: Ctx, fecha: string): Promise<{ arqueo: boolean; arqueoPor: string | null; base: boolean; basePor: string | null }> {
  const { data: rest } = await ctx.admin.from("restaurants").select("timezone").eq("id", ctx.restaurantId).maybeSingle();
  const tz = ((rest?.timezone as string | null) ?? "America/Bogota") || "America/Bogota";
  const desde = localToUtc(fecha, "00:00", tz);
  const hasta = new Date(desde.getTime() + 24 * 3600_000);
  const { data } = await ctx.admin
    .from("caja_cierres")
    .select("counted_by, base_validada_at, base_validada_by, submitted_at")
    .eq("restaurant_id", ctx.restaurantId)
    .eq("tipo", "entrega")
    .neq("status", "rechazado")
    .gte("submitted_at", desde.toISOString())
    .lt("submitted_at", hasta.toISOString())
    .order("submitted_at", { ascending: false });
  const c = ((data ?? []) as Array<{ counted_by: string | null; base_validada_at: string | null; base_validada_by: string | null }>)[0];
  return { arqueo: !!c, arqueoPor: c?.counted_by ?? null, base: !!c?.base_validada_at, basePor: c?.base_validada_by ?? null };
}
