import type { SupabaseClient } from "@supabase/supabase-js";
import { isoMonday } from "@/lib/db/assignments";
import { esLocal, manejaCaja } from "@/lib/turno/rol";
import { secretoCodigos, verificarCodigo } from "@/lib/payo/codigo";
import { todayIdxOf } from "@/lib/turno/state";
import { nowInTz, todayInTz } from "@/lib/utils";
import { esRelevo } from "@/lib/caja/turno";
import { presentes } from "./presencia";

/**
 * «Llegué» with the Payo code (lib/payo/codigo.ts) on the shop tablet: check
 * the code, log the try in `turno_accesos`, and open the turnos that belong to
 * that person today.
 *
 * · «Barista auxiliar» turnos open right away (opened_by = the person): they
 *   have no guided opening.
 * · The main turno (Matutino, Noche…) is opened through «Abrir el turno»
 *   (base → inventory count → opening tasks), so the caller sends the person
 *   there instead of stamping it — the count before opening still applies.
 * · «Terminar turno» hands over an auxiliar turno with a new code; the main
 *   barista goes to «Cerrar el turno».
 */

export type Sede = { orgId: string; restaurantId: string; tz: string };

/** Wrong codes allowed per person (and per tablet) in `MIN_INTENTOS` minutes. */
const MAX_FALLOS_PERSONA = 5;
const MAX_FALLOS_TABLETA = 15;
const MIN_INTENTOS = 10;
/** A turno can be started from this long before it begins until it ends. */
const ANTES_MIN = 60;

export async function sedeRef(admin: SupabaseClient, orgId: string, restaurantId: string): Promise<Sede> {
  const { data } = await admin.from("restaurants").select("timezone").eq("id", restaurantId).maybeSingle();
  return { orgId, restaurantId, tz: ((data?.timezone as string | null) ?? "America/Bogota") || "America/Bogota" };
}

export async function validarCodigo(
  admin: SupabaseClient,
  sede: Sede,
  deviceId: string | null,
  profileId: string,
  codigo: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const desde = new Date(Date.now() - MIN_INTENTOS * 60_000).toISOString();
  const [{ count: fallosPersona }, { count: fallosTableta }] = await Promise.all([
    admin.from("turno_accesos").select("id", { count: "exact", head: true }).eq("profile_id", profileId).eq("ok", false).gte("created_at", desde),
    deviceId
      ? admin.from("turno_accesos").select("id", { count: "exact", head: true }).eq("device_id", deviceId).eq("ok", false).gte("created_at", desde)
      : Promise.resolve({ count: 0 }),
  ]);
  if ((fallosPersona ?? 0) >= MAX_FALLOS_PERSONA || (fallosTableta ?? 0) >= MAX_FALLOS_TABLETA) {
    return { ok: false, error: `Demasiados códigos equivocados. Espera ${MIN_INTENTOS} minutos o entra con tu contraseña.` };
  }
  const fila = { organization_id: sede.orgId, restaurant_id: sede.restaurantId, profile_id: profileId, device_id: deviceId };
  const ventana = /^\d{4}$/.test(codigo) ? verificarCodigo(secretoCodigos(), profileId, codigo, Date.now()) : null;
  if (ventana === null) {
    await admin.from("turno_accesos").insert({ ...fila, ok: false });
    return { ok: false, error: "Ese código no es. Mira el que te muestra Payo ahora (cambia cada minuto)." };
  }
  const { error } = await admin.from("turno_accesos").insert({ ...fila, ok: true, ventana });
  if (error) {
    if (/duplicate|unique|23505/i.test(`${(error as { code?: string }).code ?? ""} ${error.message}`)) {
      return { ok: false, error: "Ese código ya se usó. Espera el siguiente en Payo." };
    }
    console.error("[llegada] registrar", error.message);
    return { ok: false, error: "No se pudo registrar. Intenta otra vez." };
  }
  return { ok: true };
}

export type TurnoDeHoy = {
  instanceId: string;
  nombre: string;
  inicio: string;
  fin: string;
  /** Does not hold the drawer (maneja_caja = false): opens on arrival, ends with a code. */
  auxiliar: boolean;
  /** Holds the drawer (mig 0115). Always !auxiliar. */
  manejaCaja: boolean;
  /** Paid turno (false = a task list like «Mise en place»). */
  cuentaPago: boolean;
  templateId: string;
  personaId: string | null;
  abiertoPor: string | null;
  cerrado: boolean;
  /** ISO, when it was handed over. */
  cerradoAt: string | null;
};

const minutos = (hhmm: string) => {
  const [h, m] = hhmm.slice(0, 5).split(":").map(Number);
  return h * 60 + (m || 0);
};

/** Today's turnos of the sede with who is scheduled on each (the weekly schedule, covers included). */
export async function turnosDeHoy(admin: SupabaseClient, sede: Sede): Promise<TurnoDeHoy[]> {
  const date = todayInTz(sede.tz);
  const idx = todayIdxOf(date);
  const { data: tpls } = await admin.from("checklist_templates").select("id, dias, tipo").eq("restaurant_id", sede.restaurantId).eq("active", true);
  const filas = (tpls ?? [])
    .filter((t) => (Array.isArray(t.dias) ? (t.dias as boolean[])[idx] !== false : true))
    .map((t) => ({ restaurant_id: sede.restaurantId, template_id: t.id as string, date }));
  if (filas.length) await admin.from("shift_instances").upsert(filas, { onConflict: "restaurant_id,template_id,date", ignoreDuplicates: true });
  const [{ data: inst }, { data: asg }] = await Promise.all([
    admin
      .from("shift_instances")
      .select("id, template_id, status, opened_by, closed_at, template:checklist_templates!inner(name, inicio, fin, active, maneja_caja, tipo, cuenta_pago)")
      .eq("restaurant_id", sede.restaurantId)
      .eq("date", date),
    admin.from("weekly_assignments").select("template_id, member_id, puesto_id").eq("restaurant_id", sede.restaurantId).eq("week_start", isoMonday(date)).eq("dia_idx", idx),
  ]);
  type T = { name: string; inicio: string | null; fin: string | null; active: boolean | null; maneja_caja: boolean | null; tipo: string | null; cuenta_pago: boolean | null };
  return (inst ?? [])
    .map((r) => {
      const t = (Array.isArray(r.template) ? r.template[0] : r.template) as T | null;
      // The local's task list (its «jornada») is nobody's turno.
      if (!t || t.active === false || !t.inicio || !t.fin || esLocal(t)) return null;
      const caja = manejaCaja(t);
      const a = (asg ?? []).find((x) => x.template_id === r.template_id && !x.puesto_id);
      return {
        instanceId: r.id as string,
        nombre: t.name,
        inicio: t.inicio.slice(0, 5),
        fin: t.fin.slice(0, 5),
        auxiliar: !caja,
        manejaCaja: caja,
        cuentaPago: t.cuenta_pago !== false,
        templateId: r.template_id as string,
        personaId: (a?.member_id as string | undefined) ?? null,
        abiertoPor: (r.opened_by as string | null) ?? null,
        cerrado: r.status === "closed",
        cerradoAt: (r.closed_at as string | null) ?? null,
      };
    })
    .filter((x): x is TurnoDeHoy => !!x)
    .sort((a, b) => a.inicio.localeCompare(b.inicio));
}

/** Is it time for this turno (from an hour before it starts until it ends)? */
export function enVentana(t: Pick<TurnoDeHoy, "inicio" | "fin">, ahoraHHMM: string): boolean {
  const n = minutos(ahoraHHMM);
  return n >= minutos(t.inicio) - ANTES_MIN && n < minutos(t.fin);
}

/**
 * The main turno (not auxiliar) running now: opened, not handed over, started
 * (or within the hour before), and before its end + the automatic-close hour.
 * With two (relevo), the later one.
 */
export async function turnoEnCurso(admin: SupabaseClient, sede: Sede): Promise<TurnoDeHoy | null> {
  const n = minutos(nowInTz(sede.tz));
  const abiertos = (await turnosDeHoy(admin, sede)).filter(
    (t) => !t.auxiliar && !!t.abiertoPor && !t.cerrado && n >= minutos(t.inicio) - ANTES_MIN && n < minutos(t.fin) + 60,
  );
  return abiertos.sort((a, b) => minutos(b.inicio) - minutos(a.inicio))[0] ?? null;
}

export type ResultadoLlegada = {
  /** Auxiliar turnos opened just now. */
  abiertos: string[];
  /** The turno before still holds the drawer: the tablet stays with it until the relevo. */
  esperaRelevo: { turno: string; siguiente: string } | null;
  /** The main turno this person still has to open through «Abrir el turno». */
  principal: { instanceId: string; nombre: string } | null;
};

/** The earlier main turno, opened by someone else, that still has to hand the drawer to `p`. */
function relevoPendiente(hoy: TurnoDeHoy[], p: TurnoDeHoy, profileId: string): TurnoDeHoy | undefined {
  return hoy.find(
    (t) => t.instanceId !== p.instanceId && !t.auxiliar && !t.cerrado && !!t.abiertoPor && t.abiertoPor !== profileId && minutos(t.inicio) < minutos(p.inicio) && esRelevo(hoy, t.instanceId),
  );
}

/** Open what belongs to this person now. */
export async function abrirAlLlegar(admin: SupabaseClient, sede: Sede, profileId: string): Promise<ResultadoLlegada> {
  const ahora = nowInTz(sede.tz);
  const mios = (await turnosDeHoy(admin, sede)).filter((t) => t.personaId === profileId && !t.cerrado && enVentana(t, ahora));
  const abiertos: string[] = [];
  for (const t of mios.filter((x) => x.auxiliar && !x.abiertoPor)) {
    const { error } = await admin
      .from("shift_instances")
      .update({ opened_by: profileId, opened_at: new Date().toISOString() })
      .eq("id", t.instanceId)
      .is("opened_by", null);
    if (error) console.error("[llegada] abrir", error.message);
    else abiertos.push(t.nombre);
  }
  const p = mios.find((x) => !x.auxiliar && !x.abiertoPor);
  // Relevo: while the turno before (Matutino) still holds the drawer, the tablet
  // stays with it; this person takes it once that turno hands the caja over.
  const antes = p ? relevoPendiente(await turnosDeHoy(admin, sede), p, profileId) : undefined;
  return {
    abiertos,
    principal: p && !antes ? { instanceId: p.instanceId, nombre: p.nombre } : null,
    esperaRelevo: p && antes ? { turno: antes.nombre, siguiente: p.nombre } : null,
  };
}

/** «Terminar turno»: hand over an auxiliar turno (pay counts it under this person). */
export async function cerrarAuxiliar(admin: SupabaseClient, sede: Sede, profileId: string, instanceId: string): Promise<{ ok: true; nombre: string } | { ok: false; error: string }> {
  const t = (await turnosDeHoy(admin, sede)).find((x) => x.instanceId === instanceId);
  if (!t || !t.auxiliar) return { ok: false, error: "Ese turno no se entrega así: usa «Cerrar el turno»." };
  if (t.cerrado) return { ok: false, error: "Ese turno ya se entregó." };
  if (t.personaId !== profileId && t.abiertoPor !== profileId) return { ok: false, error: "Ese turno no es tuyo." };
  const now = new Date().toISOString();
  const { error } = await admin
    .from("shift_instances")
    .update({ status: "closed", closed_by: profileId, closed_at: now, ...(t.abiertoPor ? {} : { opened_by: profileId, opened_at: now }) })
    .eq("id", instanceId)
    .eq("status", "open");
  if (error) return { ok: false, error: error.message };
  return { ok: true, nombre: t.nombre };
}

export type FilaEquipo = {
  instanceId: string;
  turno: string;
  horario: string;
  inicio: string;
  fin: string;
  auxiliar: boolean;
  personaId: string | null;
  persona: string | null;
  /** «6:07» — first good code today. */
  llego: string | null;
  abierto: boolean;
  cerrado: boolean;
  /** «1:32», when it was handed over. */
  entrego: string | null;
  /** Main turno whose person arrived while the turno before still holds the drawer. */
  esperaA: string | null;
  /** Someone in the local without a turno: instanceId is the presence id (mig 0115). */
  presencia?: { extra: boolean };
};

/** The tablet's «Turnos» on the tablet: who is scheduled, who arrived, which turno is open. */
export async function equipoDeHoy(admin: SupabaseClient, sede: Sede): Promise<FilaEquipo[]> {
  const date = todayInTz(sede.tz);
  const todos = await turnosDeHoy(admin, sede);
  const turnos = todos.filter((t) => t.personaId);
  // In the local without a turno of their own (extra, or the owner).
  const sinTurno = (await presentes(admin, sede)).filter((p) => !p.instanceId);
  const ids = [...new Set([...turnos.map((t) => t.personaId as string), ...sinTurno.map((p) => p.profileId)])];
  if (!ids.length) return [];
  const [{ data: perfiles }, { data: accesos }] = await Promise.all([
    admin.from("profiles").select("id, full_name").in("id", ids),
    admin
      .from("turno_accesos")
      .select("profile_id, created_at")
      .eq("restaurant_id", sede.restaurantId)
      .eq("ok", true)
      .in("profile_id", ids)
      .gte("created_at", new Date(Date.now() - 20 * 3600_000).toISOString())
      .order("created_at", { ascending: true }),
  ]);
  // Every good code today per person («6:07», ascending): a row takes the first one inside its own window.
  const llegadas = new Map<string, string[]>();
  for (const a of accesos ?? []) {
    const at = new Date(a.created_at as string);
    if (todayInTz(sede.tz, at) !== date) continue;
    const k = a.profile_id as string;
    llegadas.set(k, [...(llegadas.get(k) ?? []), nowInTz(sede.tz, at)]);
  }
  const llegoA = (t: TurnoDeHoy) => (llegadas.get(t.personaId as string) ?? []).find((h) => enVentana(t, h)) ?? null;
  const nombre = new Map((perfiles ?? []).map((p) => [p.id as string, (p.full_name as string | null) ?? ""]));
  const extras: FilaEquipo[] = sinTurno.map((p) => {
    const llego = nowInTz(sede.tz, new Date(p.llegoAt));
    return {
      instanceId: p.id,
      turno: p.extra ? "Extra" : "En el local",
      horario: `desde ${llego}`,
      inicio: llego,
      fin: "",
      auxiliar: true,
      personaId: p.profileId,
      persona: nombre.get(p.profileId) ?? p.nombre,
      llego,
      abierto: true,
      cerrado: false,
      entrego: null,
      esperaA: null,
      presencia: { extra: p.extra },
    };
  });
  return [...turnos.map((t) => ({
    instanceId: t.instanceId,
    turno: t.nombre,
    horario: `${t.inicio}–${t.fin}`,
    inicio: t.inicio,
    fin: t.fin,
    auxiliar: t.auxiliar,
    personaId: t.personaId,
    persona: t.personaId ? (nombre.get(t.personaId) ?? null) : null,
    llego: t.personaId ? llegoA(t) : null,
    abierto: !!t.abiertoPor,
    cerrado: t.cerrado,
    entrego: t.cerradoAt ? nowInTz(sede.tz, new Date(t.cerradoAt)) : null,
    // Only once they arrived: before that the row just says «Por llegar».
    esperaA: t.auxiliar || t.abiertoPor || t.cerrado || !llegoA(t) ? null : (relevoPendiente(todos, t, t.personaId as string)?.nombre ?? null),
  })), ...extras];
}

/**
 * A paid turno of today with nobody on it now, that someone arriving without
 * a turno can cover: unassigned and within its window, or already started and
 * its person has not arrived (no open presence, not opened). Earliest first.
 */
export function turnoLibre(hoy: readonly TurnoDeHoy[], presentes: ReadonlySet<string>, ahora: string): TurnoDeHoy | null {
  const n = minutos(ahora);
  return (
    hoy
      .filter((t) => t.cuentaPago && !t.cerrado && !t.abiertoPor && enVentana(t, ahora))
      .filter((t) => !t.personaId || (n >= minutos(t.inicio) && !presentes.has(t.personaId)))
      .sort((a, b) => minutos(a.inicio) - minutos(b.inicio))[0] ?? null
  );
}

/** «¿Cubres el turno …?» → sí: the day's cell in the weekly schedule goes to this person. */
export async function cubrirTurno(admin: SupabaseClient, sede: Sede, t: TurnoDeHoy, profileId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const date = todayInTz(sede.tz);
  const cell = { restaurant_id: sede.restaurantId, week_start: isoMonday(date), template_id: t.templateId, dia_idx: todayIdxOf(date) };
  const { data: fila } = await admin
    .from("weekly_assignments")
    .select("id, member_id")
    .eq("restaurant_id", cell.restaurant_id)
    .eq("week_start", cell.week_start)
    .eq("template_id", cell.template_id)
    .eq("dia_idx", cell.dia_idx)
    .is("puesto_id", null)
    .maybeSingle();
  // Someone took it in the meantime.
  if (fila && fila.member_id && fila.member_id !== t.personaId) return { ok: false, error: "Ese turno ya lo tomó alguien más." };
  const { error } = fila
    ? await admin.from("weekly_assignments").update({ member_id: profileId }).eq("id", fila.id)
    : await admin.from("weekly_assignments").insert({ ...cell, member_id: profileId });
  if (error) return { ok: false, error: error.message };
  console.info("[llegada] cubre", { turno: t.nombre, de: t.personaId, por: profileId });
  return { ok: true };
}
