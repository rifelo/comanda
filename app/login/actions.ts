"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getPosDeviceFromCookie } from "@/lib/pos/devices";
import { landingFor, listRosterForSede, safeNext, type PersonRole } from "@/lib/auth-person";
import { headers } from "next/headers";
import { getAuth } from "@/lib/neon/auth";
import { secretoCodigos, verificarCodigo } from "@/lib/payo/codigo";

/**
 * The single login (/login). Two ways in, both through the auth provider's
 * own password check (`supabase.auth.signInWithPassword` — Supabase in prod,
 * the Better Auth shim on Neon):
 *   · `signInAsMember` — on a paired device: the person taps their tile and
 *     types their password. The tile carries a profile id, never an email,
 *     and only ids on this sede's roster are accepted.
 *   · `signInWithPassword` — anywhere: email + password.
 * Both land with `landingFor` (lib/auth-person.ts). Google stays client-side
 * (GoogleSignInButton) and comes back through `/` or `next`.
 */

export type LoginState = { error: string } | null;

const MSG = {
  wrong: "Contraseña incorrecta.",
  wrongEmail: "Correo o contraseña incorrectos.",
  google: "Esta cuenta entra con Google; toca «Entrar con Google».",
  rate: "Demasiados intentos. Espera un minuto.",
  notConfirmed: "La cuenta no está activada. Pídele al administrador que la active.",
  pick: "Toca tu nombre y escribe tu contraseña.",
  notOnTeam: "Esa persona no está en el equipo de esta sede.",
  unpaired: "Este dispositivo ya no está emparejado. Entra con tu correo.",
  generic: "No se pudo entrar. Intenta otra vez.",
};

type AuthErr = { message: string; code?: string; status?: number } | null;

function classify(error: NonNullable<AuthErr>): "rate" | "invalid" | "not_confirmed" | "other" {
  const msg = `${error.code ?? ""} ${error.message}`.toLowerCase();
  if (error.status === 429 || msg.includes("rate limit") || msg.includes("too many")) return "rate";
  if (msg.includes("invalid login") || msg.includes("invalid_credentials")) return "invalid";
  if (msg.includes("not confirmed")) return "not_confirmed";
  return "other";
}

const MemberSchema = z.object({
  profileId: z.string().uuid(),
  password: z.string().min(1).max(72),
  next: z.string().max(300).optional(),
});

/** Tile + password on a paired device (tablet / register). */
export async function signInAsMember(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const parsed = MemberSchema.safeParse({
    profileId: formData.get("profileId") ?? "",
    password: formData.get("password") ?? "",
    next: formData.get("next") || undefined,
  });
  if (!parsed.success) return { error: MSG.pick };
  const { profileId, password, next } = parsed.data;

  const device = await getPosDeviceFromCookie();
  if (!device) return { error: MSG.unpaired };

  const admin = createSupabaseAdminClient();
  // Never accept an arbitrary id: it must be on this sede's roster.
  const roster = await listRosterForSede(admin, device.organizationId, device.restaurantId);
  const member = roster.find((p) => p.id === profileId);
  if (!member) return { error: MSG.notOnTeam };

  const { data: found, error: lookupErr } = await admin.auth.admin.getUserById(profileId);
  const email = found?.user?.email;
  if (lookupErr || !email) {
    console.error("[signInAsMember] getUserById failed:", lookupErr?.message);
    return { error: MSG.generic };
  }
  const providers = ((found.user.app_metadata as { providers?: unknown } | undefined)?.providers ?? []) as string[];

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) {
    const kind = classify(error);
    if (kind === "rate") return { error: MSG.rate };
    if (kind === "not_confirmed") return { error: MSG.notConfirmed };
    if (kind === "invalid") {
      // Known providers and none of them is a password → a Google-only account.
      const googleOnly = Array.isArray(providers) && providers.length > 0 && !providers.includes("email");
      return { error: googleOnly ? MSG.google : MSG.wrong };
    }
    console.error("[signInAsMember]", error.message);
    return { error: MSG.generic };
  }
  redirect(landingFor(member.role, true, next));
}

const CodigoSchema = z.object({
  profileId: z.string().uuid(),
  codigo: z.string().regex(/^\d{4}$/),
  next: z.string().max(300).optional(),
});

/** Wrong codes allowed per person (and per tablet) in `VENTANA_INTENTOS_MIN` minutes. */
const MAX_FALLOS_PERSONA = 5;
const MAX_FALLOS_TABLETA = 15;
const VENTANA_INTENTOS_MIN = 10;

/**
 * «Llegué»: tile + the 4-digit code Payo shows on the person's own phone
 * (lib/payo/codigo.ts). Only on a paired device (the shop tablet / register)
 * and only for this sede's roster. Each try is logged in `turno_accesos`: the
 * good ones are arrivals, the wrong ones count toward the lock.
 */
export async function entrarConCodigo(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const parsed = CodigoSchema.safeParse({
    profileId: formData.get("profileId") ?? "",
    codigo: String(formData.get("codigo") ?? "").replace(/\D/g, ""),
    next: formData.get("next") || undefined,
  });
  if (!parsed.success) return { error: "Toca tu nombre y escribe los 4 números que te muestra Payo." };
  const { profileId, codigo, next } = parsed.data;

  const device = await getPosDeviceFromCookie();
  if (!device) return { error: MSG.unpaired };
  const admin = createSupabaseAdminClient();
  const roster = await listRosterForSede(admin, device.organizationId, device.restaurantId);
  const member = roster.find((p) => p.id === profileId);
  if (!member) return { error: MSG.notOnTeam };

  const desde = new Date(Date.now() - VENTANA_INTENTOS_MIN * 60_000).toISOString();
  const [{ count: fallosPersona }, { count: fallosTableta }] = await Promise.all([
    admin.from("turno_accesos").select("id", { count: "exact", head: true }).eq("profile_id", profileId).eq("ok", false).gte("created_at", desde),
    admin.from("turno_accesos").select("id", { count: "exact", head: true }).eq("device_id", device.id).eq("ok", false).gte("created_at", desde),
  ]);
  if ((fallosPersona ?? 0) >= MAX_FALLOS_PERSONA || (fallosTableta ?? 0) >= MAX_FALLOS_TABLETA) {
    return { error: `Demasiados códigos equivocados. Espera ${VENTANA_INTENTOS_MIN} minutos o entra con tu contraseña.` };
  }

  const fila = { organization_id: device.organizationId, restaurant_id: device.restaurantId ?? null, profile_id: profileId, device_id: device.id };
  const ventana = verificarCodigo(secretoCodigos(), profileId, codigo, Date.now());
  if (ventana === null) {
    await admin.from("turno_accesos").insert({ ...fila, ok: false });
    return { error: "Ese código no es. Mira el que te muestra Payo ahora (cambia cada minuto)." };
  }
  const { error: usado } = await admin.from("turno_accesos").insert({ ...fila, ok: true, ventana });
  if (usado) {
    if (/duplicate|unique|23505/i.test(`${(usado as { code?: string }).code ?? ""} ${usado.message}`)) {
      return { error: "Ese código ya se usó. Espera el siguiente en Payo." };
    }
    console.error("[entrarConCodigo] registrar", usado.message);
    return { error: MSG.generic };
  }

  try {
    await getAuth().api.entrarComoMiembro({ body: { userId: profileId }, headers: await headers() });
  } catch (e) {
    console.error("[entrarConCodigo] sesión", e);
    return { error: MSG.generic };
  }
  redirect(landingFor(member.role, true, next));
}

/**
 * Email + password (form action for `PasswordForm`). Returns the error to
 * display, or `redirect()`s on success: `next` if it is a safe relative
 * path, else the person's home (`landingFor`).
 */
export async function signInWithPassword(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const next = String(formData.get("next") ?? "");
  if (!email || !password) return { error: "Escribe tu correo y tu contraseña." };

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) {
    const kind = classify(error);
    if (kind === "invalid") return { error: MSG.wrongEmail };
    if (kind === "not_confirmed") return { error: MSG.notConfirmed };
    if (kind === "rate") return { error: MSG.rate };
    return { error: error.message };
  }

  const userId = data.user?.id;
  const [device, profile] = await Promise.all([
    getPosDeviceFromCookie(),
    userId
      ? createSupabaseAdminClient().from("profiles").select("role").eq("id", userId).maybeSingle<{ role: PersonRole | null }>()
      : Promise.resolve({ data: null }),
  ]);
  const role: PersonRole = profile.data?.role === "admin" ? "admin" : "staff";
  redirect(landingFor(role, !!device, next));
}

/** Sign out everywhere (panel «Salir»). */
export async function signOut() {
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut();
  redirect("/login");
}

/**
 * «Cambiar persona» / «Salir de la tablet»: ends only *this* session —
 * `scope: "local"` on Supabase (the default "global" would also sign the
 * owner out of their phone); on Better Auth `signOut` revokes only the
 * current session. The device pairing (its own cookie) is untouched, so on a
 * paired device the next screen is the team's tiles.
 * A form may send a `next` field (the register sends "/pos") so the next
 * person lands back where the previous one left; only safe relative paths.
 */
export async function signOutLocal(formData?: FormData): Promise<void> {
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut({ scope: "local" });
  const raw = formData?.get("next");
  const next = safeNext(typeof raw === "string" ? raw : null);
  redirect(next ? `/login?next=${encodeURIComponent(next)}` : "/login");
}
