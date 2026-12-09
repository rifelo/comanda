import "./login.css";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionPerson } from "@/lib/auth";
import { landingFor, safeNext } from "@/lib/auth-person";
import { getPosDeviceFromCookie } from "@/lib/pos/devices";
import { signOutLocal } from "./actions";
import { GoogleSignInButton } from "./google-signin-button";
import { PasswordForm } from "./password-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "Entrar · Comanda" };

type SP = { next?: string; error?: string; switch?: string; device?: string };

/**
 * The single login, for every person and every device.
 *   · Already signed in → straight to their landing (`landingFor`), unless
 *     `?switch=1` forces the screen (a gate found the session can't use this
 *     sede and sent it here with the reason in `?error=`).
 *   · Paired device (pos cookie) → «Turnos» (/turno/equipo): each person
 *     comes in with the 4-digit code Payo shows on their phone, nothing else.
 *   · Otherwise → Google + email/password. Names are never listed without a
 *     device cookie.
 */
export default async function LoginPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const next = safeNext(sp.next) ?? undefined;
  const forced = sp.switch === "1";
  const [device, session] = await Promise.all([getPosDeviceFromCookie(), getSessionPerson()]);

  if (session && !forced) redirect(landingFor(session.profile.role === "admin" ? "admin" : "staff", !!device, next));

  const error = sp.error ? sp.error.slice(0, 300) : null;
  const signedInAs = session ? session.profile.full_name || session.user.email || "otra cuenta" : null;

  if (device) {
    // The shop tablet / register: everybody comes in through «Turnos» with their Payo code.
    const q = new URLSearchParams();
    if (next) q.set("next", next);
    if (error) q.set("error", error);
    redirect(`/turno/equipo${q.size ? `?${q}` : ""}`);
  }

  const showPair = sp.device === "1";
  return (
    <main className="lg-app">
      <section className="lg-card narrow" aria-labelledby="lg-title">
        <div className="lg-head">
          {/* eslint-disable-next-line @next/next/no-img-element -- static brand mark, no optimisation needed */}
          <img src="/brand/payo-mark.svg" alt="" className="lg-logo" />
          <div className="lg-grow">
            <h1 id="lg-title" className="lg-h1">
              Entrar
            </h1>
            <p className="lg-sub">Con la cuenta que te dio el administrador.</p>
          </div>
        </div>
        <Notices error={error} signedInAs={signedInAs} />
        <GoogleSignInButton next={next} />
        <div className="lg-sep">o con contraseña</div>
        <PasswordForm next={next} />
        {/* Pairing is for the shop's tablet / register: hidden on phones unless asked for (?device=1). */}
        <Link href="/emparejar" className={`lg-link ${showPair ? "inline-flex" : "hidden md:inline-flex"}`}>
          ¿Es una tablet o la caja? Emparejar este dispositivo
        </Link>
      </section>
    </main>
  );
}

function Notices({ error, signedInAs }: { error: string | null; signedInAs: string | null }) {
  return (
    <>
      {error ? (
        <p role="alert" className="lg-alert">
          {error}
        </p>
      ) : null}
      {signedInAs ? (
        <div className="lg-note">
          <span className="lg-grow">
            Sesión abierta: <b>{signedInAs}</b>
          </span>
          {/* Its own form: never nested inside a login form. */}
          <form action={signOutLocal}>
            <button type="submit" className="lg-btn ghost sm">
              Cerrar sesión
            </button>
          </form>
        </div>
      ) : null}
    </>
  );
}
