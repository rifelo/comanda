"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { ChevronDown } from "lucide-react";
import { Avatar, Button, Card, EmptyState, toast } from "@/components/ui";
import { diaLabel, horaCorta, pesos } from "@/lib/pagos/barista";
import type { CuentaBarista } from "@/lib/pagos/server";
import { marcarPagado } from "./actions";

export type FilaPago = { id: string; nombre: string; cuenta: CuentaBarista };

const horas = (h: number) => `${String(h).replace(".", ",")} h`;
const diaDe = (iso: string, hoy: string) => diaLabel(new Date(new Date(iso).getTime() - 5 * 3600_000).toISOString().slice(0, 10), hoy);

export function PagosClient({ filas, hoy }: { filas: FilaPago[]; hoy: string }) {
  const router = useRouter();
  const [abierto, setAbierto] = React.useState<string | null>(null);
  const [pagando, setPagando] = React.useState<string | null>(null);

  async function pagar(f: FilaPago) {
    const monto = f.cuenta.acumulado.monto;
    if (!window.confirm(`¿Marcar como pagado ${pesos(monto)} a ${f.nombre}? Su acumulado vuelve a $0.`)) return;
    setPagando(f.id);
    const r = await marcarPagado({ profileId: f.id, esperado: monto }).catch(() => ({ ok: false as const, error: "Sin conexión." }));
    setPagando(null);
    if (!r.ok) return toast(r.error, "late");
    toast(`Pago de ${pesos(monto)} a ${f.nombre} guardado`, "ok");
    router.refresh();
  }

  if (!filas.length) return <EmptyState title="Nadie en el equipo" text="Agrega personas en Equipo › Personas." />;
  const total = filas.reduce((s, f) => s + f.cuenta.acumulado.monto, 0);

  return (
    <div className="flex flex-col gap-3 pt-4">
      <p className="m-0 text-sm text-muted">
        Por pagar en total: <strong className="text-text"><span className="ui-money">{pesos(total)}</span></strong>
      </p>
      {filas.map((f) => {
        const acc = f.cuenta.acumulado;
        const ultimo = f.cuenta.pagos[0];
        const open = abierto === f.id;
        return (
          <Card key={f.id} className="p-0 overflow-hidden">
            <div className="flex items-center gap-3 p-4">
              <Avatar name={f.nombre} />
              <button type="button" className="flex-1 min-w-0 text-left" onClick={() => setAbierto(open ? null : f.id)} aria-expanded={open}>
                <p className="m-0 font-semibold truncate">{f.nombre}</p>
                <p className="m-0 text-sm text-muted">
                  {acc.lineas.length} {acc.lineas.length === 1 ? "turno" : "turnos"} · {horas(acc.horas)}
                  {ultimo ? ` · último pago ${diaDe(ultimo.createdAt, hoy)}` : ""}
                </p>
              </button>
              <span className="text-lg font-bold tabular-nums"><span className="ui-money">{pesos(acc.monto)}</span></span>
              <button type="button" onClick={() => setAbierto(open ? null : f.id)} className="size-9 grid place-items-center rounded-lg hover:bg-surface-2" aria-label="Ver detalle">
                <ChevronDown size={18} className={open ? "rotate-180" : ""} />
              </button>
            </div>
            {open ? (
              <div className="border-t border-line">
                {acc.lineas.length ? (
                  <ul className="m-0 p-0 list-none">
                    {acc.lineas.map((l) => (
                      <li key={l.id} className="flex items-center gap-3 px-4 py-2.5 border-b border-line text-sm">
                        <span className="flex-1 first-letter:uppercase">
                          {diaLabel(l.date, hoy)} · {l.nombre} · {horaCorta(l.inicio)} – {horaCorta(l.fin)} · {horas(l.horas)}
                        </span>
                        <span className="tabular-nums"><span className="ui-money">{pesos(l.monto)}</span></span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="m-0 px-4 py-3 text-sm text-muted">Sin turnos cerrados desde el último pago.</p>
                )}
                {f.cuenta.pagos.length ? (
                  <div className="px-4 py-3 text-sm text-muted">
                    Pagos anteriores:{" "}
                    {f.cuenta.pagos
                      .slice(0, 6)
                      .map((p) => `${pesos(p.monto)} (${diaDe(p.createdAt, hoy)})`)
                      .join(" · ")}
                  </div>
                ) : null}
                <div className="flex justify-end px-4 py-3">
                  <Button onClick={() => void pagar(f)} loading={pagando === f.id} disabled={acc.lineas.length === 0}>
                    Marcar pagado {acc.monto ? pesos(acc.monto) : ""}
                  </Button>
                </div>
              </div>
            ) : null}
          </Card>
        );
      })}
    </div>
  );
}
