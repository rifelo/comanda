import type { TicketDoc, TicketLine } from "./ticket";

/**
 * What changed for the bar between two versions of an order, so an edited one
 * prints a new comanda that says it («+ 1× Latte frío», «− 1× Tinto»). Pure.
 */
export interface VersionComanda {
  lines: TicketLine[];
  orderType?: TicketDoc["orderType"];
  sinGluten?: boolean;
  note?: string;
}

const TIPO = { aqui: "Ahora es PARA TOMAR AQUÍ", llevar: "Ahora es PARA LLEVAR", domicilio: "Ahora es DOMICILIO" } as const;
/** Same product with the same options; whose it is doesn't change how it is made. */
const clave = (l: TicketLine) => JSON.stringify([l.sku ?? l.name, [...l.mods].sort()]);

export function cambiosComanda(
  antes: VersionComanda,
  ahora: VersionComanda,
  /** Is there a prepared drink among these lines? (lib/printer/tickets comandaHace) */
  hayBebida: (lines: TicketLine[]) => boolean,
): string[] {
  const delta = new Map<string, { line: TicketLine; n: number }>();
  const suma = (lines: TicketLine[], signo: 1 | -1) => {
    for (const l of lines) {
      const k = clave(l);
      const d = delta.get(k) ?? { line: l, n: 0 };
      d.n += signo * l.qty;
      delta.set(k, d);
    }
  };
  suma(antes.lines, -1);
  suma(ahora.lines, 1);
  const lineas = [...delta.values()].filter((d) => d.n !== 0);
  // What is added first: it is what the bar has to make.
  lineas.sort((a, b) => Number(b.n > 0) - Number(a.n > 0));

  const otros: string[] = [];
  if (antes.orderType !== ahora.orderType && ahora.orderType) otros.push(TIPO[ahora.orderType]);
  if (!!antes.sinGluten !== !!ahora.sinGluten) otros.push(ahora.sinGluten ? "Ahora es SIN GLUTEN" : "Ya no es sin gluten");
  const nota = (ahora.note ?? "").trim();
  if ((antes.note ?? "").trim() !== nota) otros.push(nota ? "Cambió la nota" : "Se quitó la nota");

  // Food and bottles don't go to the bar: a change only in them prints nothing.
  const toca = hayBebida(lineas.map((d) => d.line)) || (otros.length > 0 && hayBebida(ahora.lines));
  if (!toca) return [];
  return [
    ...lineas.map(({ line, n }) => `${n > 0 ? "+" : "−"} ${Math.abs(n)}× ${line.name}${line.mods.length ? ` · ${line.mods.join(", ")}` : ""}`),
    ...otros,
  ].map((t) => (t.length > 200 ? `${t.slice(0, 199)}…` : t)).slice(0, 40);
}
