/**
 * Pure helpers for pending orders (no React, no store): rebuild ticket lines
 * from a stored order against the live catalog, and small formatting bits.
 * Unit-tested in pending.test.ts.
 */
import type {
  ModSelection,
  OrderLine,
  PendingOrder,
  PosCatalog,
  PosMenuItem,
} from "./types";
import { CAFE_MANANA_GRUPO, CAFE_MANANA_OPCION, esHoraCafeManana } from "./cafe-manana";

/** Default modifier selection for a product: required singles pick the first option. */
export function defaultMods(p: PosMenuItem, catalog: PosCatalog, at: Date = new Date()): ModSelection {
  const out: ModSelection = {};
  p.mods.forEach((gid) => {
    const g = catalog.modGroups[gid];
    if (!g) return;
    // «Café de la mañana»: the −$1.000 is on by default before 9:00 a. m.
    if (g.name?.trim() === CAFE_MANANA_GRUPO) {
      out[gid] = esHoraCafeManana(at) && g.options.some((o) => o.name === CAFE_MANANA_OPCION) ? CAFE_MANANA_OPCION : null;
      return;
    }
    out[gid] = g.type === "single" ? (g.required ? g.options[0]?.name ?? null : null) : [];
  });
  return out;
}

/**
 * Stored selections re-validated against today's catalog: groups the product
 * no longer has are dropped, option names that vanished are dropped, and a
 * required single with nothing valid left falls back to its first option.
 */
export function sanitizeMods(
  stored: unknown,
  p: PosMenuItem,
  catalog: PosCatalog,
): ModSelection {
  const out = defaultMods(p, catalog);
  if (!stored || typeof stored !== "object") return out;
  const src = stored as Record<string, unknown>;
  for (const gid of p.mods) {
    const g = catalog.modGroups[gid];
    if (!g || !(gid in src)) continue;
    const raw = src[gid];
    const names = (Array.isArray(raw) ? raw : raw ? [raw] : []).filter(
      (n): n is string => typeof n === "string" && g.options.some((o) => o.name === n),
    );
    if (g.type === "single") {
      out[gid] = names[0] ?? (g.required ? g.options[0]?.name ?? null : null);
    } else out[gid] = names;
  }
  return out;
}

/**
 * Ticket lines for a stored order. Items still in the catalog become live
 * lines (priced from the catalog, so an edit re-prices); anything that has
 * disappeared keeps its snapshot name/price and is flagged `missing` so the
 * UI can block saving until the cashier removes it.
 */
export function rebuildLines(
  order: PendingOrder,
  catalog: PosCatalog,
): { lines: OrderLine[]; missing: number } {
  let missing = 0;
  const lines = [...order.items]
    .sort((a, b) => a.position - b.position)
    .map((it): OrderLine => {
      // The person travels on every branch, including snapshots of deleted
      // products: a missing item must not lose whose it was.
      const who = it.customer ? { customer: it.customer } : {};
      if (it.kind === "item" && it.productoId && catalog.byId[it.productoId]) {
        const p = catalog.byId[it.productoId];
        return {
          id: p.id,
          name: p.name,
          basePrice: p.price,
          qty: it.qty,
          gluten: p.gluten,
          kind: "item",
          mods: sanitizeMods(it.mods, p, catalog),
          hasMods: p.mods.length > 0,
          expanded: false,
          ...who,
        };
      }
      if (it.kind === "combo" && it.comboId && catalog.comboById[it.comboId]) {
        const c = catalog.comboById[it.comboId];
        return { id: c.id, name: c.name, price: c.price, qty: it.qty, kind: "combo", items: c.items, ...who };
      }
      missing += 1;
      return {
        id: it.productoId ?? it.comboId ?? it.id,
        name: it.name,
        qty: it.qty,
        kind: it.kind,
        ...(it.kind === "combo" ? { price: it.unitPrice } : { basePrice: it.unitPrice }),
        mods: {},
        hasMods: false,
        missing: true,
        ...who,
      };
    });
  return { lines, missing };
}

/** Trim + collapse inner whitespace; the canonical form of a person's name. */
export function normalizePerson(name: string): string {
  return name.replace(/\s+/g, " ").trim();
}

/**
 * The table's roster for a stored order: the header roster first (it holds
 * the chip order and people who haven't ordered yet), then any name that only
 * exists on a line, in line order. Dedupes case-insensitively. This is the
 * one place that reconciles the two sources, so an old order with no roster,
 * or a hand-edited row, still rebuilds a coherent chip row.
 */
export function rebuildPeople(order: Pick<PendingOrder, "customerNames" | "items">): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string | undefined | null) => {
    const n = normalizePerson(raw ?? "");
    if (!n) return;
    const k = n.toLocaleLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    out.push(n);
  };
  for (const n of order.customerNames ?? []) push(n);
  for (const it of [...order.items].sort((a, b) => a.position - b.position)) push(it.customer);
  return out;
}

/** "ahora" · "hace 5 min" · "hace 1 h 10 min" — for the pending list. */
export function timeAgo(iso: string, now: number = Date.now()): string {
  const mins = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000));
  if (mins < 1) return "ahora";
  if (mins < 60) return `hace ${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `hace ${h} h ${m} min` : `hace ${h} h`;
}

/** What the server actions accept for a ticket: ids + qty + mods, plus the person when there is one. */
export function linesPayload(order: OrderLine[]) {
  return order.map((l) => ({
    kind: l.kind,
    id: l.id,
    qty: l.qty,
    mods: l.mods ?? {},
    ...(l.customer ? { customer: l.customer } : {}),
  }));
}

// ── Bogotá calendar days (UTC-5, no DST) ──────────────────────────
const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const DIAS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];

/** YYYY-MM-DD of `now` in America/Bogota. Deterministic (manual UTC-5), no ICU. */
export function bogotaDay(now: number = Date.now()): string {
  return new Date(now - 5 * 3_600_000).toISOString().slice(0, 10);
}

/** Same calendar day shifted by `delta` days. */
export function shiftDay(day: string, delta: number): string {
  const t = Date.parse(`${day}T00:00:00Z`) + delta * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/** "Hoy · mar 16 sep" / "Ayer · lun 15 sep" / "vie 12 sep". */
export function dayLabel(day: string, today: string = bogotaDay()): string {
  const d = new Date(`${day}T00:00:00Z`);
  const base = `${DIAS[d.getUTCDay()]} ${d.getUTCDate()} ${MESES[d.getUTCMonth()]}`;
  if (day === today) return `Hoy · ${base}`;
  if (day === shiftDay(today, -1)) return `Ayer · ${base}`;
  return base;
}

/**
 * "A-1246" → "#1246", "A-73" → "#0073" (the canvas shows four digits). An
 * offline number keeps its letter, as printed on the paper ("L-3" → "#L-3"):
 * "#0003" would read as a real order. Anything else as it is.
 */
export function folioTag(folio: string): string {
  if (/^L-\d+$/.test(folio)) return `#${folio}`;
  const m = /(\d+)\s*$/.exec(folio);
  return m ? `#${m[1].padStart(4, "0")}` : folio;
}

/** Whole minutes an order has waited. */
export function ageMinutes(iso: string, now: number = Date.now()): number {
  return Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000));
}
/** How long an order has waited: "ahora" · "6 min" · "1 h 10 min" (the card's age). */
export function ageLabel(iso: string, now: number = Date.now()): string {
  const mins = ageMinutes(iso, now);
  if (mins < 1) return "ahora";
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** "9:31" in Bogotá (no leading zero on the hour), for «Entregado · 9:31». */
export function bogotaClock(iso: string | number): string {
  const d = new Date(new Date(iso).getTime() - 5 * 3_600_000);
  return `${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

/** "14:05" in Bogotá for an ISO timestamp. */
export function bogotaTime(iso: string): string {
  const d = new Date(new Date(iso).getTime() - 5 * 3_600_000);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

/**
 * «Por cobrar»: an order still unpaid from an earlier day (Bogotá). It leaves
 * the day's queues (Caja, WhatsApp, the strip under the catalog) and waits in
 * its own tab; when it is finally paid, the arqueo shows that money on its own
 * line («cobros de días anteriores») and the sale stays on its original day.
 */
export function esPorCobrar(o: { status: string; createdAt: string; local?: unknown }, today: string = bogotaDay()): boolean {
  return o.status === "pendiente" && !o.local && bogotaDay(Date.parse(o.createdAt)) < today;
}

/** Whole days an order has been waiting, counted by Bogotá calendar day. */
export function diasEsperando(createdAt: string, today: string = bogotaDay()): number {
  return Math.max(0, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${bogotaDay(Date.parse(createdAt))}T00:00:00Z`)) / 86_400_000));
}
