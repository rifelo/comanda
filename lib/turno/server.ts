import "server-only";
import { esVistaDueno } from "@/lib/pos/vista";
import { tareasDelDia } from "@/lib/turno/dias-tarea";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getPosDeviceFromCookie, type PosDevice } from "@/lib/pos/devices";
import { normalizeTemplatePuestoRows } from "@/lib/db/puestos";
import { listRosterForSede, resolvePersonInOrg, type TurnoPerson } from "@/lib/auth-person";
import { isoMonday } from "@/lib/db/assignments";
import { todayInTz } from "@/lib/utils";
import { todayIdxOf } from "./state";
import { sincronizarVinculadas } from "./vinculos";
import { jornadaDeHoy, type Jornada } from "@/lib/jornada/server";
import { presentes as listarPresentes, type Presente } from "./presencia";
import type {
  AdHocTask,
  ChecklistTemplate,
  SedeSeccion,
  ShiftInstance,
  TaskCompletion,
  TemplatePuesto,
  TemplateTask,
  WeeklyAssignment,
} from "@/lib/types";

/**
 * Context for the shared shift tablet (/turno).
 *
 * The *sede* comes from the POS pairing cookie (a paired device) or, on a
 * laptop, from the signed-in user's org. The *person* is always the
 * signed-in user: on the tablet they pick their tile and type their password
 * on the single login (/login, `signInAsMember`), so every completion
 * carries a real `auth.uid()`. Pages never render a login of their own: any
 * gate that isn't `ready` redirects to `turnoLoginHref(gate, path)`. Writes still run on the service-role client — the
 * device cookie (not the user) authorises the sede, undoing someone else's
 * tick must work on a shared device, and photo uploads never had a browser
 * session — and every write checks the row belongs to `restaurantId`.
 */
export type TurnoActor = {
  profileId: string;
  fullName: string;
  role: "admin" | "staff";
  /** true when the sede came from the device cookie (the shop tablet). */
  viaDevice: boolean;
  /** The owner's «Ver como la tablet» (a temporary device on their own browser). */
  vista?: boolean;
};

export type TurnoSede = { id: string; name: string; tz: string };

export type TurnoContext = {
  admin: SupabaseClient;
  organizationId: string;
  restaurantId: string;
  sede: TurnoSede;
  actor: TurnoActor;
};

/** What `/turno` should render. */
export type TurnoGate =
  /** No sede: no paired device and no usable account. `signedIn` = an account is in session but has no org/sede. */
  | { kind: "unpaired"; signedIn?: boolean }
  /** Sede known; nobody (or a person who doesn't belong here, `error`) is signed in. */
  | { kind: "needs_login"; sede: TurnoSede; error?: string }
  | { kind: "ready"; ctx: TurnoContext };

/**
 * Where a page sends a gate that isn't `ready`: the single login, coming back
 * to `next`. When somebody *is* signed in but can't use this sede, the login
 * is forced open (`switch=1`) with the reason — otherwise /login would bounce
 * the session straight back here.
 */
export function turnoLoginHref(gate: Exclude<TurnoGate, { kind: "ready" }>, next: string): string {
  const q = new URLSearchParams({ next });
  const error =
    gate.kind === "needs_login"
      ? gate.error
      : gate.signedIn
        ? "Esta cuenta no tiene una sede asignada. Entra con otra cuenta o empareja este dispositivo."
        : undefined;
  if (error) {
    q.set("switch", "1");
    q.set("error", error);
  }
  return `/login?${q.toString()}`;
}

async function firstRestaurant(client: SupabaseClient, organizationId: string): Promise<TurnoSede | null> {
  const { data } = await client
    .from("restaurants")
    .select("id, name, timezone")
    .eq("organization_id", organizationId)
    .order("name")
    .limit(1)
    .maybeSingle();
  return data ? { id: data.id as string, name: data.name as string, tz: (data.timezone as string) ?? "America/Bogota" } : null;
}

/** The first (by name) sede of the org where the user is an active member. */
async function memberSede(admin: SupabaseClient, userId: string, organizationId: string): Promise<TurnoSede | null> {
  const { data: rows } = await admin.from("restaurant_members").select("restaurant_id").eq("user_id", userId).eq("active", true);
  const ids = (rows ?? []).map((r) => r.restaurant_id as string);
  if (!ids.length) return null;
  const { data } = await admin
    .from("restaurants")
    .select("id, name, timezone")
    .in("id", ids)
    .eq("organization_id", organizationId)
    .order("name")
    .limit(1)
    .maybeSingle();
  return data ? { id: data.id as string, name: data.name as string, tz: (data.timezone as string) ?? "America/Bogota" } : null;
}

async function deviceSede(admin: SupabaseClient, device: PosDevice): Promise<TurnoSede | null> {
  if (device.restaurantId) {
    const { data } = await admin.from("restaurants").select("id, name, timezone").eq("id", device.restaurantId).maybeSingle();
    if (data) return { id: data.id as string, name: data.name as string, tz: (data.timezone as string) ?? "America/Bogota" };
  }
  return firstRestaurant(admin, device.organizationId);
}

type ProfileRow = { id: string; full_name: string | null; role: "admin" | "staff" | null; organization_id: string | null };

/** The signed-in person as a member of this org (see `resolvePersonInOrg`). */
async function resolveActor(admin: SupabaseClient, userId: string, organizationId: string): Promise<TurnoActor | null> {
  const p = await resolvePersonInOrg(admin, userId, organizationId);
  return p ? { ...p, viaDevice: false } : null;
}

// Shared with the single login and the register.
export { listRosterForSede, resolvePersonInOrg };
export type { TurnoPerson };

/** Staff must be an active member of the sede; org admins always pass. */
async function actorOnRoster(ctx: TurnoContext): Promise<boolean> {
  if (ctx.actor.role === "admin") return true;
  const roster = await listTurnoRoster(ctx);
  return roster.some((p) => p.id === ctx.actor.profileId);
}

function notOnTeam(name: string, sede: string): string {
  return `${name || "Esta cuenta"} no está en el equipo de ${sede}. Pide al administrador que te agregue en Configuración → Equipo.`;
}

export async function loadTurnoGate(): Promise<TurnoGate> {
  const admin = createSupabaseAdminClient();
  const supabase = await createSupabaseServerClient();
  const [device, userRes] = await Promise.all([getPosDeviceFromCookie(), supabase.auth.getUser()]);
  const user = userRes.data.user;

  if (device) {
    const sede = await deviceSede(admin, device);
    if (!sede) return { kind: "unpaired" };
    if (!user) return { kind: "needs_login", sede };
    const actor = await resolveActor(admin, user.id, device.organizationId);
    if (!actor) {
      return { kind: "needs_login", sede, error: `Esta cuenta no pertenece a ${sede.name}. Cierra sesión y entra con tu usuario.` };
    }
    const ctx: TurnoContext = { admin, organizationId: device.organizationId, restaurantId: sede.id, sede, actor: { ...actor, viaDevice: true, vista: esVistaDueno(device) } };
    if (!(await actorOnRoster(ctx))) return { kind: "needs_login", sede, error: notOnTeam(actor.fullName, sede.name) };
    return { kind: "ready", ctx };
  }

  if (!user) return { kind: "unpaired" };
  const { data: profile } = await admin.from("profiles").select("id, full_name, role, organization_id").eq("id", user.id).maybeSingle<ProfileRow>();
  if (!profile?.organization_id) return { kind: "unpaired", signedIn: true };
  // Their own sede (active membership) first — a barista on their phone works
  // where they're on the team; else the first one the RLS client can see.
  const sede = (await memberSede(admin, user.id, profile.organization_id)) ?? (await firstRestaurant(supabase, profile.organization_id));
  if (!sede) return { kind: "unpaired", signedIn: true };
  const actor = await resolveActor(admin, user.id, profile.organization_id);
  if (!actor) return { kind: "unpaired", signedIn: true };
  const ctx: TurnoContext = { admin, organizationId: profile.organization_id, restaurantId: sede.id, sede, actor };
  if (!(await actorOnRoster(ctx))) return { kind: "needs_login", sede, error: notOnTeam(actor.fullName, sede.name) };
  return { kind: "ready", ctx };
}

export async function requireTurnoContext(): Promise<TurnoContext> {
  const gate = await loadTurnoGate();
  if (gate.kind !== "ready") throw new Error("unauthorized");
  return gate.ctx;
}

/** Active roster of the sede plus the org's admins (the owner opens the shop). */
export async function listTurnoRoster(ctx: TurnoContext): Promise<TurnoPerson[]> {
  return listRosterForSede(ctx.admin, ctx.organizationId, ctx.restaurantId);
}

/**
 * Today's shift_instances for the sede's active turnos that operate today.
 * The nightly cron also creates them; this covers a tablet opened first.
 */
export async function ensureTodayInstances(ctx: TurnoContext, date: string): Promise<void> {
  const idx = todayIdxOf(date);
  const { data: tpls } = await ctx.admin
    .from("checklist_templates")
    .select("id, dias")
    .eq("restaurant_id", ctx.restaurantId)
    .eq("active", true);
  const rows = (tpls ?? [])
    .filter((t) => (Array.isArray(t.dias) ? (t.dias as boolean[])[idx] !== false : true))
    .map((t) => ({ restaurant_id: ctx.restaurantId, template_id: t.id as string, date }));
  if (!rows.length) return;
  const { error } = await ctx.admin
    .from("shift_instances")
    .upsert(rows, { onConflict: "restaurant_id,template_id,date", ignoreDuplicates: true });
  if (error) console.error("[turno] ensureTodayInstances failed:", error.message);
}

export type TurnoCompletion = TaskCompletion & { completed_by_name: string | null };

export interface TurnoNovedad {
  id: string;
  body: string;
  submitted_at: string;
  submitted_by: string;
  submitted_by_name: string | null;
}

export interface TurnoShift {
  instance: ShiftInstance;
  template: ChecklistTemplate;
  tasks: TemplateTask[];
  puestos: TemplatePuesto[];
  completions: Record<string, TurnoCompletion>;
  /** Inmediatas the admin raised on this turno from /hoy (all statuses). */
  adHoc: AdHocTask[];
  /** Shift notes, newest first. */
  novedades: TurnoNovedad[];
  opened_by_name: string | null;
  closed_by_name: string | null;
  /** Live (non-rejected) cash close of this turno, if the team sent one (0037). */
  cajaCierreId: string | null;
}

function embeddedName(v: unknown): string | null {
  const who = v as { full_name: string | null } | { full_name: string | null }[] | null | undefined;
  return (Array.isArray(who) ? who[0]?.full_name : who?.full_name) ?? null;
}

/** The local's own task list today (mig 0115): its state, sections and the jornada's ticks. */
export interface LocalBoard {
  shift: TurnoShift;
  estado: Jornada["estado"];
  ventanas: Jornada["ventanas"];
  cambio: Jornada["cambio"];
  horas: Jornada["horas"];
  secciones: SedeSeccion[];
}

export interface TurnoBoardData {
  sede: TurnoSede;
  date: string;
  todayIdx: number;
  roster: TurnoPerson[];
  assignments: WeeklyAssignment[];
  /** People's turnos (never the local's list). */
  turnos: TurnoShift[];
  /** The local's tasks by state and section; null when the sede has none yet. */
  local: LocalBoard | null;
  /** Who is in the local now: only they can be named on a task. */
  presentes: Presente[];
}

/** Everything the tablet needs for today, in four round-trips. */
export async function getTurnoBoard(ctx: TurnoContext): Promise<TurnoBoardData> {
  const date = todayInTz(ctx.sede.tz);
  const todayIdx = todayIdxOf(date);
  const weekStart = isoMonday(date);
  // The local's day exists (and the clock moved its state, if it had to).
  const sedeRef = { orgId: ctx.organizationId, restaurantId: ctx.restaurantId, tz: ctx.sede.tz };
  const jornada = await jornadaDeHoy(ctx.admin, sedeRef).catch((e) => {
    console.error("[board] jornada", e);
    return null;
  });
  // Tasks tied to other work (verificación de insumos, mini-arqueo, base) tick themselves.
  await sincronizarVinculadas({ ...ctx, actorId: ctx.actor.profileId }, date);
  const [presentes, { data: seccionesRows }] = await Promise.all([
    listarPresentes(ctx.admin, { orgId: ctx.organizationId, restaurantId: ctx.restaurantId, tz: ctx.sede.tz }),
    ctx.admin.from("sede_secciones").select("id, restaurant_id, nombre, orden, rol_sugerido, activo").eq("restaurant_id", ctx.restaurantId).order("orden"),
  ]);

  const [{ data: instances }, roster, { data: asg }] = await Promise.all([
    ctx.admin
      .from("shift_instances")
      .select(
        "*, template:checklist_templates!inner(*, template_tasks(*), template_puestos(*, puesto:puestos(*))), opener:profiles!shift_instances_opened_by_fkey(full_name), closer:profiles!shift_instances_closed_by_fkey(full_name)",
      )
      .eq("restaurant_id", ctx.restaurantId)
      .eq("date", date),
    listTurnoRoster(ctx),
    ctx.admin
      .from("weekly_assignments")
      .select("week_start, template_id, dia_idx, member_id, puesto_id")
      .eq("restaurant_id", ctx.restaurantId)
      .eq("week_start", weekStart),
  ]);

  const rows = (instances ?? []) as Array<Record<string, unknown>>;
  const ids = rows.map((r) => r.id as string);
  const empty = { data: [] as Array<Record<string, unknown>> };
  const [{ data: comps }, { data: adHocRows }, { data: novRows }, { data: cajaRows }] = ids.length
    ? await Promise.all([
        ctx.admin
          .from("task_completions")
          .select("*, who:profiles!task_completions_completed_by_fkey(full_name)")
          .in("shift_instance_id", ids),
        ctx.admin
          .from("ad_hoc_tasks")
          .select("*, assignee:profiles!ad_hoc_tasks_assigned_to_fkey(full_name)")
          .in("shift_instance_id", ids)
          .order("created_at"),
        ctx.admin
          .from("novedades")
          .select("id, shift_instance_id, body, submitted_at, submitted_by, who:profiles!novedades_submitted_by_fkey(full_name)")
          .in("shift_instance_id", ids)
          .order("submitted_at", { ascending: false }),
        ctx.admin
          .from("caja_cierres")
          .select("id, shift_instance_id")
          .in("shift_instance_id", ids)
          .neq("status", "rechazado"),
      ])
    : [empty, empty, empty, empty];
  const cajaByShift = new Map<string, string>();
  for (const c of (cajaRows ?? []) as Array<Record<string, unknown>>) {
    cajaByShift.set(c.shift_instance_id as string, c.id as string);
  }
  const compsByShift = new Map<string, Record<string, TurnoCompletion>>();
  for (const c of (comps ?? []) as Array<Record<string, unknown>>) {
    const sid = c.shift_instance_id as string;
    const m = compsByShift.get(sid) ?? {};
    m[c.template_task_id as string] = {
      id: c.id as string,
      shift_instance_id: sid,
      template_task_id: c.template_task_id as string,
      completed_by: c.completed_by as string,
      completed_at: c.completed_at as string,
      photo_url: (c.photo_url as string | null) ?? null,
      note: (c.note as string | null) ?? null,
      completed_by_name: embeddedName(c.who),
    };
    compsByShift.set(sid, m);
  }
  const adHocByShift = new Map<string, AdHocTask[]>();
  for (const r of (adHocRows ?? []) as Array<Record<string, unknown>>) {
    const sid = r.shift_instance_id as string;
    const list = adHocByShift.get(sid) ?? [];
    list.push({
      id: r.id as string,
      shift_instance_id: sid,
      restaurant_id: r.restaurant_id as string,
      title: r.title as string,
      instructions: (r.instructions as string | null) ?? null,
      assigned_to: (r.assigned_to as string | null) ?? null,
      assignee_name: embeddedName(r.assignee),
      created_by: r.created_by as string,
      due_time: (r.due_time as string | null) ?? null,
      status: r.status as AdHocTask["status"],
      completed_by: (r.completed_by as string | null) ?? null,
      completed_at: (r.completed_at as string | null) ?? null,
      created_at: r.created_at as string,
    });
    adHocByShift.set(sid, list);
  }
  const novByShift = new Map<string, TurnoNovedad[]>();
  for (const n of (novRows ?? []) as Array<Record<string, unknown>>) {
    const sid = n.shift_instance_id as string;
    const list = novByShift.get(sid) ?? [];
    list.push({
      id: n.id as string,
      body: n.body as string,
      submitted_at: n.submitted_at as string,
      submitted_by: n.submitted_by as string,
      submitted_by_name: embeddedName(n.who),
    });
    novByShift.set(sid, list);
  }

  const turnos: TurnoShift[] = rows
    .map((r) => {
      const t = r.template as Record<string, unknown> | null;
      if (!t || t.active === false) return null;
      // Only the tasks that apply today (template_tasks.dias), plus any already done; archived ones only if done.
      const done = compsByShift.get(r.id as string) ?? {};
      const tasks = tareasDelDia(
        ((t.template_tasks as TemplateTask[] | undefined) ?? [])
          .filter((x) => !x.archived_at || !!done[x.id])
          .map((x) => ({ ...x, puesto_id: x.puesto_id ?? null })),
        r.date as string,
        compsByShift.get(r.id as string) ?? {},
      ).sort((a, b) => a.order_index - b.order_index);
      const { template: _t, opener, closer, ...instance } = r; // eslint-disable-line @typescript-eslint/no-unused-vars
      return {
        instance: instance as unknown as ShiftInstance,
        opened_by_name: embeddedName(opener),
        closed_by_name: embeddedName(closer),
        cajaCierreId: cajaByShift.get(r.id as string) ?? null,
        adHoc: adHocByShift.get(r.id as string) ?? [],
        novedades: novByShift.get(r.id as string) ?? [],
        template: {
          id: t.id as string,
          restaurant_id: t.restaurant_id as string,
          name: t.name as string,
          active: (t.active as boolean) ?? true,
          version: (t.version as number) ?? 1,
          inicio: ((t.inicio as string) ?? "").slice(0, 5),
          fin: ((t.fin as string) ?? "").slice(0, 5),
          dias: (t.dias as boolean[]) ?? [true, true, true, true, true, true, true],
          tipo: t.tipo === "local" ? "local" : "turno",
          maneja_caja: !!t.maneja_caja,
          cuenta_pago: t.cuenta_pago !== false,
        } as unknown as ChecklistTemplate,
        tasks,
        puestos: normalizeTemplatePuestoRows(t.template_puestos),
        completions: compsByShift.get(r.id as string) ?? {},
      };
    })
    .filter((x): x is TurnoShift => x !== null)
    .sort((a, b) => a.template.inicio.localeCompare(b.template.inicio));
  const localShift = turnos.find((x) => x.template.tipo === "local") ?? null;
  const local: LocalBoard | null =
    localShift && jornada
      ? {
          shift: localShift,
          estado: jornada.estado,
          ventanas: jornada.ventanas,
          cambio: jornada.cambio,
          horas: jornada.horas,
          secciones: ((seccionesRows ?? []) as SedeSeccion[]).filter((x) => x.activo),
        }
      : null;

  return {
    sede: ctx.sede,
    date,
    todayIdx,
    roster,
    assignments: (asg ?? []).map((a) => ({
      week_start: a.week_start as string,
      template_id: a.template_id as string,
      dia_idx: a.dia_idx as number,
      member_id: (a.member_id as string | null) ?? null,
      puesto_id: (a.puesto_id as string | null) ?? null,
    })),
    turnos: turnos.filter((x) => x.template.tipo !== "local"),
    local,
    presentes,
  };
}
