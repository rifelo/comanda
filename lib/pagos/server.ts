import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { lineaExtra } from "./extras";
import { acumulado, horarioTrabajado, proximoTurno, semanaDe, PAGOS_DESDE, type Acumulado, type ProximoTurno, type TurnoCerrado } from "./barista";

export type PagoHecho = { id: string; monto: number; horas: number; turnos: number; pagadoHasta: string; createdAt: string };

export type CuentaBarista = {
  tarifa: number;
  acumulado: Acumulado;
  pagos: PagoHecho[];
};

async function restaurantesDe(admin: SupabaseClient, orgId: string): Promise<string[]> {
  const { data } = await admin.from("restaurants").select("id").eq("organization_id", orgId);
  return (data ?? []).map((r: { id: string }) => r.id);
}

export async function tarifaDe(admin: SupabaseClient, orgId: string): Promise<number> {
  const { data } = await admin.from("organizations").select("tarifa_hora_cop").eq("id", orgId).maybeSingle();
  return (data as { tarifa_hora_cop?: number } | null)?.tarifa_hora_cop ?? 8750;
}

/** Paid turnos (cuenta_pago) each person closed since counting started, by person. */
export async function cerradosPorPersona(admin: SupabaseClient, orgId: string, personas: string[] | null): Promise<Map<string, TurnoCerrado[]>> {
  const sedes = await restaurantesDe(admin, orgId);
  const out = new Map<string, TurnoCerrado[]>();
  if (!sedes.length) return out;
  let q = admin
    .from("shift_instances")
    .select("id, date, closed_at, closed_by, inicio, fin, template:checklist_templates!inner(name, inicio, fin, cuenta_pago)")
    .in("restaurant_id", sedes)
    .eq("status", "closed")
    .gt("closed_at", PAGOS_DESDE);
  if (personas) q = q.in("closed_by", personas);
  const { data } = await q;
  for (const r of (data ?? []) as unknown as Array<{
    id: string;
    date: string;
    closed_at: string;
    closed_by: string | null;
    inicio: string | null;
    fin: string | null;
    template: { name: string; inicio: string; fin: string; cuenta_pago: boolean } | null;
  }>) {
    if (!r.closed_by || !r.template || r.template.cuenta_pago === false) continue;
    const list = out.get(r.closed_by) ?? [];
    list.push({ id: r.id, date: r.date, nombre: r.template.name, ...horarioTrabajado({ ...r, template: r.template }), closedAt: r.closed_at });
    out.set(r.closed_by, list);
  }
  // Extra hours: in the local without a turno, ended with «Terminar» (mig 0115).
  const [{ data: sedesTz }, ex] = await Promise.all([
    admin.from("restaurants").select("id, timezone").in("id", sedes),
    (() => {
      let e = admin
        .from("sede_presencias")
        .select("id, profile_id, restaurant_id, fecha, llego_at, salio_at")
        .in("restaurant_id", sedes)
        .eq("extra", true)
        .eq("salida_auto", false)
        .not("salio_at", "is", null)
        .gt("salio_at", PAGOS_DESDE);
      if (personas) e = e.in("profile_id", personas);
      return e;
    })(),
  ]);
  const tz = new Map(((sedesTz ?? []) as Array<{ id: string; timezone: string | null }>).map((x) => [x.id, x.timezone || "America/Bogota"]));
  for (const p of (ex.data ?? []) as Array<{ id: string; profile_id: string; restaurant_id: string; fecha: string; llego_at: string; salio_at: string }>) {
    const l = lineaExtra(p, tz.get(p.restaurant_id) ?? "America/Bogota");
    if (!l) continue;
    out.set(p.profile_id, [...(out.get(p.profile_id) ?? []), l]);
  }
  return out;
}

async function pagosPorPersona(admin: SupabaseClient, orgId: string, personas: string[] | null): Promise<Map<string, PagoHecho[]>> {
  let q = admin
    .from("barista_pagos")
    .select("id, profile_id, monto_cop, horas, turnos, pagado_hasta, created_at")
    .eq("organization_id", orgId)
    .order("pagado_hasta", { ascending: false });
  if (personas) q = q.in("profile_id", personas);
  const { data } = await q;
  const out = new Map<string, PagoHecho[]>();
  for (const p of (data ?? []) as Array<{ id: string; profile_id: string; monto_cop: number; horas: number | string; turnos: number; pagado_hasta: string; created_at: string }>) {
    const list = out.get(p.profile_id) ?? [];
    list.push({ id: p.id, monto: p.monto_cop, horas: Number(p.horas), turnos: p.turnos, pagadoHasta: p.pagado_hasta, createdAt: p.created_at });
    out.set(p.profile_id, list);
  }
  return out;
}

/** Every person's account (unpaid turnos + payment history); `personas` null = the whole org. */
/** Profiles of the org that work shifts but are off the payroll (profiles.sin_pago, mig 0119). */
export async function sinPago(admin: SupabaseClient, orgId: string): Promise<Set<string>> {
  const { data } = await admin.from("profiles").select("id").eq("organization_id", orgId).eq("sin_pago", true);
  return new Set(((data ?? []) as Array<{ id: string }>).map((p) => p.id));
}

export async function cuentasBaristas(admin: SupabaseClient, orgId: string, personas: string[] | null): Promise<Map<string, CuentaBarista>> {
  const [tarifa, cerrados, pagos] = await Promise.all([tarifaDe(admin, orgId), cerradosPorPersona(admin, orgId, personas), pagosPorPersona(admin, orgId, personas)]);
  const fuera = await sinPago(admin, orgId);
  const ids = new Set([...(personas ?? []), ...cerrados.keys(), ...pagos.keys()].filter((id) => !fuera.has(id)));
  const out = new Map<string, CuentaBarista>();
  for (const id of ids) {
    const ps = pagos.get(id) ?? [];
    out.set(id, { tarifa, acumulado: acumulado(cerrados.get(id) ?? [], ps[0]?.pagadoHasta ?? null, tarifa), pagos: ps });
  }
  return out;
}

/** The person's next assigned turno in the sede, from the weekly schedule (Equipo › Horario). */
export async function proximoTurnoDe(
  admin: SupabaseClient,
  restaurantId: string,
  profileId: string,
  hoy: string,
  ahora: string,
): Promise<ProximoTurno | null> {
  const desde = semanaDe(hoy).weekStart;
  const [{ data: asig }, { data: tpls }, { data: hoyInst }] = await Promise.all([
    admin
      .from("weekly_assignments")
      .select("week_start, dia_idx, template_id")
      .eq("restaurant_id", restaurantId)
      .eq("member_id", profileId)
      .gte("week_start", desde),
    admin.from("checklist_templates").select("id, name, inicio, fin, dias").eq("restaurant_id", restaurantId).eq("active", true).neq("tipo", "local"),
    admin.from("shift_instances").select("template_id").eq("restaurant_id", restaurantId).eq("date", hoy).eq("status", "closed"),
  ]);
  return proximoTurno(
    ((asig ?? []) as Array<{ week_start: string; dia_idx: number; template_id: string }>).map((a) => ({ weekStart: a.week_start, diaIdx: a.dia_idx, templateId: a.template_id })),
    ((tpls ?? []) as Array<{ id: string; name: string; inicio: string; fin: string; dias: boolean[] | null }>).map((t) => ({
      id: t.id,
      nombre: t.name,
      inicio: t.inicio,
      fin: t.fin,
      dias: t.dias ?? [true, true, true, true, true, true, true],
    })),
    hoy,
    ahora,
    new Set(((hoyInst ?? []) as Array<{ template_id: string }>).map((r) => r.template_id)),
  );
}
