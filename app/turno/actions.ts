"use server";

import { entregarTurno } from "@/lib/turno/entrega";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { marcarEstado } from "@/lib/jornada/server";
import { estaPresente, presentes } from "@/lib/turno/presencia";
import { requireTurnoContext, type TurnoContext } from "@/lib/turno/server";
import { tareasPendientes } from "@/lib/inventario/agente/db";
import { todayInTz } from "@/lib/utils";

/**
 * Shared-tablet actions. They run on the service-role client after
 * `requireTurnoContext()` — a paired device or a laptop session, plus a
 * signed-in person who is on the sede roster — and stamp every write with
 * that person (`ctx.actor.profileId`). Every write first checks the shift
 * instance belongs to the context's sede.
 */

const Ids = z.object({
  shift_instance_id: z.string().uuid(),
  template_task_id: z.string().uuid(),
});
const CompleteSchema = Ids.extend({
  photo_url: z.string().url().optional(),
  note: z.string().max(500).optional(),
  /** Who did it (someone in the local now, mig 0115); required on the local's tasks. */
  por: z.string().uuid().optional(),
});
const ShiftOnly = z.object({ shift_instance_id: z.string().uuid() });
const AdHocSchema = ShiftOnly.extend({ id: z.string().uuid(), done: z.boolean() });
const NovedadSchema = ShiftOnly.extend({ body: z.string().trim().min(3, "Escribe la novedad.").max(2000) });

type Simple = { ok: true } | { ok: false; error: string };

async function ownInstance(ctx: TurnoContext, shiftInstanceId: string) {
  const { data } = await ctx.admin
    .from("shift_instances")
    .select("id, restaurant_id, status, opened_by, date, template:checklist_templates!inner(tipo)")
    .eq("id", shiftInstanceId)
    .eq("restaurant_id", ctx.restaurantId)
    .maybeSingle();
  return data;
}

function fail(err: unknown, fallback: string): { ok: false; error: string } {
  if (err instanceof Error && err.message === "unauthorized") return { ok: false, error: "Sin acceso. Inicia sesión otra vez." };
  return { ok: false, error: err instanceof Error ? err.message : fallback };
}

/** Linked tasks (template_tasks.vinculo) complete themselves; nobody ticks them by hand. */
async function esVinculada(ctx: TurnoContext, taskId: string): Promise<boolean> {
  const { data } = await ctx.admin.from("template_tasks").select("vinculo").eq("id", taskId).maybeSingle();
  return !!data?.vinculo;
}

function revalidate(date?: string) {
  revalidatePath("/turno");
  revalidatePath("/hoy");
  if (date) revalidatePath(`/hoy/${date}`);
}

const esLocalInst = (inst: { template?: unknown }) => {
  const t = (Array.isArray(inst.template) ? inst.template[0] : inst.template) as { tipo?: string } | null;
  return t?.tipo === "local";
};
const sedeDe = (ctx: TurnoContext) => ({ orgId: ctx.organizationId, restaurantId: ctx.restaurantId, tz: ctx.sede.tz });

/**
 * Mark a task done (upsert, so a retry is harmless). On the local's tasks it
 * is signed by `por`, someone in the local now (started in «Turnos»); on a
 * turno's own tasks, by `por` when given, else the signed-in person.
 */
export async function completeTaskAs(input: unknown): Promise<Simple> {
  const parsed = CompleteSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Datos inválidos." };
  try {
    const ctx = await requireTurnoContext();
    const inst = await ownInstance(ctx, parsed.data.shift_instance_id);
    if (!inst) return { ok: false, error: "Turno no encontrado." };
    if (inst.status === "closed") return { ok: false, error: "El turno ya está cerrado." };
    if (await esVinculada(ctx, parsed.data.template_task_id)) return { ok: false, error: "Esta tarea se marca sola: toca para ir a donde se hace." };
    const local = esLocalInst(inst);
    if (local && !parsed.data.por) return { ok: false, error: "Elige quién hizo la tarea." };
    if (parsed.data.por && !(await estaPresente(ctx.admin, sedeDe(ctx), parsed.data.por))) {
      return { ok: false, error: "Esa persona no está en el local. Empieza el turno en «Turnos» para marcar tareas." };
    }
    const { error } = await ctx.admin.from("task_completions").upsert(
      {
        shift_instance_id: parsed.data.shift_instance_id,
        template_task_id: parsed.data.template_task_id,
        completed_by: parsed.data.por ?? ctx.actor.profileId,
        photo_url: parsed.data.photo_url ?? null,
        note: parsed.data.note ?? null,
      },
      { onConflict: "shift_instance_id,template_task_id" },
    );
    if (error) return { ok: false, error: error.message };
    if (!inst.opened_by && !local) {
      await ctx.admin
        .from("shift_instances")
        .update({ opened_by: ctx.actor.profileId, opened_at: new Date().toISOString() })
        .eq("id", inst.id);
    }
    revalidate(inst.date as string);
    return { ok: true };
  } catch (err) {
    return fail(err, "No se pudo marcar la tarea.");
  }
}

/** Undo a completion — anyone on the tablet may (shared device); on the local's tasks only while someone is in the local. */
export async function uncompleteTaskAs(input: unknown): Promise<Simple> {
  const parsed = Ids.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Datos inválidos." };
  try {
    const ctx = await requireTurnoContext();
    const inst = await ownInstance(ctx, parsed.data.shift_instance_id);
    if (!inst) return { ok: false, error: "Turno no encontrado." };
    if (inst.status === "closed") return { ok: false, error: "El turno ya está cerrado." };
    if (await esVinculada(ctx, parsed.data.template_task_id)) return { ok: false, error: "Esta tarea se marca sola: toca para ir a donde se hace." };
    if (esLocalInst(inst) && !(await presentes(ctx.admin, sedeDe(ctx))).length) {
      return { ok: false, error: "Nadie ha empezado turno: empieza en «Turnos» para cambiar las tareas." };
    }
    const { error } = await ctx.admin
      .from("task_completions")
      .delete()
      .eq("shift_instance_id", parsed.data.shift_instance_id)
      .eq("template_task_id", parsed.data.template_task_id);
    if (error) return { ok: false, error: error.message };
    revalidate(inst.date as string);
    return { ok: true };
  } catch (err) {
    return fail(err, "No se pudo desmarcar la tarea.");
  }
}

/**
 * Upload an evidence photo from the tablet (the storage write goes through
 * the service role, like every other tablet write). Fields: file,
 * shift_instance_id, template_task_id. → { ok, url } | { ok: false, error }
 */
export async function uploadTurnoPhoto(formData: FormData): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const file = formData.get("file");
  const shiftInstanceId = String(formData.get("shift_instance_id") ?? "");
  const taskId = String(formData.get("template_task_id") ?? "");
  if (!(file instanceof Blob) || !z.string().uuid().safeParse(shiftInstanceId).success || !z.string().uuid().safeParse(taskId).success) {
    return { ok: false, error: "Datos inválidos." };
  }
  if (file.size > 8 * 1024 * 1024) return { ok: false, error: "La foto supera 8 MB." };
  try {
    const ctx = await requireTurnoContext();
    const inst = await ownInstance(ctx, shiftInstanceId);
    if (!inst) return { ok: false, error: "Turno no encontrado." };
    const ext = file.type.includes("png") ? "png" : "jpg";
    const random = Math.random().toString(36).slice(2, 10);
    const path = `${ctx.restaurantId}/${shiftInstanceId}/${taskId}-${random}.${ext}`;
    const { error: upErr } = await ctx.admin.storage
      .from("task-photos")
      .upload(path, file, { contentType: file.type || "image/jpeg", upsert: false });
    if (upErr) return { ok: false, error: upErr.message };
    const { data: signed, error: sErr } = await ctx.admin.storage
      .from("task-photos")
      .createSignedUrl(path, 60 * 60 * 24 * 30);
    if (sErr || !signed) return { ok: false, error: sErr?.message ?? "No se pudo firmar la foto." };
    return { ok: true, url: signed.signedUrl };
  } catch (err) {
    const r = fail(err, "No se pudo subir la foto.");
    return r.ok ? { ok: false, error: "No se pudo subir la foto." } : r;
  }
}

/**
 * Tick / untick an ad-hoc ("inmediata") task raised by the admin from /hoy.
 * Mirrors the RLS rule of `ad_hoc_tasks`: admins, unassigned tasks, or the
 * assignee themself.
 */
export async function setAdHocDoneAs(input: unknown): Promise<Simple> {
  const parsed = AdHocSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Datos inválidos." };
  try {
    const ctx = await requireTurnoContext();
    const inst = await ownInstance(ctx, parsed.data.shift_instance_id);
    if (!inst) return { ok: false, error: "Turno no encontrado." };
    if (inst.status === "closed") return { ok: false, error: "El turno ya está cerrado." };
    const { data: task } = await ctx.admin
      .from("ad_hoc_tasks")
      .select("id, assigned_to, status")
      .eq("id", parsed.data.id)
      .eq("shift_instance_id", inst.id)
      .maybeSingle();
    if (!task) return { ok: false, error: "Tarea no encontrada." };
    if (task.status === "cancelled") return { ok: false, error: "Esa tarea fue cancelada." };
    const mine = ctx.actor.role === "admin" || !task.assigned_to || task.assigned_to === ctx.actor.profileId;
    if (!mine) return { ok: false, error: "Esa tarea está asignada a otra persona." };
    const { error } = await ctx.admin
      .from("ad_hoc_tasks")
      .update(
        parsed.data.done
          ? { status: "done", completed_by: ctx.actor.profileId, completed_at: new Date().toISOString() }
          : { status: "pending", completed_by: null, completed_at: null },
      )
      .eq("id", task.id);
    if (error) return { ok: false, error: error.message };
    revalidate(inst.date as string);
    return { ok: true };
  } catch (err) {
    return fail(err, "No se pudo actualizar la tarea.");
  }
}

/** Log a novedad (shift note) for the selected turno as the signed-in person. */
export async function submitNovedadAs(input: unknown): Promise<Simple> {
  const parsed = NovedadSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Datos inválidos." };
  try {
    const ctx = await requireTurnoContext();
    const inst = await ownInstance(ctx, parsed.data.shift_instance_id);
    if (!inst) return { ok: false, error: "Turno no encontrado." };
    const { error } = await ctx.admin.from("novedades").insert({
      shift_instance_id: inst.id,
      restaurant_id: ctx.restaurantId,
      submitted_by: ctx.actor.profileId,
      body: parsed.data.body,
    });
    if (error) return { ok: false, error: error.message };
    revalidate(inst.date as string);
    return { ok: true };
  } catch (err) {
    return fail(err, "No se pudo registrar la novedad.");
  }
}

/**
 * «Abrir al público» — the last step of /turno/abrir: stamps who opened the
 * turno (if no tick did it before). Idempotent; the opening task itself is
 * ticked like any other task.
 */
export async function abrirTurnoAs(input: unknown): Promise<Simple> {
  const parsed = ShiftOnly.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Datos inválidos." };
  try {
    const ctx = await requireTurnoContext();
    const inst = await ownInstance(ctx, parsed.data.shift_instance_id);
    if (!inst) return { ok: false, error: "Turno no encontrado." };
    if (inst.status === "closed") return { ok: false, error: "El turno ya está cerrado." };
    if (!inst.opened_by) {
      // The inventory count comes before opening (owner, 2026-11-18).
      const faltan = (await tareasPendientes(ctx.admin, ctx.organizationId, todayInTz(ctx.sede.tz))).length;
      if (faltan > 0) return { ok: false, error: `Primero cuenta el inventario: ${faltan === 1 ? "falta 1 insumo" : `faltan ${faltan} insumos`}.` };
      const { error } = await ctx.admin
        .from("shift_instances")
        .update({ opened_by: ctx.actor.profileId, opened_at: new Date().toISOString() })
        .eq("id", inst.id)
        .is("opened_by", null);
      if (error) return { ok: false, error: error.message };
    }
    // «Abrir al público»: the local is open (the next turnos' opening changes nothing).
    await marcarEstado(ctx.admin, { orgId: ctx.organizationId, restaurantId: ctx.restaurantId, tz: ctx.sede.tz }, "abierto", ctx.actor.profileId);
    revalidate(inst.date as string);
    return { ok: true };
  } catch (err) {
    return fail(err, "No se pudo abrir el turno.");
  }
}

/** Close today's turno from the tablet; the closer is the signed-in person. */
export async function closeTurnoAs(input: unknown): Promise<Simple> {
  const parsed = ShiftOnly.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Datos inválidos." };
  try {
    const ctx = await requireTurnoContext();
    const inst = await ownInstance(ctx, parsed.data.shift_instance_id);
    if (!inst) return { ok: false, error: "Turno no encontrado." };
    const r = await entregarTurno(ctx.admin, { restaurantId: ctx.restaurantId, instanceId: inst.id as string, by: ctx.actor.profileId });
    if (!r.ok) return r;
    revalidate(inst.date as string);
    return { ok: true };
  } catch (err) {
    return fail(err, "No se pudo cerrar el turno.");
  }
}

const AvanzarSchema = z.object({ a: z.enum(["ultimo_pedido", "cierre"]) });

/** «Último pedido» / «Empezar cierre»: move the local forward now (never back). */
export async function avanzarLocalAs(input: unknown): Promise<Simple> {
  const parsed = AvanzarSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Datos inválidos." };
  try {
    const ctx = await requireTurnoContext();
    await marcarEstado(ctx.admin, sedeDe(ctx), parsed.data.a, ctx.actor.profileId);
    revalidate(todayInTz(ctx.sede.tz));
    return { ok: true };
  } catch (err) {
    return fail(err, "No se pudo cambiar el estado del local.");
  }
}
