import { Card } from "@/components/ui";
import { COMISIONES, type ResultadoComisiones } from "@/lib/pagos/comisiones";
import { diaLabel, pesos } from "@/lib/pagos/barista";

export type SemanaComisiones = { titulo: string; resultado: ResultadoComisiones };

/** Equipo › Pagos: comisiones por torta/pastel y por vaso calificado. */
export function Comisiones({ semanas, nombres, hoy }: { semanas: SemanaComisiones[]; nombres: Map<string, string>; hoy: string }) {
  return (
    <section className="pt-8">
      <h2 className="m-0 text-lg font-bold">Comisiones</h2>
      <p className="m-0 mt-1 text-sm text-muted">
        <strong>Torta o pastel:</strong> {pesos(COMISIONES.porPedido)} por cada pedido con bebida + una torta o un pastel de pollo.{" "}
        <strong>Vaso calificado:</strong> {pesos(COMISIONES.porVaso)} por cada vaso que el cliente escanea y califica con {COMISIONES.estrellasMin} o 5
        estrellas desde su cuenta, en las {COMISIONES.horasVaso} h siguientes (uno por cliente al día). Cada comisión se reparte entre quienes marcaron
        llegada cuando se vendió. Se paga aparte del acumulado por turnos.
      </p>
      <div className="flex flex-col gap-3 pt-3">
        {semanas.map(({ titulo, resultado }) => {
          const personas = [...resultado.porPersona].sort((a, b) => b[1].total - a[1].total);
          return (
            <Card key={titulo} className="p-4">
              <div className="flex items-baseline gap-3">
                <p className="m-0 flex-1 font-semibold">{titulo}</p>
                <span className="text-lg font-bold tabular-nums">
                  <span className="ui-money">{pesos(resultado.total)}</span>
                </span>
              </div>
              {personas.length || resultado.sinAsignar ? (
                <ul className="m-0 mt-3 p-0 list-none flex flex-wrap gap-2">
                  {personas.map(([id, m]) => (
                    <li key={id} className="rounded-lg bg-surface-2 px-3 py-1.5 text-sm">
                      {nombres.get(id) ?? "Otra persona"} · <strong className="ui-money">{pesos(m.total)}</strong>
                      <span className="text-muted">
                        {" "}
                        (torta <span className="ui-money">{pesos(m.torta)}</span> · vasos <span className="ui-money">{pesos(m.vasos)}</span>)
                      </span>
                    </li>
                  ))}
                  {resultado.sinAsignar ? (
                    <li className="rounded-lg border border-line px-3 py-1.5 text-sm text-muted">
                      Sin marcar llegada · <span className="ui-money">{pesos(resultado.sinAsignar)}</span> (no se paga)
                    </li>
                  ) : null}
                </ul>
              ) : null}
              {resultado.dias.length ? (
                <table className="mt-3 w-full text-sm tabular-nums">
                  <thead>
                    <tr className="text-left text-muted">
                      <th className="py-1 font-medium">Día</th>
                      <th className="py-1 font-medium text-right">Pedidos</th>
                      <th className="py-1 font-medium text-right">Con torta o pastel</th>
                      <th className="py-1 font-medium text-right">Vasos calificados</th>
                      <th className="py-1 font-medium text-right">Comisión</th>
                    </tr>
                  </thead>
                  <tbody>
                    {resultado.dias.map((d) => (
                      <tr key={d.fecha} className="border-t border-line">
                        <td className="py-1.5 first-letter:uppercase">{diaLabel(d.fecha, hoy)}</td>
                        <td className="py-1.5 text-right">{d.pedidos}</td>
                        <td className="py-1.5 text-right">{d.conTorta}</td>
                        <td className="py-1.5 text-right">{d.vasos}</td>
                        <td className="py-1.5 text-right">{d.total ? <span className="ui-money">{pesos(d.total)}</span> : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="m-0 mt-2 text-sm text-muted">Sin ventas todavía.</p>
              )}
            </Card>
          );
        })}
      </div>
    </section>
  );
}
