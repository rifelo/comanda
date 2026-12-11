import type { SupabaseClient } from "@supabase/supabase-js";
import type { EstadoLocal } from "@/lib/types";
import { manejaCaja } from "@/lib/turno/rol";
import { todayIdxOf } from "@/lib/turno/state";
import { nowInTz, todayInTz } from "@/lib/utils";
import { enCambioTurno, estadoActual, horaLocal, puedeAvanzar, ventanasCambioTurno, type Estado, type HorasSede, type Ventana } from "./estado";

/**
 * The local's day (the «jornada»): the daily instance of the sede's task list
 * (checklist_templates.tipo = 'local', mig 0115). It holds the local's state
 * and every tick of the local's tasks.
 */

export type SedeRef = { orgId: string; restaurantId: string; tz: string };

export type Jornada = {
  templateId: string;
  instanceId: string;
  fecha: string;
  horas: HorasSede;
  estado: Estado;
  /** «Cambio de turno» windows of today (overlap of the turnos that hold the drawer). */
  ventanas: Ventana[];
  /** The window we are in now, if any. */
  cambio: Ventana | null;
};

export const NOMBRE_LISTA_LOCAL = "Tareas del local";

/** The sede's task list (creates it the first time). */
export async function plantillaLocal(admin: SupabaseClient, restaurantId: string): Promise<string> {
  const { data } = await admin.from("checklist_templates").select("id").eq("restaurant_id", restaurantId).eq("tipo", "local").maybeSingle();
  if (data?.id) return data.id as string;
  const { data: nueva, error } = await admin
    .from("checklist_templates")
    .insert({ restaurant_id: restaurantId, name: NOMBRE_LISTA_LOCAL, inicio: "00:00", fin: "23:59", tipo: "local", cuenta_pago: false, maneja_caja: false, active: true })
    .select("id")
    .single();
  if (error || !nueva) {
    // Someone else created it at the same time (unique index per sede).
    const { data: otra } = await admin.from("checklist_templates").select("id").eq("restaurant_id", restaurantId).eq("tipo", "local").maybeSingle();
    if (otra?.id) return otra.id as string;
    throw new Error(error?.message ?? "No se pudo crear la lista del local.");
  }
  return nueva.id as string;
}

async function instanciaDeHoy(admin: SupabaseClient, restaurantId: string, templateId: string, fecha: string): Promise<Record<string, unknown>> {
  const sel = "id, estado_local, abierto_at, ultimo_pedido_at, cierre_at, cerrado_at, estado_auto";
  const { data } = await admin.from("shift_instances").select(sel).eq("restaurant_id", restaurantId).eq("template_id", templateId).eq("date", fecha).maybeSingle();
  if (data) return data as Record<string, unknown>;
  await admin.from("shift_instances").upsert([{ restaurant_id: restaurantId, template_id: templateId, date: fecha }], { onConflict: "restaurant_id,template_id,date", ignoreDuplicates: true });
  const { data: d2 } = await admin.from("shift_instances").select(sel).eq("restaurant_id", restaurantId).eq("template_id", templateId).eq("date", fecha).single();
  return d2 as Record<string, unknown>;
}

const t5 = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 5) : null);

/** Today's jornada with its state now. Moves the stored state when the clock passed a sede hour. */
export async function jornadaDeHoy(admin: SupabaseClient, sede: SedeRef): Promise<Jornada> {
  const fecha = todayInTz(sede.tz);
  const templateId = await plantillaLocal(admin, sede.restaurantId);
  const idx = todayIdxOf(fecha);
  const [row, { data: rest }, { data: tpls }, { data: pres }] = await Promise.all([
    instanciaDeHoy(admin, sede.restaurantId, templateId, fecha),
    admin.from("restaurants").select("hora_abrir, hora_ultimo_pedido, hora_cierre").eq("id", sede.restaurantId).maybeSingle(),
    admin.from("checklist_templates").select("name, inicio, fin, dias, tipo, maneja_caja").eq("restaurant_id", sede.restaurantId).eq("active", true).neq("tipo", "local"),
    admin.from("sede_presencias").select("llego_at").eq("restaurant_id", sede.restaurantId).eq("fecha", fecha).order("llego_at").limit(1),
  ]);
  const horas: HorasSede = {
    abrir: t5((rest as Record<string, unknown> | null)?.hora_abrir),
    ultimoPedido: t5((rest as Record<string, unknown> | null)?.hora_ultimo_pedido),
    cierre: t5((rest as Record<string, unknown> | null)?.hora_cierre),
  };
  const auto = (row.estado_auto as Record<string, boolean> | null) ?? {};
  const guardado = (row.estado_local as EstadoLocal | null) ?? null;
  const ahora = nowInTz(sede.tz);
  const estado = estadoActual(
    {
      estado: guardado,
      abierto: horaLocal(row.abierto_at as string | null, sede.tz),
      ultimoPedido: horaLocal(row.ultimo_pedido_at as string | null, sede.tz),
      cierre: horaLocal(row.cierre_at as string | null, sede.tz),
      cerrado: horaLocal(row.cerrado_at as string | null, sede.tz),
      auto,
      llegada: horaLocal(((pres ?? [])[0] as { llego_at?: string } | undefined)?.llego_at, sede.tz),
    },
    horas,
    ahora,
  );
  // The clock moved it: keep that on record (marked automatic).
  if (estado.auto && estado.estado !== guardado && !estado.terminado) {
    await avanzarEstado(admin, sede, { instanceId: row.id as string, de: guardado }, estado.estado, null, true);
  }
  const caja = ((tpls ?? []) as Array<{ name: string; inicio: string; fin: string; dias: boolean[] | null; tipo: string | null; maneja_caja: boolean | null }>)
    .filter((t) => (Array.isArray(t.dias) ? t.dias[idx] !== false : true) && manejaCaja(t));
  const ventanas = ventanasCambioTurno(caja);
  return { templateId, instanceId: row.id as string, fecha, horas, estado, ventanas, cambio: estado.estado === "abierto" ? enCambioTurno(ventanas, ahora) : null };
}

const COLUMNA: Partial<Record<EstadoLocal, string>> = { abierto: "abierto", ultimo_pedido: "ultimo_pedido", cierre: "cierre", cerrado: "cerrado" };

/**
 * Move the local forward to `a` (idempotent; never back). `by` = who pressed
 * the button, null when the clock did it (`auto`).
 */
export async function avanzarEstado(
  admin: SupabaseClient,
  sede: SedeRef,
  j: { instanceId: string; de: EstadoLocal | null } | null,
  a: EstadoLocal,
  by: string | null,
  auto = false,
): Promise<boolean> {
  let actual = j;
  if (!actual) {
    const fecha = todayInTz(sede.tz);
    const templateId = await plantillaLocal(admin, sede.restaurantId);
    const row = await instanciaDeHoy(admin, sede.restaurantId, templateId, fecha);
    actual = { instanceId: row.id as string, de: (row.estado_local as EstadoLocal | null) ?? null };
  }
  if (!puedeAvanzar(actual.de, a)) return false;
  const { data: prev } = await admin.from("shift_instances").select("estado_auto").eq("id", actual.instanceId).maybeSingle();
  const marcas = { ...(((prev as { estado_auto?: Record<string, boolean> } | null)?.estado_auto) ?? {}), [a]: auto };
  const now = new Date().toISOString();
  const patch: Record<string, unknown> = { estado_local: a, estado_auto: marcas };
  const col = COLUMNA[a];
  if (col) {
    patch[`${col}_at`] = now;
    patch[`${col}_by`] = by;
  }
  let q = admin.from("shift_instances").update(patch).eq("id", actual.instanceId);
  q = actual.de ? q.eq("estado_local", actual.de) : q.is("estado_local", null);
  const { error } = await q;
  if (error) {
    console.error("[jornada] avanzar", error.message);
    return false;
  }
  return true;
}

/** Convenience for triggers: move the sede's local to `a` now, by a person. */
export async function marcarEstado(admin: SupabaseClient, sede: SedeRef, a: EstadoLocal, by: string | null): Promise<void> {
  try {
    await avanzarEstado(admin, sede, null, a, by, false);
  } catch (e) {
    console.error("[jornada] marcar", a, e instanceof Error ? e.message : e);
  }
}
