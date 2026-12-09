"use server";

import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getPosDeviceFromCookie } from "@/lib/pos/devices";
import { landingFor, safeNext, type PersonRole } from "@/lib/auth-person";

/**
 * The single login (/login) off the shop tablet: `signInWithPassword`
 * (email + password, through the auth provider's own check). Paired devices
 * never come here: they use «Turnos» with the Payo code (app/turno/equipo).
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
