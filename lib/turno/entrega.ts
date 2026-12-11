import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { faltaJustificar, localToUtc } from "@/lib/caja/arqueo";
import { isoMonday } from "@/lib/db/assignments";
import { todayIdxOf } from "@/lib/turno/state";
import { nowInTz, todayInTz } from "@/lib/utils";
import { esLocal, manejaCaja } from "./rol";
import { cerrarPresenciasDeTurno } from "./presencia";
import { avanzarEstado } from "@/lib/jornada/server";
import { CIERRE_AUTO_DESDE, decidirCierre, finMinutos, minutosVencido, type TurnoAbierto } from "./cierre-auto";

type Db = SupabaseClient;

/**
 * Hand a turno over in someone's name: status closed, closed_by = `by` (who
 * gets paid for it). An arqueo with an unexplained difference keeps it open,
 * except for the automatic backup close (`auto`), which is marked so the
 * owner sees it in Hoy. A turno already closed is left as it is.
 */
export async function entregarTurno(
  db: Db,
  input: { restaurantId: string; instanceId: string; by: string; auto?: boolean; at?: string },
): Promise<{ ok: true; cerrado: boolean } | { ok: false; error: string }> {
  const { data: inst } = await db
    .from("shift_instances")
    .select("id, status, opened_by")
    .eq("id", input.instanceId)
    .eq("restaurant_id", input.restaurantId)
    .maybeSingle();
  if (!inst) return { ok: false, error: "Turno no encontrado." };
  if (inst.status !== "open") return { ok: true, cerrado: false };
  if (!input.auto) {
    const { data: cierres } = await db
      .from("caja_cierres")
      .select("status, diferencia_cop, note, pagos_count, esperado_cop, base_inicial_cop")
      .eq("shift_instance_id", inst.id)
      .neq("status", "rechazado");
    if ((cierres ?? []).some((c) => faltaJustificar(c as Parameters<typeof faltaJustificar>[0]))) {
      return { ok: false, error: "El arqueo tiene una diferencia sin justificar: explica qué pasó en Caja antes de cerrar el turno." };
    }
  }
  const at = input.at ?? new Date().toISOString();
  const { data: rows, error } = await db
    .from("shift_instances")
    .update({
      status: "closed",
      closed_by: input.by,
      closed_at: at,
      ...(input.auto ? { cierre_auto: true } : {}),
      ...(inst.opened_by ? {} : { opened_by: input.by, opened_at: at }),
    })
    .eq("id", inst.id)
    .eq("status", "open")
    .select("id");
  if (error) return { ok: false, error: error.message };
  const cerrado = (rows ?? []).length > 0;
  if (cerrado) await despuesDeEntregar(db, input.restaurantId, inst.id as string, { auto: input.auto, at });
  return { ok: true, cerrado };
}

/**
 * After a turno is handed over: its people leave the local (presences), and
 * when it was the day's last turno at the register, the local is «Cerrado».
 */
async function despuesDeEntregar(db: Db, restaurantId: string, instanceId: string, opts: { auto?: boolean; at: string }): Promise<void> {
  try {
    await cerrarPresenciasDeTurno(db, instanceId, opts);
    const { data: yo } = await db
      .from("shift_instances")
      .select("date, template:checklist_templates!inner(name, inicio, fin, tipo, maneja_caja)")
      .eq("id", instanceId)
      .maybeSingle();
    const t = (Array.isArray(yo?.template) ? yo?.template[0] : yo?.template) as { name: string; inicio: string; fin: string; tipo: string | null; maneja_caja: boolean | null } | null;
    if (!yo || !t || !manejaCaja(t)) return;
    const { data: hoy } = await db
      .from("shift_instances")
      .select("id, status, template:checklist_templates!inner(name, inicio, fin, tipo, maneja_caja)")
      .eq("restaurant_id", restaurantId)
      .eq("date", yo.date as string);
    const quedan = ((hoy ?? []) as Array<{ id: string; status: string; template: unknown }>).some((r) => {
      const x = (Array.isArray(r.template) ? r.template[0] : r.template) as { name: string; inicio: string; fin: string; tipo: string | null; maneja_caja: boolean | null };
      return r.id !== instanceId && r.status !== "closed" && manejaCaja(x) && finMinutos(x.inicio, x.fin) > finMinutos(t.inicio, t.fin);
    });
    if (quedan) return;
    const { data: rest } = await db.from("restaurants").select("organization_id, timezone").eq("id", restaurantId).maybeSingle();
    const tz = ((rest?.timezone as string | null) ?? "America/Bogota") || "America/Bogota";
    // A turno closed after midnight (automatic close) must not close tomorrow's local.
    if (yo.date !== todayInTz(tz)) return;
    await avanzarEstado(
      db,
      { orgId: (rest?.organization_id as string) ?? "", restaurantId, tz },
      null,
      "cerrado",
      null,
      !!opts.auto,
    );
  } catch (e) {
    console.error("[entrega] después", e);
  }
}

type Abierto = TurnoAbierto & { id: string; vencido: number };

/** Open turnos of the sede since CIERRE_AUTO_DESDE, with the evidence of who worked them. */
async function abiertos(db: Db, restaurantId: string, tz: string): Promise<{ hoy: string; ahoraMin: number; turnos: Abierto[] }> {
  const hoy = todayInTz(tz);
  const [hh, mm] = nowInTz(tz).split(":").map(Number);
  const ahoraMin = hh * 60 + mm;
  const { data: inst } = await db
    .from("shift_instances")
    .select("id, date, template_id, opened_by, template:checklist_templates!inner(name, inicio, fin, cuenta_pago, maneja_caja, tipo)")
    .eq("restaurant_id", restaurantId)
    .eq("status", "open")
    .gte("date", CIERRE_AUTO_DESDE)
    .lte("date", hoy);
  const filas = (inst ?? []) as Array<Record<string, unknown>>;
  if (!filas.length) return { hoy, ahoraMin, turnos: [] };
  const ids = filas.map((r) => r.id as string);
  const fechas = [...new Set(filas.map((r) => r.date as string))];
  const [{ data: cierres }, asignaciones] = await Promise.all([
    db.from("caja_cierres").select("shift_instance_id, counted_by").in("shift_instance_id", ids).neq("status", "rechazado"),
    Promise.all(
      fechas.map(async (date) => {
        const { data } = await db
          .from("weekly_assignments")
          .select("template_id, member_id, puesto_id")
          .eq("restaurant_id", restaurantId)
          .eq("week_start", isoMonday(date))
          .eq("dia_idx", todayIdxOf(date));
        return (data ?? []).filter((a) => !a.puesto_id).map((a) => ({ date, template_id: a.template_id as string, member_id: a.member_id as string }));
      }),
    ).then((x) => x.flat()),
  ]);
  const personas = [...new Set(asignaciones.map((a) => a.member_id))];
  const desde = localToUtc(fechas.sort()[0], "00:00", tz).toISOString();
  const { data: accesos } = personas.length
    ? await db.from("turno_accesos").select("profile_id, created_at").eq("restaurant_id", restaurantId).eq("ok", true).in("profile_id", personas).gte("created_at", desde)
    : { data: [] };
  const llego = new Set((accesos ?? []).map((a) => `${a.profile_id}:${todayInTz(tz, new Date(a.created_at as string))}`));
  const conto = new Map((cierres ?? []).map((c) => [c.shift_instance_id as string, c.counted_by as string]));
  const turnos = filas.map((r) => {
    const t = (Array.isArray(r.template) ? r.template[0] : r.template) as { name: string; inicio: string; fin: string; cuenta_pago: boolean | null; maneja_caja: boolean | null; tipo: string | null };
    const date = r.date as string;
    const asignado = asignaciones.find((a) => a.date === date && a.template_id === r.template_id)?.member_id ?? null;
    const base: TurnoAbierto = {
      date,
      inicio: t.inicio,
      fin: t.fin,
      nombre: t.name,
      cuentaPago: t.cuenta_pago !== false && !esLocal(t),
      manejaCaja: manejaCaja(t),
      openedBy: (r.opened_by as string | null) ?? null,
      contoArqueo: conto.get(r.id as string) ?? null,
      llegoAsignado: asignado && llego.has(`${asignado}:${date}`) ? asignado : null,
    };
    return { ...base, id: r.id as string, vencido: minutosVencido(base, hoy, ahoraMin) };
  });
  return { hoy, ahoraMin, turnos };
}

/**
 * The backup close (lib/turno/cierre-auto decidirCierre): run by the
 * register's one-minute poll while the café is open and by the nightly cron.
 * Returns how many turnos it closed.
 */
export async function cerrarVencidos(db: Db, restaurantId: string, tz: string): Promise<number> {
  const { hoy, ahoraMin, turnos } = await abiertos(db, restaurantId, tz);
  let n = 0;
  for (const t of turnos) {
    const d = decidirCierre(t, hoy, ahoraMin);
    if (!d.cerrar) continue;
    const at = localToUtc(t.date, t.fin.slice(0, 5), tz);
    if (finMinutos(t.inicio, t.fin) >= 24 * 60) at.setUTCDate(at.getUTCDate() + 1);
    const finAt = at.getTime() < Date.now() ? at.toISOString() : new Date().toISOString();
    if (d.by) {
      const r = await entregarTurno(db, { restaurantId, instanceId: t.id, by: d.by, auto: true, at: finAt });
      if (r.ok && r.cerrado) n++;
      else if (!r.ok) console.error("[cerrarVencidos]", t.id, r.error);
    } else {
      // A task list nobody opened: closed, nobody's name, nobody's pay.
      const { data } = await db.from("shift_instances").update({ status: "closed", closed_at: finAt, cierre_auto: true }).eq("id", t.id).eq("status", "open").select("id");
      n += (data ?? []).length;
    }
  }
  return n;
}

/** Paid main turnos past their end and not handed over: the register's «Falta entregar el turno». */
export async function turnosPorEntregar(db: Db, restaurantId: string, tz: string): Promise<{ id: string; titulo: string; tarde: number }[]> {
  const { turnos, hoy } = await abiertos(db, restaurantId, tz);
  return turnos
    .filter((t) => t.date === hoy && t.cuentaPago && t.manejaCaja && t.vencido > 0)
    .map((t) => ({ id: `entrega:${t.id}`, titulo: `Entregar el turno ${t.nombre} (arqueo en Caja)`, tarde: t.vencido }));
}
