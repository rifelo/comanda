import { Card } from "@/components/ui";
import { COMISIONES, parteDelEquipo, type ResultadoComisiones } from "@/lib/pagos/comisiones";
import { diaLabel, pesos } from "@/lib/pagos/barista";

/** `equipo` = profile ids with paid turnos that week (they share the pool). */
export type SemanaComisiones = { titulo: string; resultado: ResultadoComisiones; equipo: string[] };

/** Equipo › Pagos: weekly team commission pool (torta/pastel + vasos calificados), split equally. */
export function Comisiones({ semanas, nombres, hoy }: { semanas: SemanaComisiones[]; nombres: Map<string, string>; hoy: string }) {
  return (
    <section className="pt-8">
      <h2 className="m-0 text-lg font-bold">Comisiones</h2>
      <p className="m-0 mt-1 text-sm text-muted">
        <strong>Torta o pastel:</strong> {pesos(COMISIONES.porPedido)} por cada pedido con bebida + una torta o un pastel de pollo.{" "}
        <strong>Vaso calificado:</strong> {pesos(COMISIONES.porVaso)} por cada vaso que el cliente escanea y califica con {COMISIONES.estrellasMin} o 5
        estrellas desde su cuenta, en las {COMISIONES.horasVaso} h siguientes (uno por cliente al día). Todo va a una bolsa del equipo que, al final de
        la semana, se reparte en partes iguales entre quienes trabajaron turnos y se suma al comprobante del lunes.
      </p>
      <div className="flex flex-col gap-3 pt-3">
        {semanas.map(({ titulo, resultado, equipo }) => {
          const parte = parteDelEquipo(resultado.total, equipo.length);
          const personas = equipo.map((id) => nombres.get(id) ?? "Otra persona").sort((a, b) => a.localeCompare(b, "es"));
          return (
            <Card key={titulo} className="p-4">
              <div className="flex items-baseline gap-3">
                <p className="m-0 flex-1 font-semibold">{titulo}</p>
                <span className="text-lg font-bold tabular-nums">
                  <span className="ui-money">{pesos(resultado.total)}</span>
                </span>
              </div>
              <p className="m-0 text-sm text-muted">
                Torta o pastel <span className="ui-money">{pesos(resultado.torta)}</span> · vasos <span className="ui-money">{pesos(resultado.vasos)}</span>
              </p>
              {equipo.length ? (
                <p className="m-0 mt-2 text-sm">
                  {personas.join(", ")} · <strong className="ui-money">{pesos(parte)}</strong> c/u ({pesos(resultado.total)} ÷ {equipo.length})
                </p>
              ) : (
                <p className="m-0 mt-2 text-sm text-muted">Nadie ha entregado turnos esta semana todavía.</p>
              )}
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
