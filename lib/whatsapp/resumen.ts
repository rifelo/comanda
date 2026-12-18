import type { PosCatalog } from "@/lib/pos/types";
import type { PricedItem } from "@/lib/pos/lineas";
import { pesosCop } from "./flujo";

/**
 * The order receipt the customer gets right after the agent creates (or
 * changes) a WhatsApp order. Built by the system from the validated lines, so
 * prices and format are always right (owner, 18-dic):
 *
 *   *Laura, tu pedido es:*
 *
 *   1 Chai latte frío 12 oz, leche entera — $9.000
 *
 *   *Total: $9.000*
 *   Te lo llevamos a la Portería de urgencias…
 */

/** Groups that only change the price: they say nothing about the drink. */
const SIN_DETALLE = /precio especial|caf[eé] de la ma[nñ]ana/i;

/** «Entera» in «Leche» → «leche entera»; «Vainilla» in «Sabor extra» → «con vainilla»; «16 oz» stays. */
function detalleOpcion(grupo: string, opcion: string): string | null {
  if (SIN_DETALLE.test(grupo)) return null;
  const o = /\d/.test(opcion) ? opcion : opcion.toLowerCase();
  if (/^leche$/i.test(grupo.trim())) return `leche ${o}`;
  if (/^sabor extra/i.test(grupo.trim())) return `con ${o}`;
  return o;
}

export type LineaResumen = { cantidad: number; nombre: string; detalle: string[]; para: string | null; total: number };

/** The validated lines as the receipt shows them. */
export function lineasResumen(catalog: PosCatalog, items: PricedItem[]): LineaResumen[] {
  return [...items]
    .sort((a, b) => a.position - b.position)
    .map((it) => {
      const detalle: string[] = [];
      for (const [gid, sel] of Object.entries(it.line.mods ?? {})) {
        const grupo = catalog.modGroups[gid]?.name ?? "";
        for (const op of Array.isArray(sel) ? sel : sel ? [sel] : []) {
          const d = detalleOpcion(grupo, op);
          if (d) detalle.push(d);
        }
      }
      // The size first, as the owner writes it: «12 oz, leche entera».
      detalle.sort((x, y) => Number(/\boz\b/i.test(y)) - Number(/\boz\b/i.test(x)));
      return { cantidad: it.line.qty, nombre: it.name, detalle, para: it.line.customer?.trim() || null, total: it.unit * it.line.qty };
    });
}

export type EntregaResumen =
  | { tipo: "llevar" }
  | { tipo: "cercano"; punto: string }
  | { tipo: "domicilio"; direccion: string; recibe: string | null; telefono: string | null };

/** The first word of a name, or a title kept whole («Doc. Bibiana»). */
function trato(nombre: string | null): string | null {
  const t = (nombre ?? "").trim();
  if (!t) return null;
  const n = /^(doc|dr|dra|don|doña|profe|seño)\.?\s/i.test(t) ? t : (t.split(/\s+/)[0] ?? "");
  return /^\p{L}/u.test(n) ? n : null;
}

/** The receipt, one WhatsApp message (blank lines inside on purpose: enBurbujas keeps it whole). */
export function resumenPedido(a: {
  nombre: string | null;
  lineas: LineaResumen[];
  total: number;
  entrega: EntregaResumen;
  efectivo: boolean;
  /** «Así quedó tu pedido» after a change. */
  cambio?: boolean;
}): string {
  const quien = trato(a.nombre);
  const encabezado = `*${quien ? `${quien}, ` : ""}${a.cambio ? (quien ? "así quedó tu pedido:" : "Así quedó tu pedido:") : quien ? "tu pedido es:" : "Tu pedido es:"}*`;
  // One cup for the customer alone: no «(para …)». Several cups: every name, so nobody is missing.
  const nombres = new Set(a.lineas.map((l) => (l.para ?? "").toLowerCase()).filter(Boolean));
  const soloSuyo = nombres.size <= 1 && (!nombres.size || nombres.has((a.nombre ?? "").trim().toLowerCase()));
  const lineas = a.lineas.map((l) => {
    const detalle = l.detalle.length ? ` ${l.detalle.join(", ")}` : "";
    const para = l.para && !soloSuyo ? ` (para ${l.para})` : "";
    return `${l.cantidad} ${l.nombre}${detalle}${para} — ${pesosCop(l.total)}`;
  });
  const e = a.entrega;
  const entrega =
    e.tipo === "llevar"
      ? "Lo recoges en el café"
      : e.tipo === "cercano"
        ? `Te lo llevamos a ${e.punto}`
        : `Te lo llevamos a ${e.direccion}${e.recibe ? `, recibe ${e.recibe}` : ""}${e.telefono ? `, tel. ${e.telefono}` : ""} · domicilio gratis`;
  const pie = [`*Total: ${pesosCop(a.total)}*`, entrega, ...(a.efectivo ? ["Pagas en efectivo al recibir"] : [])];
  return [encabezado, "", ...lineas, "", ...pie].join("\n");
}

/** Our receipt's heading: the bubble splitter keeps it with its lines and total. */
export const ES_ENCABEZADO_RESUMEN = /^\*?[^\n*]{0,40}(?:tu pedido es|as[ií] qued[oó] tu pedido):\*?\s*$/iu;

/** The receipt for an order the agent just created or changed (shared by atender and the evals). */
export function resumenDePedido(
  catalog: PosCatalog,
  items: PricedItem[],
  total: number,
  pedido: { tipo: "llevar" | "cercano" | "domicilio"; direccion?: string | null; nombre: string; telefono?: string | null },
  nombre: string | null,
  efectivo: boolean,
  cambio: boolean,
): string {
  const entrega: EntregaResumen =
    pedido.tipo === "llevar"
      ? { tipo: "llevar" }
      : pedido.tipo === "cercano"
        ? { tipo: "cercano", punto: (pedido.direccion ?? "").trim() }
        : { tipo: "domicilio", direccion: (pedido.direccion ?? "").trim(), recibe: pedido.nombre.trim() || null, telefono: (pedido.telefono ?? "").trim() || null };
  return resumenPedido({ nombre, lineas: lineasResumen(catalog, items), total, entrega, efectivo, cambio });
}
