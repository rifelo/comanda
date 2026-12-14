import { Card } from "@/components/ui";
import { BONO_ACOMPANADOS, type ResultadoBono } from "@/lib/pagos/acompanados";
import { diaLabel, pesos } from "@/lib/pagos/barista";

export type SemanaBono = { titulo: string; resultado: ResultadoBono };

const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)} %` : "—");

/** Equipo › Pagos: bono por pedidos acompañados (bebida + comida) por encima de la meta del día. */
export function BonoAcompanados({ semanas, nombres, hoy }: { semanas: SemanaBono[]; nombres: Map<string, string>; hoy: string }) {
  return (
    <section className="pt-8">
      <h2 className="m-0 text-lg font-bold">Bono por pedidos acompañados</h2>
      <p className="m-0 mt-1 text-sm text-muted">
        Pedido acompañado = bebida + algo de comer de {pesos(BONO_ACOMPANADOS.comidaMinima)} o más (el alfajor solo no cuenta). Cada día, lo que pase del{" "}
        {Math.round(BONO_ACOMPANADOS.umbral * 100)} % de los pedidos paga {pesos(BONO_ACOMPANADOS.porPedido)} por pedido, repartido entre quienes
        marcaron llegada cuando se vendió. Se paga aparte del acumulado por turnos.
      </p>
      <div className="flex flex-col gap-3 pt-3">
        {semanas.map(({ titulo, resultado }) => {
          const personas = [...resultado.porPersona].sort((a, b) => b[1] - a[1]);
          const pedidos = resultado.dias.reduce((s, d) => s + d.pedidos, 0);
          const acomp = resultado.dias.reduce((s, d) => s + d.acompanados, 0);
          return (
            <Card key={titulo} className="p-4">
              <div className="flex items-baseline gap-3">
                <p className="m-0 flex-1 font-semibold">{titulo}</p>
                <span className="text-lg font-bold tabular-nums">
                  <span className="ui-money">{pesos(resultado.total)}</span>
                </span>
              </div>
              <p className="m-0 text-sm text-muted">
                {acomp} de {pedidos} pedidos acompañados ({pct(acomp, pedidos)}) · meta {Math.round(BONO_ACOMPANADOS.umbral * 100)} %
              </p>
              {personas.length ? (
                <ul className="m-0 mt-3 p-0 list-none flex flex-wrap gap-2">
                  {personas.map(([id, monto]) => (
                    <li key={id} className="rounded-lg bg-surface-2 px-3 py-1.5 text-sm">
                      {nombres.get(id) ?? "Otra persona"} · <strong className="ui-money">{pesos(monto)}</strong>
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
                      <th className="py-1 font-medium text-right">Acompañados</th>
                      <th className="py-1 font-medium text-right">Meta</th>
                      <th className="py-1 font-medium text-right">Bono</th>
                    </tr>
                  </thead>
                  <tbody>
                    {resultado.dias.map((d) => (
                      <tr key={d.fecha} className="border-t border-line">
                        <td className="py-1.5 first-letter:uppercase">{diaLabel(d.fecha, hoy)}</td>
                        <td className="py-1.5 text-right">{d.pedidos}</td>
                        <td className="py-1.5 text-right">
                          {d.acompanados} <span className="text-muted">({pct(d.acompanados, d.pedidos)})</span>
                        </td>
                        <td className="py-1.5 text-right">{d.base}</td>
                        <td className="py-1.5 text-right">{d.bono ? <span className="ui-money">{pesos(d.bono)}</span> : "—"}</td>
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
