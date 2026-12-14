/**
 * Plan de base: given what was counted by denomination and the base to
 * leave for the next turno, which bills and coins stay in the drawer. Pure —
 * the screen previews it live and the server recomputes it on submit. See
 * planBase for the rule (coins always stay, small bills first). The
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
  /** total ≥ objetivo (it can go above it: coins always stay). */
  exacto: boolean;
  /** objetivo − total when not exact (0 otherwise). */
  faltante: number;
  /** Pieces that leave the drawer (counted − lineas), largest first. */
  resto: CajaDenominacion[];
}

const UNIT = 50;

/** Ideal pieces of a denomination for the «faltan billetes de…» hint (per $50.000 of base). */
const IDEAL_50K: Record<number, number> = { 500: 10, 1000: 10, 2000: 8, 5000: 3 };
function idealPara(valor: number, objetivo: number): number {
  return Math.max(0, Math.round(((IDEAL_50K[valor] ?? 0) * objetivo) / 50000));
}

/** Coins (and the $1.000 coin) — counted as «Monedas» on the tablet; they never leave the drawer. */
export const MONEDA_MAX = 1000;
export const esMoneda = (valor: number) => valor <= MONEDA_MAX;
/** From here up a bill may go back to the sobre when the base overshoots. */
const BILLETE_GRANDE = 10000;

/**
 * Rule (owner, 14-dic-2026): every coin stays in the base, always. Bills
 * are added from the smallest up until the target is reached, then bills of
 * $10.000 and up go back to the sobre, biggest first, while the base still
 * reaches it. So the
 * base can end a little ABOVE the target: coins and small bills are never
 * sent to the sobre to hit a round number. When even every piece doesn't
 * reach the target, everything stays and `exacto` is false.
 */
export function planBase(contado: ReadonlyArray<CajaDenominacion>, objetivo: number): PlanBase {
  const piezas = contado
    .filter((d) => d.cantidad > 0 && d.valor > 0 && d.valor % UNIT === 0)
    .map((d) => ({ valor: d.valor, cantidad: Math.floor(d.cantidad) }))
    .sort((a, b) => b.valor - a.valor);
  const disponible = piezas.reduce((s, d) => s + d.valor * d.cantidad, 0);
  const target = Math.max(0, Math.floor(objetivo));
  const fin = (lineas: CajaDenominacion[]): PlanBase => {
    lineas = lineas.filter((l) => l.cantidad > 0).sort((x, y) => y.valor - x.valor);
    const total = lineas.reduce((s, l) => s + l.valor * l.cantidad, 0);
    const enBase = new Map(lineas.map((l) => [l.valor, l.cantidad]));
    const resto = piezas.map((d) => ({ valor: d.valor, cantidad: d.cantidad - (enBase.get(d.valor) ?? 0) })).filter((d) => d.cantidad > 0);
    return { objetivo: target, lineas, total, exacto: total >= target, faltante: Math.max(0, target - total), resto };
  };
  if (target === 0 || piezas.length === 0) return fin([]);
  if (disponible <= target) return fin(piezas.map((d) => ({ ...d })));

  // Every coin stays; then bills from the smallest up until the target is reached.
  const tomadas = new Map<number, number>();
  let total = 0;
  for (const d of [...piezas].sort((x, y) => x.valor - y.valor)) {
    if (esMoneda(d.valor)) {
      tomadas.set(d.valor, d.cantidad);
      total += d.valor * d.cantidad;
      continue;
    }
    if (total >= target) break;
    const k = Math.min(d.cantidad, Math.ceil((target - total) / d.valor));
    tomadas.set(d.valor, k);
    total += d.valor * k;
  }
  // Overshoot: send the big bills (≥ $10.000) back to the sobre, biggest first,
  // while the base still reaches the target. Coins and small bills never leave.
  for (const d of [...piezas].sort((x, y) => y.valor - x.valor)) {
    if (d.valor < BILLETE_GRANDE) continue;
    let k = tomadas.get(d.valor) ?? 0;
    while (k > 0 && total - d.valor >= target) {
      k -= 1;
      total -= d.valor;
    }
    tomadas.set(d.valor, k);
  }
  return fin(piezas.map((d) => ({ valor: d.valor, cantidad: tomadas.get(d.valor) ?? 0 })));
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

