"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { FileText, Trash2 } from "lucide-react";
import { Button, Card, toast } from "@/components/ui";
import { pesos } from "@/lib/pagos/barista";
import type { Adelanto, Comprobante } from "@/lib/pagos/comprobantes";
import { generarSemana, guardarAdelanto, quitarAdelanto } from "./actions";

export type SemanaComprobantes = { lunes: string; texto: string; comprobantes: Comprobante[] };

const horas = (h: number) => `${String(h).replace(".", ",")} h`;

/**
 * Equipo › Pagos, below the running totals: the weekly receipts (PDF per
 * barista, made every Monday 6 a. m. for the week before) and the advances
 * that will be deducted from the next one.
 */
export function ComprobantesAdmin({
  semanas,
  adelantos,
  personas,
  hoy,
  semanaPasada,
  semanaPasadaTxt,
}: {
  semanas: SemanaComprobantes[];
  adelantos: Adelanto[];
  personas: { id: string; nombre: string }[];
  hoy: string;
  semanaPasada: string;
  semanaPasadaTxt: string;
}) {
  const router = useRouter();
  const [ocupado, setOcupado] = React.useState(false);
  const [persona, setPersona] = React.useState("");
  const [monto, setMonto] = React.useState("");
  const [concepto, setConcepto] = React.useState("");
  const [fecha, setFecha] = React.useState(hoy);

  async function generar(semana: string, rehacer: boolean) {
    if (rehacer && !window.confirm("¿Rehacer los comprobantes de esa semana con los turnos y adelantos de ahora?")) return;
    setOcupado(true);
    const r = await generarSemana({ semana, rehacer }).catch(() => ({ ok: false as const, error: "Sin conexión." }));
    setOcupado(false);
    if (!r.ok) return toast(r.error, "late");
    toast(r.generados ? `${r.generados} comprobantes listos` : r.omitidos ? "Ya estaban hechos" : "Nadie entregó turnos esa semana", r.generados ? "ok" : "neutral");
    router.refresh();
  }

  async function agregar(e: React.FormEvent) {
    e.preventDefault();
    const n = Number(monto.replace(/\D/g, ""));
    if (!persona || !n) return toast("Elige la persona y escribe el monto.", "late");
    setOcupado(true);
    const r = await guardarAdelanto({ profileId: persona, monto: n, concepto: concepto.trim() || "Adelanto de nómina", fecha }).catch(() => ({ ok: false as const, error: "Sin conexión." }));
    setOcupado(false);
    if (!r.ok) return toast(r.error, "late");
    toast("Adelanto guardado: se descuenta del próximo comprobante", "ok");
    setMonto("");
    setConcepto("");
    router.refresh();
  }

  async function quitar(a: Adelanto) {
    if (!window.confirm(`¿Quitar el adelanto de ${pesos(a.monto)} a ${a.persona}?`)) return;
    const r = await quitarAdelanto(a.id).catch(() => ({ ok: false }));
    if (!r.ok) return toast("No se pudo quitar.", "late");
    router.refresh();
  }

  const yaPasada = semanas.some((s) => s.lunes === semanaPasada);
  const campo = "h-10 rounded-lg border border-border bg-surface px-3 text-sm";

  return (
    <div className="flex flex-col gap-6 pt-8">
      <section className="flex flex-col gap-3">
        <div className="flex items-end justify-between gap-3 flex-wrap">
          <div>
            <h2 className="m-0 text-lg font-semibold">Comprobantes semanales</h2>
            <p className="m-0 text-sm text-muted">Cada lunes a las 6:00 a. m. sale un PDF por barista con los turnos que entregó la semana anterior, menos los adelantos. También los ven en Payo.</p>
          </div>
          {!yaPasada && (
            <Button variant="ghost" disabled={ocupado} onClick={() => void generar(semanaPasada, false)}>
              Generar semana del {semanaPasadaTxt}
            </Button>
          )}
        </div>
        {semanas.length === 0 ? (
          <p className="m-0 text-sm text-muted">Todavía no hay comprobantes.</p>
        ) : (
          semanas.map((s) => (
            <Card key={s.lunes} className="p-0 overflow-hidden">
              <div className="flex items-center justify-between gap-3 px-4 pt-3.5 pb-2">
                <p className="m-0 font-semibold">Semana del {s.texto}</p>
                <div className="flex items-center gap-3">
                  <span className="text-sm text-muted">
                    Total <strong className="text-text tabular-nums"><span className="ui-money">{pesos(s.comprobantes.reduce((t, c) => t + c.neto, 0))}</span></strong>
                  </span>
                  <button type="button" className="text-sm underline text-muted disabled:opacity-40" disabled={ocupado} onClick={() => void generar(s.lunes, true)}>
                    Rehacer
                  </button>
                </div>
              </div>
              {s.comprobantes.map((c) => (
                <div key={c.id} className="flex items-center gap-3 px-4 py-2.5 border-t border-border">
                  <FileText size={18} className="shrink-0 text-muted" />
                  <div className="flex-1 min-w-0">
                    <p className="m-0 text-sm font-medium truncate">{c.persona}</p>
                    <p className="m-0 text-xs text-muted">
                      {c.turnos} {c.turnos === 1 ? "turno" : "turnos"} · {horas(c.horas)}
                      {c.adelantos ? ` · ${pesos(c.bruto)} − ${pesos(c.adelantos)} adelanto` : ""}
                      {c.visto ? " · lo vio" : ""}
                    </p>
                  </div>
                  <span className="font-bold tabular-nums"><span className="ui-money">{pesos(c.neto)}</span></span>
                  <a href={`/api/pagos/comprobante/${c.id}`} target="_blank" rel="noopener" className="text-sm font-semibold underline">
                    PDF
                  </a>
                </div>
              ))}
            </Card>
          ))
        )}
      </section>

      <section className="flex flex-col gap-3">
        <div>
          <h2 className="m-0 text-lg font-semibold">Adelantos</h2>
          <p className="m-0 text-sm text-muted">Plata que ya le diste a alguien: se resta en su próximo comprobante. También puedes decírselo a Payo («le di 50 mil a Estiben»).</p>
        </div>
        <form onSubmit={(e) => void agregar(e)} className="flex flex-wrap gap-2 items-end">
          <select className={campo} value={persona} onChange={(e) => setPersona(e.target.value)} aria-label="Persona">
            <option value="">Persona…</option>
            {personas.map((p) => (
              <option key={p.id} value={p.id}>
                {p.nombre}
              </option>
            ))}
          </select>
          <input className={`${campo} w-32`} inputMode="numeric" placeholder="Monto" value={monto} onChange={(e) => setMonto(e.target.value)} aria-label="Monto" />
          <input className={`${campo} flex-1 min-w-40`} placeholder="Adelanto de nómina" value={concepto} onChange={(e) => setConcepto(e.target.value)} aria-label="Concepto" maxLength={80} />
          <input className={campo} type="date" value={fecha} onChange={(e) => setFecha(e.target.value)} aria-label="Fecha" />
          <Button type="submit" disabled={ocupado}>
            Guardar
          </Button>
        </form>
        {adelantos.length > 0 && (
          <Card className="p-0 overflow-hidden">
            {adelantos.map((a) => (
              <div key={a.id} className="flex items-center gap-3 px-4 py-2.5 border-t border-border first:border-t-0">
                <div className="flex-1 min-w-0">
                  <p className="m-0 text-sm font-medium">{a.persona}</p>
                  <p className="m-0 text-xs text-muted">
                    {a.concepto} · {a.fecha} · por descontar
                  </p>
                </div>
                <span className="font-bold tabular-nums text-late">−<span className="ui-money">{pesos(a.monto)}</span></span>
                <button type="button" onClick={() => void quitar(a)} className="size-9 grid place-items-center rounded-lg hover:bg-surface-2" aria-label="Quitar adelanto">
                  <Trash2 size={16} />
                </button>
              </div>
            ))}
          </Card>
        )}
      </section>
    </div>
  );
}
