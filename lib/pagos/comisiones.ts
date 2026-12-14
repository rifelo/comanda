/**
 * Comisiones del equipo (pagadas aparte del acumulado por turnos):
 *  - Torta o pastel: every paid order with a drink AND a torta or a pastel de
 *    pollo pays `porPedido`, from the first one.
 *  - Vaso calificado: every cup QR rated `estrellasMin`+ stars by an identified
 *    customer within `horasVaso` of the sale pays `porVaso`; one cup per
 *    customer per day, so nobody inflates it with a friend's phone.
 * Each amount goes in equal parts to whoever was marked present
 * (sede_presencias) when the order was sold. Nobody marked = not paid.
 */

export const COMISIONES = { porPedido: 500, porVaso: 300, estrellasMin: 4, horasVaso: 24 } as const;

const BEBIDA = new Set(["bebida", "caliente", "frío", "frio", "jugos", "envasadas", "kombucha"]);

/** One product sold (combos already expanded): its name and category label. */
export type LineaComision = { nombre: string; cat: string | null };
export type PedidoComision = { id: string; at: string; fecha: string; lineas: LineaComision[] };
/** A cup QR of a paid order: when its order was sold and how it was rated. */
export type VasoComision = { ordenAt: string; fecha: string; usadaAt: string | null; estrellas: number | null; clienteId: string | null };
export type PresenciaComision = { profileId: string; desde: string; hasta: string | null };

export type DiaComision = { fecha: string; pedidos: number; conTorta: number; vasos: number; total: number };
export type PorPersona = { torta: number; vasos: number; total: number };
export type ResultadoComisiones = { dias: DiaComision[]; porPersona: Map<string, PorPersona>; sinAsignar: number; total: number };

const norm = (s: string | null) => (s ?? "").trim().toLowerCase();

/** Torta (any) or pastel de pollo. */
export const esTortaOPastel = (nombre: string) => {
  const n = norm(nombre);
  return n.startsWith("torta") || n.startsWith("pastel de pollo");
};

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
  presencias: PresenciaComision[],
  opts: { porPedido?: number; porVaso?: number; estrellasMin?: number; horasVaso?: number; ahora?: string } = {},
): ResultadoComisiones {
  const porPedido = opts.porPedido ?? COMISIONES.porPedido;
  const porVaso = opts.porVaso ?? COMISIONES.porVaso;
  const ahora = Date.parse(opts.ahora ?? new Date().toISOString());
  const pres = presencias.map((p) => ({ id: p.profileId, desde: Date.parse(p.desde), hasta: p.hasta ? Date.parse(p.hasta) : ahora }));

  const acum = new Map<string, PorPersona>();
  let sinAsignar = 0;
  const repartir = (at: string, monto: number, tipo: "torta" | "vasos") => {
    const t = Date.parse(at);
    const quienes = [...new Set(pres.filter((x) => x.desde <= t && t <= x.hasta).map((x) => x.id))];
    if (!quienes.length) {
      sinAsignar += monto;
      return;
    }
    for (const q of quienes) {
      const a = acum.get(q) ?? { torta: 0, vasos: 0, total: 0 };
      a[tipo] += monto / quienes.length;
      acum.set(q, a);
    }
  };

  const dias = new Map<string, DiaComision>();
  const dia = (fecha: string) => {
    const d = dias.get(fecha) ?? { fecha, pedidos: 0, conTorta: 0, vasos: 0, total: 0 };
    dias.set(fecha, d);
    return d;
  };
  for (const p of pedidos) {
    const d = dia(p.fecha);
    d.pedidos++;
    if (!llevaTortaOPastel(p.lineas)) continue;
    d.conTorta++;
    d.total += porPedido;
    repartir(p.at, porPedido, "torta");
  }
  for (const v of vasosQueCuentan(vasos, opts)) {
    const d = dia(v.fecha);
    d.vasos++;
    d.total += porVaso;
    repartir(v.ordenAt, porVaso, "vasos");
  }

  const porPersona = new Map(
    [...acum].map(([k, v]) => {
      const torta = Math.round(v.torta);
      const vs = Math.round(v.vasos);
      return [k, { torta, vasos: vs, total: torta + vs }];
    }),
  );
  const lista = [...dias.values()].sort((a, b) => a.fecha.localeCompare(b.fecha));
  return { dias: lista, porPersona, sinAsignar: Math.round(sinAsignar), total: lista.reduce((s, d) => s + d.total, 0) };
}
