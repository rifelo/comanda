"use client";

import { CalendarClock, Wallet } from "lucide-react";
import { Card, EmptyState } from "@/components/ui";
import { diaLabel, horaCorta, pesos, type ProximoTurno } from "@/lib/pagos/barista";
import type { CuentaBarista } from "@/lib/pagos/server";
import { EquipoShell, type EquipoActor } from "../_components/equipo";

const fechaCorta = (iso: string, hoy: string) => diaLabel(new Date(new Date(iso).getTime() - 5 * 3600_000).toISOString().slice(0, 10), hoy);
const horas = (h: number) => `${String(h).replace(".", ",")} h`;

export function MisTurnosScreen({
  actor,
  tz,
  serverNow,
  hoy,
  proximo,
  cuenta,
}: {
  actor: EquipoActor;
  tz: string;
  serverNow: number;
  hoy: string;
  proximo: ProximoTurno | null;
  cuenta: CuentaBarista;
}) {
  const { acumulado: acc, pagos, tarifa } = cuenta;
  const ultimo = pagos[0] ?? null;
  return (
    <EquipoShell title="Mis turnos" sub={actor.name} actor={actor} tz={tz} serverNow={serverNow}>
      <div className="p-4 sm:p-7 flex flex-col gap-4 max-w-3xl w-full mx-auto">
        <div className="grid gap-4 sm:grid-cols-2">
          <Card className="p-5">
            <div className="flex items-center gap-2 text-muted text-sm font-semibold">
              <CalendarClock size={18} aria-hidden /> Tu próximo turno
            </div>
            {proximo ? (
              <>
                <p className="text-2xl font-bold mt-2 mb-0 first-letter:uppercase">{diaLabel(proximo.date, hoy)}</p>
                <p className="m-0 mt-1">
                  <strong>{proximo.nombre}</strong> · {horaCorta(proximo.inicio)} – {horaCorta(proximo.fin)}
                </p>
              </>
            ) : (
              <p className="m-0 mt-2 text-muted">Todavía no tienes turnos asignados en el horario. Pregúntale al administrador.</p>
            )}
          </Card>
          <Card className="p-5">
            <div className="flex items-center gap-2 text-muted text-sm font-semibold">
              <Wallet size={18} aria-hidden /> Acumulado por pagar
            </div>
            <p className="text-3xl font-bold mt-2 mb-0 tabular-nums"><span className="ui-money">{pesos(acc.monto)}</span></p>
            <p className="m-0 mt-1 text-sm text-muted">
              {acc.lineas.length} {acc.lineas.length === 1 ? "turno" : "turnos"} · {horas(acc.horas)} × <span className="ui-money">{pesos(tarifa)}</span> la hora
            </p>
            <p className="m-0 mt-1 text-xs text-muted">{ultimo ? `Último pago: ${pesos(ultimo.monto)} · ${fechaCorta(ultimo.createdAt, hoy)}` : "Cuenta desde el 2 de diciembre."}</p>
          </Card>
        </div>

        <Card className="p-0 overflow-hidden">
          <div className="px-5 py-3 border-b border-line font-semibold">Turnos sin pagar</div>
          {acc.lineas.length ? (
            <ul className="m-0 p-0 list-none">
              {acc.lineas.map((l) => (
                <li key={l.id} className="flex items-center gap-3 px-5 py-3 border-b border-line last:border-b-0">
                  <div className="flex-1 min-w-0">
                    <p className="m-0 font-semibold first-letter:uppercase">{diaLabel(l.date, hoy)}</p>
                    <p className="m-0 text-sm text-muted">
                      {l.nombre} · {horaCorta(l.inicio)} – {horaCorta(l.fin)} · {horas(l.horas)}
                    </p>
                  </div>
                  <span className="font-semibold tabular-nums"><span className="ui-money">{pesos(l.monto)}</span></span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="p-5">
              <EmptyState title="Aún no hay turnos" text="Cada turno que entregas con «Entregar el turno» suma aquí sus horas." />
            </div>
          )}
        </Card>

        {pagos.length ? (
          <Card className="p-0 overflow-hidden">
            <div className="px-5 py-3 border-b border-line font-semibold">Pagos recibidos</div>
            <ul className="m-0 p-0 list-none">
              {pagos.slice(0, 12).map((p) => (
                <li key={p.id} className="flex items-center gap-3 px-5 py-3 border-b border-line last:border-b-0">
                  <div className="flex-1 min-w-0">
                    <p className="m-0 font-semibold first-letter:uppercase">{fechaCorta(p.createdAt, hoy)}</p>
                    <p className="m-0 text-sm text-muted">
                      {p.turnos} {p.turnos === 1 ? "turno" : "turnos"} · {horas(p.horas)}
                    </p>
                  </div>
                  <span className="font-semibold tabular-nums"><span className="ui-money">{pesos(p.monto)}</span></span>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}

        <p className="text-xs text-muted text-center m-0">
          Solo cuentan los turnos que entregas tú con «Entregar el turno». Cada uno paga las horas del turno en el horario.
        </p>
      </div>
    </EquipoShell>
  );
}
