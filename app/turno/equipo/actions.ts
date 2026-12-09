"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getAuth } from "@/lib/neon/auth";
import { getPosDeviceFromCookie } from "@/lib/pos/devices";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { landingFor, listRosterForSede, resolveSedeId, safeNext } from "@/lib/auth-person";
import { abrirAlLlegar, cerrarAuxiliar, enVentana, sedeRef, turnoEnCurso, turnosDeHoy, validarCodigo, type Sede } from "@/lib/turno/llegada";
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
 *   · Entrar → someone without a turno now (owner, a cover) just signs in.
 *   · Ir a la operación → no code: the tablet goes to «Hoy» in the name of whoever
 *     opened the main turno running now (owner's call, 2026-12-09); with none open
 *     the screen asks for a code instead.
 *
 * Eligibility is checked before the code is spent, so a «not now» never burns it.
 */

export type Resultado = { ok: true; mensaje: string; ir?: string } | { ok: false; error: string };

const Codigo = z.object({
  profileId: z.string().uuid(),
  codigo: z.string().regex(/^\d{4}$/),
  next: z.string().max(300).optional(),
});
const Terminar = Codigo.extend({ instanceId: z.string().uuid() });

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
  const parsed = Codigo.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Escribe los 4 números de Payo." };
  const { profileId, codigo } = parsed.data;
  try {
    const t = await tableta(profileId);
    if ("error" in t) return { ok: false, error: t.error };
    const ahora = nowInTz(t.sede.tz);
    const mios = (await turnosDeHoy(t.admin, t.sede)).filter((x) => x.personaId === profileId && !x.cerrado);
    if (!mios.length) return { ok: false, error: `${t.nombre}, no tienes turno pendiente hoy. Si vas a cubrir a alguien, tómalo primero en Payo.` };
    const ahoraSi = mios.filter((x) => enVentana(x, ahora));
    if (!ahoraSi.length) {
      const prox = mios[0];
      return { ok: false, error: `Tu turno ${prox.nombre} empieza a las ${hm(prox.inicio)}. Puedes empezarlo desde una hora antes.` };
    }

    const v = await validarCodigo(t.admin, t.sede, t.deviceId, profileId, codigo);
    if (!v.ok) return v;
    const r = await abrirAlLlegar(t.admin, t.sede, profileId);
    revalidatePath("/turno");
    revalidatePath("/turno/equipo");

    if (r.principal) {
      await ponerEnTablet(profileId);
      return { ok: true, mensaje: `Hola, ${t.nombre}. Abre el turno ${r.principal.nombre}.`, ir: `/turno/abrir?turno=${r.principal.instanceId}` };
    }
    if (r.esperaRelevo) {
      return {
        ok: true,
        mensaje: `Llegó ${t.nombre}. El ${r.esperaRelevo.turno} entrega la caja con el arqueo de entrega; después toca «Empezar turno» otra vez.`,
      };
    }
    // Their main turno is already open (opened earlier, on another device, or before someone else used the tablet).
    const suyo = ahoraSi.find((x) => !x.auxiliar && !!x.abiertoPor && (x.abiertoPor === profileId || x.personaId === profileId));
    if (suyo) {
      await ponerEnTablet(profileId);
      return { ok: true, mensaje: `Hola otra vez, ${t.nombre}.`, ir: `/turno?turno=${suyo.instanceId}` };
    }
    const msg = r.abiertos.length ? `Listo, ${t.nombre}: ${r.abiertos.join(" y ")} empezó.` : `Llegó ${t.nombre}.`;
    if (!(await hayAlguien())) {
      await ponerEnTablet(profileId);
      return { ok: true, mensaje: msg, ir: safeNext(parsed.data.next) ?? "/turno" };
    }
    return { ok: true, mensaje: msg };
  } catch (err) {
    return falla(err, "No se pudo empezar el turno. Intenta otra vez.");
  }
}

export async function terminarTurno(input: unknown): Promise<Resultado> {
  const parsed = Terminar.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Escribe los 4 números de Payo." };
  const { profileId, codigo, instanceId } = parsed.data;
  try {
    const t = await tableta(profileId);
    if ("error" in t) return { ok: false, error: t.error };
    const turno = (await turnosDeHoy(t.admin, t.sede)).find((x) => x.instanceId === instanceId);
    if (!turno) return { ok: false, error: "Ese turno no es de hoy." };
    if (turno.cerrado) return { ok: false, error: "Ese turno ya se entregó." };
    if (turno.personaId !== profileId && turno.abiertoPor !== profileId) return { ok: false, error: "Ese turno no es tuyo." };
    if (!turno.abiertoPor) return { ok: false, error: "Ese turno no se ha empezado." };

    const v = await validarCodigo(t.admin, t.sede, t.deviceId, profileId, codigo);
    if (!v.ok) return v;

    if (!turno.auxiliar) {
      // Tasks, arqueo (de entrega when someone follows) and «Entregar», as this person.
      await ponerEnTablet(profileId);
      return { ok: true, mensaje: `${t.nombre}, cierra el ${turno.nombre}.`, ir: `/turno/cerrar?turno=${turno.instanceId}` };
    }
    const r = await cerrarAuxiliar(t.admin, t.sede, profileId, instanceId);
    if (!r.ok) return r;
    revalidatePath("/turno");
    revalidatePath("/turno/equipo");
    return { ok: true, mensaje: `${t.nombre} entregó ${r.nombre}. ¡Gracias!` };
  } catch (err) {
    return falla(err, "No se pudo terminar el turno. Intenta otra vez.");
  }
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
