import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { CajaCierre, CajaDenominacion } from "@/lib/types";
import {
  cobrosDirectos,
  DENOMINACIONES_COP,
  diferenciaCaja,
  entregaCaja,
  esperadoCaja,
  faltaJustificar,
  ventanaDesdeUltimo,
  NOTA_DIFERENCIA_MIN,
  resumenConAnteriores,
  totalContado,
  ventanaTurno,
  type ResumenPagos,
} from "./arqueo";
import { BASE_CAJA_COP, planBase, type PlanBase } from "./base";
import { sumMovimientosVentana } from "./movimientos-db";
import { esRelevo } from "./turno";
import { todayInTz } from "@/lib/utils";

// DB helpers for cash closes (caja_cierres, 0037). Same shape as
// lib/inventario/conteos.ts: they take either the RLS client (admin panel)
// or the service-role client (tablet).

const SELECT =
  "id, organization_id, restaurant_id, shift_instance_id, status, tipo, counted_by, submitted_at, reviewed_by, reviewed_at, note, review_note, ventana_desde, ventana_hasta, base_inicial_cop, efectivo_cop, tarjeta_cop, transferencia_cop, pagos_count, anteriores_cop, anteriores_efectivo_cop, esperado_cop, contado_cop, diferencia_cop, base_dejada_cop, denominaciones, base_denominaciones, base_exacta, base_confirmada_at, base_validada_at, base_validada_ok, base_validada_nota, base_encontrada_cop, counter:profiles!caja_cierres_counted_by_fkey(full_name), confirmer:profiles!caja_cierres_base_confirmada_by_fkey(full_name), validator:profiles!caja_cierres_base_validada_by_fkey(full_name), shift:shift_instances(date, template:checklist_templates(name))";

function mapLineas(v: unknown): CajaDenominacion[] {
  const arr = (Array.isArray(v) ? v : []) as Array<Record<string, unknown>>;
  return arr
    .map((d): CajaDenominacion => ({ valor: Number(d.valor), cantidad: Number(d.cantidad) }))
    .filter((d) => Number.isFinite(d.valor) && Number.isFinite(d.cantidad))
    .sort((a, b) => b.valor - a.valor);
}

function mapCierre(row: Record<string, unknown>): CajaCierre {
  const counter = row.counter as { full_name: string | null } | null;
  const confirmer = row.confirmer as { full_name: string | null } | null;
  const validator = row.validator as { full_name: string | null } | null;
  const shift = row.shift as { date: string; template: { name: string } | null } | null;
  return {
    id: row.id as string,
    organization_id: row.organization_id as string,
    restaurant_id: (row.restaurant_id as string | null) ?? null,
    shift_instance_id: (row.shift_instance_id as string | null) ?? null,
    status: row.status as CajaCierre["status"],
    tipo: row.tipo === "entrega" ? "entrega" : "cierre",
    counted_by: (row.counted_by as string | null) ?? null,
    counted_by_name: counter?.full_name ?? null,
    submitted_at: row.submitted_at as string,
    reviewed_by: (row.reviewed_by as string | null) ?? null,
    reviewed_at: (row.reviewed_at as string | null) ?? null,
    note: (row.note as string | null) ?? null,
    review_note: (row.review_note as string | null) ?? null,
    ventana_desde: row.ventana_desde as string,
    ventana_hasta: row.ventana_hasta as string,
    base_inicial_cop: Number(row.base_inicial_cop ?? 0),
    efectivo_cop: Number(row.efectivo_cop ?? 0),
    tarjeta_cop: Number(row.tarjeta_cop ?? 0),
    transferencia_cop: Number(row.transferencia_cop ?? 0),
    pagos_count: Number(row.pagos_count ?? 0),
    anteriores_cop: Number(row.anteriores_cop ?? 0),
    anteriores_efectivo_cop: Number(row.anteriores_efectivo_cop ?? 0),
    esperado_cop: Number(row.esperado_cop ?? 0),
    contado_cop: Number(row.contado_cop ?? 0),
    diferencia_cop: Number(row.diferencia_cop ?? 0),
    base_dejada_cop: Number(row.base_dejada_cop ?? 0),
    denominaciones: mapLineas(row.denominaciones),
    base_denominaciones: mapLineas(row.base_denominaciones),
    base_exacta: row.base_exacta !== false,
    base_confirmada_at: (row.base_confirmada_at as string | null) ?? null,
    base_confirmada_by_name: confirmer?.full_name ?? null,
    base_validada_at: (row.base_validada_at as string | null) ?? null,
    base_validada_by_name: validator?.full_name ?? null,
    base_validada_ok: (row.base_validada_ok as boolean | null) ?? null,
    base_validada_nota: (row.base_validada_nota as string | null) ?? null,
    base_encontrada_cop: row.base_encontrada_cop == null ? null : Number(row.base_encontrada_cop),
    // A «Nuevo conteo» has no turno: the local day it was sent (the UTC date is already tomorrow at night).
    shift_date: shift?.date ?? (row.shift_instance_id ? null : todayInTz("America/Bogota", new Date(row.submitted_at as string))),
    shift_name: shift?.template?.name ?? (row.shift_instance_id ? null : "Nuevo conteo"),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any>;

/** Newest first. */
export async function listCierres(db: Db, orgId: string, limit = 40): Promise<CajaCierre[]> {
  const { data, error } = await db
    .from("caja_cierres")
    .select(SELECT)
    .eq("organization_id", orgId)
    .order("submitted_at", { ascending: false })
    .limit(limit);
  if (error) {
    console.error("[listCierres]", error);
    return [];
  }
  return (data ?? []).map((r) => mapCierre(r as unknown as Record<string, unknown>));
}

export async function getCierre(db: Db, orgId: string, id: string): Promise<CajaCierre | null> {
  const { data } = await db.from("caja_cierres").select(SELECT).eq("organization_id", orgId).eq("id", id).maybeSingle();
  return data ? mapCierre(data as unknown as Record<string, unknown>) : null;
}

/** The live (non-rejected) cierre of a turno, else its latest rejected one, else null. */
export async function getCierreByInstance(db: Db, orgId: string, shiftInstanceId: string): Promise<CajaCierre | null> {
  const { data } = await db
    .from("caja_cierres")
    .select(SELECT)
    .eq("organization_id", orgId)
    .eq("shift_instance_id", shiftInstanceId)
    .order("submitted_at", { ascending: false });
  const rows = (data ?? []).map((r) => mapCierre(r as unknown as Record<string, unknown>));
  return rows.find((c) => c.status !== "rechazado") ?? rows[0] ?? null;
}

export interface BaseSugerida {
  /** What the last live cierre of the sede left for the next day (0 when none). */
  monto: number;
  /** Shift date of that cierre (YYYY-MM-DD), null when there is none. */
  fecha: string | null;
  turno: string | null;
  counted_by_name: string | null;
  /** The cierre itself (its plan de base, confirmation and validation), null when none. */
  cierre: CajaCierre | null;
}

/**
 * The float the last live cierre of this sede left for the next day: it
 * pre-fills "base inicial" so the chain base dejada → base inicial never
 * depends on memory. Rejected closes do not count.
 */
export async function baseSugerida(db: Db, restaurantId: string): Promise<BaseSugerida> {
  const { data } = await db
    .from("caja_cierres")
    .select(SELECT)
    .eq("restaurant_id", restaurantId)
    .neq("status", "rechazado")
    .order("submitted_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!data) return { monto: 0, fecha: null, turno: null, counted_by_name: null, cierre: null };
  const c = mapCierre(data as unknown as Record<string, unknown>);
  return {
    monto: c.base_dejada_cop,
    fecha: c.shift_date ?? c.submitted_at.slice(0, 10),
    turno: c.shift_name,
    counted_by_name: c.counted_by_name,
    cierre: c,
  };
}

/** Recent cierres of one sede, newest first (the "historial de base" on the tablet). */
export async function listCierresSede(db: Db, restaurantId: string, limit = 14): Promise<CajaCierre[]> {
  const { data, error } = await db
    .from("caja_cierres")
    .select(SELECT)
    .eq("restaurant_id", restaurantId)
    .order("submitted_at", { ascending: false })
    .limit(limit);
  if (error) {
    console.error("[listCierresSede]", error);
    return [];
  }
  return (data ?? []).map((r) => mapCierre(r as unknown as Record<string, unknown>));
}

/**
 * POS payments of the sede inside a window, split by method. `orden_pagos`
 * has no restaurant column, so the sede comes through the order; cancelled
 * orders are left out. Direct «Cobrar» sales write no payment row: those
 * orders count by their own method and total, at the time they were paid.
 */
export async function sumPagosVentana(
  db: Db,
  input: { orgId: string; restaurantId: string; desde: string; hasta: string; tz: string },
): Promise<ResumenPagos> {
  const [pagos, directas] = await Promise.all([
    db
      .from("orden_pagos")
      .select("method, amount_cop, created_at, ordenes!inner(restaurant_id, status, created_at)")
      .eq("organization_id", input.orgId)
      .eq("ordenes.restaurant_id", input.restaurantId)
      .neq("ordenes.status", "cancelada")
      .gte("created_at", input.desde)
      .lt("created_at", input.hasta),
    db
      .from("ordenes")
      .select("payment_method, total_cop, paid_at, created_at, orden_pagos(id)")
      .eq("organization_id", input.orgId)
      .eq("restaurant_id", input.restaurantId)
      .eq("status", "pagada")
      .gte("paid_at", input.desde)
      .lt("paid_at", input.hasta),
  ]);
  if (pagos.error || directas.error) {
    console.error("[sumPagosVentana]", pagos.error ?? directas.error);
    return { efectivo: 0, datafono: 0, transferencia: 0, count: 0 };
  }
  const conFilas = ((pagos.data ?? []) as unknown as Array<{ method: string; amount_cop: number; created_at: string; ordenes: { created_at: string } | { created_at: string }[] }>).map((p) => {
    const o = Array.isArray(p.ordenes) ? p.ordenes[0] : p.ordenes;
    return { method: p.method, amount_cop: Number(p.amount_cop), pagadoEn: p.created_at, ordenCreadaEn: o?.created_at ?? p.created_at };
  });
  // Direct «Cobrar» sales write no payment row: the order's own method and total, when it was paid.
  const sinFilas = ((directas.data ?? []) as Array<{ payment_method: string | null; total_cop: number; paid_at: string; created_at: string; orden_pagos: unknown[] | null }>)
    .filter((o) => cobrosDirectos([{ payment_method: o.payment_method, total_cop: Number(o.total_cop), pagos: o.orden_pagos?.length ?? 0 }]).length)
    .map((o) => ({ method: o.payment_method as string, amount_cop: Number(o.total_cop), pagadoEn: o.paid_at, ordenCreadaEn: o.created_at }));
  return resumenConAnteriores([...conFilas, ...sinFilas], input.tz);
}

export interface CajaInstance {
  id: string;
  status: "open" | "closed";
  opened_at: string | null;
  closed_at: string | null;
  template_name: string;
  inicio: string;
  fin: string;
  /** The turno holds the drawer (mig 0115); undefined on old rows → name rule. */
  maneja_caja?: boolean;
  tipo?: "turno" | "local";
}

/** Today's shift instances of a sede, earliest start first, for the instance picker. */
export async function listInstancesForCaja(db: Db, restaurantId: string, date: string): Promise<CajaInstance[]> {
  const { data } = await db
    .from("shift_instances")
    .select("id, status, opened_at, closed_at, template:checklist_templates!inner(name, inicio, fin, maneja_caja, tipo)")
    .eq("restaurant_id", restaurantId)
    .eq("date", date);
  return ((data ?? []) as Array<Record<string, unknown>>)
    .map((r) => {
      const t = r.template as { name: string; inicio: string; fin: string; maneja_caja?: boolean | null; tipo?: string | null };
      return {
        id: r.id as string,
        status: r.status as "open" | "closed",
        opened_at: (r.opened_at as string | null) ?? null,
        closed_at: (r.closed_at as string | null) ?? null,
        template_name: t.name,
        inicio: t.inicio,
        fin: t.fin,
        ...(typeof t.maneja_caja === "boolean" ? { maneja_caja: t.maneja_caja } : {}),
        tipo: (t.tipo === "local" ? "local" : "turno") as "turno" | "local",
      };
    })
    // The local's task list (its «jornada») is not a turno at the register.
    .filter((i) => i.tipo !== "local")
    .sort((a, b) => a.inicio.localeCompare(b.inicio));
}

// ---------------------------------------------------------------------------
// Creating a cierre (shared by the tablet and the staff shift screen)
// ---------------------------------------------------------------------------

const VALID = new Set<number>(DENOMINACIONES_COP);
const NUEVO_CONTEO_MIN_MS = 2 * 60_000;

export const CierreInputSchema = z.object({
  shiftInstanceId: z.string().uuid(),
  denominaciones: z
    .array(z.object({ valor: z.number().int().positive(), cantidad: z.number().int().min(0).max(100_000) }))
    .max(20)
    .refine((list) => list.every((d) => VALID.has(d.valor)), "denominación desconocida"),
  baseInicial: z.number().int().min(0).max(50_000_000),
  baseDejada: z.number().int().min(0).max(50_000_000),
  note: z.string().trim().max(300).optional(),
  /**
   * «Nuevo conteo»: the turno already has its arqueo and the drawer is counted
   * again (the late arqueo of the night before took today's turno). Stored
   * without a turno, from the last arqueo until now; the earlier one stays.
   */
  nuevo: z.boolean().optional(),
});
export type CierreInput = z.infer<typeof CierreInputSchema>;

export type EnviarCierreResult =
  | {
      ok: true;
      cierreId: string;
      contado: number;
      esperado: number;
      diferencia: number;
      baseInicial: number;
      baseDejada: number;
      entrega: number;
      pagos: ResumenPagos;
      /** Cash brought in / taken out of the drawer during the window (caja_movimientos). */
      ingresos: number;
      salidas: number;
      ventana: { desde: string; hasta: string };
      /** Plan de base: which pieces stay in the drawer (lib/caja/base.ts). */
      plan: PlanBase;
      /** YYYY-MM-DD of the turno, for revalidating /hoy/[date]. */
      shiftDate: string;
      /** Mini-arqueo de entrega: the whole drawer stays for the next turno. */
      relevo: boolean;
    }
  | { ok: false; error: string };

export interface CierreActor {
  orgId: string;
  restaurantId: string;
  tz: string;
  /** profiles.id of whoever counted. */
  countedBy: string;
}

/**
 * The one person an arqueo belongs to: whoever is working that turno now
 * (started it with their Payo code, sede_presencias mig 0115), else whoever
 * opened it, else the tablet session. Not the session first: with «Ir a la
 * operación» the tablet can be in someone else's name.
 */
async function responsableDelTurno(db: Db, instanceId: string, openedBy: string | null, sesion: string): Promise<string> {
  const { data } = await db
    .from("sede_presencias")
    .select("profile_id")
    .eq("shift_instance_id", instanceId)
    .is("salio_at", null)
    .order("llego_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as { profile_id?: string } | null)?.profile_id ?? openedBy ?? sesion;
}

/**
 * Store a cash count, signed by the turno's person (responsableDelTurno). Blind on screen: the
 * expected cash is computed HERE, from the POS payments inside the turno's
 * window, and stored on the row so the owner sees exactly which sales were
 * compared. `db` is the service-role client (the tablet) or an RLS client
 * that can already see the instance; the instance must belong to the sede.
 *
 * Window: the instance's `date` is a wall-clock day in the sede's timezone
 * and `inicio` a time on that day. It runs from `opened_at` (the first tick)
 * or the scheduled start when nobody ticked anything, until `closed_at` or
 * now. The helper never inverts the window.
 */
export async function crearCierre(db: Db, actor: CierreActor, data: CierreInput): Promise<EnviarCierreResult> {
  const { data: inst } = await db
    .from("shift_instances")
    .select("id, date, opened_at, opened_by, closed_at, template:checklist_templates!inner(inicio)")
    .eq("id", data.shiftInstanceId)
    .eq("restaurant_id", actor.restaurantId)
    .maybeSingle();
  if (!inst) return { ok: false, error: "Turno no encontrado." };
  const nuevo = data.nuevo === true;

  const { data: live } = await db
    .from("caja_cierres")
    .select("id")
    .eq("shift_instance_id", inst.id)
    .neq("status", "rechazado")
    .limit(1)
    .maybeSingle();
  if (live && !nuevo) return { ok: false, error: "Ya hay un cierre de caja para este turno." };
  if (!live && nuevo) return { ok: false, error: "Este turno todavía no tiene arqueo: haz el arqueo del turno." };

  const template = inst.template as unknown as { inicio: string };
  // A new count belongs to whoever is counting: the turno may be long closed.
  const responsable = nuevo ? actor.countedBy : await responsableDelTurno(db, inst.id as string, (inst.opened_by as string | null) ?? null, actor.countedBy);
  const { data: ultimo } = await db
    .from("caja_cierres")
    .select("ventana_hasta, shift_instance_id, submitted_at")
    .eq("restaurant_id", actor.restaurantId)
    .neq("status", "rechazado")
    .order("ventana_hasta", { ascending: false })
    .limit(1)
    .maybeSingle();
  // No turno = no unique index: a double tap or a resend must not count twice.
  if (nuevo && ultimo && !ultimo.shift_instance_id && Date.now() - Date.parse(ultimo.submitted_at as string) < NUEVO_CONTEO_MIN_MS) {
    return { ok: false, error: "Este conteo ya se envió hace un momento. Vuelve a Caja para verlo." };
  }
  const delTurno = ventanaTurno({
    date: inst.date as string,
    inicio: template.inicio,
    tz: actor.tz,
    opened_at: (inst.opened_at as string | null) ?? null,
    closed_at: nuevo ? null : ((inst.closed_at as string | null) ?? null),
  });
  const ventana = ventanaDesdeUltimo(delTurno, (ultimo?.ventana_hasta as string | undefined) ?? null);
  const win = { orgId: actor.orgId, restaurantId: actor.restaurantId, desde: ventana.desde, hasta: ventana.hasta };
  const [pagos, mov] = await Promise.all([sumPagosVentana(db, { ...win, tz: actor.tz }), sumMovimientosVentana(db, win)]);

  const denominaciones = data.denominaciones.filter((d) => d.cantidad > 0).sort((a, b) => b.valor - a.valor);
  const contado = totalContado(denominaciones);
  const esperado = esperadoCaja(data.baseInicial, pagos.efectivo, mov.ingresos, mov.salidas);
  const diferencia = diferenciaCaja(contado, esperado);
  // The house float; the tablet can lower it afterwards (ajustarBase) when the pieces don't reach.
  // A relevo (Matutino → Noche) leaves everything: nothing goes to the owner mid-day.
  const relevo = !nuevo && esRelevo(await listInstancesForCaja(db, actor.restaurantId, inst.date as string), inst.id as string);
  const baseDejada = relevo ? contado : BASE_CAJA_COP;
  const plan = planBase(denominaciones, baseDejada);

  const { data: row, error } = await db
    .from("caja_cierres")
    .insert({
      tipo: relevo ? "entrega" : "cierre",
      organization_id: actor.orgId,
      restaurant_id: actor.restaurantId,
      shift_instance_id: nuevo ? null : inst.id,
      counted_by: responsable,
      note: data.note || null,
      ventana_desde: ventana.desde,
      ventana_hasta: ventana.hasta,
      base_inicial_cop: data.baseInicial,
      efectivo_cop: pagos.efectivo,
      tarjeta_cop: pagos.datafono,
      transferencia_cop: pagos.transferencia,
      pagos_count: pagos.count,
      anteriores_cop: (pagos.anteriores?.efectivo ?? 0) + (pagos.anteriores?.datafono ?? 0) + (pagos.anteriores?.transferencia ?? 0),
      anteriores_efectivo_cop: pagos.anteriores?.efectivo ?? 0,
      ingresos_cop: mov.ingresos,
      salidas_cop: mov.salidas,
      esperado_cop: Math.max(0, esperado),
      contado_cop: contado,
      diferencia_cop: diferencia,
      base_dejada_cop: baseDejada,
      denominaciones,
      base_denominaciones: plan.lineas,
      base_exacta: plan.exacto,
    })
    .select("id")
    .single();
  if (error || !row) {
    // 23505 = the partial unique index: someone sent one a moment ago.
    if (error?.code === "23505") return { ok: false, error: "Ya hay un cierre de caja para este turno." };
    console.error("[crearCierre] insert:", error);
    return { ok: false, error: "No se pudo guardar el cierre." };
  }
  return {
    ok: true,
    cierreId: row.id as string,
    contado,
    esperado,
    diferencia,
    baseInicial: data.baseInicial,
    baseDejada,
    entrega: entregaCaja(contado, baseDejada),
    pagos,
    ingresos: mov.ingresos,
    salidas: mov.salidas,
    ventana,
    plan,
    shiftDate: inst.date as string,
    relevo,
  };
}

// ---------------------------------------------------------------------------
// Plan de base: confirmation (who closes) and validation (who opens next)
// ---------------------------------------------------------------------------

export type BaseActionResult = { ok: true } | { ok: false; error: string };

/** Whoever closed confirms the planned pieces were set aside in the drawer. */
export async function confirmarBase(db: Db, scope: { restaurantId: string; by: string }, cierreId: string): Promise<BaseActionResult> {
  const { data: row } = await db
    .from("caja_cierres")
    .select("status, diferencia_cop, note, pagos_count, esperado_cop, base_inicial_cop")
    .eq("id", cierreId)
    .eq("restaurant_id", scope.restaurantId)
    .maybeSingle();
  if (row && faltaJustificar(row as Parameters<typeof faltaJustificar>[0])) {
    return { ok: false, error: "Hay una diferencia en el arqueo: explica qué pasó antes de armar la base." };
  }
  const { data, error } = await db
    .from("caja_cierres")
    .update({ base_confirmada_at: new Date().toISOString(), base_confirmada_by: scope.by })
    .eq("id", cierreId)
    .eq("restaurant_id", scope.restaurantId)
    .neq("status", "rechazado")
    .is("base_confirmada_at", null)
    .select("id");
  if (error) return { ok: false, error: error.message };
  if (!data?.length) return { ok: false, error: "Esta base ya estaba confirmada." };
  return { ok: true };
}

export interface ValidarBaseInput {
  cierreId: string;
  ok: boolean;
  /** What was actually found when it does not match (COP). */
  encontrado?: number;
  nota?: string;
}

/** Whoever opens the next turno records whether the base was found as planned. */
export async function validarBase(db: Db, scope: { restaurantId: string; by: string }, input: ValidarBaseInput): Promise<BaseActionResult> {
  const { data, error } = await db
    .from("caja_cierres")
    .update({
      base_validada_at: new Date().toISOString(),
      base_validada_by: scope.by,
      base_validada_ok: input.ok,
      base_validada_nota: input.nota?.trim() || null,
      base_encontrada_cop: input.ok ? null : (input.encontrado ?? null),
    })
    .eq("id", input.cierreId)
    .eq("restaurant_id", scope.restaurantId)
    .neq("status", "rechazado")
    .is("base_validada_at", null)
    .select("id");
  if (error) return { ok: false, error: error.message };
  if (!data?.length) return { ok: false, error: "Esta base ya fue validada." };
  return { ok: true };
}

/**
 * «No me alcanzan las piezas · ajustar base»: change the base that stays
 * after sending, while it isn't confirmed yet. The plan is recomputed from
 * the pieces counted; the entrega follows.
 */
export async function ajustarBase(db: Db, scope: { restaurantId: string }, cierreId: string, baseDejada: number): Promise<{ ok: true; plan: PlanBase } | { ok: false; error: string }> {
  const { data: row } = await db
    .from("caja_cierres")
    .select("id, denominaciones, base_confirmada_at, status")
    .eq("id", cierreId)
    .eq("restaurant_id", scope.restaurantId)
    .maybeSingle();
  if (!row || row.status === "rechazado") return { ok: false, error: "Cierre no encontrado." };
  if (row.base_confirmada_at) return { ok: false, error: "La base ya quedó confirmada." };
  const plan = planBase(mapLineas(row.denominaciones), baseDejada);
  const { error } = await db
    .from("caja_cierres")
    .update({ base_dejada_cop: baseDejada, base_denominaciones: plan.lineas, base_exacta: plan.exacto })
    .eq("id", cierreId)
    .is("base_confirmada_at", null);
  if (error) return { ok: false, error: error.message };
  return { ok: true, plan };
}

/** The note on a difference, written on the result step (after the count was sent). */
export async function notaCierre(db: Db, scope: { restaurantId: string }, cierreId: string, nota: string): Promise<BaseActionResult> {
  if (nota.trim().length < NOTA_DIFERENCIA_MIN) return { ok: false, error: "Cuenta qué pasó con la diferencia." };
  const { data, error } = await db
    .from("caja_cierres")
    .update({ note: nota.trim() })
    .eq("id", cierreId)
    .eq("restaurant_id", scope.restaurantId)
    .eq("status", "pendiente")
    .select("id");
  if (error) return { ok: false, error: error.message };
  if (!data?.length) return { ok: false, error: "Este cierre ya fue revisado." };
  return { ok: true };
}
