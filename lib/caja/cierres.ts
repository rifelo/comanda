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
  NOTA_DIFERENCIA_MIN,
  resumenConAnteriores,
  totalContado,
  localToUtc,
  type ResumenPagos,
} from "./arqueo";
import { BASE_CAJA_COP, planBase, type PlanBase } from "./base";
import { sumMovimientosVentana } from "./movimientos-db";
import { todayInTz } from "@/lib/utils";

// DB helpers for cash closes (caja_cierres, 0037). Same shape as
// lib/inventario/conteos.ts: they take either the RLS client (admin panel)
// or the service-role client (tablet).

const SELECT =
  "id, organization_id, restaurant_id, shift_instance_id, status, tipo, counted_by, submitted_at, reviewed_by, reviewed_at, note, review_note, ventana_desde, ventana_hasta, base_inicial_cop, efectivo_cop, tarjeta_cop, transferencia_cop, pagos_count, anteriores_cop, anteriores_efectivo_cop, ingresos_cop, salidas_cop, esperado_cop, contado_cop, diferencia_cop, base_dejada_cop, denominaciones, base_denominaciones, base_exacta, base_confirmada_at, base_validada_at, base_validada_ok, base_validada_nota, base_encontrada_cop, base_validada_denominaciones, counter:profiles!caja_cierres_counted_by_fkey(full_name), confirmer:profiles!caja_cierres_base_confirmada_by_fkey(full_name), validator:profiles!caja_cierres_base_validada_by_fkey(full_name), shift:shift_instances(date, template:checklist_templates(name))";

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
    tipo: row.tipo === "entrega" || row.tipo === "revision" ? row.tipo : "cierre",
    base_validada_denominaciones: mapLineas(row.base_validada_denominaciones),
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
    ingresos_cop: Number(row.ingresos_cop ?? 0),
    salidas_cop: Number(row.salidas_cop ?? 0),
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
    shift_name: shift?.template?.name ?? null,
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
    .order("ventana_hasta", { ascending: false })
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


// ---------------------------------------------------------------------------
// Creating a cierre (shared by the tablet and the staff shift screen)
// ---------------------------------------------------------------------------

const VALID = new Set<number>(DENOMINACIONES_COP);

/** What a count is for (mig 0116/0117). The person counting says it; nothing is guessed from the turnos. */
export const TIPOS_CONTEO = ["entrega", "cierre", "revision"] as const;
export type TipoConteo = (typeof TIPOS_CONTEO)[number];

const Denominaciones = z
  .array(z.object({ valor: z.number().int().positive(), cantidad: z.number().int().min(0).max(100_000) }))
  .max(20)
  .refine((list) => list.every((d) => VALID.has(d.valor)), "denominación desconocida");

export const CierreInputSchema = z.object({
  /** The tablet's id for this count: a resend (offline queue, double tap) returns the stored one. */
  clientRef: z.string().min(8).max(64),
  tipo: z.enum(TIPOS_CONTEO),
  /** Who counts, on the shared tablet: the signature their Payo code earned (lib/caja/firma). Without it, the session's person. */
  firma: z.string().max(200).optional(),
  /** When it was counted (ISO): a count sent later from the offline queue closes its window then. */
  contadoAt: z.string().datetime({ offset: true }).optional(),
  denominaciones: Denominaciones,
  baseInicial: z.number().int().min(0).max(50_000_000),
  note: z.string().trim().max(300).optional(),
});
export type CierreInput = z.infer<typeof CierreInputSchema>;

export type EnviarCierreResult =
  | {
      ok: true;
      cierreId: string;
      tipo: TipoConteo;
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
      /** YYYY-MM-DD in the sede, for revalidating /hoy/[date]. */
      shiftDate: string;
      /** Whoever counted (profiles.id), for the screen. */
      countedBy: string;
    }
  | { ok: false; error: string };

export interface CierreActor {
  orgId: string;
  restaurantId: string;
  tz: string;
  /** profiles.id of whoever counted (checked by the caller: Payo code on the tablet, session on a phone). */
  countedBy: string;
}

/** A count stays valid this long in the offline queue. */
const CONTEO_VIGENTE_MS = 12 * 3600_000;

/** When the count closes its window: when it was counted, if that is believable; else now. */
export function cuandoSeConto(contadoAt: string | undefined, ahora = Date.now()): number {
  const t = contadoAt ? Date.parse(contadoAt) : NaN;
  return Number.isFinite(t) && t <= ahora + 60_000 && ahora - t <= CONTEO_VIGENTE_MS ? Math.min(t, ahora) : ahora;
}

/**
 * Store a count of the drawer (docs/independizar/PLAN.md): an event of the
 * caja, not of a turno. Blind on screen: the expected cash is computed HERE,
 * from everything since the last count of the sede (its window end) until
 * this one, and stored on the row so the owner sees exactly what was
 * compared. Without any earlier count, since the sede's midnight.
 *   · entrega  — cambio de turno: everything stays in the drawer, the next
 *                person receives it («Recibir la caja»).
 *   · cierre   — end of the day: the house base stays, the rest is the entrega.
 *   · revision — a count in between: nothing moves, nobody has to receive it.
 * It never closes a turno nor the local.
 */
/** The float a «Cierre del día» leaves (Ajustes › Sede), BASE_CAJA_COP when unset. */
export async function baseCaja(db: Db, orgId: string): Promise<number> {
  const { data } = await db.from("organizations").select("base_caja_cop").eq("id", orgId).maybeSingle();
  const v = Number(data?.base_caja_cop);
  return Number.isFinite(v) && v >= 0 ? v : BASE_CAJA_COP;
}

export async function crearCierre(db: Db, actor: CierreActor, data: CierreInput): Promise<EnviarCierreResult> {
  const { data: previo } = await db.from("caja_cierres").select("id").eq("restaurant_id", actor.restaurantId).eq("client_ref", data.clientRef).maybeSingle();
  if (previo) return resultadoDe(db, actor, previo.id as string, data.denominaciones);

  const hasta = new Date(cuandoSeConto(data.contadoAt));
  const { data: ultimo } = await db
    .from("caja_cierres")
    .select("ventana_hasta")
    .eq("restaurant_id", actor.restaurantId)
    .neq("status", "rechazado")
    .lt("ventana_hasta", hasta.toISOString())
    .order("ventana_hasta", { ascending: false })
    .limit(1)
    .maybeSingle();
  const hoy = todayInTz(actor.tz, hasta);
  const ventana = {
    desde: (ultimo?.ventana_hasta ? new Date(ultimo.ventana_hasta as string) : localToUtc(hoy, "00:00", actor.tz)).toISOString(),
    hasta: hasta.toISOString(),
  };
  const win = { orgId: actor.orgId, restaurantId: actor.restaurantId, desde: ventana.desde, hasta: ventana.hasta };
  const [pagos, mov] = await Promise.all([sumPagosVentana(db, { ...win, tz: actor.tz }), sumMovimientosVentana(db, win)]);

  const denominaciones = data.denominaciones.filter((d) => d.cantidad > 0).sort((a, b) => b.valor - a.valor);
  const contado = totalContado(denominaciones);
  const esperado = esperadoCaja(data.baseInicial, pagos.efectivo, mov.ingresos, mov.salidas);
  const diferencia = diferenciaCaja(contado, esperado);
  // Only the day's close takes money out; the other counts leave everything.
  const objetivo = data.tipo === "cierre" ? await baseCaja(db, actor.orgId) : contado;
  const plan = planBase(denominaciones, objetivo);
  // Coins always stay, so the base can end above the target: keep what really stays.
  const baseDejada = Math.max(objetivo, plan.total);
  const ahora = new Date().toISOString();

  const { data: row, error } = await db
    .from("caja_cierres")
    .insert({
      tipo: data.tipo,
      client_ref: data.clientRef,
      organization_id: actor.orgId,
      restaurant_id: actor.restaurantId,
      shift_instance_id: null,
      counted_by: actor.countedBy,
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
      // A check in between moves nothing: nobody arms a base nor receives it.
      ...(data.tipo === "revision"
        ? { base_confirmada_at: ahora, base_confirmada_by: actor.countedBy, base_validada_at: ahora, base_validada_by: actor.countedBy, base_validada_ok: true }
        : {}),
    })
    .select("id")
    .single();
  if (error || !row) {
    if (error?.code === "23505") {
      const { data: again } = await db.from("caja_cierres").select("id").eq("restaurant_id", actor.restaurantId).eq("client_ref", data.clientRef).maybeSingle();
      if (again) return resultadoDe(db, actor, again.id as string, data.denominaciones);
    }
    console.error("[crearCierre] insert:", error);
    return { ok: false, error: "No se pudo guardar el conteo." };
  }
  return {
    ok: true,
    cierreId: row.id as string,
    tipo: data.tipo,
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
    shiftDate: hoy,
    countedBy: actor.countedBy,
  };
}

/** The result of a count already stored (a resend of the same clientRef). */
async function resultadoDe(db: Db, actor: CierreActor, id: string, contadas: CierreInput["denominaciones"]): Promise<EnviarCierreResult> {
  const c = await getCierre(db, actor.orgId, id);
  if (!c) return { ok: false, error: "No se encontró el conteo." };
  const pagos = await sumPagosVentana(db, { orgId: actor.orgId, restaurantId: actor.restaurantId, desde: c.ventana_desde, hasta: c.ventana_hasta, tz: actor.tz });
  const plan = planBase(c.denominaciones.length ? c.denominaciones : contadas, c.base_dejada_cop);
  return {
    ok: true,
    cierreId: c.id,
    tipo: c.tipo,
    contado: c.contado_cop,
    esperado: c.esperado_cop,
    diferencia: c.diferencia_cop,
    baseInicial: c.base_inicial_cop,
    baseDejada: c.base_dejada_cop,
    entrega: entregaCaja(c.contado_cop, c.base_dejada_cop),
    pagos,
    ingresos: c.ingresos_cop,
    salidas: c.salidas_cop,
    ventana: { desde: c.ventana_desde, hasta: c.ventana_hasta },
    plan,
    shiftDate: c.shift_date ?? todayInTz(actor.tz, new Date(c.submitted_at)),
    countedBy: c.counted_by ?? actor.countedBy,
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
  /** «Recibir la caja» is counted blind: the pieces found. */
  denominaciones?: CajaDenominacion[];
}

/** Whoever opens the next turno records whether the base was found as planned. */
export async function validarBase(db: Db, scope: { restaurantId: string; by: string }, input: ValidarBaseInput): Promise<BaseActionResult> {
  if (input.denominaciones) {
    // Counted blind: the server compares, the screen only shows the result after.
    const { data: c } = await db.from("caja_cierres").select("base_dejada_cop").eq("id", input.cierreId).eq("restaurant_id", scope.restaurantId).maybeSingle();
    if (!c) return { ok: false, error: "No se encontró la caja que dejaron." };
    const encontrado = totalContado(input.denominaciones);
    const ok = encontrado === Number(c.base_dejada_cop);
    if (!ok && (input.nota?.trim().length ?? 0) < 3) return { ok: false, error: "No coincide: cuenta qué pasó." };
    input = { ...input, ok, encontrado: ok ? undefined : encontrado };
  }
  const { data, error } = await db
    .from("caja_cierres")
    .update({
      base_validada_at: new Date().toISOString(),
      base_validada_by: scope.by,
      base_validada_ok: input.ok,
      base_validada_nota: input.nota?.trim() || null,
      base_encontrada_cop: input.ok ? null : (input.encontrado ?? null),
      ...(input.denominaciones ? { base_validada_denominaciones: input.denominaciones.filter((d) => d.cantidad > 0) } : {}),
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
    .update({ base_dejada_cop: Math.max(baseDejada, plan.total), base_denominaciones: plan.lineas, base_exacta: plan.exacto })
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
