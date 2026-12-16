import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays, semanaDe } from "./barista";
import { comisionesSemana } from "./comisiones-server";
import { COMISIONES, parteDelEquipo, type DetalleComisiones, type DiaComision } from "./comisiones";
import { turnosDeLaSemana } from "./comprobantes";
import { sinPago } from "./server";

/**
 * The team commission pool as the POS shows it («Hoy en ventas»): live for the
 * current week (who counts = everyone with a paid turno this week, closed or
 * still open), and the past weeks with what each person got on their receipt.
 */

const fechaLocal = (ms: number) => new Date(ms - 5 * 3600_000).toISOString().slice(0, 10);

async function sedesDe(admin: SupabaseClient, orgId: string): Promise<string[]> {
  const { data } = await admin.from("restaurants").select("id").eq("organization_id", orgId);
  return (data ?? []).map((r: { id: string }) => r.id);
}

export type PersonaComision = { id: string; nombre: string; parte: number };

export type SemanaComisiones = {
  lunes: string;
  enCurso: boolean;
  total: number;
  torta: number;
  vasos: number;
  pedidosConTorta: number;
  vasosCalificados: number;
  /** Equal share per person (estimate while the week is running). */
  parte: number;
  personas: PersonaComision[];
  /** Past weeks: true once the pay receipts exist (then `parte` per person is what the receipt says). */
  conComprobantes: boolean;
};

export type ComisionesEnVivo = SemanaComisiones & {
  hoy: { fecha: string; total: number; pedidosConTorta: number; vasosCalificados: number };
  reglas: typeof COMISIONES;
};

export type DetalleSemanaComisiones = SemanaComisiones & { dias: DiaComision[]; detalle: DetalleComisiones };

/** People with a paid turno this week (closed or open), payroll exclusions left out. */
async function equipoDeLaSemana(admin: SupabaseClient, orgId: string, lunes: string, sedes: string[]): Promise<Set<string>> {
  const [cerrados, fuera, abiertos] = await Promise.all([
    turnosDeLaSemana(admin, orgId, lunes),
    sinPago(admin, orgId),
    sedes.length
      ? admin
          .from("shift_instances")
          .select("opened_by, template:checklist_templates!inner(cuenta_pago, tipo)")
          .in("restaurant_id", sedes)
          .eq("status", "open")
          .gte("date", lunes)
          .lte("date", addDays(lunes, 6))
      : Promise.resolve({ data: [] }),
  ]);
  const ids = new Set(cerrados.keys());
  for (const r of (abiertos.data ?? []) as unknown as Array<{ opened_by: string | null; template: { cuenta_pago: boolean | null; tipo: string | null } | null }>) {
    if (!r.opened_by || fuera.has(r.opened_by) || r.template?.cuenta_pago === false || r.template?.tipo === "local") continue;
    ids.add(r.opened_by);
  }
  return ids;
}

async function nombres(admin: SupabaseClient, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const { data } = await admin.from("profiles").select("id, full_name").in("id", ids);
  return new Map(((data ?? []) as Array<{ id: string; full_name: string | null }>).map((p) => [p.id, p.full_name?.trim() || "Barista"]));
}

/** What each person got as commissions on their receipt of the week (profile → pesos). */
async function comprobantesDe(admin: SupabaseClient, orgId: string, lunes: string[]): Promise<Map<string, Map<string, number>>> {
  const out = new Map<string, Map<string, number>>();
  if (!lunes.length) return out;
  const { data } = await admin
    .from("barista_comprobantes")
    .select("profile_id, semana_inicio, detalle")
    .eq("organization_id", orgId)
    .in("semana_inicio", lunes);
  for (const c of (data ?? []) as Array<{ profile_id: string; semana_inicio: string; detalle: { comisiones?: Array<{ monto?: number }> } | null }>) {
    const m = out.get(c.semana_inicio) ?? new Map<string, number>();
    m.set(c.profile_id, (c.detalle?.comisiones ?? []).reduce((n, x) => n + Number(x.monto ?? 0), 0));
    out.set(c.semana_inicio, m);
  }
  return out;
}

async function semana(admin: SupabaseClient, orgId: string, sedes: string[], lunes: string, enCurso: boolean, pagado: Map<string, number> | undefined) {
  const [bolsa, equipo] = await Promise.all([
    comisionesSemana(admin, sedes, lunes),
    pagado ? Promise.resolve(new Set(pagado.keys())) : equipoDeLaSemana(admin, orgId, lunes, sedes),
  ]);
  const ids = [...equipo];
  const nombre = await nombres(admin, ids);
  const parte = parteDelEquipo(bolsa.total, ids.length);
  const personas = ids
    .map((id) => ({ id, nombre: nombre.get(id) ?? "Barista", parte: pagado ? (pagado.get(id) ?? 0) : parte }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
  const s: SemanaComisiones = {
    lunes,
    enCurso,
    total: bolsa.total,
    torta: bolsa.torta,
    vasos: bolsa.vasos,
    pedidosConTorta: bolsa.torta / COMISIONES.porPedido,
    vasosCalificados: bolsa.vasos / COMISIONES.porVaso,
    parte,
    personas,
    conComprobantes: !!pagado,
  };
  return { s, bolsa };
}

/** The current week's pool, live, with today's part. */
export async function comisionesEnVivo(admin: SupabaseClient, orgId: string, now = Date.now()): Promise<ComisionesEnVivo> {
  const hoy = fechaLocal(now);
  const lunes = semanaDe(hoy).weekStart;
  const sedes = await sedesDe(admin, orgId);
  const { s, bolsa } = await semana(admin, orgId, sedes, lunes, true, undefined);
  const d = bolsa.dias.find((x) => x.fecha === hoy);
  return {
    ...s,
    hoy: { fecha: hoy, total: d?.total ?? 0, pedidosConTorta: d?.conTorta ?? 0, vasosCalificados: d?.vasos ?? 0 },
    reglas: COMISIONES,
  };
}

/** The current week plus the `semanas` before it, newest first. */
export async function historialComisiones(admin: SupabaseClient, orgId: string, semanas = 8, now = Date.now()): Promise<SemanaComisiones[]> {
  const actual = semanaDe(fechaLocal(now)).weekStart;
  const lista = Array.from({ length: semanas + 1 }, (_, i) => addDays(actual, -7 * i));
  const [sedes, pagos] = await Promise.all([sedesDe(admin, orgId), comprobantesDe(admin, orgId, lista.slice(1))]);
  // Past weeks only once their pay receipts exist: before that there was no pool to pay.
  const semanasConPago = lista.filter((l, i) => i === 0 || pagos.has(l));
  return Promise.all(semanasConPago.map((l, i) => semana(admin, orgId, sedes, l, i === 0, i === 0 ? undefined : pagos.get(l)).then((r) => r.s)));
}

/** One week with its day-by-day and order-by-order breakdown. */
export async function detalleComisiones(admin: SupabaseClient, orgId: string, lunes: string, now = Date.now()): Promise<DetalleSemanaComisiones> {
  const enCurso = semanaDe(fechaLocal(now)).weekStart === lunes;
  const [sedes, pagos] = await Promise.all([sedesDe(admin, orgId), enCurso ? Promise.resolve(new Map()) : comprobantesDe(admin, orgId, [lunes])]);
  const { s, bolsa } = await semana(admin, orgId, sedes, lunes, enCurso, enCurso ? undefined : pagos.get(lunes));
  return { ...s, dias: bolsa.dias, detalle: bolsa.detalle ?? { pedidos: [], vasos: [] } };
}
