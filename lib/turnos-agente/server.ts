import "server-only";
import { revalidatePath } from "next/cache";
import type { TurnoContext } from "@/lib/turno/server";
import { listRosterForSede } from "@/lib/auth-person";
import { nowInTz, todayInTz } from "@/lib/utils";
import { horasSemana, type HorasSemana } from "@/lib/pagos/barista";
import { cerradosPorPersona } from "@/lib/pagos/server";
import { addDays, porQueNoPuede, semanaDe, yaEmpezo, type Celda, type Persona, type Plantilla } from "./reglas";

type Ctx = Pick<TurnoContext, "admin" | "organizationId" | "restaurantId" | "sede" | "actor">;

export const hoyDe = (ctx: Ctx) => ({ hoy: todayInTz(ctx.sede.tz), ahora: nowInTz(ctx.sede.tz) });

/** Paid turnos of the sede (task-only ones like «Regar las plantas» aren't shifts). */
export async function plantillas(ctx: Ctx): Promise<(Plantilla & { dias: boolean[] })[]> {
  const { data } = await ctx.admin
    .from("checklist_templates")
    .select("id, name, inicio, fin, dias, cuenta_pago")
    .eq("restaurant_id", ctx.restaurantId)
    .eq("active", true)
    .neq("tipo", "local")
    .order("inicio");
  return ((data ?? []) as Array<{ id: string; name: string; inicio: string; fin: string; dias: boolean[] | null; cuenta_pago: boolean | null }>)
    .filter((t) => t.cuenta_pago !== false)
    .map((t) => ({ id: t.id, nombre: t.name, inicio: t.inicio, fin: t.fin, dias: t.dias ?? [true, true, true, true, true, true, true] }));
}

export async function equipo(ctx: Ctx): Promise<Persona[]> {
  const roster = await listRosterForSede(ctx.admin, ctx.organizationId, ctx.restaurantId);
  return roster.map((p) => ({ id: p.id, nombre: p.name }));
}

/**
 * The schedule from `desde` for `dias` days: every turno that runs that day,
 * with who is on it (from the weeks the owner published in Equipo › Horario).
 */
/** A person's hours of the week of `fecha` (Monday → Sunday): handed over + still ahead. */
export async function horasSemanaDe(ctx: Ctx, profileId: string, fecha?: string): Promise<HorasSemana> {
  const { hoy, ahora } = hoyDe(ctx);
  const weekStart = semanaDe(fecha ?? hoy).weekStart;
  const [cerrados, cs] = await Promise.all([cerradosPorPersona(ctx.admin, ctx.organizationId, [profileId]), celdas(ctx, weekStart, 7)]);
  const mios = cs.filter((c) => c.personaId === profileId).map((c) => ({ fecha: c.fecha, nombre: c.turno, inicio: c.inicio, fin: c.fin }));
  return horasSemana(cerrados.get(profileId) ?? [], mios, weekStart, hoy, ahora);
}

export async function celdas(ctx: Ctx, desde: string, dias: number): Promise<Celda[]> {
  const hasta = addDays(desde, dias - 1);
  const [tpls, { data: asig }] = await Promise.all([
    plantillas(ctx),
    ctx.admin
      .from("weekly_assignments")
      .select("week_start, dia_idx, template_id, member_id")
      .eq("restaurant_id", ctx.restaurantId)
      .gte("week_start", semanaDe(desde).weekStart)
      .lte("week_start", semanaDe(hasta).weekStart),
  ]);
  const filas = (asig ?? []) as Array<{ week_start: string; dia_idx: number; template_id: string; member_id: string | null }>;
  const ids = [...new Set(filas.map((f) => f.member_id).filter((x): x is string => !!x))];
  const { data: perfiles } = ids.length ? await ctx.admin.from("profiles").select("id, full_name").in("id", ids) : { data: [] };
  const nombre = new Map(((perfiles ?? []) as Array<{ id: string; full_name: string | null }>).map((p) => [p.id, p.full_name ?? "—"]));
  const clave = (w: string, d: number, t: string) => `${String(w).slice(0, 10)}|${d}|${t}`;
  const quien = new Map(filas.map((f) => [clave(f.week_start, f.dia_idx, f.template_id), f.member_id]));

  const out: Celda[] = [];
  for (let i = 0; i < dias; i++) {
    const fecha = addDays(desde, i);
    const { weekStart, diaIdx } = semanaDe(fecha);
    for (const t of tpls) {
      if (t.dias[diaIdx] === false) continue;
      const personaId = quien.get(clave(weekStart, diaIdx, t.id)) ?? null;
      out.push({ fecha, weekStart, diaIdx, templateId: t.id, turno: t.nombre, inicio: t.inicio, fin: t.fin, personaId, persona: personaId ? (nombre.get(personaId) ?? "—") : null });
    }
  }
  return out;
}

export type Solicitud = {
  id: string;
  fecha: string;
  templateId: string;
  turno: string;
  inicio: string;
  fin: string;
  solicitanteId: string;
  solicitante: string;
  motivo: string;
  estado: "abierta" | "aceptada" | "cancelada" | "vencida";
  cubiertoPor: string | null;
  creada: string;
  resuelta: string | null;
  /** For the person asking: null = can cover it, else why not. */
  noPuede: string | null;
};

/** Open requests from today on, plus those resolved in the last `diasAtras` days. */
export async function solicitudes(ctx: Ctx, diasAtras = 7): Promise<Solicitud[]> {
  const { hoy, ahora } = hoyDe(ctx);
  const { data } = await ctx.admin
    .from("turno_reemplazos")
    .select("id, fecha, template_id, solicitante_id, motivo, estado, cubierto_por, created_at, resuelta_at")
    .eq("restaurant_id", ctx.restaurantId)
    .gte("fecha", addDays(hoy, -diasAtras))
    .order("fecha")
    .limit(100);
  const filas = (data ?? []) as Array<{
    id: string; fecha: string; template_id: string; solicitante_id: string; motivo: string;
    estado: "abierta" | "aceptada" | "cancelada"; cubierto_por: string | null; created_at: string; resuelta_at: string | null;
  }>;
  if (!filas.length) return [];
  const fechas = filas.map((f) => String(f.fecha).slice(0, 10)).sort();
  const desde = fechas[0] < hoy ? fechas[0] : hoy;
  const span = Math.max(1, Math.round((Date.parse(fechas[fechas.length - 1]) - Date.parse(desde)) / 86400000) + 2);
  const [cs, gente] = await Promise.all([celdas(ctx, addDays(desde, -1), span + 1), equipo(ctx)]);
  const nombres = new Map(gente.map((p) => [p.id, p.nombre]));
  const ids = [...new Set(filas.flatMap((f) => [f.solicitante_id, f.cubierto_por]).filter((x): x is string => !!x && !nombres.has(x)))];
  if (ids.length) {
    const { data: extra } = await ctx.admin.from("profiles").select("id, full_name").in("id", ids);
    for (const p of (extra ?? []) as Array<{ id: string; full_name: string | null }>) nombres.set(p.id, p.full_name ?? "—");
  }
  return filas.map((f) => {
    const fecha = String(f.fecha).slice(0, 10);
    const celda = cs.find((c) => c.fecha === fecha && c.templateId === f.template_id);
    const empezo = celda ? yaEmpezo(celda, hoy, ahora) : fecha < hoy;
    const estado = f.estado === "abierta" && empezo ? "vencida" : f.estado;
    let noPuede: string | null = null;
    if (estado === "abierta") {
      if (f.solicitante_id === ctx.actor.profileId) noPuede = "Es tu solicitud.";
      else if (celda) noPuede = porQueNoPuede(cs, celda, ctx.actor.profileId);
    }
    return {
      id: f.id,
      fecha,
      templateId: f.template_id,
      turno: celda?.turno ?? "Turno",
      inicio: celda?.inicio ?? "00:00",
      fin: celda?.fin ?? "00:00",
      solicitanteId: f.solicitante_id,
      solicitante: nombres.get(f.solicitante_id) ?? "—",
      motivo: f.motivo,
      estado,
      cubiertoPor: f.cubierto_por ? (nombres.get(f.cubierto_por) ?? "—") : null,
      creada: f.created_at,
      resuelta: f.resuelta_at,
      noPuede,
    };
  });
}

type Resultado = { ok: true; id: string } | { ok: false; error: string };

function refrescar() {
  revalidatePath("/equipo/horario");
  revalidatePath("/hoy");
  revalidatePath("/payo");
}

/** Ask for someone to cover one of MY future turnos. */
export async function solicitar(ctx: Ctx, input: { fecha: string; templateId: string; motivo: string }): Promise<Resultado> {
  const { hoy, ahora } = hoyDe(ctx);
  const [celda] = (await celdas(ctx, input.fecha, 1)).filter((c) => c.templateId === input.templateId);
  if (!celda) return { ok: false, error: "Ese turno no existe ese día." };
  if (celda.personaId !== ctx.actor.profileId) return { ok: false, error: `Ese turno no está a tu nombre${celda.persona ? ` (es de ${celda.persona})` : ""}.` };
  if (yaEmpezo(celda, hoy, ahora)) return { ok: false, error: "Ese turno ya empezó; habla directo con el administrador." };
  const { data, error } = await ctx.admin
    .from("turno_reemplazos")
    .insert({
      organization_id: ctx.organizationId,
      restaurant_id: ctx.restaurantId,
      template_id: celda.templateId,
      fecha: celda.fecha,
      week_start: celda.weekStart,
      dia_idx: celda.diaIdx,
      solicitante_id: ctx.actor.profileId,
      motivo: input.motivo.trim().slice(0, 300),
    })
    .select("id")
    .single();
  if (error || !data) {
    return { ok: false, error: /duplicate|unique/i.test(error?.message ?? "") ? "Ya pediste reemplazo para ese turno." : "No pude guardar la solicitud." };
  }
  refrescar();
  return { ok: true, id: (data as { id: string }).id };
}

export async function cancelar(ctx: Ctx, id: string): Promise<Resultado> {
  const { data, error } = await ctx.admin
    .from("turno_reemplazos")
    .update({ estado: "cancelada", resuelta_at: new Date().toISOString() })
    .eq("id", id)
    .eq("restaurant_id", ctx.restaurantId)
    .eq("solicitante_id", ctx.actor.profileId)
    .eq("estado", "abierta")
    .select("id");
  if (error || !(data as unknown[] | null)?.length) return { ok: false, error: "No encontré una solicitud abierta tuya con ese id." };
  refrescar();
  return { ok: true, id };
}

/** I cover it: the schedule cell moves to me (atomic, in aceptar_reemplazo). */
export async function aceptar(ctx: Ctx, id: string): Promise<Resultado> {
  const { data: req } = await ctx.admin.from("turno_reemplazos").select("id").eq("id", id).eq("restaurant_id", ctx.restaurantId).maybeSingle();
  if (!req) return { ok: false, error: "Esa solicitud no existe." };
  const { error } = await ctx.admin.rpc("aceptar_reemplazo", { p_id: id, p_actor: ctx.actor.profileId });
  if (error) return { ok: false, error: limpiarError(error.message) };
  refrescar();
  return { ok: true, id };
}

/** I take a turno nobody has (a hueco): the cell becomes mine (atomic, in tomar_turno_libre). */
export async function tomarLibre(ctx: Ctx, input: { fecha: string; templateId: string }): Promise<Resultado> {
  const { error } = await ctx.admin.rpc("tomar_turno_libre", {
    p_restaurant: ctx.restaurantId,
    p_fecha: input.fecha,
    p_template: input.templateId,
    p_actor: ctx.actor.profileId,
  });
  if (error) return { ok: false, error: limpiarError(error.message) };
  refrescar();
  return { ok: true, id: `${input.fecha}|${input.templateId}` };
}

/** One weekday of a person's availability: null desde/hasta = can't work that day. */
export type DiaDisponible = { diaIdx: number; desde: string | null; hasta: string | null; nota: string | null };

/** The weekdays a person said something about (missing days = available all day). */
export async function disponibilidad(ctx: Ctx, profileId = ctx.actor.profileId): Promise<DiaDisponible[]> {
  const { data } = await ctx.admin
    .from("turno_disponibilidad")
    .select("dia_idx, desde, hasta, nota")
    .eq("restaurant_id", ctx.restaurantId)
    .eq("profile_id", profileId)
    .order("dia_idx");
  return ((data ?? []) as Array<{ dia_idx: number; desde: string | null; hasta: string | null; nota: string | null }>).map((d) => ({
    diaIdx: d.dia_idx,
    desde: d.desde,
    hasta: d.hasta,
    nota: d.nota,
  }));
}

/** Everyone's availability in the sede, by person (for the schedule proposal). */
export async function disponibilidadEquipo(ctx: Ctx): Promise<Map<string, DiaDisponible[]>> {
  const { data } = await ctx.admin.from("turno_disponibilidad").select("profile_id, dia_idx, desde, hasta, nota").eq("restaurant_id", ctx.restaurantId);
  const out = new Map<string, DiaDisponible[]>();
  for (const d of (data ?? []) as Array<{ profile_id: string; dia_idx: number; desde: string | null; hasta: string | null; nota: string | null }>) {
    out.set(d.profile_id, [...(out.get(d.profile_id) ?? []), { diaIdx: d.dia_idx, desde: d.desde, hasta: d.hasta, nota: d.nota }]);
  }
  return out;
}

/**
 * Save what the person said about some weekdays. `todoElDia` removes the row
 * (back to available all day); `noPuede` keeps a row with no hours.
 */
export async function guardarDisponibilidad(
  ctx: Ctx,
  dias: Array<{ diaIdx: number; tipo: "todo_el_dia" | "no_puede" | "horas"; desde?: string; hasta?: string; nota?: string }>,
): Promise<Resultado> {
  for (const d of dias) {
    if (d.tipo === "todo_el_dia") {
      const { error } = await ctx.admin.from("turno_disponibilidad").delete().eq("restaurant_id", ctx.restaurantId).eq("profile_id", ctx.actor.profileId).eq("dia_idx", d.diaIdx);
      if (error) return { ok: false, error: "No pude guardar tu disponibilidad." };
      continue;
    }
    const { error } = await ctx.admin.from("turno_disponibilidad").upsert(
      {
        organization_id: ctx.organizationId,
        restaurant_id: ctx.restaurantId,
        profile_id: ctx.actor.profileId,
        dia_idx: d.diaIdx,
        desde: d.tipo === "horas" ? d.desde : null,
        hasta: d.tipo === "horas" ? d.hasta : null,
        nota: d.nota?.trim().slice(0, 200) || null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "restaurant_id,profile_id,dia_idx" },
    );
    if (error) return { ok: false, error: "No pude guardar tu disponibilidad." };
  }
  revalidatePath("/payo");
  revalidatePath("/equipo/horario");
  return { ok: true, id: ctx.actor.profileId };
}

/** Postgres «raise exception» text without the driver's prefixes. */
function limpiarError(m: string): string {
  return m.replace(/^.*?ERROR:\s*/i, "").replace(/^error:\s*/i, "").trim() || "No se pudo.";
}
