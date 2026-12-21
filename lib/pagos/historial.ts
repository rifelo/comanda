import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays, horasTurno, semanaDe } from "./barista";
import { filasTurnos, semanaTxt, type DatosComprobante } from "./comprobante";
import { listarAdelantos, turnosDeLaSemana } from "./comprobantes";
import { comisionesEnVivo } from "./comisiones-equipo";
import { enCurso, type EnCurso } from "./en-curso";
import { sinPago, tarifaDe } from "./server";

/**
 * «Horas del equipo» (Payo, admin): the current week live — the same turnos
 * and commissions Monday's receipt will pay, plus the turnos running right
 * now — and the past weeks as their receipts say, with the PDF and whether
 * they were already marked paid.
 */

export type TurnoHistorial = { dia: string; fecha: string; turno: string; horario: string; horas: number; monto: number };
export type PersonaHoras = {
  id: string;
  nombre: string;
  horas: number;
  turnos: TurnoHistorial[];
  /** Turnos open right now; their hours are not in `horas` until handed over. */
  enCurso: EnCurso[];
  comision: number;
  adelantos: number;
  neto: number;
  /** Past weeks only. */
  comprobanteId: string | null;
  pagado: boolean;
};
export type SemanaHoras = { lunes: string; texto: string; actual: boolean; horas: number; neto: number; personas: PersonaHoras[] };
export type HistorialHoras = { tarifa: number; semanas: SemanaHoras[] };

const r2 = (n: number) => Math.round(n * 100) / 100;

function armar(lunes: string, actual: boolean, personas: PersonaHoras[]): SemanaHoras {
  personas.sort((a, b) => b.horas - a.horas || a.nombre.localeCompare(b.nombre, "es"));
  return { lunes, texto: semanaTxt(lunes), actual, horas: r2(personas.reduce((s, p) => s + p.horas, 0)), neto: personas.reduce((s, p) => s + p.neto, 0), personas };
}

async function semanaActual(admin: SupabaseClient, orgId: string, lunes: string, tarifa: number, now: number): Promise<SemanaHoras> {
  const { data: sedes } = await admin.from("restaurants").select("id").eq("organization_id", orgId);
  const ids = ((sedes ?? []) as Array<{ id: string }>).map((s) => s.id);
  const [cerrados, fuera, com, adelantos, abiertos] = await Promise.all([
    turnosDeLaSemana(admin, orgId, lunes),
    sinPago(admin, orgId),
    comisionesEnVivo(admin, orgId, now),
    listarAdelantos(admin, orgId),
    ids.length
      ? admin
          .from("shift_instances")
          .select("date, opened_by, opened_at, template:checklist_templates!inner(name, inicio, fin, cuenta_pago, tipo)")
          .in("restaurant_id", ids)
          .eq("status", "open")
          .gte("date", lunes)
          .lte("date", addDays(lunes, 6))
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (abiertos.error) throw new Error(`turnos abiertos: ${abiertos.error.message}`);
  const corriendo = new Map<string, EnCurso[]>();
  for (const r of (abiertos.data ?? []) as unknown as Array<{
    date: string;
    opened_by: string | null;
    opened_at: string | null;
    template: { name: string; inicio: string; fin: string; cuenta_pago: boolean | null; tipo: string | null } | null;
  }>) {
    const t = r.template;
    if (!r.opened_by || fuera.has(r.opened_by) || !t || t.cuenta_pago === false || t.tipo === "local") continue;
    const e = enCurso({ fecha: String(r.date).slice(0, 10), nombre: t.name, inicio: t.inicio, fin: t.fin, abiertoAt: r.opened_at }, horasTurno(t.inicio, t.fin));
    corriendo.set(r.opened_by, [...(corriendo.get(r.opened_by) ?? []), e]);
  }
  // comisionesEnVivo lists everyone with a paid turno this week, closed or open.
  const personas = com.personas.map((p): PersonaHoras => {
    const turnos = filasTurnos(cerrados.get(p.id)?.turnos ?? [], horasTurno).map((t) => ({ dia: t.dia, fecha: t.fecha, turno: t.turno, horario: t.horario, horas: t.horas, monto: Math.round(t.horas * tarifa) }));
    const horas = r2(turnos.reduce((s, t) => s + t.horas, 0));
    const descuento = adelantos.filter((a) => a.profileId === p.id).reduce((s, a) => s + a.monto, 0);
    return {
      id: p.id,
      nombre: p.nombre,
      horas,
      turnos,
      enCurso: corriendo.get(p.id) ?? [],
      comision: p.parte,
      adelantos: descuento,
      neto: Math.round(horas * tarifa) + p.parte - descuento,
      comprobanteId: null,
      pagado: false,
    };
  });
  return armar(lunes, true, personas);
}

async function semanasPasadas(admin: SupabaseClient, orgId: string, antesDe: string, cuantas: number): Promise<SemanaHoras[]> {
  const [{ data, error }, { data: pagos }] = await Promise.all([
    admin
      .from("barista_comprobantes")
      .select("id, profile_id, semana_inicio, horas, adelantos_cop, neto_cop, detalle")
      .eq("organization_id", orgId)
      .lt("semana_inicio", antesDe)
      .gte("semana_inicio", addDays(antesDe, -7 * cuantas))
      .order("semana_inicio", { ascending: false }),
    admin.from("barista_pagos").select("profile_id, pagado_hasta").eq("organization_id", orgId),
  ]);
  if (error) throw new Error(`comprobantes: ${error.message}`);
  const hasta = new Map<string, number>();
  for (const p of (pagos ?? []) as Array<{ profile_id: string; pagado_hasta: string }>) {
    hasta.set(p.profile_id, Math.max(hasta.get(p.profile_id) ?? 0, new Date(p.pagado_hasta).getTime()));
  }
  const porSemana = new Map<string, PersonaHoras[]>();
  for (const c of (data ?? []) as Array<{ id: string; profile_id: string; semana_inicio: string; horas: number | string; adelantos_cop: number; neto_cop: number; detalle: DatosComprobante }>) {
    const lunes = String(c.semana_inicio).slice(0, 10);
    const d = c.detalle;
    const fin = Date.parse(`${addDays(lunes, 7)}T00:00:00-05:00`);
    const lista = porSemana.get(lunes) ?? [];
    lista.push({
      id: c.profile_id,
      nombre: d.persona,
      horas: Number(c.horas),
      turnos: d.turnos.map((t) => ({ dia: t.dia, fecha: t.fecha, turno: t.turno, horario: t.horario, horas: t.horas, monto: Math.round(t.horas * d.tarifa) })),
      enCurso: [],
      comision: (d.comisiones ?? []).reduce((s, x) => s + x.monto, 0),
      adelantos: c.adelantos_cop,
      neto: c.neto_cop,
      comprobanteId: c.id,
      pagado: (hasta.get(c.profile_id) ?? 0) >= fin,
    });
    porSemana.set(lunes, lista);
  }
  return [...porSemana].map(([lunes, personas]) => armar(lunes, false, personas));
}

/** The current week live, then the past ones with receipts, newest first. */
export async function historialHoras(admin: SupabaseClient, orgId: string, now = Date.now(), semanas = 12): Promise<HistorialHoras> {
  const hoy = new Date(now - 5 * 3600_000).toISOString().slice(0, 10);
  const lunes = semanaDe(hoy).weekStart;
  const tarifa = await tarifaDe(admin, orgId);
  const [actual, pasadas] = await Promise.all([semanaActual(admin, orgId, lunes, tarifa, now), semanasPasadas(admin, orgId, lunes, semanas)]);
  return { tarifa, semanas: [actual, ...pasadas] };
}
