"use client";

import * as React from "react";
import { IcoAlerta, IcoBorrar, IcoCheck } from "./icons";

export type Persona = { id: string; name: string; presente: boolean };
export type Firma = { firma: string | null; nombre: string };

const primero = (n: string) => n.trim().split(/\s+/)[0] || n;

/**
 * «¿Quién cuenta?» / «¿Quién recibe?»: a name among the people in the local
 * and their 4-number Payo code. The server answers a signature that keeps
 * the count in that person's name even if it goes out later without
 * internet. On a personal phone (`enTablet` false) it is the session's
 * person, no code.
 */
export function FirmaPaso({ titulo, ayuda, personas, enTablet, actorName, online, firmar, onFirmado }: {
  titulo: string;
  ayuda: string;
  personas: Persona[];
  enTablet: boolean;
  actorName: string;
  online: boolean;
  firmar: (profileId: string, codigo: string) => Promise<{ ok: true; firma: string; nombre: string } | { ok: false; error: string }>;
  onFirmado: (f: Firma) => void;
}) {
  const presentes = personas.filter((p) => p.presente);
  const [todos, setTodos] = React.useState(presentes.length === 0);
  const [quien, setQuien] = React.useState<Persona | null>(presentes.length === 1 ? presentes[0] : null);
  const [codigo, setCodigo] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const lista = todos ? personas : presentes;

  async function enviar(valor: string) {
    if (!quien || busy) return;
    setBusy(true);
    setError(null);
    const r = await firmar(quien.id, valor).catch(() => ({ ok: false as const, error: "Sin conexión. Intenta otra vez." }));
    setBusy(false);
    setCodigo("");
    if (!r.ok) return setError(r.error);
    onFirmado({ firma: r.firma, nombre: r.nombre });
  }
  function tecla(k: string) {
    const v = k === "⌫" ? codigo.slice(0, -1) : (codigo + k).replace(/\D/g, "").slice(0, 4);
    setCodigo(v);
    if (v.length === 4) void enviar(v);
  }

  if (!enTablet) {
    return (
      <div className="cj-card" style={{ gap: 14 }}>
        <span className="cj-lab">{titulo}</span>
        <span style={{ fontSize: 17 }}>A tu nombre: <b>{actorName}</b></span>
        <button type="button" className="cj-btn dark tall" onClick={() => onFirmado({ firma: null, nombre: actorName })}><IcoCheck size={22} w={3} />Seguir</button>
      </div>
    );
  }
  if (!online) {
    return (
      <div className="cj-card" style={{ gap: 14 }}>
        <span className="cj-lab">{titulo}</span>
        <div className="cj-warn amber"><IcoAlerta />Sin internet no se puede revisar el código. Queda a nombre de {actorName}, que está en la tablet.</div>
        <button type="button" className="cj-btn dark tall" onClick={() => onFirmado({ firma: null, nombre: actorName })}>Seguir a nombre de {primero(actorName)}</button>
      </div>
    );
  }
  return (
    <div className="cj-split" style={{ ["--cj-aside" as string]: "380px" }}>
      <section className="cj-col">
        <span className="cj-lab">{titulo}</span>
        <span className="cj-mute" style={{ fontSize: 14 }}>{ayuda}</span>
        <div className="cj-chips">
          {lista.map((p) => (
            <button key={p.id} type="button" className="cj-chip" aria-pressed={quien?.id === p.id} onClick={() => { setQuien(p); setCodigo(""); setError(null); }}>
              {p.name}
            </button>
          ))}
        </div>
        {!todos && <button type="button" className="cj-btn xs" style={{ alignSelf: "flex-start" }} onClick={() => setTodos(true)}>No estoy en la lista</button>}
        {lista.length === 0 && <div className="cj-empty">No hay nadie del equipo en esta sede.</div>}
      </section>
      <aside className="cj-aside">
        {quien ? (
          <>
            <span className="cj-lab">Código de Payo de {primero(quien.name)}</span>
            <div className="cj-slab" aria-label={`${codigo.length} de 4 números`} style={{ fontSize: 40, letterSpacing: 14, textAlign: "center" }}>
              {Array.from({ length: 4 }, (_, i) => (i < codigo.length ? "●" : "○")).join("")}
            </div>
            {error && <div role="alert" className="cj-warn red"><IcoAlerta />{error}</div>}
            <section aria-label="Teclado del código" className="cj-keypad">
              {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((k) => (
                <button key={k} type="button" className="cj-key" disabled={busy} onClick={() => tecla(k)}>{k}</button>
              ))}
              <span />
              <button type="button" className="cj-key" disabled={busy} onClick={() => tecla("0")}>0</button>
              <button type="button" className="cj-key alt" aria-label="Borrar" disabled={busy} onClick={() => tecla("⌫")}><IcoBorrar /></button>
            </section>
            <span className="cj-fine">{busy ? "Revisando…" : "Míralo en Payo, en tu celular. Cambia cada minuto."}</span>
          </>
        ) : (
          <div className="cj-info">Toca tu nombre y escribe el código que te muestra Payo.</div>
        )}
      </aside>
    </div>
  );
}
