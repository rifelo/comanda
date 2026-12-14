/**
 * Plan de base: given what was counted by denomination and the base to
 * leave for the next turno, which bills and coins stay in the drawer. Pure —
 * the screen previews it live and the server recomputes it on submit.
 *
 * Rule (owner, 14-dic-2026): the base is for giving change, so it ALWAYS
 * keeps coins and small bills first. Every peso of a piece is worth its
 * denomination's priority (coins and $1.000 highest, then $2.000, $5.000,
 * $10.000; $20.000 and up only when the small ones can't reach the base).
 * Among the combinations of counted pieces that sum EXACTLY to the target
 * the plan maximises that priority (bounded knapsack in $50 units — every
 * COP denomination is a multiple). When the exact target cannot be formed,
 * the plan is the closest amount below it and `exacto` is false. The
 * complement (`resto`) is what leaves the drawer (the sobre).
 */
import type { CajaCierre, CajaDenominacion } from "@/lib/types";

/**
 * Default float a «Cierre del día» leaves in the drawer; the real one is
 * organizations.base_caja_cop (Ajustes › Sede), $350.000 since 14-dic-2026.
 * «No me alcanzan las piezas · ajustar base» can still lower it.
 */
export const BASE_CAJA_COP = 350_000;

export interface PlanBase {
  objetivo: number;
  /** Pieces that stay in the drawer, largest first. */
  lineas: CajaDenominacion[];
  /** Sum of `lineas`. */
  total: number;
  /** total === objetivo. */
  exacto: boolean;
  /** objetivo − total when not exact (0 otherwise). */
  faltante: number;
  /** Pieces that leave the drawer (counted − lineas), largest first. */
  resto: CajaDenominacion[];
}

const UNIT = 50;
const MAX_UNITS = 400_000; // $20.000.000 — far above any drawer

/** Priority per peso: the smaller the denomination, the more it should stay. */
const PRIORIDAD: Record<number, number> = { 50: 100, 100: 100, 200: 100, 500: 100, 1000: 100, 2000: 60, 5000: 30, 10000: 12, 20000: 4, 50000: 1, 100000: 0.5 };

function prioridad(valor: number): number {
  return PRIORIDAD[valor] ?? (valor >= 20000 ? 1 : valor <= 1000 ? 100 : 30);
}

/** Ideal pieces of a denomination for the «faltan billetes de…» hint (per $50.000 of base). */
const IDEAL_50K: Record<number, number> = { 500: 10, 1000: 10, 2000: 8, 5000: 3 };
function idealPara(valor: number, objetivo: number): number {
  return Math.max(0, Math.round(((IDEAL_50K[valor] ?? 0) * objetivo) / 50000));
}

export function planBase(contado: ReadonlyArray<CajaDenominacion>, objetivo: number): PlanBase {
  const piezas = contado
    .filter((d) => d.cantidad > 0 && d.valor > 0 && d.valor % UNIT === 0)
    .map((d) => ({ valor: d.valor, cantidad: Math.floor(d.cantidad) }))
    .sort((a, b) => b.valor - a.valor);
  const disponible = piezas.reduce((s, d) => s + d.valor * d.cantidad, 0);
  const target = Math.max(0, Math.floor(objetivo));
  const empty = (): PlanBase => ({ objetivo: target, lineas: [], total: 0, exacto: target === 0, faltante: target, resto: piezas.map((d) => ({ ...d })) });
  if (target === 0 || piezas.length === 0) return empty();
  if (disponible <= target) {
    // Everything stays; short unless it happens to match.
    return { objetivo: target, lineas: piezas.map((d) => ({ ...d })), total: disponible, exacto: disponible === target, faltante: target - disponible, resto: [] };
  }

  const units = Math.min(Math.floor(target / UNIT), MAX_UNITS);
  // best[a] = max usefulness summing to a·UNIT, NaN = unreachable. take[i][a] = pieces of denom i used at amount a.
  let best = new Float64Array(units + 1).fill(Number.NaN);
  best[0] = 0;
  const take: Int32Array[] = [];
  for (const d of piezas) {
    const w = d.valor / UNIT;
    const next = new Float64Array(units + 1).fill(Number.NaN);
    const used = new Int32Array(units + 1);
    const util: number[] = [];
    const porPieza = (d.valor / UNIT) * prioridad(d.valor);
    for (let k = 0; k <= d.cantidad; k++) util.push(k * porPieza);
    for (let a = 0; a <= units; a++) {
      const maxK = Math.min(d.cantidad, Math.floor(a / w));
      for (let k = 0; k <= maxK; k++) {
        const prev = best[a - k * w];
        if (Number.isNaN(prev)) continue;
        const cand = prev + util[k];
        if (Number.isNaN(next[a]) || cand > next[a] + 1e-9) {
          next[a] = cand;
          used[a] = k;
        }
      }
    }
    best = next;
    take.push(used);
  }
  let amount = units;
  while (amount > 0 && Number.isNaN(best[amount])) amount -= 1;
  const lineas: CajaDenominacion[] = [];
  let a = amount;
  for (let i = piezas.length - 1; i >= 0; i--) {
    const k = take[i][a];
    if (k > 0) lineas.push({ valor: piezas[i].valor, cantidad: k });
    a -= k * (piezas[i].valor / UNIT);
  }
  lineas.sort((x, y) => y.valor - x.valor);
  const total = amount * UNIT;
  const enBase = new Map(lineas.map((l) => [l.valor, l.cantidad]));
  const resto = piezas
    .map((d) => ({ valor: d.valor, cantidad: d.cantidad - (enBase.get(d.valor) ?? 0) }))
    .filter((d) => d.cantidad > 0);
  return { objetivo: target, lineas, total, exacto: total === target, faltante: target - total, resto };
}

export interface Sencillo {
  /** Coins (≤ $500). */
  monedas: number;
  /** $1.000 – $5.000. */
  pequenos: number;
  /** $10.000. */
  medianos: number;
  /** ≥ $20.000. */
  grandes: number;
  total: number;
  /** Share of the base in coins + small bills (0–1). */
  proporcion: number;
  /** true when there is no big bill and at least half the base is coins + small bills. */
  ok: boolean;
  /** Pieces the base is missing vs the ideal mix (e.g. "faltan billetes de $1.000"), for the hint. */
  escasea: number[];
}

/** How much change a base composition can give: split by tier plus a verdict. */
export function sencilloDe(lineas: ReadonlyArray<CajaDenominacion>, objetivo?: number): Sencillo {
  const r: Sencillo = { monedas: 0, pequenos: 0, medianos: 0, grandes: 0, total: 0, proporcion: 0, ok: false, escasea: [] };
  for (const l of lineas) {
    const v = l.valor * l.cantidad;
    r.total += v;
    if (l.valor <= 500) r.monedas += v;
    else if (l.valor <= 5000) r.pequenos += v;
    else if (l.valor <= 10000) r.medianos += v;
    else r.grandes += v;
  }
  r.proporcion = r.total > 0 ? (r.monedas + r.pequenos) / r.total : 0;
  r.ok = r.total > 0 && r.grandes === 0 && r.proporcion >= 0.5;
  const target = objetivo ?? r.total;
  const have = new Map(lineas.map((l) => [l.valor, l.cantidad]));
  for (const valor of [500, 1000, 2000, 5000]) {
    const ideal = idealPara(valor, target);
    if (ideal > 0 && (have.get(valor) ?? 0) < Math.ceil(ideal / 2)) r.escasea.push(valor);
  }
  return r;
}

/** "5 × $2.000 · 4 × $1.000" style summary; `fmt` formats a COP amount. */
export function describirLineas(lineas: ReadonlyArray<CajaDenominacion>, fmt: (n: number) => string): string {
  return lineas.map((l) => `${l.cantidad} × ${fmt(l.valor)}`).join(" · ");
}

/** True when two compositions hold the same pieces (order-insensitive). */
export function mismasLineas(a: ReadonlyArray<CajaDenominacion>, b: ReadonlyArray<CajaDenominacion>): boolean {
  const key = (xs: ReadonlyArray<CajaDenominacion>) =>
    xs.filter((x) => x.cantidad > 0).map((x) => `${x.valor}:${x.cantidad}`).sort().join("|");
  return key(a) === key(b);
}

/** Short status of a cierre's base: confirmed by who closed, validated by who opened. */
export function baseEstado(c: Pick<CajaCierre, "base_confirmada_at" | "base_validada_at" | "base_validada_ok" | "base_exacta">): { label: string; color: string } {
  if (c.base_validada_at) return c.base_validada_ok ? { label: "validada ✓", color: "var(--green)" } : { label: "no cuadró ✗", color: "var(--red)" };
  if (c.base_confirmada_at) return { label: "armada · por validar", color: "var(--amber)" };
  if (!c.base_exacta) return { label: "base corta", color: "var(--red)" };
  return { label: "sin confirmar", color: "var(--muted)" };
}

