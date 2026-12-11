"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getAuth } from "@/lib/neon/auth";
import { getPosDeviceFromCookie } from "@/lib/pos/devices";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { landingFor, listRosterForSede, resolveSedeId, safeNext } from "@/lib/auth-person";
import { abrirAlLlegar, cerrarAuxiliar, cubrirTurno, enVentana, sedeRef, turnoEnCurso, turnoLibre, turnosDeHoy, validarCodigo, type Sede } from "@/lib/turno/llegada";
import { cerrarPresencia, cerrarPresenciasDeTurno, presentes, registrarPresencia } from "@/lib/turno/presencia";
import { entregarTurno } from "@/lib/turno/entrega";
import { esRelevo } from "@/lib/caja/turno";
import { marcarEstado } from "@/lib/jornada/server";
import { nowInTz } from "@/lib/utils";

/**
 * «Turnos» on the shop tablet (/turno/equipo): each person starts and ends
 * their own turno with the 4 numbers Payo shows on their phone — the only
 * way in on a paired device. No session is needed to use it; a good code
 * puts the tablet in that person's name when they have to work on it.
 *
 *   · Empezar, main turno (Matutino, Noche…) → «Abrir el turno» (base, count, tasks).
 *     While the turno before still holds the drawer, only the arrival is saved.
 *   · Empezar, auxiliar → opens right away; the tablet stays with whoever is on it.
 *   · Terminar, main turno → «Cerrar el turno» (arqueo, entrega) in their name.
 *   · Terminar, auxiliar → handed over right here.
 *   · Nobody on the schedule for this person now → «¿Cubres el turno …?» when a
 *     paid turno has nobody (asked before the code is spent); else they start
 *     as «extra»: in the local, can tick tasks, paid by real hours.
 *   · Terminar, a turno that hands the drawer over (relevo) → closes right here
 *     once its mini-arqueo is in Caja; without it, to «Cerrar el turno».
 *   · Entrar → the owner just signs in (staff start instead).
 *   · Ir a la operación → no code: the tablet goes to «Hoy» in the name of whoever
 *     opened the main turno running now (owner's call, 2026-12-09); with none open
 *     the screen asks for a code instead.
 *
 * Eligibility is checked before the code is spent, so a «not now» never burns it.
 */

export type Pregunta = { instanceId: string; turno: string; horario: string };
export type Resultado =
  | { ok: true; mensaje: string; ir?: string }
  | { ok: false; error: string }
  /** No turno for this person now, but one has nobody: ask «¿Lo cubres?» (code not spent yet). */
  | { ok: false; error: string; pregunta: Pregunta };

const Codigo = z.object({
  profileId: z.string().uuid(),
  codigo: z.string().regex(/^\d{4}$/),
  next: z.string().max(300).optional(),
});
const Empezar = Codigo.extend({
  /** «Sí, lo cubro»: the free turno this person takes. */
  cubrir: z.string().uuid().optional(),
  /** «No, solo vengo a ayudar»: start as extra. */
  extra: z.boolean().optional(),
});
/** `presencia`: instanceId is a presence id (someone who started without a turno). */
const Terminar = Codigo.extend({ instanceId: z.string().uuid(), presencia: z.boolean().optional() });

type Tableta = { admin: ReturnType<typeof createSupabaseAdminClient>; sede: Sede; deviceId: string; nombre: string; rol: "admin" | "staff" };

async function tableta(profileId: string): Promise<Tableta | { error: string }> {
  const device = await getPosDeviceFromCookie();
  if (!device) return { error: "Esto se usa en la tablet del local." };
  const admin = createSupabaseAdminClient();
  const sedeId = await resolveSedeId(admin, device.organizationId, device.restaurantId);
  if (!sedeId) return { error: "La tablet no tiene sede. Emparéjala otra vez." };
  const persona = (await listRosterForSede(admin, device.organizationId, device.restaurantId)).find((p) => p.id === profileId);
  if (!persona) return { error: "Esa persona no está en el equipo de esta sede." };
  return {
    admin,
    sede: await sedeRef(admin, device.organizationId, sedeId),
    deviceId: device.id,
    nombre: persona.name.trim().split(/\s+/)[0] || persona.name,
    rol: persona.role === "admin" ? "admin" : "staff",
  };
}

async function ponerEnTablet(profileId: string): Promise<void> {
  await getAuth().api.entrarComoMiembro({ body: { userId: profileId }, headers: await headers() });
}

/** Do we already have a session on this tablet? (The auxiliar only takes an empty tablet.) */
async function hayAlguien(): Promise<boolean> {
  try {
    const s = await getAuth().api.getSession({ headers: await headers() });
    return !!s?.user;
  } catch {
    return false;
  }
}

const hm = (s: string) => s.replace(/^0(\d)/, "$1");

function falla(err: unknown, msg: string): Resultado {
  console.error("[turnos tablet]", err);
  return { ok: false, error: msg };
}

export async function empezarTurno(input: unknown): Promise<Resultado> {
  const parsed = Empezar.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Escribe los 4 números de Payo." };
  const { profileId, codigo } = parsed.data;
  try {
    const t = await tableta(profileId);
    if ("error" in t) return { ok: false, error: t.error };
    const ahora = nowInTz(t.sede.tz);
    let hoy = await turnosDeHoy(t.admin, t.sede);
    let ahoraSi = hoy.filter((x) => x.personaId === profileId && !x.cerrado && enVentana(x, ahora));

    if (!ahoraSi.length) {
      // Nothing of theirs now: cover a free turno, or start as extra.
      const yaEstan = await presentes(t.admin, t.sede);
      const libre = parsed.data.extra ? null : turnoLibre(hoy, new Set(yaEstan.map((p) => p.profileId)), ahora);
      if (parsed.data.cubrir) {
        const elegido = hoy.find((x) => x.instanceId === parsed.data.cubrir);
        if (!elegido || !libre || libre.instanceId !== elegido.instanceId) return { ok: false, error: "Ese turno ya no está libre. Toca «Empezar» otra vez." };
        const v = await validarCodigo(t.admin, t.sede, t.deviceId, profileId, codigo);
        if (!v.ok) return v;
        const c = await cubrirTurno(t.admin, t.sede, elegido, profileId);
        if (!c.ok) return c;
        hoy = await turnosDeHoy(t.admin, t.sede);
        ahoraSi = hoy.filter((x) => x.personaId === profileId && !x.cerrado && enVentana(x, ahora));
        return await llegar(t, profileId, ahoraSi, parsed.data.next, `${t.nombre} cubre el ${elegido.nombre}.`);
      }
      if (yaEstan.some((p) => p.profileId === profileId)) {
        return { ok: false, error: `${t.nombre}, ya estás en el local. Para trabajar en la tablet toca «Ir a la operación».` };
      }
      if (libre && t.rol !== "admin") {
        return {
          ok: false,
          error: `¿Cubres el turno ${libre.nombre}?`,
          pregunta: { instanceId: libre.instanceId, turno: libre.nombre, horario: `${hm(libre.inicio)}–${hm(libre.fin)}` },
        };
      }
      const v = await validarCodigo(t.admin, t.sede, t.deviceId, profileId, codigo);
      if (!v.ok) return v;
      // The owner is in the local too (can tick tasks) but is not paid extra hours.
      await registrarPresencia(t.admin, t.sede, profileId, { extra: t.rol !== "admin" });
      await marcarEstado(t.admin, t.sede, "alistamiento", profileId);
      revalidatePath("/turno");
      revalidatePath("/turno/equipo");
      const mensaje =
        t.rol === "admin" ? `Hola, ${t.nombre}. Estás en el local.` : `Listo, ${t.nombre}: estás en el local sin turno. Puedes marcar tareas y tus horas cuentan como extra.`;
      if (!(await hayAlguien())) {
        await ponerEnTablet(profileId);
        return { ok: true, mensaje, ir: safeNext(parsed.data.next) ?? "/turno" };
      }
      return { ok: true, mensaje };
    }

    const v = await validarCodigo(t.admin, t.sede, t.deviceId, profileId, codigo);
    if (!v.ok) return v;
    return await llegar(t, profileId, ahoraSi, parsed.data.next, null);
  } catch (err) {
    return falla(err, "No se pudo empezar el turno. Intenta otra vez.");
  }
}

/** The code was good and this person has turnos now: open what belongs to them and mark them in the local. */
async function llegar(t: Tableta, profileId: string, ahoraSi: Awaited<ReturnType<typeof turnosDeHoy>>, next: string | undefined, saludo: string | null): Promise<Resultado> {
  const r = await abrirAlLlegar(t.admin, t.sede, profileId);
  const suyo = ahoraSi.find((x) => !x.auxiliar) ?? ahoraSi[0];
  await registrarPresencia(t.admin, t.sede, profileId, { instanceId: suyo?.instanceId ?? null });
  await marcarEstado(t.admin, t.sede, "alistamiento", profileId);
  revalidatePath("/turno");
  revalidatePath("/turno/equipo");
  const hola = saludo ? `${saludo} ` : "";

  if (r.principal) {
    await ponerEnTablet(profileId);
    return { ok: true, mensaje: `${hola}Hola, ${t.nombre}. Abre el turno ${r.principal.nombre}.`, ir: `/turno/abrir?turno=${r.principal.instanceId}` };
  }
  if (r.esperaRelevo) {
    return {
      ok: true,
      mensaje: `${hola}Llegó ${t.nombre}: ya puedes marcar tareas. El ${r.esperaRelevo.turno} hace el mini-arqueo y te entrega la caja; después toca «Empezar turno» otra vez para verificar la base.`,
    };
  }
  // Their main turno is already open (opened earlier, on another device, or before someone else used the tablet).
  const abierto = ahoraSi.find((x) => !x.auxiliar && !!x.abiertoPor && (x.abiertoPor === profileId || x.personaId === profileId));
  if (abierto) {
    await ponerEnTablet(profileId);
    return { ok: true, mensaje: `${hola}Hola otra vez, ${t.nombre}.`, ir: `/turno?turno=${abierto.instanceId}` };
  }
  const msg = `${hola}${r.abiertos.length ? `Listo, ${t.nombre}: ${r.abiertos.join(" y ")} empezó.` : `Llegó ${t.nombre}.`}`;
  if (!(await hayAlguien())) {
    await ponerEnTablet(profileId);
    return { ok: true, mensaje: msg, ir: safeNext(next) ?? "/turno" };
  }
  return { ok: true, mensaje: msg };
}

export async function terminarTurno(input: unknown): Promise<Resultado> {
  const parsed = Terminar.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Escribe los 4 números de Payo." };
  const { profileId, codigo, instanceId } = parsed.data;
  try {
    const t = await tableta(profileId);
    if ("error" in t) return { ok: false, error: t.error };

    if (parsed.data.presencia) {
      // Someone who started without a turno (extra, or the owner).
      const p = (await presentes(t.admin, t.sede)).find((x) => x.id === instanceId);
      if (!p || p.profileId !== profileId) return { ok: false, error: "No estás en el local." };
      const v = await validarCodigo(t.admin, t.sede, t.deviceId, profileId, codigo);
      if (!v.ok) return v;
      const c = await cerrarPresencia(t.admin, t.sede, profileId);
      revalidatePath("/turno");
      revalidatePath("/turno/equipo");
      if (!c?.extra) return { ok: true, mensaje: `Hasta luego, ${t.nombre}.` };
      return { ok: true, mensaje: `Gracias, ${t.nombre}: ${duracion(c.llegoAt, c.salioAt)} extra.` };
    }

    const hoy = await turnosDeHoy(t.admin, t.sede);
    const turno = hoy.find((x) => x.instanceId === instanceId);
    if (!turno) return { ok: false, error: "Ese turno no es de hoy." };
    if (turno.cerrado) return { ok: false, error: "Ese turno ya se entregó." };
    if (turno.personaId !== profileId && turno.abiertoPor !== profileId) return { ok: false, error: "Ese turno no es tuyo." };
    if (!turno.abiertoPor) return { ok: false, error: "Ese turno no se ha empezado." };

    if (!turno.auxiliar && esRelevo(hoy, instanceId)) {
      // Relevo: with the mini-arqueo in Caja the turno closes right here (hours and money count).
      const { data: arqueo } = await t.admin.from("caja_cierres").select("id").eq("shift_instance_id", instanceId).neq("status", "rechazado").limit(1);
      const v = await validarCodigo(t.admin, t.sede, t.deviceId, profileId, codigo);
      if (!v.ok) return v;
      if (!arqueo?.length) {
        await ponerEnTablet(profileId);
        return { ok: true, mensaje: `${t.nombre}, primero haz el mini-arqueo para entregar el ${turno.nombre}.`, ir: `/turno/cerrar?turno=${turno.instanceId}` };
      }
      const r = await entregarTurno(t.admin, { restaurantId: t.sede.restaurantId, instanceId, by: profileId });
      if (!r.ok) {
        await ponerEnTablet(profileId);
        return { ok: true, mensaje: r.error, ir: `/turno/caja?turno=${turno.instanceId}` };
      }
      await cerrarPresencia(t.admin, t.sede, profileId);
      revalidatePath("/turno");
      revalidatePath("/turno/equipo");
      return { ok: true, mensaje: `${t.nombre} entregó el ${turno.nombre}. Sus horas quedan sumadas. ¡Gracias!` };
    }

    const v = await validarCodigo(t.admin, t.sede, t.deviceId, profileId, codigo);
    if (!v.ok) return v;

    if (!turno.auxiliar) {
      // The day's last turno at the register: arqueo final, base for tomorrow and «Entregar», as this person.
      await ponerEnTablet(profileId);
      return { ok: true, mensaje: `${t.nombre}, cierra el ${turno.nombre}.`, ir: `/turno/cerrar?turno=${turno.instanceId}` };
    }
    const r = await cerrarAuxiliar(t.admin, t.sede, profileId, instanceId);
    if (!r.ok) return r;
    await cerrarPresenciasDeTurno(t.admin, instanceId);
    await cerrarPresencia(t.admin, t.sede, profileId);
    revalidatePath("/turno");
    revalidatePath("/turno/equipo");
    return { ok: true, mensaje: `${t.nombre} entregó ${r.nombre}. ¡Gracias!` };
  } catch (err) {
    return falla(err, "No se pudo terminar el turno. Intenta otra vez.");
  }
}

/** «3 h 15 min», rounded to 15 minutes as the pay counts it. */
function duracion(desde: string, hasta: string): string {
  const min = Math.round((new Date(hasta).getTime() - new Date(desde).getTime()) / 60_000 / 15) * 15;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? `${h} h${m ? ` ${m} min` : ""}` : `${m} min`;
}

/** Sign in on the tablet without starting anything (owner, someone not on today's schedule). */
export async function entrarEnTablet(input: unknown): Promise<Resultado> {
  const parsed = Codigo.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Escribe los 4 números de Payo." };
  const { profileId, codigo } = parsed.data;
  try {
    const t = await tableta(profileId);
    if ("error" in t) return { ok: false, error: t.error };
    const v = await validarCodigo(t.admin, t.sede, t.deviceId, profileId, codigo);
    if (!v.ok) return v;
    await ponerEnTablet(profileId);
    return { ok: true, mensaje: `Hola, ${t.nombre}.`, ir: landingFor(t.rol, true, parsed.data.next) };
  } catch (err) {
    return falla(err, "No se pudo entrar. Intenta otra vez.");
  }
}

/**
 * «Ir a la operación»: the tablet goes to «Hoy» (tasks, caja, inventario,
 * pedidos, POS). If someone is already on it, straight there; else, with no
 * code, in the name of whoever opened the main turno running now — every tick
 * is signed by that person, as when the tablet stayed with the opener all
 * shift. With no main turno open, `ok: false, codigo: true` → ask for a code.
 */
export async function irALaOperacion(): Promise<Resultado | { ok: false; codigo: true; error: string }> {
  try {
    if (await hayAlguien()) return { ok: true, mensaje: "", ir: "/turno" };
    const device = await getPosDeviceFromCookie();
    if (!device) return { ok: false, error: "Esto se usa en la tablet del local." };
    const admin = createSupabaseAdminClient();
    const sedeId = await resolveSedeId(admin, device.organizationId, device.restaurantId);
    if (!sedeId) return { ok: false, error: "La tablet no tiene sede. Emparéjala otra vez." };
    const sede = await sedeRef(admin, device.organizationId, sedeId);
    const enCurso = await turnoEnCurso(admin, sede);
    if (!enCurso?.abiertoPor) return { ok: false, codigo: true, error: "No hay un turno abierto ahora: entra con tu código." };
    // Never put the tablet in the name of someone who left the sede's team.
    const enEquipo = (await listRosterForSede(admin, device.organizationId, device.restaurantId)).some((p) => p.id === enCurso.abiertoPor);
    if (!enEquipo) return { ok: false, codigo: true, error: "Quien abrió el turno ya no está en el equipo: entra con tu código." };
    await ponerEnTablet(enCurso.abiertoPor);
    return { ok: true, mensaje: "", ir: `/turno?turno=${enCurso.instanceId}` };
  } catch (err) {
    console.error("[turnos tablet] operación", err);
    return { ok: false, error: "No se pudo entrar. Intenta otra vez." };
  }
}
