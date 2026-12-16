import type { SupabaseClient } from "@supabase/supabase-js";
import { getDashboardSummary } from "@/lib/db/reports";
import { listShifts } from "@/lib/db/shifts";
import { isoMonday, listAssignments } from "@/lib/db/assignments";
import { listRoster } from "@/lib/db/roster";
import { getCostosPendientes, totalPendientes } from "@/lib/db/costos-pendientes";
import { countFaltantesAbiertos } from "@/lib/inventario/faltantes-db";
import { loadConteosPanel } from "@/lib/inventario/conteos";
import { listCierresSede } from "@/lib/caja/cierres";
import { diaIdx, tareasDelDia } from "@/lib/turno/dias-tarea";
import { fechaCorta, nowInTz } from "@/lib/utils";
import { atrasadas, estadoBase, estadoTurno, type EstadoTurno, type PorAtenderInput } from "./hoy";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any>;

/** One turno of the day on the owner's Hoy. */
export interface TurnoDia {
  templateId: string;
  shiftId: string | null;
  name: string;
  horario: string;
  estado: EstadoTurno;
  /** Who is on it (weekly assignment), or null. */
  persona: string | null;
  done: number;
  total: number;
  atrasadas: number;
  novedades: number;
  fotosPendientes: number;
  revisadoPor: string | null;
  revisadoAt: string | null;
}

/**
 * The turnos of a sede on `date`: the templates that run that weekday (or
 * already have an instance), overlaid with the live instance — progress,
 * late tasks (today only), novedades, missing photos, review — and the
 * person from that week's assignments. Read-only.
 */
export async function loadTurnosDia(db: Db, sede: { id: string; tz: string }, date: string, esHoy: boolean): Promise<TurnoDia[]> {
  const [summary, shifts, assignments, roster] = await Promise.all([
    getDashboardSummary(date),
    listShifts(sede.id),
    listAssignments(sede.id, isoMonday(date)),
    listRoster(sede.id),
  ]);
  const bySummary = new Map(summary.filter((s) => s.restaurant_id === sede.id).map((s) => [s.template_id, s]));
  const shiftIds = [...bySummary.values()].map((s) => s.shift_id);
  const { data: comps } = shiftIds.length
    ? await db.from("task_completions").select("shift_instance_id, template_task_id, photo_url").in("shift_instance_id", shiftIds)
    : { data: [] as { shift_instance_id: string; template_task_id: string; photo_url: string | null }[] };
  const done = new Set((comps ?? []).map((c) => `${c.shift_instance_id}:${c.template_task_id}`));
  const withPhoto = new Set((comps ?? []).filter((c) => c.photo_url).map((c) => `${c.shift_instance_id}:${c.template_task_id}`));
  const nameOf = new Map(roster.map((r) => [r.id, r.name]));
  const idx = diaIdx(date);
  const now = nowInTz(sede.tz);

  return shifts
    .filter((t) => bySummary.has(t.id) || (Array.isArray(t.dias) ? t.dias[idx] !== false : true))
    .map((t) => {
      const s = bySummary.get(t.id) ?? null;
      const tareas = tareasDelDia(t.tasks, date);
      const cell = assignments.find((a) => a.template_id === t.id && a.dia_idx === idx && !a.puesto_id) ?? assignments.find((a) => a.template_id === t.id && a.dia_idx === idx);
      const doneHere = new Set(s ? tareas.filter((k) => done.has(`${s.shift_id}:${k.id}`)).map((k) => k.id) : []);
      return {
        templateId: t.id,
        shiftId: s?.shift_id ?? null,
        name: t.name,
        horario: `${t.inicio.slice(0, 5)} – ${t.fin.slice(0, 5)}`,
        estado: estadoTurno({ status: s?.status ?? null, reviewedAt: s?.reviewed_at ?? null }),
        persona: cell?.member_id ? nameOf.get(cell.member_id) ?? null : null,
        done: s?.completed_tasks ?? 0,
        total: s?.total_tasks ?? tareas.length,
        atrasadas: esHoy && s?.status === "open" ? atrasadas(tareas, doneHere, now) : 0,
        novedades: s?.novedad_count ?? 0,
        fotosPendientes: s ? tareas.filter((k) => k.requires_photo && !withPhoto.has(`${s.shift_id}:${k.id}`)).length : 0,
        revisadoPor: s?.reviewed_by_name ?? null,
        revisadoAt: s?.reviewed_at ?? null,
      };
    })
    .sort((a, b) => a.horario.localeCompare(b.horario));
}

/**
 * Counts behind «Por atender» (everything except the day's turnos and open
 * orders, which the page already has). Each read is independent and
 * failure-tolerant: one broken table never blanks the owner's home.
 */
export async function loadPorAtender(
  db: Db,
  scope: { orgId: string; sedeId: string; tz: string },
): Promise<Omit<PorAtenderInput, "date" | "turnosPorRevisar" | "pedidosAbiertos" | "pedidosViejos" | "porCobrar">> {
  const safe = async <T,>(p: Promise<T>, fallback: T): Promise<T> => {
    try {
      return await p;
    } catch (e) {
      console.error("[loadPorAtender]", e);
      return fallback;
    }
  };
  const [faltantes, conteos, costos, cierres, arqueos, sugerencias, descuentos, pagosWhatsapp, segundaRevision, reemplazos, comprobantes, sinArqueo] = await Promise.all([
    safe(countFaltantesAbiertos(db, scope.orgId), { agotado: 0, bajo: 0 }),
    safe(loadConteosPanel(db, scope.orgId, scope.tz), null),
    safe(getCostosPendientes(db, scope.orgId), null),
    safe(listCierresSede(db, scope.sedeId, 1), []),
    safe(
      Promise.resolve(
        db.from("caja_cierres").select("id", { count: "exact", head: true }).eq("organization_id", scope.orgId).eq("status", "pendiente"),
      ).then((r) => r.count ?? 0),
      0,
    ),
    safe(
      Promise.resolve(
        db.from("inventario_sugerencias").select("id", { count: "exact", head: true }).eq("organization_id", scope.orgId).eq("status", "pendiente"),
      ).then((r) => r.count ?? 0),
      0,
    ),
    safe(
      Promise.resolve(
        db.from("orden_descuentos").select("id", { count: "exact", head: true }).eq("organization_id", scope.orgId).eq("estado", "pendiente"),
      ).then((r) => r.count ?? 0),
      0,
    ),
    safe(
      Promise.resolve(
        db.from("ordenes").select("id", { count: "exact", head: true }).eq("organization_id", scope.orgId).eq("order_type", "domicilio").eq("status", "pendiente").in("wa_estado", ["esperando_pago", "en_preparacion", "aceptado", "listo", "en_camino"]),
      ).then((r) => r.count ?? 0),
      0,
    ),
    safe(
      Promise.resolve(
        db
          .from("inventario_conteo_items")
          .select("id, conteo:inventario_conteos!inner(organization_id)", { count: "exact", head: true })
          .eq("revision", "revisar")
          .eq("conteo.organization_id", scope.orgId),
      ).then((r) => r.count ?? 0),
      0,
    ),
    safe(loadReemplazos(db, scope), undefined),
    safe(
      Promise.resolve(
        db
          .from("barista_comprobantes")
          .select("neto_cop")
          .eq("organization_id", scope.orgId)
          .gte("created_at", new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString()),
      ).then((r) => {
        const filas = (r.data ?? []) as Array<{ neto_cop: number }>;
        return { personas: filas.length, total: filas.reduce((t, f) => t + f.neto_cop, 0) };
      }),
      undefined,
    ),
    safe(loadSinArqueo(db, scope), []),
  ]);
  const last = cierres[0] ?? null;
  return {
    arqueosPorAprobar: arqueos,
    base: { estado: estadoBase(last), turno: last?.counted_by_name?.split(" ")[0] ?? last?.shift_name ?? null },
    agotado: faltantes.agotado,
    bajo: faltantes.bajo,
    conteosPorAprobar: conteos?.pendientes.length ?? 0,
    costosPorRevisar: costos ? totalPendientes(costos) : 0,
    sugerencias,
    descuentosPorAprobar: descuentos,
    pagosWhatsappPorAprobar: pagosWhatsapp,
    segundaRevision,
    reemplazos,
    comprobantes,
    sinArqueo,
  };
}

/**
 * Today's turnos at the register that ended with no count of the caja by the
 * person who ended them, between their start and end (+15 min): the tablet
 * only warned «Falta el arqueo» (docs/independizar/PLAN.md).
 */
async function loadSinArqueo(db: Db, scope: { sedeId: string; tz: string }): Promise<string[]> {
  const hoy = new Intl.DateTimeFormat("en-CA", { timeZone: scope.tz }).format(new Date());
  const { data: turnos } = await db
    .from("shift_instances")
    .select("id, opened_at, closed_at, closed_by, cierre_auto, closer:profiles!shift_instances_closed_by_fkey(full_name), template:checklist_templates!inner(name, maneja_caja)")
    .eq("restaurant_id", scope.sedeId)
    .eq("date", hoy)
    .eq("status", "closed")
    .eq("template.maneja_caja", true)
    .not("closed_by", "is", null);
  const filas = (turnos ?? []) as Array<Record<string, unknown>>;
  if (!filas.length) return [];
  const { data: conteos } = await db
    .from("caja_cierres")
    .select("counted_by, submitted_at")
    .eq("restaurant_id", scope.sedeId)
    .neq("status", "rechazado")
    .gte("submitted_at", new Date(Date.now() - 30 * 3600_000).toISOString());
  const uno = <T,>(v: T | T[]): T => (Array.isArray(v) ? v[0] : v);
  return filas
    .filter((t) => {
      const desde = Date.parse((t.opened_at as string | null) ?? "1970-01-01");
      const hasta = Date.parse(t.closed_at as string) + 15 * 60_000;
      return !(conteos ?? []).some((c) => c.counted_by === t.closed_by && Date.parse(c.submitted_at as string) >= desde && Date.parse(c.submitted_at as string) <= hasta);
    })
    .map((t) => `${(uno(t.closer as { full_name: string | null })?.full_name ?? "—").split(" ")[0]} · ${uno(t.template as { name: string }).name}${t.cierre_auto ? " (cierre automático)" : ""}`);
}

/** Payo cover requests of the sede: accepted in the last 24 h (with the latest as text) and still open. */
async function loadReemplazos(db: Db, scope: { sedeId: string; tz: string }): Promise<PorAtenderInput["reemplazos"]> {
  const hoy = new Intl.DateTimeFormat("en-CA", { timeZone: scope.tz }).format(new Date());
  const desde = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const [{ data: cubiertos }, { count: abiertos }] = await Promise.all([
    db
      .from("turno_reemplazos")
      .select("fecha, template_id, solicitante_id, cubierto_por")
      .eq("restaurant_id", scope.sedeId)
      .eq("estado", "aceptada")
      .gte("resuelta_at", desde)
      .order("resuelta_at", { ascending: false }),
    db.from("turno_reemplazos").select("id", { count: "exact", head: true }).eq("restaurant_id", scope.sedeId).eq("estado", "abierta").gte("fecha", hoy),
  ]);
  const filas = (cubiertos ?? []) as Array<{ fecha: string; template_id: string; solicitante_id: string; cubierto_por: string | null }>;
  const u = filas[0];
  let ultimo: string | null = null;
  if (u) {
    const [{ data: gente }, { data: tpl }] = await Promise.all([
      db.from("profiles").select("id, full_name").in("id", [u.solicitante_id, u.cubierto_por].filter(Boolean)),
      db.from("checklist_templates").select("name").eq("id", u.template_id).maybeSingle(),
    ]);
    const nombre = (id: string | null) => ((gente ?? []) as Array<{ id: string; full_name: string | null }>).find((p) => p.id === id)?.full_name?.trim().split(/\s+/)[0] ?? "—";
    ultimo = `${nombre(u.cubierto_por)} cubre a ${nombre(u.solicitante_id)} · ${(tpl as { name?: string } | null)?.name ?? "turno"} ${fechaCorta(String(u.fecha).slice(0, 10))}`;
  }
  return {
    cubiertos: filas.length,
    ultimo,
    abiertos: abiertos ?? 0,
  };
}
