"use client";

import * as React from "react";
import { entrarConCodigo, signInAsMember } from "./actions";
import { GoogleSignInButton } from "./google-signin-button";
import { PasswordForm } from "./password-form";

export type RosterTile = { id: string; name: string; initials: string };

/**
 * «¿Quién eres?» — the login on a paired device (tablet / register). The
 * device already fixed the sede; the person taps their tile and types the
 * 4-digit code Payo shows on their phone («Llegué», lib/payo/codigo.ts) —
 * it goes in by itself at the 4th digit. «Usar contraseña» keeps the old
 * way; «Otra cuenta» falls back to email + password for anyone not on the
 * roster (or a Google account with a password).
 */
export function TeamLogin({ roster, next }: { roster: RosterTile[]; next?: string }) {
  const [state, action, pending] = React.useActionState(signInAsMember, null);
  const [codigo, setCodigo] = React.useState("");
  const [stateCod, actionCod, pendingCod] = React.useActionState(async (prev: Awaited<ReturnType<typeof entrarConCodigo>>, fd: FormData) => {
    const r = await entrarConCodigo(prev, fd);
    // A wrong code clears the field so the next try starts clean.
    if (r?.error) setCodigo("");
    return r;
  }, null);
  const [modo, setModo] = React.useState<"codigo" | "clave">("codigo");
  const codRef = React.useRef<HTMLInputElement>(null);
  const formCodRef = React.useRef<HTMLFormElement>(null);
  const [picked, setPicked] = React.useState<string | null>(roster.length === 1 ? roster[0].id : null);
  const [other, setOther] = React.useState(roster.length === 0);
  const pwRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (stateCod?.error) codRef.current?.focus();
  }, [stateCod]);

  function pick(id: string) {
    setPicked(id);
    setCodigo("");
    // Next thing they do is type the code (or the password).
    window.requestAnimationFrame(() => (modo === "codigo" ? codRef.current : pwRef.current)?.focus());
  }

  if (other) {
    return (
      <div className="flex flex-col gap-5">
        <PasswordForm next={next} autoFocus={roster.length > 0} />
        <div className="lg-sep">o</div>
        <GoogleSignInButton next={next} />
        {roster.length > 0 ? (
          <button type="button" className="lg-link inline-flex" onClick={() => setOther(false)}>
            ← Volver a las personas
          </button>
        ) : null}
      </div>
    );
  }

  function escribir(v: string) {
    const limpio = v.replace(/\D/g, "").slice(0, 4);
    setCodigo(limpio);
    if (limpio.length === 4 && picked) window.requestAnimationFrame(() => formCodRef.current?.requestSubmit());
  }

  const labels = tileLabels(roster);
  const pickedName = picked ? labels.get(picked) : undefined;
  return (
    <div className="flex flex-col gap-5">
      <form ref={formCodRef} action={modo === "codigo" ? actionCod : action} className="flex flex-col gap-5">
        <div className="lg-people" role="group" aria-label="Elige tu nombre">
          {roster.map((p) => (
            <button
              key={p.id}
              type="button"
              className="lg-person"
              aria-pressed={picked === p.id}
              onClick={() => pick(p.id)}
            >
              <span className="lg-avatar" aria-hidden>
                {p.initials}
              </span>
              <span className="lg-name">{labels.get(p.id)}</span>
            </button>
          ))}
        </div>
        {picked ? <input type="hidden" name="profileId" value={picked} /> : null}
        {next ? <input type="hidden" name="next" value={next} /> : null}
        {modo === "codigo" ? (
          <>
            <label className="lg-fieldset">
              <span className="lg-label">{pickedName ? `Código de Payo de ${pickedName}` : "Código de Payo"}</span>
              <input
                ref={codRef}
                name="codigo"
                value={codigo}
                onChange={(e) => escribir(e.target.value)}
                inputMode="numeric"
                pattern="[0-9]{4}"
                maxLength={4}
                autoComplete="one-time-code"
                required
                placeholder="····"
                className="lg-field lg-codigo"
                aria-invalid={stateCod?.error ? true : undefined}
              />
              <span className="lg-hint">Ábrelo en Payo en tu celular: son 4 números que cambian cada minuto.</span>
            </label>
            {stateCod?.error ? (
              <p role="alert" className="lg-alert">
                {stateCod.error}
              </p>
            ) : null}
            <button type="submit" className="lg-btn lg" disabled={!picked || codigo.length !== 4 || pendingCod}>
              {pendingCod ? "Entrando…" : "Llegué"}
            </button>
          </>
        ) : (
          <>
          <label className="lg-fieldset">
            <span className="lg-label">{pickedName ? `Contraseña de ${pickedName}` : "Contraseña"}</span>
            <input
              ref={pwRef}
              name="password"
              type="password"
              required
              autoComplete="current-password"
              className="lg-field"
              aria-invalid={state?.error ? true : undefined}
            />
          </label>
          {state?.error ? (
            <p role="alert" className="lg-alert">
              {state.error}
            </p>
          ) : null}
            <button type="submit" className="lg-btn lg" disabled={!picked || pending}>
              {pending ? "Entrando…" : "Entrar"}
            </button>
          </>
        )}
      </form>
      <button type="button" className="lg-link inline-flex" onClick={() => setModo(modo === "codigo" ? "clave" : "codigo")}>
        {modo === "codigo" ? "Usar contraseña" : "Usar el código de Payo"}
      </button>
      <GoogleSignInButton next={next} />
      <button type="button" className="lg-link inline-flex" onClick={() => setOther(true)}>
        Otra cuenta
      </button>
    </div>
  );
}

/** «Pipe Cipagauta» → «Pipe»; tiles are small and first names are how the team calls each other. */
function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}

/** First name, or «Jesus R.» when two people share it. */
function tileLabels(roster: RosterTile[]): Map<string, string> {
  const count = new Map<string, number>();
  for (const p of roster) count.set(firstName(p.name).toLowerCase(), (count.get(firstName(p.name).toLowerCase()) ?? 0) + 1);
  return new Map(
    roster.map((p) => {
      const first = firstName(p.name);
      if ((count.get(first.toLowerCase()) ?? 0) < 2) return [p.id, first];
      const second = p.name.trim().split(/\s+/)[1];
      return [p.id, second ? `${first} ${second[0].toUpperCase()}.` : p.name];
    }),
  );
}
