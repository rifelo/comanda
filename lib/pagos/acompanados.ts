/**
 * Bono por pedidos «acompañados»: a paid order that has a drink AND something
 * to eat (a postre or salado of at least `comidaMinima`, so an alfajor alone
 * does not count). Each day the first `umbral` share of orders is the
 * baseline (what the team already sold: 22,4 % of 1.058 orders from 9-nov to 13-dic); every
 * acompañado above it pays `porPedido`. The day's pool is spread over that
 * day's acompañados, and each one goes in equal parts to whoever was marked
 * present (sede_presencias) when it was sold. Nobody marked = not paid.
 */

export const BONO_ACOMPANADOS = { umbral: 0.22, porPedido: 200, comidaMinima: 5000 } as const;

const BEBIDA = new Set(["bebida", "caliente", "frío", "frio", "jugos", "envasadas", "kombucha"]);
const COMIDA = new Set(["postres", "salados"]);

/** One unit sold, with its product's category label (combos already expanded) and list price. */
export type LineaBono = { cat: string | null; precio: number };
export type PedidoBono = { id: string; at: string; fecha: string; lineas: LineaBono[] };
export type PresenciaBono = { profileId: string; desde: string; hasta: string | null };

export type DiaBono = { fecha: string; pedidos: number; acompanados: number; base: number; extra: number; bono: number };
export type ResultadoBono = { dias: DiaBono[]; porPersona: Map<string, number>; sinAsignar: number; total: number };

const norm = (s: string | null) => (s ?? "").trim().toLowerCase();

export function esAcompanado(lineas: LineaBono[], comidaMinima: number = BONO_ACOMPANADOS.comidaMinima): boolean {
  let bebida = false;
  let comida = false;
  for (const l of lineas) {
    const c = norm(l.cat);
    if (BEBIDA.has(c)) bebida = true;
    else if (COMIDA.has(c) && l.precio >= comidaMinima) comida = true;
  }
  return bebida && comida;
}

export function bonoAcompanados(
  pedidos: PedidoBono[],
  presencias: PresenciaBono[],
  opts: { umbral?: number; porPedido?: number; comidaMinima?: number; ahora?: string } = {},
): ResultadoBono {
  const umbral = opts.umbral ?? BONO_ACOMPANADOS.umbral;
  const porPedido = opts.porPedido ?? BONO_ACOMPANADOS.porPedido;
  const comidaMinima = opts.comidaMinima ?? BONO_ACOMPANADOS.comidaMinima;
  const ahora = Date.parse(opts.ahora ?? new Date().toISOString());

  const porDia = new Map<string, PedidoBono[]>();
  for (const p of pedidos) porDia.set(p.fecha, [...(porDia.get(p.fecha) ?? []), p]);

  const pres = presencias.map((p) => ({ id: p.profileId, desde: Date.parse(p.desde), hasta: p.hasta ? Date.parse(p.hasta) : ahora }));
  const acum = new Map<string, number>();
  let sinAsignar = 0;
  const dias: DiaBono[] = [];

  for (const fecha of [...porDia.keys()].sort()) {
    const lista = porDia.get(fecha)!;
    const acomp = lista.filter((p) => esAcompanado(p.lineas, comidaMinima));
    const base = Math.round(umbral * lista.length);
    const extra = Math.max(0, acomp.length - base);
    const bono = extra * porPedido;
    dias.push({ fecha, pedidos: lista.length, acompanados: acomp.length, base, extra, bono });
    if (!bono) continue;
    const porAcomp = bono / acomp.length;
    for (const p of acomp) {
      const t = Date.parse(p.at);
      const quienes = [...new Set(pres.filter((x) => x.desde <= t && t <= x.hasta).map((x) => x.id))];
      if (!quienes.length) {
        sinAsignar += porAcomp;
        continue;
      }
      for (const q of quienes) acum.set(q, (acum.get(q) ?? 0) + porAcomp / quienes.length);
    }
  }

  const porPersona = new Map([...acum].map(([k, v]) => [k, Math.round(v)]));
  return { dias, porPersona, sinAsignar: Math.round(sinAsignar), total: dias.reduce((s, d) => s + d.bono, 0) };
}
