"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Keypad, Pill, Sheet, toast } from "@/components/ui";
import type { FilaEquipo } from "@/lib/turno/llegada";
import { llegadaEnTablet, salidaEnTablet } from "../actions";

type Pedido = { fila: FilaEquipo; tipo: "llegada" | "salida" };

/**
 * «Equipo de hoy» on the shop tablet: who is scheduled, who already arrived.
 * «Llegué» / «Me voy» ask for the 4 numbers Payo shows on that person's phone,
 * so the barista and the auxiliar each start (and the auxiliar hands over) their
 * own turno without taking the tablet from whoever is using it.
 */
export function EquipoHoy({ filas }: { filas: FilaEquipo[] }) {
  const router = useRouter();
  const [pedido, setPedido] = React.useState<Pedido | null>(null);
  const [codigo, setCodigo] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [enviando, setEnviando] = React.useState(false);

  if (!filas.length) return null;

  function abrir(p: Pedido) {
    setPedido(p);
    setCodigo("");
    setError(null);
  }

  async function enviar(valor: string) {
    if (!pedido || valor.length !== 4 || enviando) return;
    setEnviando(true);
    setError(null);
    const r =
      pedido.tipo === "llegada"
        ? await llegadaEnTablet({ profile_id: pedido.fila.personaId, codigo: valor })
        : await salidaEnTablet({ profile_id: pedido.fila.personaId, codigo: valor, shift_instance_id: pedido.fila.instanceId });
    setEnviando(false);
    if (!r.ok) {
      setError(r.error);
      setCodigo("");
      return;
    }
    setPedido(null);
    toast(r.mensaje, "ok", 4000);
    // A full navigation: the session may have changed to this person.
    if (r.ir) window.location.assign(r.ir);
    else router.refresh();
  }

  function tecla(k: string) {
    const v = k === "⌫" ? codigo.slice(0, -1) : (codigo + k).replace(/\D/g, "").slice(0, 4);
    setCodigo(v);
    if (v.length === 4) void enviar(v);
  }

  const nombre = pedido?.fila.persona?.split(" ")[0] ?? "";
  return (
    <Card aria-labelledby="equipo-hoy">
      <span id="equipo-hoy" className="ui-label">
        Equipo de hoy
      </span>
      <ul className="m-0 p-0 list-none flex flex-col divide-y divide-line">
        {filas.map((f) => (
          <li key={f.instanceId} className="py-2.5 flex items-center gap-3">
            <div className="flex-1 min-w-0">
              <p className="m-0 text-[16px] font-semibold truncate">{f.persona?.split(" ")[0] ?? "Sin persona"}</p>
              <p className="m-0 text-[13px] text-muted truncate">
                {f.turno} · {f.horario}
              </p>
            </div>
            {f.cerrado ? (
              <Pill tone="ok">Entregó</Pill>
            ) : f.llego ? (
              f.abierto ? (
                <Button variant="ghost" size="sm" onClick={() => abrir({ fila: f, tipo: "salida" })}>
                  Me voy
                </Button>
              ) : f.auxiliar ? (
                <Pill tone="ok">Llegó {f.llego}</Pill>
              ) : (
                // Arrived while the turno before still held the drawer (relevo).
                <Button variant="primary" size="sm" onClick={() => abrir({ fila: f, tipo: "llegada" })}>
                  Abrir turno
                </Button>
              )
            ) : (
              <Button variant="primary" size="sm" onClick={() => abrir({ fila: f, tipo: "llegada" })}>
                Llegué
              </Button>
            )}
          </li>
        ))}
      </ul>

      <Sheet
        open={!!pedido}
        onClose={() => setPedido(null)}
        side="center"
        title={pedido?.tipo === "salida" ? `${nombre}, entrega tu turno` : `Hola, ${nombre}`}
      >
        <div className="flex flex-col gap-4">
          <p className="m-0 text-[15px]">
            Escribe los 4 números que te muestra Payo en tu celular{pedido ? ` (${pedido.fila.turno})` : ""}.
          </p>
          <p
            className="m-0 text-center tabular-nums text-[40px] leading-[48px] tracking-[0.4em]"
            style={{ fontFamily: "var(--font-slab), 'Arial Black', sans-serif" }}
            aria-live="polite"
            aria-label={`${codigo.length} de 4 números`}
          >
            {codigo.padEnd(4, "·")}
          </p>
          {error ? (
            <p role="alert" className="m-0 text-[14px] text-late">
              {error}
            </p>
          ) : null}
          <Keypad keys={["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "⌫"]} onKey={(k) => k && tecla(k)} />
          {enviando ? <p className="m-0 text-center text-[14px] text-muted">Revisando…</p> : null}
        </div>
      </Sheet>
    </Card>
  );
}
