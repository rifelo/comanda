/**
 * Comisiones del equipo (pagadas aparte del acumulado por turnos):
 *  - Torta o pastel: every paid order with a drink AND a torta or a pastel de
 *    pollo pays `porPedido`, from the first one.
 *  - Vaso calificado: every cup QR rated `estrellasMin`+ stars by an identified
 *    customer within `horasVaso` of the sale pays `porVaso`; one cup per
 *    customer per day, so nobody inflates it with a friend's phone.
 * Everything goes into one weekly team pool (Monday → Sunday) that is split
 * in equal parts among everyone who has a pay receipt that week, and is
 * added to that receipt (lib/pagos/comprobantes.ts).
 */

export const COMISIONES = { porPedido: 500, porVaso: 300, estrellasMin: 4, horasVaso: 24 } as const;

const BEBIDA = new Set(["bebida", "caliente", "frío", "frio", "jugos", "envasadas", "kombucha"]);

/** One product sold (combos already expanded): its name and category label. */
export type LineaComision = { nombre: string; cat: string | null };
/** One line of the order as sold (a product or a combo), for the breakdown. */
export type ItemComision = { nombre: string; qty: number; tipo: "torta" | "bebida" | null };
export type PedidoComision = { id: string; at: string; fecha: string; lineas: LineaComision[]; folio?: string | null; items?: ItemComision[] };
/** A cup QR of a paid order: when its order was sold and how it was rated. */
export type VasoComision = { ordenAt: string; fecha: string; usadaAt: string | null; estrellas: number | null; clienteId: string | null; ordenId?: string; folio?: string | null };

export type DiaComision = { fecha: string; pedidos: number; conTorta: number; vasos: number; total: number };
/** What earned the pool: each order with torta/pastel and each counted cup. */
export type DetalleComisiones = {
  pedidos: Array<{ id: string; folio: string | null; at: string; fecha: string; productos: string[]; items: ItemComision[]; monto: number }>;
  vasos: Array<{ ordenId: string | null; folio: string | null; usadaAt: string; fecha: string; estrellas: number; monto: number }>;
};
export type ResultadoComisiones = { dias: DiaComision[]; torta: number; vasos: number; total: number; detalle?: DetalleComisiones };

const norm = (s: string | null) => (s ?? "").trim().toLowerCase();

/** Torta (any) or pastel de pollo. */
export const esTortaOPastel = (nombre: string) => {
  const n = norm(nombre);
  return n.startsWith("torta") || n.startsWith("pastel de pollo");
};

/** What part of the order earned it: the torta/pastel or the drink. */
export const tipoLinea = (l: LineaComision): ItemComision["tipo"] =>
  esTortaOPastel(l.nombre) ? "torta" : BEBIDA.has(norm(l.cat)) ? "bebida" : null;

/** Breakdown items when the order's own lines aren't known: one per product. */
const itemsDeLineas = (lineas: LineaComision[]): ItemComision[] => lineas.map((l) => ({ nombre: l.nombre, qty: 1, tipo: tipoLinea(l) }));

export function llevaTortaOPastel(lineas: LineaComision[]): boolean {
  return lineas.some((l) => BEBIDA.has(norm(l.cat))) && lineas.some((l) => esTortaOPastel(l.nombre));
}

/** Cups that earn the commission, at most one per customer per day. */
export function vasosQueCuentan(vasos: VasoComision[], opts: { estrellasMin?: number; horasVaso?: number } = {}): VasoComision[] {
  const min = opts.estrellasMin ?? COMISIONES.estrellasMin;
  const ventana = (opts.horasVaso ?? COMISIONES.horasVaso) * 3600_000;
  const vistos = new Set<string>();
  const out: VasoComision[] = [];
  for (const v of [...vasos].sort((a, b) => Date.parse(a.usadaAt ?? "") - Date.parse(b.usadaAt ?? ""))) {
    if (!v.usadaAt || !v.clienteId || (v.estrellas ?? 0) < min) continue;
    if (Date.parse(v.usadaAt) - Date.parse(v.ordenAt) > ventana) continue;
    const k = `${v.clienteId}|${v.fecha}`;
    if (vistos.has(k)) continue;
    vistos.add(k);
    out.push(v);
  }
  return out;
}

export function comisiones(
  pedidos: PedidoComision[],
  vasos: VasoComision[],
  opts: { porPedido?: number; porVaso?: number; estrellasMin?: number; horasVaso?: number } = {},
): ResultadoComisiones {
  const porPedido = opts.porPedido ?? COMISIONES.porPedido;
  const porVaso = opts.porVaso ?? COMISIONES.porVaso;
  const dias = new Map<string, DiaComision>();
  const dia = (fecha: string) => {
    const d = dias.get(fecha) ?? { fecha, pedidos: 0, conTorta: 0, vasos: 0, total: 0 };
    dias.set(fecha, d);
    return d;
  };
  let torta = 0;
  let vs = 0;
  const detalle: DetalleComisiones = { pedidos: [], vasos: [] };
  for (const p of pedidos) {
    const d = dia(p.fecha);
    d.pedidos++;
    if (!llevaTortaOPastel(p.lineas)) continue;
    d.conTorta++;
    d.total += porPedido;
    torta += porPedido;
    detalle.pedidos.push({ id: p.id, folio: p.folio ?? null, at: p.at, fecha: p.fecha, productos: p.lineas.filter((l) => esTortaOPastel(l.nombre)).map((l) => l.nombre), items: p.items ?? itemsDeLineas(p.lineas), monto: porPedido });
  }
  for (const v of vasosQueCuentan(vasos, opts)) {
    const d = dia(v.fecha);
    d.vasos++;
    d.total += porVaso;
    vs += porVaso;
    detalle.vasos.push({ ordenId: v.ordenId ?? null, folio: v.folio ?? null, usadaAt: v.usadaAt!, fecha: v.fecha, estrellas: v.estrellas ?? 0, monto: porVaso });
  }
  const lista = [...dias.values()].sort((a, b) => a.fecha.localeCompare(b.fecha));
  detalle.pedidos.sort((a, b) => b.at.localeCompare(a.at));
  detalle.vasos.sort((a, b) => b.usadaAt.localeCompare(a.usadaAt));
  return { dias: lista, torta, vasos: vs, total: torta + vs, detalle };
}

/** Each person's equal share of the weekly pool (whole pesos, rounded down). */
export const parteDelEquipo = (total: number, personas: number) => (personas > 0 ? Math.floor(total / personas) : 0);
