import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CajaCierre } from "@/lib/types";
import { inicioDia } from "@/lib/inventario/mermas-db";
import { localToUtc, type ResumenPagos } from "./arqueo";
import { baseCaja, baseSugerida, listCierresSede, sumPagosVentana, type BaseSugerida } from "./cierres";
import { comprasPorPagar, listMovimientos, type CajaMovimiento, type CompraPorPagar } from "./movimientos-db";
import { todayInTz } from "@/lib/utils";

/**
 * Everything the Caja screen on the tablet needs, loaded at once. The caja
 * stands on its own (docs/independizar/PLAN.md): what the drawer should hold
 * runs from the last count of the sede until now, whoever is on shift.
 */
export interface CajaEstado {
  today: string;
  /** Since the last count (or the sede's midnight) until now. */
  ventana: { desde: string; hasta: string };
  /** POS payments inside the window (cash is what the drawer should hold). */
  pagos: ResumenPagos;
  /** What the last count left (and how it was found). */
  base: BaseSugerida;
  /** What the drawer holds since the last count: what whoever received found when it didn't match, else what was left. */
  baseInicial: number;
  /** The base every «Cierre del día» must leave (Ajustes › Sede). */
  baseObjetivo: number;
  /** The last «Cambio de turno» / «Cierre del día» nobody received yet («Recibir la caja»). */
  porValidar: CajaCierre | null;
  /** Today's count whose base is not confirmed yet: «Terminar el conteo». */
  aMedias: CajaCierre | null;
  /** Today's counts of the sede (local day), newest first. */
  conteosHoy: CajaCierre[];
  /** The sede's closing time today (restaurants.hora_cierre, ISO): after it, «Falta el arqueo de cierre». */
  cierreAt: string | null;
  /** Movements since the window started or today's start, newest first (voided ones included). */
  movimientos: CajaMovimiento[];
  porPagar: CompraPorPagar[];
  historial: CajaCierre[];
}

type Scope = { orgId: string; restaurantId: string; tz: string; today: string };

const delDia = (c: CajaCierre, tz: string, today: string) => todayInTz(tz, new Date(c.submitted_at)) === today;

/** The count a person still has to receive; a day's close is for tomorrow's first person. */
export function porRecibir(prev: CajaCierre | null, tz: string, today: string): CajaCierre | null {
  if (!prev || prev.status === "rechazado" || prev.tipo === "revision" || prev.base_validada_at) return null;
  if (prev.tipo === "cierre" && delDia(prev, tz, today)) return null;
  // Still being finished by whoever counted (base not confirmed today).
  if (!prev.base_confirmada_at && delDia(prev, tz, today)) return null;
  return prev;
}

export async function loadCajaEstado(db: SupabaseClient, scope: Scope): Promise<CajaEstado> {
  const { orgId, restaurantId, tz, today } = scope;
  const base = await baseSugerida(db, restaurantId);
  const prev = base.cierre;
  const ventana = {
    desde: prev?.ventana_hasta ? new Date(prev.ventana_hasta).toISOString() : localToUtc(today, "00:00", tz).toISOString(),
    hasta: new Date().toISOString(),
  };
  const hoy = inicioDia(today);
  const movDesde = Date.parse(ventana.desde) < Date.parse(hoy) ? ventana.desde : hoy;
  const [pagos, historial, movimientos, porPagar, { data: sede }] = await Promise.all([
    sumPagosVentana(db, { orgId, restaurantId, desde: ventana.desde, hasta: ventana.hasta, tz }),
    listCierresSede(db, restaurantId, 12),
    listMovimientos(db, { orgId, restaurantId }, movDesde, 200),
    comprasPorPagar(db, orgId),
    db.from("restaurants").select("hora_cierre").eq("id", restaurantId).maybeSingle(),
  ]);
  const baseObjetivo = await baseCaja(db, orgId);
  const baseInicial = prev && prev.base_validada_ok === false && prev.base_encontrada_cop != null ? prev.base_encontrada_cop : base.monto;
  const aMedias = prev && prev.status !== "rechazado" && prev.tipo !== "revision" && !prev.base_confirmada_at && delDia(prev, tz, today) ? prev : null;
  const horaCierre = (sede?.hora_cierre as string | null) ?? null;
  return {
    today,
    ventana,
    pagos,
    base,
    baseInicial,
    baseObjetivo,
    porValidar: porRecibir(prev, tz, today),
    aMedias,
    conteosHoy: historial.filter((c) => c.status !== "rechazado" && delDia(c, tz, today)),
    cierreAt: horaCierre ? localToUtc(today, horaCierre.slice(0, 5), tz).toISOString() : null,
    movimientos,
    porPagar,
    historial,
  };
}
