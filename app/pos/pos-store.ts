"use client";

/**
 * POS state + logic (framework-agnostic store, cart math, live assistant,
 * cloud speech-to-text). The terminal UI in pos-terminal.tsx only renders
 * this; keeping the two apart makes the Square-style screen a pure view.
 *
 * Wiring:
 *  · Catalog — productos / combos / modificadores fetched server-side and
 *    handed in as `catalog` (see lib/pos/catalog.ts).
 *  · Orders — "Cobrar" persists through the crearOrden server action with the
 *    tender (efectivo / tarjeta / transferencia) and shows the real folio.
 *  · Assistant — the cashier's microphone (MediaRecorder → Groq Whisper via the
 *    transcribeAudio server action) feeds a transcript; debounced calls to the
 *    posSuggest server action ask Claude for suggestions whose actions reference
 *    live catalog ids. A typed fallback input is always available.
 */

import { bolsasDomicilio, EMPAQUE_DOMICILIO_SKU } from "@/lib/pos/empaque";
import { pedidosNuevos, sonarAlerta } from "@/lib/pos/alerta";
import type { FiltroTemp } from "@/lib/pos/temperatura";
import * as React from "react";
import {
  FAV_CAT,
  type PosCatalog,
  type PosBarista,
  type PosMenuItem,
  type PosSuggest,
  type PosAct,
  type PosCatalogFilter,
  type ModSelection,
  type OrderLine,
  type PendingOrder,
  type PosOrder,
  type OrdersTab,
  type OrderPayment,
  type PendingOrderItem,
  type PayMethodId,
  PAY_METHOD_LABEL,
} from "@/lib/pos/types";
import { splitByPerson, shareStatus, summarizeMethod, type PersonShare } from "@/lib/pos/pagos";
import { defaultMergeTarget } from "@/lib/pos/combinar";
import { bogotaDay, defaultMods, linesPayload, normalizePerson, rebuildLines, rebuildPeople } from "@/lib/pos/pending";
import { findMergeIndex } from "@/lib/pos/cart";
import type { VentaOrden } from "@/lib/pos/ventas";
import { lineLabelJobs, planSaleLabels, type SaleLabelJob } from "@/lib/pos/drink-label";
import { fraseRespaldo } from "@/lib/pos/frase";
import {
  cancelarPendiente,
  cobrarPendiente,
  marcarEntrega,
  marcarListo as marcarListoAccion,
  crearOrden,
  generarFrase,
  registrarCalificaciones,
  guardarPendiente,
  listarOrdenes,
  listarPendientes,
  registrarPago,
  quitarPago,
  combinarPendientes,
  contarCompletados,
  marcarSeLoLlevamos,
  posSuggest,
  transcribeAudio,
  reclamarComandaWhatsapp,
  aplicarCambioWhatsapp,
} from "./actions";
import { nudge } from "./pos-live";
import { printMessageLabel, printCupNameLabel, printCupDrinkLabel } from "@/lib/printer/serial";
import { cupOptionsLine } from "@/lib/pos/detalle";
import { comandaHace, getTicketState, modoComanda, printTicket } from "@/lib/printer/tickets";
import type { TicketDoc, TicketLine } from "@/lib/printer/ticket";
import { cambiosComanda, type VersionComanda } from "@/lib/printer/cambios";
import { lineasDeQr, nuevoCodigo, puntosDe, urlCalificacion } from "@/lib/calificaciones/calificaciones";
import { conMananaDoble } from "@/lib/clientes/premios";

// ── catalog context (stable, SSR-correct — no flash) ────────────
export const EMPTY_CATALOG: PosCatalog = {
  cats: [],
  menu: [],
  top: [],
  combos: [],
  modGroups: {},
  byId: {},
  comboById: {},
  catLabel: {},
  orgName: "comanda",
  instagram: null,
  sticker: null,
  cupArt: null,
  handArt: null,
  equipo: [],
  pairs: {},
  pago: { transferenciaLlave: null, transferenciaTitular: null, datafonoLiquidacion: null }, recibo: { encabezado: null, pie: null },
};
export const CatalogCtx = React.createContext<PosCatalog>(EMPTY_CATALOG);
export const StationCtx = React.createContext<string>("Caja 01");
export const useCatalog = () => React.useContext(CatalogCtx);

// ── store ───────────────────────────────────────────────────────
export type { ModSelection, OrderLine } from "@/lib/pos/types";
// The suggestions array holds only the currently-open cards — each refresh
// replaces it (no indefinite stacking). Dismissed/accepted titles live in
// handledKeys so they don't pop back.
export type SuggestionCardState = PosSuggest & { uid: string };
export interface TranscriptLine {
  who: string;
  text: string;
  time: string;
}
export interface DomicilioPos {
  nombre: string;
  direccion: string;
  telefono: string;
  /** What the courier charges — the café pays it (delivery is free for customers since 14-dic). */
  costo: number | null;
}
/** What's still missing for a register delivery to go out (empty = complete). */
export function faltaDomicilio(d: DomicilioPos | null): string[] {
  if (!d) return [];
  const f: string[] = [];
  if (!d.nombre.trim()) f.push("quién recibe");
  if (d.direccion.trim().length < 3) f.push("dirección");
  if (d.telefono.replace(/\D/g, "").length < 7) f.push("teléfono");
  if (d.costo == null) f.push("cuánto cobra el domiciliario");
  return f;
}
const domicilioPayload = (s: Pick<PosState, "orderType" | "domicilio" | "customerName">) =>
  s.orderType === "domicilio" && s.domicilio && !faltaDomicilio(s.domicilio).length
    ? {
        domicilio: { nombre: s.domicilio.nombre.trim(), direccion: s.domicilio.direccion.trim(), telefono: s.domicilio.telefono.trim(), costo: s.domicilio.costo ?? 0 },
        // Who receives it names the order when the cashier didn't (labels, Pendientes, the courier's message).
        ...(s.customerName.trim() ? {} : { customerName: s.domicilio.nombre.trim() }),
      }
    : {};

export interface PosState {
  order: OrderLine[];
  orderType: "aqui" | "llevar" | "domicilio";
  cat: string;
  highlightId: string | null;
  catSource: "manual" | "ia";
  /** Catalog narrowed by the assistant to what the customer asked for. */
  catalogFilter: PosCatalogFilter | null;
  listening: boolean;
  thinking: boolean;
  micNote: string | null;
  /** Live (not-yet-final) speech being recognized, shown under the transcript. */
  interim: string;
  transcript: TranscriptLine[];
  suggestions: SuggestionCardState[];
  /** Titles the cashier dismissed/accepted — suppressed on future refreshes. */
  handledKeys: string[];
  flags: string[];
  noteSinGluten: boolean;
  loyalty: boolean;
  sending: boolean;
  sendError: string | null;
  sent: boolean;
  orderNo: string;
  /** Set once on mount so imperative actions can read the catalog. */
  catalog: PosCatalog;
  /**
   * Person signed in on this register (single login), seeded from the page.
   * Their id rides on every order as `creadoPor`, so a sale queued offline
   * keeps its author even if the session is gone when it lands.
   */
  person: PosSessionPerson | null;

  // ── Square-style screen state ──
  /**
   * The screen. Each one is a URL (see pos-routes.ts): sale = /pos,
   * tender = /pos/pay/<payMethod>, done = /pos/done, ordenes = /pos/pedidos,
   * personas = /pos/pedidos/<id>/personas. Etiquetas and Puntos are tools
   * over the sale (no URL of their own).
   */
  view: "sale" | "tender" | "done" | "ordenes" | "personas" | "mixto" | "etiquetas" | "puntos" | "ventas";
  /** Who is on the bar: every new order is credited to them (ordenes.barista_id). Kept per register. */
  barista: PosBarista | null;
  /** The «¿Quién prepara?» picker is open. */
  baristaPicker: boolean;
  /**
   * Product options page (/pos/item/<id>) — add a new product or edit a
   * ticket line — or the recipe overlay (receta, over whatever is showing).
   */
  sheet: { mode: "add"; productId: string } | { mode: "edit"; idx: number } | { mode: "receta"; productId: string } | null;
  /** Free-text search over the catalog (name / sku / description). */
  search: string;
  /** «Caliente / Frío» filter over the catalog (lib/pos/temperatura.ts). */
  temp: FiltroTemp;
  /** Assistant drawer open? */
  aiOpen: boolean;
  /**
   * Narrow screens only (tablet in portrait): the ticket is a panel that
   * slides over the catalog from the bar at the bottom. Ignored when the
   * ticket has its own column.
   */
  ticketOpen: boolean;
  /** Who the order is for («¿A nombre de quién?»); the people are in `people`. */
  customerName: string;
  /** The barista brings it to the customer («Se lo llevamos»). No tables: self-service. */
  seLoLlevamos: boolean;
  /** A delivery taken at the register (orderType "domicilio"): who receives it, where, phone, what the courier charges. */
  domicilio: DomicilioPos | null;
  /** Approval number typed from the datáfono voucher (optional). */
  approvalCode: string;
  /** The order's roster, in chip order. May hold someone with no line yet. */
  people: string[];
  /** Chip that new lines are assigned to. null = "sin nombre". */
  activePerson: string | null;
  note: string;
  payMethod: PayMethod;
  /** Cash received (efectivo only). null = not entered yet. */
  tendered: number | null;
  /** Change handed back on the last completed sale (receipt screen). */
  lastChange: number;
  lastTotal: number;
  /** Method summary of the last completed sale ("mixto" when paid in parts). */
  lastMethod: PayMethodId | "mixto";
  /** Parts of the last sale when it was paid with several methods (receipt + done screen); null otherwise. */
  lastPagos: OrderPayment[] | null;

  // ── pending orders ("enviar · pagar después") ──
  /**
   * The stored order the ticket is working on: `edit` = its lines are loaded
   * for changes, `charge` = loaded only to be paid (stored total is charged).
   */
  pending: {
    id: string;
    folio: string;
    total: number;
    mode: "edit" | "charge";
    /** Stored payments so far (charge mode drives the split from these). */
    paid: number;
    pagos: OrderPayment[];
    items: PendingOrderItem[];
    people: string[];
    /** What the bar has on paper: an edit prints what is different from this. */
    enBarra: VersionComanda;
  } | null;
  /** Tender screen in per-person mode (only meaningful while charging a pendiente). */
  split: boolean;
  /** What the split tender is charging right now; null = nothing picked yet. */
  splitTarget: SplitTarget | null;
  pendientes: PendingOrder[];
  pendientesLoading: boolean;
  pendientesError: string | null;
  // ── Pedidos view (Square-style cards: open queue + per-day history) ──
  ordenesTab: OrdersTab;
  /** Bogotá day shown on the history tabs (YYYY-MM-DD). */
  ordenesDay: string;
  ordenes: PosOrder[];
  ordenesLoading: boolean;
  ordenesError: string | null;
  /** Card selected in the Pedidos view (detail panel). */
  ordenSel: string | null;
  /** Combining pending orders: pick two or more, confirm, fold them into the target. */
  merge: { on: boolean; sel: string[]; target: string | null; targetChosen: boolean; confirming: boolean; busy: boolean; error: string | null };
  /** What the receipt screen describes: a paid sale or an order sent unpaid. */
  receiptKind: "pagada" | "pendiente";
  /** New orders on their way to the server; the register never waits on them. */
  outbox: OutboxItem[];
  /** The outbox job the receipt screen is showing, until it lands. */
  receiptJobId: string | null;
  /** The stored order the receipt screen shows, once the server has it: reprinted QR codes are registered on it. */
  receiptOrdenId: string | null;
  /** Whether the server answers right now (false = selling offline, orders queue up). */
  online: boolean;
  /** AI "frase del día" label: last generated text + request state. */
  frase: string | null;
  fraseLoading: boolean;
  fraseError: string | null;
}

/** The person in session on the register (see `PosState.person`). */
export type PosSessionPerson = { id: string; name: string; role: "admin" | "staff" };

export type PayMethod = PayMethodId;
export const PAY_METHODS: { id: PayMethod; label: string; hint: string }[] = [
  { id: "efectivo", label: "Efectivo", hint: "Calcula el cambio" },
  { id: "transferencia", label: "Transferencia", hint: "Nequi · Bancolombia · Bre-B" },
  { id: "datafono", label: "Datáfono", hint: "Bold · tarjeta débito / crédito" },
];

export const POS_INITIAL: PosState = {
  order: [],
  orderType: "aqui",
  cat: FAV_CAT,
  highlightId: null,
  catSource: "manual",
  catalogFilter: null,
  listening: false,
  thinking: false,
  micNote: null,
  interim: "",
  transcript: [],
  suggestions: [],
  handledKeys: [],
  flags: [],
  noteSinGluten: false,
  loyalty: false,
  sending: false,
  sendError: null,
  sent: false,
  orderNo: "Nuevo",
  catalog: EMPTY_CATALOG,
  person: null,
  view: "sale",
  barista: null,
  baristaPicker: false,
  sheet: null,
  search: "",
  temp: "todo",
  aiOpen: false,
  ticketOpen: false,
  customerName: "",
  seLoLlevamos: false,
  domicilio: null,
  approvalCode: "",
  people: [],
  activePerson: null,
  note: "",
  payMethod: "efectivo",
  tendered: null,
  lastChange: 0,
  lastTotal: 0,
  lastMethod: "efectivo",
  lastPagos: null,
  pending: null,
  split: false,
  splitTarget: null,
  pendientes: [],
  pendientesLoading: false,
  pendientesError: null,
  ordenesTab: "pendiente",
  ordenesDay: bogotaDay(),
  ordenes: [],
  ordenesLoading: false,
  ordenesError: null,
  ordenSel: null,
  merge: { on: false, sel: [], target: null, targetChosen: false, confirming: false, busy: false, error: null },
  receiptKind: "pagada",
  outbox: [],
  receiptJobId: null,
  receiptOrdenId: null,
  online: true,
  frase: null,
  fraseLoading: false,
  fraseError: null,
};

type StateUpdater = Partial<PosState> | ((s: PosState) => PosState);
export const posStore = (() => {
  let state: PosState = { ...POS_INITIAL };
  const subs = new Set<() => void>();
  return {
    get: () => state,
    set: (u: StateUpdater) => {
      state = typeof u === "function" ? u(state) : { ...state, ...u };
      subs.forEach((f) => f());
    },
    sub: (f: () => void) => {
      subs.add(f);
      return () => {
        subs.delete(f);
      };
    },
  };
})();

export function usePos(): PosState {
  return React.useSyncExternalStore(posStore.sub, posStore.get, () => POS_INITIAL);
}

const fmtTime = (): string => {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

// ── order helpers (pure; catalog passed in) ─────────────────────
export const posDefaultMods = defaultMods;
export function posMakeLine(p: PosMenuItem, catalog: PosCatalog): OrderLine {
  return {
    id: p.id,
    name: p.name,
    basePrice: p.price,
    qty: 1,
    gluten: p.gluten,
    kind: "item",
    mods: posDefaultMods(p, catalog),
    hasMods: p.mods.length > 0,
    expanded: false,
  };
}
export function modLinePrice(line: OrderLine, catalog: PosCatalog): number {
  if (line.kind === "combo") return line.price ?? 0;
  let extra = 0;
  if (line.mods) {
    for (const gid in line.mods) {
      const g = catalog.modGroups[gid];
      if (!g) continue;
      const sel = line.mods[gid];
      const names = Array.isArray(sel) ? sel : sel ? [sel] : [];
      names.forEach((n) => {
        const o = g.options.find((o) => o.name === n);
        if (o) extra += o.delta;
      });
    }
  }
  return (line.basePrice != null ? line.basePrice : line.price ?? 0) + extra;
}
export interface ModChip {
  name: string;
  delta: number;
  group: string;
}
export function modSummary(line: OrderLine, catalog: PosCatalog): ModChip[] {
  const out: ModChip[] = [];
  if (!line.mods) return out;
  for (const gid in line.mods) {
    const g = catalog.modGroups[gid];
    if (!g) continue;
    const sel = line.mods[gid];
    const names = Array.isArray(sel) ? sel : sel ? [sel] : [];
    names.forEach((n) => {
      const o = g.options.find((o) => o.name === n);
      if (!o) return;
      out.push({ name: n, delta: o.delta, group: gid });
    });
  }
  return out;
}
export const orderTotal = (order: OrderLine[], catalog: PosCatalog): number =>
  order.reduce((s, l) => s + modLinePrice(l, catalog) * l.qty, 0);

// ── imperative cart actions (read catalog from the store) ───────
/**
 * Tap on a product tile. Items with modifier groups open the item sheet so the
 * cashier picks size/milk/etc. first (Square behaviour); plain items go
 * straight into the ticket, merging with an identical line.
 */
/** Long-press on a tile: show the recipe (with the product photo) without touching the ticket. */
export function showRecipe(id: string) {
  if (!posStore.get().catalog.byId[id]) return;
  posStore.set({ sheet: { mode: "receta", productId: id } });
}
export function tapItem(id: string) {
  // One tap = one drink with its usual options (pedido rápido, 2026-11-26):
  // size, milk and the name are changed on the ticket line, not in a modal.
  if (posStore.get().catalog.byId[id]) addItem(id);
}

/** A fresh line stamped with the active person (when there is one). */
function makeLineFor(p: PosMenuItem, s: PosState): OrderLine {
  const line = posMakeLine(p, s.catalog);
  return s.activePerson ? { ...line, customer: s.activePerson } : line;
}

/** Add a product with its default modifiers (used by the assistant + tapItem). */
export function addItem(id: string) {
  posStore.set((s) => {
    const p = s.catalog.byId[id];
    if (!p) return s;
    const hasMods = p.mods.length > 0;
    const line = makeLineFor(p, s);
    // Merge only with a twin of the same person — see findMergeIndex.
    const i = hasMods ? -1 : findMergeIndex(s.order, { id, kind: "item", mods: line.mods, customer: s.activePerson });
    let order: OrderLine[];
    if (i >= 0) order = s.order.map((l, k) => (k === i ? { ...l, qty: l.qty + 1 } : l));
    else order = [...s.order, line];
    return { ...s, order, sent: false, highlightId: s.highlightId === id ? null : s.highlightId };
  });
}
export function addCombo(comboId: string) {
  posStore.set((s) => {
    const c = s.catalog.comboById[comboId];
    if (!c) return s;
    const who = s.activePerson ? { customer: s.activePerson } : {};
    return {
      ...s,
      order: [...s.order, { id: c.id, name: c.name, price: c.price, qty: 1, kind: "combo", items: c.items, ...who }],
      sent: false,
      highlightId: s.highlightId === comboId ? null : s.highlightId,
    };
  });
}
export function swapCombo(removeId: string, comboId: string) {
  posStore.set((s) => {
    const c = s.catalog.comboById[comboId];
    if (!c) return s;
    let removed = false;
    // The combo takes over the swapped line's person (the swap is about that line).
    let who: { customer?: string } = {};
    const order = s.order.filter((l) => {
      if (!removed && l.kind === "item" && l.id === removeId) {
        if (l.customer) who = { customer: l.customer };
        if (l.qty > 1) {
          l.qty -= 1;
          return true;
        }
        removed = true;
        return false;
      }
      return true;
    });
    return {
      ...s,
      order: [...order, { id: c.id, name: c.name, price: c.price, qty: 1, kind: "combo", items: c.items, ...who }],
      sent: false,
      highlightId: s.highlightId === comboId ? null : s.highlightId,
    };
  });
}
/**
 * Commit the item sheet: a fully-specified line (mods + qty). `customer`
 * defaults to the active chip; the sheet passes its own pick when the
 * cashier changed it there. Merges only with a twin of the same person.
 */
export function addLineWithMods(productId: string, mods: ModSelection, qty: number, customer?: string | null) {
  posStore.set((s) => {
    const p = s.catalog.byId[productId];
    if (!p) return s;
    const who = customer === undefined ? s.activePerson : customer;
    const line: OrderLine = { ...posMakeLine(p, s.catalog), mods, qty: Math.max(1, qty), ...(who ? { customer: who } : {}) };
    const i = findMergeIndex(s.order, { id: productId, kind: "item", mods, customer: who });
    const order = i >= 0 ? s.order.map((l, k) => (k === i ? { ...l, qty: l.qty + line.qty } : l)) : [...s.order, line];
    return { ...s, order, sent: false, sheet: null, highlightId: s.highlightId === productId ? null : s.highlightId };
  });
}
/** Edit a line in place. Never merges into a twin (that would change a qty under the cashier's finger). */
export function replaceLine(idx: number, mods: ModSelection, qty: number, customer?: string | null) {
  posStore.set((s) => ({
    ...s,
    order: qty <= 0
      ? s.order.filter((_, k) => k !== idx)
      : s.order.map((l, k) => {
          if (k !== idx) return l;
          const next: OrderLine = { ...l, mods, qty };
          if (customer !== undefined) {
            if (customer) next.customer = customer;
            else delete next.customer;
          }
          return next;
        }),
    sent: false,
    sheet: null,
  }));
}
export function removeLine(idx: number) {
  posStore.set((s) => ({ ...s, order: s.order.filter((_, k) => k !== idx), sent: false, sheet: null }));
}
export function clearTicket() {
  posStore.set((s) => ({ ...s, order: [], customerName: "", seLoLlevamos: false, domicilio: null, orderType: "aqui", approvalCode: "", people: [], activePerson: null, note: "", noteSinGluten: false, sent: false, sheet: null, view: "sale", tendered: null, ticketOpen: false }));
}

// ── people at the table ─────────────────────────────────────────
const samePerson = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase();

export function setActivePerson(name: string | null) {
  posStore.set({ activePerson: name });
}
/**
 * Add a person to the table and make them active. A name already on the
 * roster (case-insensitive) just becomes active: two "Juan"s would be one
 * person on the labels anyway. Returns the roster spelling.
 */
export function addPerson(raw: string, opts: { activate?: boolean } = {}): string | null {
  const name = normalizePerson(raw);
  if (!name) return null;
  const activate = opts.activate ?? true;
  let out: string | null = null;
  posStore.set((s) => {
    const existing = s.people.find((p) => samePerson(p, name));
    out = existing ?? name;
    return { ...s, activePerson: activate ? out : s.activePerson, people: existing ? s.people : [...s.people, name] };
  });
  return out;
}
/**
 * The ticket's big name field: add the person and make them active. When
 * they're the first name on the ticket, whatever was already rung up without
 * a name becomes theirs — the barista often asks the name after the drinks.
 */
export function nameTicket(raw: string): string | null {
  const first = posStore.get().people.length === 0;
  const name = addPerson(raw);
  if (name && first) {
    posStore.set((s) => ({
      ...s,
      order: s.order.map((l) => (l.customer ? l : { ...l, customer: name })),
      sent: s.order.some((l) => !l.customer) ? false : s.sent,
    }));
  }
  return name;
}
/**
 * Rename a person everywhere (roster + their lines). Renaming onto another
 * roster entry merges the two — the intuitive fix for a typo.
 */
export function renamePerson(oldName: string, raw: string) {
  const next = normalizePerson(raw);
  if (!next || next === oldName) return;
  posStore.set((s) => {
    const other = s.people.find((p) => p !== oldName && samePerson(p, next));
    const final = other ?? next;
    const people = other
      ? s.people.filter((p) => p !== oldName)
      : s.people.map((p) => (p === oldName ? next : p));
    const order = s.order.map((l) => (l.customer === oldName ? { ...l, customer: final } : l));
    return { ...s, people, order, sent: false, activePerson: s.activePerson === oldName ? final : s.activePerson };
  });
}
/**
 * Take a person off the table. Their lines stay and become unassigned —
 * deleting drinks because a chip was tapped would be unrecoverable.
 */
export function removePerson(name: string) {
  posStore.set((s) => ({
    ...s,
    people: s.people.filter((p) => p !== name),
    order: s.order.map((l) => {
      if (l.customer !== name) return l;
      const rest = { ...l };
      delete rest.customer;
      return rest;
    }),
    sent: false,
    activePerson: s.activePerson === name ? null : s.activePerson,
  }));
}
/** Reassign one ticket line to a person (or to nobody). */
export function setLinePerson(idx: number, name: string | null) {
  posStore.set((s) => ({
    ...s,
    order: s.order.map((l, k) => {
      if (k !== idx) return l;
      const next = { ...l };
      if (name) next.customer = name;
      else delete next.customer;
      return next;
    }),
    sent: false,
  }));
}
/**
 * Give ONE drink of a line a name (a new one joins the roster) or take its
 * name off (null). A line of several splits: one unit moves to its own line
 * right below, the rest keep theirs — «the second latte is for Ana».
 */
export function nombrarUna(idx: number, raw: string | null) {
  const name = raw === null ? null : addPerson(raw, { activate: false });
  if (raw !== null && !name) return;
  posStore.set((s) => {
    const line = s.order[idx];
    if (!line || (line.customer ?? null) === name) return s;
    const one = { ...line, qty: 1 };
    if (name) one.customer = name;
    else delete one.customer;
    const order = line.qty > 1
      ? [...s.order.slice(0, idx), { ...line, qty: line.qty - 1 }, one, ...s.order.slice(idx + 1)]
      : s.order.map((l, k) => (k === idx ? one : l));
    // A name corrected on the line («Ju» → «Juana») must not stay on the roster
    // with no drink: it would print a label and count as a person.
    const antes = line.customer;
    const huerfano = !!antes && antes !== s.activePerson && !order.some((l) => l.customer === antes);
    // The corrected name takes the old one's place, so the labels keep their order.
    const people = !huerfano ? s.people
      : name && s.people.indexOf(name) > s.people.indexOf(antes!) ? s.people.filter((p) => p !== name).map((p) => (p === antes ? name : p))
      : s.people.filter((p) => p !== antes);
    return { ...s, order, people, sent: false };
  });
}
/** Lines assigned to a person ("" / null = the unassigned ones). */
export function linesOf(order: ReadonlyArray<OrderLine>, name: string | null): number {
  return order.reduce((n, l) => n + ((l.customer ?? "") === (name ?? "") ? l.qty : 0), 0);
}

export function changeQty(idx: number, d: number) {
  posStore.set((s) => {
    const order = s.order
      .map((l, k) => (k === idx ? { ...l, qty: l.qty + d } : l))
      .filter((l) => l.qty > 0);
    return { ...s, order, sent: false };
  });
}
export function toggleLineExpanded(idx: number) {
  posStore.set((s) => ({
    ...s,
    order: s.order.map((l, k) => (k === idx ? { ...l, expanded: !l.expanded } : l)),
  }));
}
export function setLineSingle(idx: number, gid: string, name: string | null) {
  posStore.set((s) => ({
    ...s,
    order: s.order.map((l, k) => (k === idx ? { ...l, mods: { ...l.mods, [gid]: name } } : l)),
    sent: false,
  }));
}
export function toggleLineMulti(idx: number, gid: string, name: string) {
  posStore.set((s) => ({
    ...s,
    order: s.order.map((l, k) => {
      if (k !== idx) return l;
      const cur = l.mods?.[gid];
      const arr = Array.isArray(cur) ? cur : [];
      const has = arr.includes(name);
      return { ...l, mods: { ...l.mods, [gid]: has ? arr.filter((x) => x !== name) : [...arr, name] } };
    }),
    sent: false,
  }));
}
export function applyModsToLine(productId: string, set: Record<string, string | string[]>) {
  posStore.set((s) => {
    let order = [...s.order];
    let idx = order.findIndex((l) => l.kind === "item" && l.id === productId);
    if (idx < 0) {
      const p = s.catalog.byId[productId];
      if (!p) return s;
      order = [...order, posMakeLine(p, s.catalog)];
      idx = order.length - 1;
    }
    const line: OrderLine = { ...order[idx], mods: { ...order[idx].mods }, expanded: true };
    for (const gid in set) line.mods![gid] = set[gid];
    order[idx] = line;
    return { ...s, order, sent: false, highlightId: s.highlightId === productId ? null : s.highlightId };
  });
}

// ── AI suggestion actions ───────────────────────────────────────
export function applyAct(act?: PosAct) {
  if (!act) return;
  if (act.type === "add") addItem(act.id);
  else if (act.type === "combo") addCombo(act.id);
  else if (act.type === "swapCombo") swapCombo(act.removeId, act.comboId);
  else if (act.type === "mods") applyModsToLine(act.id, act.set);
  else if (act.type === "flag") posStore.set((s) => ({ ...s, noteSinGluten: true }));
  else if (act.type === "loyalty") posStore.set((s) => ({ ...s, loyalty: true }));
}
export function dismissSuggestion(uid: string, _accepted: boolean) {
  void _accepted;
  posStore.set((s) => {
    const card = s.suggestions.find((g) => g.uid === uid);
    return {
      ...s,
      suggestions: s.suggestions.filter((g) => g.uid !== uid),
      handledKeys: card && !s.handledKeys.includes(card.title)
        ? [...s.handledKeys, card.title]
        : s.handledKeys,
    };
  });
}

// ── live assistant: transcript + debounced suggestions ──────────
let suggestTimer: ReturnType<typeof setTimeout> | null = null;
let suggestSeq = 0;

export function appendTranscript(who: string, text: string) {
  posStore.set((s) => ({ ...s, transcript: [...s.transcript, { who, text, time: fmtTime() }] }));
  scheduleSuggest();
}
export function scheduleSuggest(delay = 350) {
  // Short debounce: VAD already cuts on a pause, so each transcript line is a
  // finished phrase — fire fast, just coalescing back-to-back segments.
  if (suggestTimer) clearTimeout(suggestTimer);
  suggestTimer = setTimeout(runSuggest, delay);
}
async function runSuggest() {
  const s = posStore.get();
  if (!s.transcript.length || s.sent) return;
  const seq = ++suggestSeq;
  posStore.set({ thinking: true });
  const cart = s.order.map((l) => ({
    name: l.name,
    qty: l.qty,
    mods: modSummary(l, s.catalog).map((m) => m.name),
  }));
  const res = await posSuggest({
    transcript: s.transcript.map((t) => ({ who: t.who, text: t.text })),
    cart,
    orderType: s.orderType,
    sinGluten: s.noteSinGluten,
  });
  if (seq !== suggestSeq) return; // a newer request superseded this one
  posStore.set((st) => {
    if (!res.ok) {
      return { ...st, thinking: false, micNote: res.missingKey ? res.error : st.micNote };
    }
    const handled = new Set(st.handledKeys);
    const fresh = res.suggestions
      .filter((g) => !handled.has(g.title))
      .map((g, i) => ({ ...g, uid: `sg${seq}_${i}` }));
    // Replace the open set with this turn's suggestions (no stacking). If the
    // model returned nothing this turn, keep what's already shown.
    const suggestions = res.suggestions.length ? fresh : st.suggestions;
    let cat = st.cat,
      highlightId = st.highlightId,
      catSource = st.catSource;
    const f = fresh.find((g) => g.focus);
    if (f?.focus) {
      if (f.focus.catId) {
        cat = f.focus.catId;
        catSource = "ia";
      }
      if ("highlightId" in f.focus) highlightId = f.focus.highlightId ?? null;
    }
    // Apply the assistant's catalog filter (replace on a new one; keep the
    // current one if this turn had none, so it doesn't flicker off).
    const catalogFilter = res.filter ?? st.catalogFilter;
    return {
      ...st,
      thinking: false,
      suggestions,
      cat,
      highlightId,
      catSource,
      catalogFilter,
    };
  });
}
/** Start a fresh sale: clears ticket + conversation, keeps mic/drawer/catalog. */
export function resetConversation() {
  posStore.set((s) => ({
    ...POS_INITIAL,
    catalog: s.catalog,
    listening: s.listening,
    aiOpen: s.aiOpen,
    cat: s.cat,
    pendientes: s.pendientes,
    ordenes: s.ordenes,
    ordenesTab: s.ordenesTab,
    ordenesDay: s.ordenesDay,
    outbox: s.outbox,
    online: s.online,
    // Who is on the bar outlives every sale; only the chip changes it.
    barista: s.barista,
    // So does the person in session: every next sale still carries `creadoPor`.
    person: s.person,
  }));
}

// ── outbox: new orders are sent in the background ───────────────
/**
 * A new order leaves the register the moment the cashier confirms it: the
 * receipt opens at once ("Registrando…"), the next ticket can start, and
 * the request runs behind. When it lands the receipt gets its folio and the
 * labels print; if it fails the job stays here, marked, until it is retried
 * or dropped. Persisted per tablet so a reload never loses a sale.
 *
 * Offline: when the server can't be reached the job waits ("offline") instead
 * of failing — its labels print right away with a provisional folio (L-n) and
 * it is sent on its own when the connection comes back. The job id travels as
 * `clientRef`, so a retry whose first answer was lost never doubles the order.
 */
export interface OutboxItem {
  id: string;
  kind: "pagada" | "pendiente";
  status: "sending" | "failed" | "offline";
  error: string | null;
  createdAt: number;
  base: {
    orderType: PosState["orderType"];
    sinGluten: boolean;
    lines: ReturnType<typeof linesPayload>;
    customerName?: string;
    customerNames?: string[];
    note?: string;
    baristaId?: string;
    /** Person in session at confirm time (PosState.person). */
    creadoPor?: string;
    seLoLlevamos?: boolean;
    domicilio?: { nombre: string; direccion: string; telefono: string; costo: number };
    /** «Aún no llega · pagar después» (pendiente jobs only). */
    porVerificar?: "transferencia";
  };
  payment?: { method: PayMethodId; tendered: number | null; approvalCode?: string | null };
  /** What the labels and the receipt need, frozen at confirm time. */
  snapshot: { order: OrderLine[]; people: string[]; customerName: string; total: number; change: number };
  /** Labels already printed offline: the provisional folio and the rating codes to register on landing. */
  printed?: { folio: string; enlaces: EnlaceVenta[] };
  /** The automatic receipt already printed (offline, or before a queued order was charged). */
  recibo?: boolean;
}
const OUTBOX_KEY = "pos:outbox";
function persistOutbox() {
  try {
    window.localStorage.setItem(OUTBOX_KEY, JSON.stringify(posStore.get().outbox));
  } catch { /* private mode */ }
}
/** Restore unsent orders from the last session and send them. */
export function hydrateOutbox() {
  try {
    const raw = window.localStorage.getItem(OUTBOX_KEY);
    if (!raw) return;
    const items = (JSON.parse(raw) as OutboxItem[]).map((j) => ({ ...j, status: "sending" as const, error: null }));
    if (!items.length) return;
    posStore.set((st) => ({ ...st, outbox: [...items, ...st.outbox] }));
    void runOutbox(true);
  } catch { /* ignore */ }
}

/** Server unreachable (thrown fetch, timeout) — as opposed to the server saying no. */
class OfflineError extends Error {}
const SEND_TIMEOUT_MS = 30_000;
/** A server action that gives up after a while; a hung request on a bad hotspot reads as offline. */
function withTimeout<T>(p: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new OfflineError("timeout")), SEND_TIMEOUT_MS);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(new OfflineError(String(e))); });
  });
}
const OFFLINE_MSG = "Sin conexión con el servidor.";
/** Await a server action without ever leaving the screen stuck: a network failure becomes an error result. */
async function safeAction<T>(p: Promise<T>): Promise<T | { ok: false; error: string }> {
  try {
    return await p;
  } catch {
    setOnline(false);
    return { ok: false, error: OFFLINE_MSG };
  }
}

function setOnline(online: boolean) {
  if (posStore.get().online === online) return;
  posStore.set({ online });
  // The server answered again: whatever waited goes out now.
  if (online) wakeOffline();
}

/** Provisional folio for labels printed offline: L-1, L-2… per Bogotá day. */
function offlineFolio(): string {
  const KEY = "pos:offline-folio";
  const day = bogotaDay();
  let n = 1;
  try {
    const prev = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as { day: string; n: number } | null;
    if (prev && prev.day === day) n = prev.n + 1;
    window.localStorage.setItem(KEY, JSON.stringify({ day, n }));
  } catch { /* private mode */ }
  return `L-${n}`;
}

let retryTimer: ReturnType<typeof setTimeout> | null = null;
/** Put waiting jobs back in line and send them (reconnect, timer, or the cashier). */
function wakeOffline() {
  if (!posStore.get().outbox.some((j) => j.status === "offline")) return;
  posStore.set((st) => ({ ...st, outbox: st.outbox.map((j) => (j.status === "offline" ? { ...j, status: "sending" } : j)) }));
  void runOutbox(true);
}
function scheduleOfflineRetry() {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    wakeOffline();
  }, 15_000);
}
let connectivityWired = false;
/** Follow the browser's connection state; a reconnect flushes the queue at once. */
export function watchConnectivity() {
  if (connectivityWired || typeof window === "undefined") return;
  connectivityWired = true;
  setOnline(navigator.onLine);
  window.addEventListener("online", () => {
    setOnline(true);
    wakeOffline();
    void refreshPendientes();
  });
  window.addEventListener("offline", () => setOnline(false));
}
function enqueueOutbox(job: OutboxItem) {
  posStore.set((st) => ({ ...st, outbox: [...st.outbox, job] }));
  persistOutbox();
  logVentaLocal(job);
  void runOutbox();
}
let outboxRunning = false;
/**
 * Send queued orders in order. While the server is known to be unreachable a
 * new order skips the network (its labels must print now, not after a 30 s
 * timeout); `probe` lets the first job try anyway to find out if it is back.
 */
export async function runOutbox(probe = false) {
  if (outboxRunning) return;
  outboxRunning = true;
  let tryNetwork = probe || posStore.get().online;
  try {
    for (;;) {
      const job = posStore.get().outbox.find((j) => j.status === "sending");
      if (!job) break;
      let res: Awaited<ReturnType<typeof crearOrden>> | Awaited<ReturnType<typeof guardarPendiente>>;
      const ref = { clientRef: job.id, createdAt: job.createdAt, folioLocal: job.printed?.folio };
      try {
        if (!tryNetwork || (typeof navigator !== "undefined" && !navigator.onLine)) throw new OfflineError("offline");
        res = await withTimeout(job.kind === "pagada"
          ? crearOrden({ ...job.base, ...ref, payment: job.payment })
          : guardarPendiente({ ...job.base, ...ref }));
      } catch {
        // No server: the sale is safe in the queue. Print its labels now so
        // the bar keeps working, and send it when the connection is back.
        setOnline(false);
        tryNetwork = false;
        let printed = job.printed;
        if (!printed) {
          const folio = offlineFolio();
          printed = { folio, enlaces: printSaleLabels({ ...job.snapshot, catalog: posStore.get().catalog }, folio, null) };
          printJobTicket(job, folio, "comanda");
        }
        const recibo = job.recibo || (job.kind === "pagada" && printJobTicket(job, printed.folio, "recibo-auto"));
        posStore.set((st) => ({
          ...st,
          outbox: st.outbox.map((j) => (j.id === job.id ? { ...j, status: "offline", error: OFFLINE_MSG, printed, recibo } : j)),
          ...(st.receiptJobId === job.id ? { orderNo: printed.folio } : {}),
        }));
        persistOutbox();
        scheduleOfflineRetry();
        continue;
      }
      setOnline(true);
      if (res.ok) {
        const folio = res.folio;
        const change = Number((res as { change?: number }).change ?? 0);
        posStore.set((st) => ({
          ...st,
          outbox: st.outbox.filter((j) => j.id !== job.id),
          ...(st.receiptJobId === job.id ? { orderNo: folio, sent: true, lastChange: change, lastTotal: res.total, receiptJobId: null, receiptOrdenId: res.ordenId } : {}),
        }));
        if (job.printed) {
          if (job.printed.enlaces.length) void registrarEnlacesVenta(res.ordenId, job.printed.enlaces);
        } else {
          printSaleLabels({ ...job.snapshot, catalog: posStore.get().catalog }, folio, res.ordenId);
          printJobTicket(job, folio, "comanda");
        }
        if (job.kind === "pagada" && !job.recibo) printJobTicket(job, job.printed?.folio ?? folio, "recibo-auto");
        void refreshPendientes();
        if (posStore.get().view === "ordenes") void refreshOrdenes();
        nudge("ordenes");
      } else {
        const error = res.error;
        posStore.set((st) => ({ ...st, outbox: st.outbox.map((j) => (j.id === job.id ? { ...j, status: "failed", error } : j)) }));
      }
      persistOutbox();
    }
  } finally {
    outboxRunning = false;
    persistOutbox();
  }
}
export function retryOutbox(id?: string) {
  posStore.set((st) => ({ ...st, outbox: st.outbox.map((j) => (j.status !== "sending" && (!id || j.id === id) ? { ...j, status: "sending", error: null } : j)) }));
  persistOutbox();
  void runOutbox(true);
}
/** Drop a failed order for good (the cashier decided it is not coming back). */
export function dropOutbox(id: string) {
  posStore.set((st) => ({ ...st, outbox: st.outbox.filter((j) => j.id !== id), receiptJobId: st.receiptJobId === id ? null : st.receiptJobId }));
  persistOutbox();
}
/** Id of a queued order shown in Pedidos: the outbox job id behind a prefix. */
export const LOCAL_ORDER = "local:";
const jobIdOf = (ordenId: string) => (ordenId.startsWith(LOCAL_ORDER) ? ordenId.slice(LOCAL_ORDER.length) : null);

/**
 * The orders still in this register's queue, shaped like stored ones so the
 * Pedidos view can list them next to what the server returned — offline a
 * sale must not vanish from the screen until it syncs.
 */
export function queuedOrders(s: Pick<PosState, "outbox" | "catalog">): PosOrder[] {
  return s.outbox.map((j) => {
    const createdAt = new Date(j.createdAt).toISOString();
    const items = j.snapshot.order.map((l, i) => ({
      id: `${j.id}-${i}`,
      kind: l.kind,
      productoId: l.kind === "item" ? l.id : null,
      comboId: l.kind === "combo" ? l.id : null,
      name: l.name,
      qty: l.qty,
      unitPrice: modLinePrice(l, s.catalog),
      mods: l.mods ?? {},
      position: i,
      customer: l.customer ?? "",
    }));
    const pagada = j.kind === "pagada";
    return {
      id: LOCAL_ORDER + j.id,
      folio: j.printed?.folio ?? "…",
      status: j.kind,
      orderType: j.base.orderType,
      total: j.snapshot.total,
      sinGluten: j.base.sinGluten,
      note: j.base.note ?? "",
      customerName: j.base.customerName ?? "",
      customerNames: j.base.customerNames ?? [],
      createdAt,
      paidAt: pagada ? createdAt : null,
      entregadaAt: null,
      paymentMethod: pagada ? j.payment?.method ?? null : null,
      seLoLlevamos: j.base.seLoLlevamos ?? false,
      porVerificar: pagada ? null : j.base.porVerificar ?? null,
      baristaId: j.base.baristaId ?? null,
      tendered: pagada ? j.payment?.tendered ?? null : null,
      change: pagada ? j.snapshot.change : 0,
      paid: 0,
      pagos: [],
      items,
      mergedInto: null,
      mergedIntoFolio: null,
      local: j.status,
    };
  });
}

function newJobId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Go to the tender screen (Square "Charge"), optionally with the method preselected. */
export function startTender(method?: PayMethod) {
  const s = posStore.get();
  if (!s.order.length) return;
  posStore.set({ view: "tender", tendered: null, approvalCode: "", sendError: null, sheet: null, ticketOpen: false, lastPagos: null, ...(method ? { payMethod: method } : {}) });
}

/**
 * One-tap charge from the ticket («Transferencia»): open the tender with the
 * method set and complete the sale at once (cash would need the amount, so
 * it goes through the tender screen instead). Same path as confirming on the
 * tender screen — completeSale owns the outbox / pending logic.
 */
export function payNow(method: Exclude<PayMethod, "efectivo">) {
  const s = posStore.get();
  if (!s.order.length || s.sending) return;
  startTender(method);
  void completeSale();
}
/**
 * Cash with one tap from the ticket: «Exacto» or the bill the customer hands
 * over. Same path as confirming on the cash screen (completeSale); the change
 * shows on the receipt screen.
 */
export function quickCash(recibido: number) {
  const s = posStore.get();
  if (!s.order.length || s.sending) return;
  if (recibido < orderTotal(s.order, s.catalog)) return;
  posStore.set({ payMethod: "efectivo", tendered: recibido, approvalCode: "", sendError: null, sheet: null, ticketOpen: false, lastPagos: null });
  void completeSale();
}
export function cancelTender() {
  const s = posStore.get();
  if (s.pending?.mode === "charge" && s.split) {
    // Charging one person: back to the people.
    posStore.set({ view: "personas", splitTarget: null, tendered: null, approvalCode: "", sendError: null });
    return;
  }
  if (s.pending?.mode === "charge") {
    // The ticket only held the order for the summary — drop it and go back to Pedidos.
    resetConversation();
    openOrdenes();
    return;
  }
  posStore.set({ view: "sale", tendered: null, sendError: null });
}

/** Amount the tender screen charges: what is still owed on a pending order, else the ticket. */
export function ticketTotal(s: PosState): number {
  return s.pending?.mode === "charge" ? Math.max(0, s.pending.total - s.pending.paid) : orderTotal(s.order, s.catalog);
}

// ── paying in parts ─────────────────────────────────────────────
export type SplitTarget = { kind: "share"; customer: string | null } | { kind: "rest" };

/** A stored order's bill split by person. */
export function orderShares(o: Pick<PosOrder, "items" | "customerNames">): PersonShare[] {
  return splitByPerson(
    o.items.map((it) => ({ name: it.name, qty: it.qty, unitPrice: it.unitPrice, customer: it.customer })),
    rebuildPeople(o),
  );
}
/** The bill split by person: stored lines when charging a pendiente, live lines otherwise. */
export function ticketShares(s: PosState): PersonShare[] {
  if (s.pending?.mode === "charge") {
    return splitByPerson(
      s.pending.items.map((it) => ({ name: it.name, qty: it.qty, unitPrice: it.unitPrice, customer: it.customer })),
      s.pending.people,
    );
  }
  return splitByPerson(
    s.order.map((l) => ({ name: l.name, qty: l.qty, unitPrice: modLinePrice(l, s.catalog), customer: l.customer ?? "" })),
    s.people,
  );
}
/** What the tender charges right now: one share, the rest, or the whole ticket. */
export function tenderAmount(s: PosState): number {
  if (s.pending?.mode === "charge" && s.split && s.splitTarget) {
    if (s.splitTarget.kind === "rest") return ticketTotal(s);
    const who = s.splitTarget.customer;
    const share = ticketShares(s).find((sh) => sh.customer === who);
    if (!share) return 0;
    return Math.max(0, share.amount - shareStatus(share, s.pending.pagos, false).paid);
  }
  return ticketTotal(s);
}
export function pickShare(target: SplitTarget | null) {
  posStore.set({ splitTarget: target, tendered: null, sendError: null });
}
export function stopSplit() {
  posStore.set({ split: false, splitTarget: null, tendered: null, sendError: null });
}
/**
 * Switch the tender to per-person mode. Splitting always works on a stored
 * order: a fresh ticket is saved as pendiente first (its labels print on
 * that first send) and then reopened for charging.
 */
export async function startSplit() {
  const s = posStore.get();
  if (s.sending) return;
  if (s.pending?.mode === "charge") {
    posStore.set({ view: "personas", split: true, splitTarget: null, tendered: null, sendError: null });
    return;
  }
  if (!(await storeForCharge())) return;
  posStore.set({ view: "personas", split: true, splitTarget: null, tendered: null, payMethod: "efectivo", sendError: null });
}
/**
 * Paying in parts works on a stored order: save the ticket as pendiente
 * (labels and comanda print on that first send) and load it for charging.
 */
async function storeForCharge(): Promise<boolean> {
  const s = posStore.get();
  if (s.pending?.mode === "charge") return true;
  if (!s.online) {
    posStore.set({ sendError: "Sin internet no se puede cobrar por partes: cobra con un solo método o espera la conexión." });
    return false;
  }
  const res = await persistPending();
  if (!res.ok) return false;
  // Fetch the stored order directly: refreshPendientes is single-flight and
  // persistPending just kicked one off, so awaiting it would return at once.
  const list = await safeAction(listarPendientes());
  const o = list.ok ? list.orders.find((x) => x.id === res.ordenId) : undefined;
  if (!o) {
    posStore.set({ sendError: "El pedido se guardó, pero no se pudo abrir para cobrar. Búscalo en Pedidos." });
    return false;
  }
  loadPending(o, "charge");
  return true;
}

// ── «Pago mixto»: one order, several methods ────────────────────
/**
 * Open «Pago mixto» (/pos/pedidos/<id>/mixto): the order is paid in parts —
 * cash, transfer, datáfono — each saved as an orden_pagos row the moment it
 * is added, so an approved datáfono part is never lost if the rest fails.
 * `efectivoRecibido`: the cash already handed over on the Efectivo page
 * («Faltan $X · pagar con otro método») becomes the first part.
 */
export async function startMixto(efectivoRecibido?: number) {
  const s = posStore.get();
  if (s.sending) return;
  if (!(await storeForCharge())) return;
  posStore.set({ view: "mixto", split: false, splitTarget: null, tendered: null, approvalCode: "", payMethod: "efectivo", lastPagos: null, sendError: null });
  const owed = ticketTotal(posStore.get());
  if (efectivoRecibido && efectivoRecibido > 0 && owed > 0) {
    await payMixtoPart({ method: "efectivo", amount: Math.min(efectivoRecibido, owed), tendered: efectivoRecibido, approvalCode: null });
  }
}
/** Add one part. Cash may be more than what is left (the difference is change); the others may not. */
export async function payMixtoPart(part: { method: PayMethod; amount: number; tendered: number | null; approvalCode: string | null }): Promise<boolean> {
  const s = posStore.get();
  if (!s.pending || s.pending.mode !== "charge" || s.sending) return false;
  const owed = ticketTotal(s);
  if (part.amount <= 0 || part.amount > owed) {
    posStore.set({ sendError: "El monto no puede pasar de lo que falta." });
    return false;
  }
  posStore.set({ sending: true, sendError: null });
  const res = await safeAction(registrarPago({
    ordenId: s.pending.id,
    customerName: null,
    payment: { method: part.method, tendered: part.method === "efectivo" ? part.tendered ?? part.amount : null, approvalCode: part.method === "datafono" ? part.approvalCode : null },
    amount: part.amount,
  }));
  if (!res.ok) {
    posStore.set({ sending: false, sendError: res.error });
    return false;
  }
  posStore.set((st) => ({ ...st, sending: false, approvalCode: "", pending: st.pending ? { ...st.pending, paid: res.paid, pagos: res.pagos } : st.pending }));
  if (res.status === "pagada") finishMixto(res);
  void refreshPendientes();
  nudge("ordenes");
  return true;
}
function finishMixto(res: { folio: string; ordenId: string; total: number; pagos: OrderPayment[] }) {
  const s = posStore.get();
  posStore.set({
    sent: true,
    orderNo: res.folio,
    receiptOrdenId: res.ordenId,
    view: "done",
    receiptKind: "pagada",
    lastTotal: res.total,
    // Every cash part's change, handed back together at the end.
    lastChange: res.pagos.reduce((n, p) => n + p.change, 0),
    lastMethod: summarizeMethod(res.pagos.map((p) => p.method)) ?? s.payMethod,
    lastPagos: res.pagos.length > 1 ? res.pagos : null,
  });
  printReceipt();
}
/** Take back one part (entered by mistake, transfer that didn't land). */
export async function quitarPagoMixto(pagoId: string) {
  const s = posStore.get();
  if (!s.pending || s.sending) return;
  posStore.set({ sending: true, sendError: null });
  const res = await safeAction(quitarPago({ ordenId: s.pending.id, pagoId }));
  if (!res.ok) {
    posStore.set({ sending: false, sendError: res.error });
    return;
  }
  posStore.set((st) => ({ ...st, sending: false, pending: st.pending ? { ...st.pending, paid: res.paid, pagos: res.pagos } : st.pending }));
  void refreshPendientes();
  nudge("ordenes");
}
/** Leave «Pago mixto»: the order stays in Pedidos with what was paid (or back to a single method when nothing was). */
export function closeMixto(to: "pedidos" | "metodo") {
  const s = posStore.get();
  if (to === "metodo" && s.pending && s.pending.paid === 0) {
    posStore.set({ view: "tender", payMethod: "efectivo", tendered: null, approvalCode: "", sendError: null });
    return;
  }
  resetConversation();
  openOrdenes();
}
/** Open a stored order's «Pago mixto» from Pedidos or a reload. */
export function chargePendingMixto(o: PendingOrder) {
  loadPending(o, "charge");
  posStore.set({ view: "mixto", tendered: null, payMethod: "efectivo", lastPagos: null });
  void refreshPendientes();
}
/** Take the selected share (or the rest) with the chosen method. */
export async function paySplit() {
  const s = posStore.get();
  if (!s.pending || s.pending.mode !== "charge" || !s.splitTarget || s.sending) return;
  const amount = tenderAmount(s);
  if (amount <= 0) return;
  const tendered = s.payMethod === "efectivo" ? s.tendered ?? amount : null;
  if (tendered !== null && tendered < amount) {
    posStore.set({ sendError: "El efectivo recibido es menor que el monto." });
    return;
  }
  posStore.set({ sending: true, sendError: null });
  const target = s.splitTarget;
  const res = await safeAction(registrarPago({
    ordenId: s.pending.id,
    customerName: target.kind === "share" ? target.customer : null,
    payment: { method: s.payMethod, tendered, approvalCode: s.approvalCode.trim() || null },
    amount: target.kind === "share" ? amount : undefined,
  }));
  if (!res.ok) {
    posStore.set({ sending: false, sendError: res.error });
    return;
  }
  if (res.status === "pagada") {
    posStore.set({
      sending: false,
      sent: true,
      orderNo: res.folio,
      receiptOrdenId: s.pending.id,
      view: "done",
      receiptKind: "pagada",
      lastTotal: res.total,
      lastChange: res.change,
      lastMethod: summarizeMethod(res.pagos.map((p) => p.method)) ?? s.payMethod,
      split: false,
      splitTarget: null,
    });
    printReceipt();
  } else {
    // Back to the people: the next one pays (or the rest).
    posStore.set((st) => ({
      ...st,
      sending: false,
      splitTarget: null,
      tendered: null,
      approvalCode: "",
      view: "personas",
      pending: st.pending ? { ...st.pending, paid: res.paid, pagos: res.pagos } : st.pending,
    }));
  }
  void refreshPendientes();
  nudge("ordenes");
}

/**
 * Persist the sale with its tender. Cash requires `tendered >= total`; the
 * server recomputes prices and the change, we only echo it on the receipt.
 * When a pending order is loaded, edits are saved first and then the stored
 * order is charged (cobrarPendiente) instead of creating a new one.
 */
export async function completeSale() {
  const s = posStore.get();
  if (!s.order.length || s.sending) return;
  if (s.order.some((l) => l.missing)) {
    posStore.set({ sendError: "Quita el producto no disponible para continuar." });
    return;
  }
  const faltan = faltaDomicilio(s.orderType === "domicilio" ? s.domicilio : null);
  if (faltan.length) {
    posStore.set({ sendError: `Falta en el domicilio: ${faltan.join(", ")}.` });
    return;
  }
  const total = ticketTotal(s);
  const tendered = s.payMethod === "efectivo" ? s.tendered ?? total : null;
  if (s.payMethod === "efectivo" && tendered !== null && tendered < total) {
    posStore.set({ sendError: "El efectivo recibido es menor que el total." });
    return;
  }
  posStore.set({ sending: true, sendError: null });
  const base = {
    orderType: s.orderType,
    sinGluten: s.noteSinGluten,
    lines: linesPayload(s.order),
    customerName: s.customerName.trim() || undefined,
    customerNames: s.people.length ? s.people : undefined,
    note: s.note.trim() || undefined,
    baristaId: s.barista?.id,
    creadoPor: s.person?.id,
    seLoLlevamos: s.seLoLlevamos || undefined,
    ...domicilioPayload(s),
  };
  const payment = { method: s.payMethod, tendered, approvalCode: s.payMethod === "datafono" ? s.approvalCode.trim() || null : null };

  const queuedId = s.pending ? jobIdOf(s.pending.id) : null;
  if (queuedId) {
    // A «pagar después» order that never reached the server: charging it just
    // turns its queued job into a paid sale (no new labels — they printed).
    const job = s.outbox.find((j) => j.id === queuedId);
    if (!job || job.status === "sending") {
      posStore.set({ sending: false, sendError: job ? "El pedido se está enviando; intenta en un momento." : "El pedido ya no está en la cola." });
      return;
    }
    const change = tendered !== null ? tendered - total : 0;
    posStore.set((st) => ({
      ...st,
      outbox: st.outbox.map((j) => (j.id === queuedId
        ? { ...j, kind: "pagada" as const, payment, status: "sending" as const, error: null, snapshot: { ...j.snapshot, change } }
        : j)),
      sending: false, sent: false, orderNo: job.printed?.folio ?? "…", view: "done", receiptKind: "pagada",
      lastTotal: total, lastChange: change, lastMethod: s.payMethod, receiptJobId: queuedId,
    }));
    persistOutbox();
    void runOutbox();
    return;
  }

  if (!s.pending) {
    // A new sale: hand it to the outbox and open the receipt right away.
    const change = tendered !== null ? tendered - total : 0;
    const job: OutboxItem = {
      id: newJobId(), kind: "pagada", status: "sending", error: null, createdAt: Date.now(),
      base, payment, snapshot: { order: s.order, people: s.people, customerName: s.customerName, total, change },
    };
    posStore.set({
      sending: false, sent: false, orderNo: "…", view: "done", receiptKind: "pagada",
      lastTotal: total, lastChange: change, lastMethod: s.payMethod, receiptJobId: job.id,
    });
    enqueueOutbox(job);
    return;
  }
  let res: Awaited<ReturnType<typeof crearOrden>>;
  if (s.pending) {
    if (s.pending.mode === "edit") {
      const saved = await safeAction(guardarPendiente({ ...base, ordenId: s.pending.id }));
      if (!saved.ok) {
        posStore.set({ sending: false, sendError: saved.error });
        return;
      }
      printComandaEditada(s, saved.folio, false);
      // Cash was validated against the client total; re-check against the saved one.
      if (tendered !== null && tendered < saved.total) {
        posStore.set({ sending: false, sendError: "El efectivo recibido es menor que el total." });
        return;
      }
    }
    res = await safeAction(cobrarPendiente({ ordenId: s.pending.id, payment }));
  } else {
    res = await safeAction(crearOrden({ ...base, payment }));
  }

  if (res.ok) {
    posStore.set({
      sent: true,
      sending: false,
      orderNo: res.folio,
      receiptOrdenId: res.ordenId,
      view: "done",
      lastChange: res.change,
      lastTotal: res.total,
      lastMethod: s.payMethod,
      receiptKind: "pagada",
    });
    printReceipt();
    // A pending order already got its labels when it was sent.
    void refreshPendientes();
    nudge("ordenes");
  } else posStore.set({ sending: false, sendError: res.error });
}

/**
 * "Enviar · pagar después": persist the ticket as a pending order (or re-save
 * the pending order being edited) and free the register. The kitchen label
 * prints on the first send only.
 */
export async function savePending(opts: { porVerificar?: boolean } = {}) {
  const s = posStore.get();
  const porVerificar = opts.porVerificar ? ("transferencia" as const) : undefined;
  if (!s.pending) {
    if (!s.order.length || s.sending) return;
    if (s.order.some((l) => l.missing)) {
      posStore.set({ sendError: "Quita el producto no disponible para continuar." });
      return;
    }
    const faltan = faltaDomicilio(s.orderType === "domicilio" ? s.domicilio : null);
    if (faltan.length) {
      posStore.set({ sendError: `Falta en el domicilio: ${faltan.join(", ")}.` });
      return;
    }
    const total = orderTotal(s.order, s.catalog);
    const job: OutboxItem = {
      id: newJobId(), kind: "pendiente", status: "sending", error: null, createdAt: Date.now(),
      base: {
        orderType: s.orderType,
        sinGluten: s.noteSinGluten,
        lines: linesPayload(s.order),
        customerName: s.customerName.trim() || undefined,
        customerNames: s.people.length ? s.people : undefined,
        note: s.note.trim() || undefined,
        baristaId: s.barista?.id,
        creadoPor: s.person?.id,
        seLoLlevamos: s.seLoLlevamos || undefined,
        ...domicilioPayload(s),
        porVerificar,
      },
      snapshot: { order: s.order, people: s.people, customerName: s.customerName, total, change: 0 },
    };
    posStore.set({ sending: false, sent: false, orderNo: "…", view: "done", lastChange: 0, lastTotal: total, receiptKind: "pendiente", receiptJobId: job.id });
    enqueueOutbox(job);
    return;
  }
  const res = await persistPending(porVerificar);
  if (!res.ok) return;
  posStore.set({
    sent: true,
    orderNo: res.folio,
    receiptOrdenId: res.ordenId,
    view: "done",
    lastChange: 0,
    lastTotal: res.total,
    receiptKind: "pendiente",
  });
}

/**
 * Store the ticket as a pending order (or re-save the one being edited)
 * without leaving the current screen. Labels print on the first send only.
 */
async function persistPending(porVerificar?: "transferencia"): Promise<{ ok: true; folio: string; ordenId: string; total: number } | { ok: false }> {
  const s = posStore.get();
  if (!s.order.length || s.sending) return { ok: false };
  if (s.order.some((l) => l.missing)) {
    posStore.set({ sendError: "Quita el producto no disponible para continuar." });
    return { ok: false };
  }
  const faltan = faltaDomicilio(s.orderType === "domicilio" ? s.domicilio : null);
  if (faltan.length) {
    posStore.set({ sendError: `Falta en el domicilio: ${faltan.join(", ")}.` });
    return { ok: false };
  }
  posStore.set({ sending: true, sendError: null });
  const res = await safeAction(guardarPendiente({
    ordenId: s.pending?.id,
    orderType: s.orderType,
    sinGluten: s.noteSinGluten,
    lines: linesPayload(s.order),
    customerName: s.customerName.trim() || undefined,
    customerNames: s.people.length ? s.people : undefined,
    note: s.note.trim() || undefined,
    creadoPor: s.person?.id,
    seLoLlevamos: s.seLoLlevamos,
    ...domicilioPayload(s),
    ...(porVerificar && !s.pending ? { porVerificar } : {}),
  }));
  if (!res.ok) {
    posStore.set({ sending: false, sendError: res.error });
    return { ok: false };
  }
  posStore.set({ sending: false });
  if (!s.pending) {
    printSaleLabels({ order: s.order, people: s.people, customerName: s.customerName, catalog: s.catalog }, res.folio, res.ordenId);
    if (getTicketState().comanda) printComanda(saleTicket("comanda", {
      order: s.order, customerName: s.customerName, folio: res.folio, catalog: s.catalog,
      orderType: s.orderType, sinGluten: s.noteSinGluten, note: s.note, seLoLlevamos: s.seLoLlevamos, baristaId: s.barista?.id,
      pendiente: true, porVerificar: !!porVerificar,
    }));
  } else if (s.pending.mode === "edit") printComandaEditada(s, res.folio, true);
  void refreshPendientes();
  nudge("ordenes");
  return { ok: true, folio: res.folio, ordenId: res.ordenId, total: res.total };
}

// ── pending list ────────────────────────────────────────────────
let refreshing = false;
let refreshAgain = false;
/** A WhatsApp order still in its minute: reload the queue when it shows up (owner, 18-dic). */
let timerWa: number | null = null;
function programarWa(siguienteWaEn: string | null | undefined) {
  if (typeof window === "undefined") return;
  if (timerWa != null) window.clearTimeout(timerWa);
  timerWa = null;
  if (!siguienteWaEn) return;
  const ms = Math.min(Math.max(Date.parse(siguienteWaEn) - Date.now() + 1_000, 1_000), 5 * 60_000);
  timerWa = window.setTimeout(() => {
    timerWa = null;
    void refreshPendientes();
  }, ms);
}
/**
 * Reload the org's open orders. Single-flight, but a call that arrives while
 * one is in progress queues exactly one more run — a sale that lands during
 * a refresh must not leave the badge stale until the next tick.
 */
const PENDIENTES_KEY = "pos:pendientes";
/** Pending orders this station has already seen (null until the first server load), for the arrival chime. */
let pendientesConocidos: Set<string> | null = null;
/** What a stored order's lines are, ignoring row ids (every save makes new ones). */
const lineasFirma = (items: PendingOrder["items"]) =>
  JSON.stringify([...items].sort((a, b) => a.position - b.position).map((i) => [i.kind, i.productoId ?? i.comboId, i.qty, i.customer, i.mods]));
/** Show the last known queue immediately; the refresh that follows corrects it. */
export function hydratePendientes() {
  try {
    const raw = window.localStorage.getItem(PENDIENTES_KEY);
    if (!raw) return;
    const cached = JSON.parse(raw) as PendingOrder[];
    posStore.set((st) => (st.pendientes.length ? st : { ...st, pendientes: cached }));
  } catch { /* ignore */ }
}
export async function refreshPendientes() {
  if (refreshing) {
    refreshAgain = true;
    return;
  }
  refreshing = true;
  posStore.set({ pendientesLoading: true });
  try {
    do {
      refreshAgain = false;
      try {
        const res = await listarPendientes();
        setOnline(true);
        if (res.ok) {
          const nuevos = pedidosNuevos(pendientesConocidos, res.orders, Date.now());
          pendientesConocidos = new Set([...(pendientesConocidos ?? []), ...res.orders.map((o) => o.id)]);
          if (nuevos.length) sonarAlerta();
          programarWa(res.siguienteWaEn);
          void imprimirComandasWhatsapp(res.orders);
          posStore.set((st) => {
            // A pending order loaded for payment follows the stored total, so
            // the tender never shows a number the server won't charge.
            const fresh = st.pending?.mode === "charge" ? res.orders.find((o) => o.id === st.pending!.id) : undefined;
            try { window.localStorage.setItem(PENDIENTES_KEY, JSON.stringify(res.orders)); } catch { /* ignore */ }
            // The lines too: «Dividir por persona» saves the ticket's lines, so
            // a ticket opened from a stale queue (an edit made a moment ago, or
            // on another device) would put the old lines back. Not while a
            // split is being saved — the server copy is behind it then.
            const relinea = !!fresh && st.pending?.mode === "charge" && !personasSave && lineasFirma(fresh.items) !== lineasFirma(st.pending.items);
            return {
              ...st,
              pendientes: res.orders,
              pendientesError: null,
              ...(relinea && fresh ? { order: rebuildLines(fresh, st.catalog).lines, people: rebuildPeople(fresh) } : {}),
              pending: fresh && st.pending
                ? { ...st.pending, total: fresh.total, paid: fresh.paid, pagos: fresh.pagos, items: fresh.items, people: rebuildPeople(fresh) }
                : st.pending,
            };
          });
        } else posStore.set({ pendientesError: res.error });
      } catch {
        setOnline(false);
        posStore.set({ pendientesError: "Sin conexión con el servidor." });
      }
    } while (refreshAgain);
  } finally {
    refreshing = false;
    posStore.set({ pendientesLoading: false });
  }
}
// ── Pedidos view (queue + history) ──────────────────────────────
let ordenesReq = 0;
const ordenesKey = (s: Pick<PosState, "ordenesTab" | "ordenesDay">) => `pos:ordenes:${s.ordenesTab}:${s.ordenesTab === "pendiente" ? "" : s.ordenesDay}`;
/** Reload the Pedidos view for the current tab/day. Latest request wins. */
export async function refreshOrdenes() {
  const s = posStore.get();
  const req = ++ordenesReq;
  posStore.set({ ordenesLoading: true });
  try {
    const res = await listarOrdenes({ status: s.ordenesTab, day: s.ordenesDay });
    if (req !== ordenesReq) return;
    setOnline(true);
    if (res.ok) {
      posStore.set({ ordenes: res.orders, ordenesError: null, ordenesLoading: false });
      try { window.localStorage.setItem(ordenesKey(s), JSON.stringify(res.orders)); } catch { /* ignore */ }
    } else posStore.set({ ordenesError: res.error, ordenesLoading: false });
  } catch {
    if (req !== ordenesReq) return;
    setOnline(false);
    // Offline: the last list this register saw for the tab/day (the pending
    // queue keeps its own cache), plus the queued orders the view adds itself.
    let cached: PosOrder[] | null = null;
    try { cached = JSON.parse(window.localStorage.getItem(ordenesKey(s)) ?? "null") as PosOrder[] | null; } catch { /* ignore */ }
    if (!cached && s.ordenesTab === "pendiente") cached = s.pendientes;
    posStore.set({
      ordenes: cached ?? [],
      ordenesError: "Sin conexión: se muestra lo último guardado en esta caja.",
      ordenesLoading: false,
    });
  }
}
/** Open the Pedidos screen (defaults to the pending queue). */
export function openOrdenes(tab?: OrdersTab) {
  posStore.set((st) => ({
    ...st,
    view: "ordenes",
    sheet: null,
    ordenesTab: tab ?? st.ordenesTab,
  }));
  void refreshOrdenes();
  void refreshPendientes();
}
/** The Etiquetas screen: print or reprint a name / cup / phrase label on demand. */
// ── «Hoy en ventas» ──────────────────────────────────────────────
export function openVentas() {
  posStore.set({ view: "ventas", sheet: null, ticketOpen: false });
}
export function closeVentas() {
  posStore.set({ view: "sale" });
}
/** «Ofrécelos»: back to the sale with the products that haven't sold, as a filter. */
export function offerUnsold(label: string, ids: string[]) {
  posStore.set({ view: "sale", search: "", catalogFilter: { label, ids, intro: "Ofrécelos:" }, highlightId: null });
}

/**
 * Every order this device rang up (paid or «pagar después»), kept 8 days in
 * localStorage: offline, «Hoy en ventas» can only count what this tablet sold.
 */
const VENTAS_LOCAL_KEY = "pos:ventas-local";
const VENTAS_LOCAL_DAYS = 8;
export function ventasLocales(): VentaOrden[] {
  try {
    return (JSON.parse(window.localStorage.getItem(VENTAS_LOCAL_KEY) ?? "[]") as VentaOrden[]) ?? [];
  } catch {
    return [];
  }
}
function logVentaLocal(job: OutboxItem) {
  try {
    const cutoff = Date.now() - VENTAS_LOCAL_DAYS * 86_400_000;
    const prev = ventasLocales().filter((o) => Date.parse(o.createdAt) >= cutoff && o.id !== job.id);
    const row: VentaOrden = {
      id: job.id,
      status: job.kind,
      total: job.snapshot.total,
      createdAt: new Date(job.createdAt).toISOString(),
      method: job.kind === "pagada" ? job.payment?.method ?? null : null,
      merged: false,
      createdBy: job.base.creadoPor ?? null,
      baristaId: job.base.baristaId ?? null,
      items: job.snapshot.order.map((l) => ({ key: l.id, name: l.name, qty: l.qty })),
      pagos: [],
    };
    window.localStorage.setItem(VENTAS_LOCAL_KEY, JSON.stringify([...prev, row].slice(-1500)));
  } catch { /* private mode: offline totals stay empty */ }
}

export function openEtiquetas() {
  posStore.set({ view: "etiquetas", sheet: null, ticketOpen: false });
}
export function closeEtiquetas() {
  posStore.set({ view: "sale" });
}
// ── Barista on the bar ───────────────────────────────────────────
const BARISTA_KEY = "pos:barista";
/** Restore this register's barista, if they're still on the team. */
export function hydrateBarista() {
  try {
    const saved = JSON.parse(window.localStorage.getItem(BARISTA_KEY) ?? "null") as PosBarista | null;
    const b = saved && posStore.get().catalog.equipo.find((m) => m.id === saved.id);
    if (b) posStore.set({ barista: b });
  } catch { /* private mode */ }
}
export function setBarista(b: PosBarista | null) {
  posStore.set({ barista: b, baristaPicker: false });
  try {
    if (b) window.localStorage.setItem(BARISTA_KEY, JSON.stringify(b));
    else window.localStorage.removeItem(BARISTA_KEY);
  } catch { /* private mode */ }
}
export function openBaristaPicker() {
  posStore.set({ baristaPicker: true });
}
export function closeBaristaPicker() {
  posStore.set({ baristaPicker: false });
}

export function openPuntos() {
  posStore.set({ view: "puntos", sheet: null, ticketOpen: false });
}
export function closePuntos() {
  posStore.set({ view: "sale" });
}
export function closeOrdenes() {
  posStore.set({ view: "sale", ordenSel: null });
}
export function setOrdenesTab(tab: OrdersTab) {
  posStore.set({ ordenesTab: tab, ordenSel: null, ordenes: [], merge: { ...MERGE_OFF } });
  void refreshOrdenes();
}
export function setOrdenesDay(day: string) {
  posStore.set({ ordenesDay: day, ordenSel: null, ordenes: [] });
  void refreshOrdenes();
}
export function selectOrden(id: string | null) {
  posStore.set((st) => ({ ...st, ordenSel: st.ordenSel === id ? null : id }));
}

// ── combining pending orders ────────────────────────────────────
const MERGE_OFF = { on: false, sel: [] as string[], target: null, targetChosen: false, confirming: false, busy: false, error: null };
export function startMerge() {
  posStore.set({ merge: { ...MERGE_OFF, on: true }, ordenSel: null });
}
export function cancelMerge() {
  posStore.set({ merge: { ...MERGE_OFF } });
}
/** Tap a card while combining: in or out of the selection; the oldest folio is the target unless chosen. */
export function toggleMergeSel(id: string) {
  posStore.set((st) => {
    const sel = st.merge.sel.includes(id) ? st.merge.sel.filter((x) => x !== id) : [...st.merge.sel, id];
    // A target the cashier picked sticks while it stays selected; otherwise the oldest folio.
    const keep = st.merge.targetChosen && st.merge.target && sel.includes(st.merge.target);
    const target = keep ? st.merge.target : defaultMergeTarget(st.ordenes.filter((o) => sel.includes(o.id)));
    return { ...st, merge: { ...st.merge, sel, target, targetChosen: !!keep, error: null } };
  });
}
export function setMergeTarget(id: string) {
  posStore.set((st) => (st.merge.sel.includes(id) ? { ...st, merge: { ...st.merge, target: id, targetChosen: true } } : st));
}
export function setMergeConfirming(on: boolean) {
  posStore.set((st) => ({ ...st, merge: { ...st.merge, confirming: on, error: null } }));
}
export async function confirmMerge() {
  const s = posStore.get();
  const { target, sel, busy } = s.merge;
  if (!target || sel.length < 2 || busy) return;
  posStore.set({ merge: { ...s.merge, busy: true, error: null } });
  const res = await combinarPendientes({ targetId: target, sourceIds: sel.filter((id) => id !== target) });
  if (!res.ok) {
    posStore.set((st) => ({ ...st, merge: { ...st.merge, busy: false, error: res.error } }));
    return;
  }
  posStore.set({ merge: { ...MERGE_OFF }, ordenSel: res.targetId });
  await refreshOrdenes();
  void refreshPendientes();
}
/** Reprint every label of a stored order: per cup its name, rating QR, drink and phrase, as when it was sold. */
export function printLabelFor(o: PosOrder) {
  const s = posStore.get();
  const { lines } = rebuildLines(o, s.catalog);
  reprintSaleLabels({ order: lines, people: rebuildPeople(o), customerName: o.customerName, catalog: s.catalog }, o.folio, o.local ? null : o.id, o.local ? o.id.slice(LOCAL_ORDER.length) : null);
}
/** Reprint the labels of one drink of a stored order (one cup of that line): its name label and its drink label with a new QR. */
export function printLineLabelFor(o: PosOrder, itemId: string) {
  const s = posStore.get();
  // rebuildLines sorts by position: the label plan's line index is the item's index in that order.
  const line = [...o.items].sort((a, b) => a.position - b.position).findIndex((it) => it.id === itemId);
  if (line < 0) return;
  const { lines } = rebuildLines(o, s.catalog);
  reprintSaleLabels({ order: lines, people: rebuildPeople(o), customerName: o.customerName, catalog: s.catalog }, o.folio, o.local ? null : o.id, o.local ? o.id.slice(LOCAL_ORDER.length) : null, line);
}

function loadPending(o: PendingOrder, mode: "edit" | "charge") {
  const s = posStore.get();
  const { lines } = rebuildLines(o, s.catalog);
  posStore.set({
    order: lines,
    customerName: o.customerName,
    seLoLlevamos: o.seLoLlevamos,
    approvalCode: "",
    people: rebuildPeople(o),
    // Start neutral so the cashier consciously picks who the next drink is for.
    activePerson: null,
    note: o.note,
    orderType: o.orderType,
    domicilio: o.orderType === "domicilio" && o.canal !== "whatsapp"
      ? { nombre: o.customerName ?? "", direccion: o.direccion ?? "", telefono: (o.telefonoRecibe ?? "").replace(/^57(?=3\d{9}$)/, ""), costo: o.domicilioCop ?? null }
      : null,
    noteSinGluten: o.sinGluten,
    pending: { id: o.id, folio: o.folio, total: o.total, mode, paid: o.paid, pagos: o.pagos, items: o.items, people: rebuildPeople(o), enBarra: versionDe(o) },
    split: false,
    splitTarget: null,
    ordenSel: null,
    sheet: null,
    sent: false,
    sendError: null,
  });
}
/** Open a pending order in the ticket to change it. */
export function editPending(o: PendingOrder) {
  loadPending(o, "edit");
  // Land on the catalog (the bar at the bottom says which order is loaded):
  // the usual reason to edit is to add something to it.
  posStore.set({ view: "sale", ticketOpen: false });
}
/**
 * Take payment for a pending order (stored total). «Verificar» on an order
 * sent with its transfer still on the way opens the transfer page.
 */
export function chargePending(o: PendingOrder, method?: PayMethod) {
  loadPending(o, "charge");
  posStore.set({ view: "tender", tendered: null, payMethod: method ?? (o.porVerificar === "transferencia" ? "transferencia" : "efectivo") });
  void refreshPendientes();
}
/** The «Personas» page of a pending order: assign lines, then charge person by person. */
export function chargePendingSplit(o: PendingOrder) {
  loadPending(o, "charge");
  posStore.set({ view: "personas", tendered: null, payMethod: "efectivo", split: true, splitTarget: null });
  void refreshPendientes();
}
/** From «Personas»: charge one person's share (or the rest) with a method. */
export function payShare(target: SplitTarget, method: PayMethod) {
  posStore.set({ split: true, splitTarget: target, payMethod: method, tendered: null, approvalCode: "", sendError: null, view: "tender" });
}
/** Toggle «Se lo llevamos» on the ticket. */
export function setSeLoLlevamos(v: boolean) {
  posStore.set({ seLoLlevamos: v });
}
/** Turn the ticket into a delivery (empty form) or back to a normal sale. */
export function setDomicilio(on: boolean) {
  posStore.set((s) => ({
    ...s,
    orderType: on ? "domicilio" : "aqui",
    domicilio: on ? (s.domicilio ?? { nombre: s.customerName, direccion: "", telefono: "", costo: null }) : null,
    seLoLlevamos: on ? false : s.seLoLlevamos,
  }));
  ajustarEmpaque();
}
export function editDomicilio(patch: Partial<DomicilioPos>) {
  posStore.set((s) => (s.domicilio ? { ...s, domicilio: { ...s.domicilio, ...patch } } : s));
}
/**
 * A delivery pays its packaging: one «Empaque domicilio» (EM-001) per 4 drinks,
 * kept in step with the ticket (removed when it stops being a delivery).
 */
export function ajustarEmpaque() {
  posStore.set((s) => {
    const emp = s.catalog.menu.find((p) => p.sku === EMPAQUE_DOMICILIO_SKU);
    if (!emp) return s;
    const bebidas = s.order.reduce((n, l) => (l.kind === "item" && l.id !== emp.id && s.catalog.byId[l.id]?.empaque === "bebida" ? n + l.qty : n), 0);
    const quiere = s.orderType === "domicilio" ? bolsasDomicilio(bebidas) : 0;
    const i = s.order.findIndex((l) => l.kind === "item" && l.id === emp.id);
    const tiene = i >= 0 ? s.order[i].qty : 0;
    if (tiene === quiere) return s;
    let order: OrderLine[];
    if (quiere === 0) order = s.order.filter((_, k) => k !== i);
    else if (i >= 0) order = s.order.map((l, k) => (k === i ? { ...l, qty: quiere } : l));
    else order = [...s.order, { ...posMakeLine(emp, s.catalog), qty: quiere }];
    return { ...s, order };
  });
}
/** Void a pending order; if it was loaded in the ticket, clear the ticket too. */
export async function cancelPending(id: string, motivo?: string) {
  // Optimistic: the card leaves at once; the server confirms behind, and a
  // refusal puts it back with the reason.
  const before = posStore.get();
  posStore.set({
    pendientes: before.pendientes.filter((o) => o.id !== id),
    pendientesError: null,
    // In the queue the card leaves; in history it turns cancelada in place.
    ordenes: before.ordenesTab === "pendiente"
      ? before.ordenes.filter((o) => o.id !== id)
      : before.ordenes.map((o) => (o.id === id ? { ...o, status: "cancelada" as const } : o)),
    ordenSel: before.ordenSel === id ? null : before.ordenSel,
  });
  if (before.pending?.id === id) discardPendingEdit();
  let res: Awaited<ReturnType<typeof cancelarPendiente>>;
  try {
    res = await cancelarPendiente({ ordenId: id, motivo });
  } catch {
    res = { ok: false, error: "Sin conexión con el servidor." };
  }
  if (!res.ok) posStore.set({ pendientesError: res.error });
  void refreshPendientes();
  nudge("ordenes");
  if (posStore.get().view === "ordenes") void refreshOrdenes();
}
/**
 * Mark an order delivered (or undo) — the green check on its card. Paid and
 * delivered = «completado».
 * Optimistic: the card flips at once; a refusal flips it back with the reason.
 */
export async function marcarEntregada(id: string, entregada: boolean) {
  const before = posStore.get();
  const at = entregada ? new Date().toISOString() : null;
  const flip = (list: PosOrder[], v: string | null) => list.map((o) => (o.id === id ? { ...o, entregadaAt: v } : o));
  const prev = [...before.ordenes, ...before.pendientes].find((o) => o.id === id)?.entregadaAt ?? null;
  if (!!prev === entregada) return;
  posStore.set((st) => ({
    ...st,
    ordenes: flip(st.ordenes, at),
    pendientes: flip(st.pendientes, at),
    ordenesError: null,
  }));
  let res: Awaited<ReturnType<typeof marcarEntrega>>;
  try {
    res = await marcarEntrega({ ordenId: id, entregada });
  } catch {
    res = { ok: false, error: "Sin conexión: no se marcó la entrega." };
  }
  if (!res.ok) {
    posStore.set((st) => ({ ...st, ordenes: flip(st.ordenes, prev), pendientes: flip(st.pendientes, prev), ordenesError: res.ok ? null : res.error }));
    return;
  }
  const fixed = res.entregadaAt;
  posStore.set((st) => ({ ...st, ordenes: flip(st.ordenes, fixed), pendientes: flip(st.pendientes, fixed) }));
  // A paid order that is now delivered is complete: it leaves the badge (its card stays until the list reloads).
  void refreshPendientes();
  nudge("ordenes");
}
/** «Ya está listo» on the Caja board, optimistic like marcarEntregada. */
export async function marcarListo(id: string, listo: boolean) {
  const at = listo ? new Date().toISOString() : null;
  const flip = (list: PosOrder[], v: string | null) => list.map((o) => (o.id === id ? { ...o, listoAt: v } : o));
  const before = posStore.get();
  const prev = [...before.ordenes, ...before.pendientes].find((o) => o.id === id)?.listoAt ?? null;
  if (!!prev === listo) return;
  posStore.set((st) => ({ ...st, ordenes: flip(st.ordenes, at), pendientes: flip(st.pendientes, at), ordenesError: null }));
  let res: Awaited<ReturnType<typeof marcarListoAccion>>;
  try {
    res = await marcarListoAccion({ ordenId: id, listo });
  } catch {
    res = { ok: false, error: "Sin conexión: no se marcó como listo." };
  }
  if (!res.ok) {
    const error = res.error;
    posStore.set((st) => ({ ...st, ordenes: flip(st.ordenes, prev), pendientes: flip(st.pendientes, prev), ordenesError: error }));
    return;
  }
  const fixed = res.listoAt;
  posStore.set((st) => ({ ...st, ordenes: flip(st.ordenes, fixed), pendientes: flip(st.pendientes, fixed) }));
  nudge("ordenes");
}
/** Drop the loaded pending order from the ticket without saving. */
export function discardPendingEdit() {
  resetConversation();
}

/** A rating link that went out on a QR label: whose it is and which cup (ticket line) it is worth. */
type EnlaceVenta = { codigo: string; customer: string | null; linea: number; resto: boolean };

/** Sales print one after the other: a sale's labels never interleave with the next. */
let labelChain: Promise<void> = Promise.resolve();

/**
 * Everything that prints when an order is registered. Every prepared drink
 * gets its two labels in a row (planSaleLabels): the name label — «Pa' Juan»,
 * the table label or «Pa' ti» — with a house phrase and a brand hand, then
 * the drink label with its rating QR. The phrases are the fixed house
 * phrases, rotated so two cups don't repeat; no AI and no waiting. Each QR
 * is a one-use link made here and registered in the background. Nothing
 * blocks the sale.
 */
function printSaleLabels(
  s: { order: OrderLine[]; people: string[]; customerName: string; catalog: PosCatalog },
  folio: string,
  ordenId: string | null,
  /** Only this ticket line's labels (one cup), e.g. «Imprimir etiquetas» on a drink in Pedidos. */
  onlyLine?: number,
): EnlaceVenta[] {
  void folio; // the cup labels carry no folio since 2026-11 (the canvas has none)
  const all = planSaleLabels({ order: s.order, people: s.people, byId: s.catalog.byId, tableName: s.customerName.trim() });
  const jobs = onlyLine === undefined ? all : lineLabelJobs(all, onlyLine);
  const enlaces: EnlaceVenta[] = [];
  const codes = new Map<SaleLabelJob, string>();
  for (const j of jobs) {
    if (j.kind !== "vaso") continue;
    const codigo = nuevoCodigo();
    codes.set(j, codigo);
    enlaces.push({ codigo, customer: j.customer || null, linea: j.line, resto: j.resto });
  }
  // Offline (no ordenId yet) the codes ride with the queued order and are registered when it lands.
  if (enlaces.length > 0 && ordenId) void registrarEnlacesVenta(ordenId, enlaces);
  // The points each cup's QR adds, worked out as the server will when it is claimed:
  // that cup (one unit) plus, on a person's first cup, what they bought without a cup.
  const precios = s.order.map((l, position) => ({ customer_name: l.customer ?? null, position, qty: l.qty, unit_price_cop: modLinePrice(l, s.catalog) }));
  const copas = new Set(all.filter((j) => j.kind === "vaso").map((j) => j.line));
  const ahora = new Date();
  const puntosDeVaso = (j: Extract<SaleLabelJob, { kind: "vaso" }>) =>
    conMananaDoble(puntosDe(lineasDeQr(precios, j.customer || null, s.people, { linea: j.line, resto: j.resto }, copas)), ahora);
  // House phrases start at a random one and then rotate, so two cups don't repeat.
  const base = Math.floor(Math.random() * 1000);
  labelChain = labelChain.then(async () => {
    let k = 0;
    for (const j of jobs) {
      if (j.kind === "cliente") {
        printCupNameLabel(j.name, fraseRespaldo(base + k));
        k += 1;
      } else printCupDrinkLabel(j.item.name, urlCalificacion(codes.get(j)!), cupOptionsLine(s.order[j.line]?.mods, s.catalog.modGroups), puntosDeVaso(j));
    }
  }).catch((err) => console.error("[pos] label run failed:", err));
  return enlaces;
}

// ── paper tickets: receipt for the customer, comanda for the bar ──
/** Ticket lines from cart lines: options as words; prices only on receipts. */
function ticketLines(order: OrderLine[], catalog: PosCatalog, prices: boolean): TicketLine[] {
  return order.flatMap((l): TicketLine[] => {
    // The bar works product by product: a combo on the comanda is its
    // products, each with its own recipe (the receipt keeps the combo price).
    if (!prices && l.kind === "combo") {
      const combo = catalog.comboById[l.id];
      const opts = modSummary(l, catalog).map((m) => m.name);
      const who = l.customer ? { customer: l.customer } : {};
      const parts = (l.items ?? combo?.items ?? []).map((pid) => catalog.byId[pid]);
      // A product no longer in the catalog (or a combo with no items known)
      // still shows as the combo itself: the bar must see the whole order.
      if (!parts.length || parts.some((p) => !p)) {
        return [{ qty: l.qty, name: l.name, mods: opts, ...who }];
      }
      return parts.map((p) => ({ qty: l.qty, name: p!.name, mods: [l.name, ...opts], sku: p!.sku, ...who }));
    }
    const sku = l.kind === "item" ? catalog.byId[l.id]?.sku : undefined;
    return [{
      qty: l.qty,
      name: l.name,
      // The receipt names only options that cost extra; the bar needs them all.
      mods: modSummary(l, catalog).filter((m) => !prices || m.delta > 0).map((m) => m.name),
      ...(sku ? { sku } : {}),
      ...(l.customer ? { customer: l.customer } : {}),
      ...(prices ? { total: modLinePrice(l, catalog) * l.qty } : {}),
    }];
  });
}

/** The automatic comanda: only orders with a prepared drink (food and bottles alone don't go to the bar). */
function printComanda(doc: TicketDoc) {
  if (comandaHace(doc)) printTicket(doc, modoComanda());
}

/** A stored order as the bar sees it: its products and how to serve them. */
function versionDe(o: PosOrder): VersionComanda {
  const c = posStore.get().catalog;
  return { lines: ticketLines(rebuildLines(o, c).lines, c, false), orderType: o.orderType, sinGluten: o.sinGluten, note: o.note };
}
/**
 * The order in the ticket was edited and saved: a new comanda that says what
 * changed, unless the bar has nothing new to do (only food, names or nothing).
 */
function printComandaEditada(s: PosState, folio: string, pendiente: boolean) {
  const p = s.pending;
  if (!p) return;
  const ahora: VersionComanda = { lines: ticketLines(s.order, s.catalog, false), orderType: s.orderType, sinGluten: s.noteSinGluten, note: s.note };
  const cambios = cambiosComanda(p.enBarra, ahora, (lines) => comandaHace({ lines }));
  // Saved again (say, the charge failed after it): the same change doesn't print twice.
  posStore.set((st) => (st.pending?.id === p.id ? { ...st, pending: { ...st.pending, enBarra: ahora } } : st));
  if (!cambios.length || !getTicketState().comanda) return;
  printTicket({
    ...saleTicket("comanda", {
      order: s.order, customerName: s.customerName, folio, catalog: s.catalog,
      orderType: s.orderType, sinGluten: s.noteSinGluten, note: s.note, seLoLlevamos: s.seLoLlevamos,
      baristaId: s.pendientes.find((o) => o.id === p.id)?.baristaId, pendiente,
    }),
    cambios,
  }, modoComanda());
}
/**
 * «Agregar al pedido»: apply the change a WhatsApp customer asked for. If the
 * comanda was already out, the bar gets a new one with what changed.
 */
export async function agregarCambioWhatsapp(o: PosOrder): Promise<{ ok: boolean; error?: string }> {
  const antes = versionDe(o);
  const res = await safeAction(aplicarCambioWhatsapp({ ordenId: o.id }));
  if (!res.ok) return res;
  const list = await safeAction(listarPendientes());
  const nuevo = list.ok ? list.orders.find((x) => x.id === o.id) : undefined;
  if (!nuevo) window.alert("El cambio quedó guardado, pero no salió la comanda: imprímela desde el pedido.");
  else if (nuevo.comandaImpresa && getTicketState().comanda) {
    const cambios = cambiosComanda(antes, versionDe(nuevo), (lines) => comandaHace({ lines }));
    if (cambios.length) printTicket({ ...ticketDe(nuevo, "comanda", false), cambios }, modoComanda());
  }
  nudge("ordenes");
  return { ok: true };
}

interface TicketSale {
  order: OrderLine[];
  customerName: string;
  folio: string;
  catalog: PosCatalog;
  orderType?: PosState["orderType"];
  sinGluten?: boolean;
  note?: string;
  seLoLlevamos?: boolean;
  baristaId?: string | null;
  at?: string;
  total?: number;
  payment?: { method: PayMethodId | "mixto"; tendered: number | null; approvalCode?: string | null } | null;
  change?: number;
  pendiente?: boolean;
  porVerificar?: boolean;
  copia?: boolean;
}

function saleTicket(kind: TicketDoc["kind"], t: TicketSale): TicketDoc {
  const c = t.catalog;
  const barista = t.baristaId ? c.equipo.find((e) => e.id === t.baristaId)?.name : undefined;
  const lines = ticketLines(t.order, c, kind === "recibo");
  return {
    kind,
    folio: t.folio,
    at: t.at ?? new Date().toISOString(),
    orgName: c.recibo.nombre || c.orgName,
    encabezado: c.recibo.encabezado,
    pie: c.recibo.pie,
    customer: t.customerName.trim() || undefined,
    orderType: t.orderType,
    seLoLlevamos: t.seLoLlevamos || undefined,
    sinGluten: t.sinGluten || undefined,
    note: t.note?.trim() || undefined,
    barista,
    lines,
    total: t.total ?? lines.reduce((sum, l) => sum + (l.total ?? 0), 0),
    method: t.payment ? PAY_METHOD_LABEL[t.payment.method] : undefined,
    tendered: t.payment?.method === "efectivo" ? t.payment.tendered : null,
    change: t.change,
    approval: t.payment?.approvalCode ?? null,
    pendiente: t.pendiente || undefined,
    porVerificar: t.porVerificar || undefined,
    copia: t.copia || undefined,
  };
}

/**
 * Tickets of an outbox job: the comanda with a new order, the receipt when it
 * is paid and receipts are automatic. Returns whether a receipt went out.
 */
function printJobTicket(job: OutboxItem, folio: string, what: "comanda" | "recibo-auto"): boolean {
  const t = getTicketState();
  if (what === "comanda" && !t.comanda) return false;
  const doc = saleTicket(what === "comanda" ? "comanda" : "recibo", {
    order: job.snapshot.order,
    customerName: job.snapshot.customerName,
    folio,
    catalog: posStore.get().catalog,
    orderType: job.base.orderType,
    sinGluten: job.base.sinGluten,
    note: job.base.note,
    seLoLlevamos: job.base.seLoLlevamos,
    baristaId: job.base.baristaId,
    at: new Date(job.createdAt).toISOString(),
    total: job.snapshot.total,
    payment: job.kind === "pagada" ? job.payment : null,
    change: job.snapshot.change,
    pendiente: job.kind === "pendiente",
    porVerificar: job.base.porVerificar === "transferencia",
  });
  if (what === "comanda") printComanda(doc);
  else printTicket(doc, modoComanda());
  return what === "recibo-auto";
}

/** «Recibo» / «Comanda» on the sale screen: the ticket of the sale just made. */
function currentSaleTicket(kind: TicketDoc["kind"], copia: boolean): TicketDoc {
  const s = posStore.get();
  const job = s.receiptJobId ? s.outbox.find((j) => j.id === s.receiptJobId) : undefined;
  const pendiente = s.receiptKind === "pendiente";
  const partes = !pendiente && s.lastPagos ? s.lastPagos : null;
  const doc = saleTicket(kind, {
    order: job?.snapshot.order ?? s.order,
    customerName: job?.snapshot.customerName ?? s.customerName,
    folio: job?.printed?.folio ?? s.orderNo,
    catalog: s.catalog,
    orderType: job?.base.orderType ?? s.orderType,
    sinGluten: job?.base.sinGluten ?? s.noteSinGluten,
    note: job?.base.note ?? s.note,
    seLoLlevamos: job?.base.seLoLlevamos ?? s.seLoLlevamos,
    baristaId: job?.base.baristaId ?? s.barista?.id,
    total: s.lastTotal,
    payment: pendiente ? null : job?.payment ?? { method: s.lastMethod, tendered: s.lastChange > 0 ? s.lastTotal + s.lastChange : null, approvalCode: s.approvalCode.trim() || null },
    change: pendiente ? 0 : s.lastChange,
    pendiente,
    porVerificar: job?.base.porVerificar === "transferencia",
    copia,
  });
  if (!partes) return doc;
  const cash = partes.filter((p) => p.tendered !== null);
  return {
    ...doc,
    partes: partes.map((p) => ({ metodo: PAY_METHOD_LABEL[p.method], monto: p.amount })),
    tendered: cash.length ? cash.reduce((n, p) => n + (p.tendered ?? 0), 0) : null,
    approval: partes.find((p) => p.approvalCode)?.approvalCode ?? null,
  };
}
/** The receipt of the sale just paid: always, wherever the caja's printer is. */
export function printReceipt() {
  printTicket(currentSaleTicket("recibo", false), modoComanda());
}
export function reprintComanda() {
  printTicket(currentSaleTicket("comanda", true), modoComanda());
}

/** Receipt or comanda of a stored order, from Pedidos. */
export function printTicketFor(o: PosOrder, kind: TicketDoc["kind"]) {
  printTicket(ticketDe(o, kind, true));
}

/** «Imprimir comanda» from a card: like the automatic one, it reaches the caja's printer from any device. */
export function reimprimirComanda(o: PosOrder) {
  printTicket(ticketDe(o, "comanda", true), modoComanda());
}

const comandasReclamadas = new Set<string>();
/**
 * WhatsApp orders that just entered preparation (accepted pick-up, or a
 * delivery whose payment the admin approved): one register claims each one
 * and prints its comanda and cup labels, so they print once.
 */
async function imprimirComandasWhatsapp(orders: readonly PosOrder[]) {
  for (const o of orders) {
    if (o.canal !== "whatsapp" || o.waEstado !== "en_preparacion" || o.comandaImpresa || comandasReclamadas.has(o.id)) continue;
    comandasReclamadas.add(o.id);
    const r = await reclamarComandaWhatsapp({ ordenId: o.id }).catch(() => null);
    if (!r?.ok) {
      comandasReclamadas.delete(o.id);
      continue;
    }
    if (!r.imprimir) continue;
    printComanda(ticketDe(o, "comanda", false));
    printLabelFor(o);
  }
}

/** The ticket of a stored order (a reprint from Pedidos is marked as a copy). */
function ticketDe(o: PosOrder, kind: TicketDoc["kind"], copia: boolean): TicketDoc {
  const s = posStore.get();
  const { lines } = rebuildLines(o, s.catalog);
  const pagos = o.pagos ?? [];
  const pagado = o.status === "pagada";
  const method = o.paymentMethod;
  const approval = pagos.find((p) => p.approvalCode)?.approvalCode ?? null;
  return {
    ...saleTicket(kind, {
      order: lines,
      customerName: o.customerName,
      folio: o.folio,
      catalog: s.catalog,
      orderType: o.orderType,
      sinGluten: o.sinGluten,
      note: o.note,
      seLoLlevamos: o.seLoLlevamos,
      baristaId: o.baristaId ?? null,
      at: o.createdAt,
      total: o.total,
      payment: null,
      change: pagado ? o.change : 0,
      pendiente: o.status === "pendiente",
      porVerificar: o.porVerificar === "transferencia",
      copia,
    }),
    method: pagado && method ? PAY_METHOD_LABEL[method] : undefined,
    tendered: pagado && (method === "efectivo" || method === "mixto") ? o.tendered : null,
    approval,
    partes: pagado && pagos.length > 1 && new Set(pagos.map((p) => p.method)).size > 1 ? pagos.map((p) => ({ metodo: PAY_METHOD_LABEL[p.method], monto: p.amount })) : undefined,
  };
}

/**
 * Tell the server which rating codes went out with a sale. The labels are
 * already printing; this only has to land before the customer scans, so it
 * retries a few times over a minute and then gives up quietly.
 */
async function registrarEnlacesVenta(ordenId: string, enlaces: EnlaceVenta[]) {
  for (const espera of [0, 3_000, 15_000, 45_000]) {
    if (espera) await new Promise((r) => setTimeout(r, espera));
    try {
      if ((await registrarCalificaciones({ ordenId, enlaces })).ok) return;
    } catch {
      /* offline: try again */
    }
  }
  console.warn("[pos] rating links not registered for", ordenId);
}

/**
 * Ask the AI for one more phrase and print it (the receipt's «Frase IA»): a
 * coffee phrase — funny, motivational or a nod to today's Colombian news —
 * never about the drink in the cup.
 */
export async function printFrase() {
  const s = posStore.get();
  if (s.fraseLoading) return;
  posStore.set({ fraseLoading: true, fraseError: null });
  try {
    const res = await generarFrase();
    if (res.ok) {
      posStore.set({ frase: res.texto, fraseLoading: false });
      printMessageLabel(res.texto, s.catalog.instagram);
    } else posStore.set({ fraseLoading: false, fraseError: res.error });
  } catch {
    posStore.set({ fraseLoading: false, fraseError: "No se pudo generar la frase." });
  }
}

/** Reprint every label of the sale on the receipt screen (name, rating QR, drink and phrase per cup). */
export function reprintLabel() {
  const s = posStore.get();
  if (!s.sent) {
    // Still queued (offline): its labels went out with a provisional folio.
    const job = s.outbox.find((j) => j.id === s.receiptJobId);
    if (job?.printed) reprintSaleLabels({ ...job.snapshot, catalog: s.catalog }, job.printed.folio, null, job.id);
    return;
  }
  reprintSaleLabels({ order: s.order, people: s.people, customerName: s.customerName, catalog: s.catalog }, s.orderNo, s.receiptOrdenId, null);
}

/**
 * Print a sale's labels again. The QR codes are new ones (each code is used
 * once; 0058 pays a cup's points only once however many it has): with the
 * order stored they are registered on it, and an order still queued offline
 * takes them along so they are registered when it lands.
 */
function reprintSaleLabels(sale: Parameters<typeof printSaleLabels>[0], folio: string, ordenId: string | null, jobId: string | null, onlyLine?: number) {
  const enlaces = printSaleLabels(sale, folio, ordenId, onlyLine);
  if (ordenId || !jobId || !enlaces.length) return;
  posStore.set((st) => ({
    ...st,
    outbox: st.outbox.map((j) => (j.id === jobId && j.printed ? { ...j, printed: { ...j.printed, enlaces: [...j.printed.enlaces, ...enlaces] } } : j)),
  }));
  persistOutbox();
}


// ── cloud speech-to-text (MediaRecorder + VAD → Groq Whisper) ───
// We record the mic continuously but cut a segment the moment the speaker
// pauses (voice-activity detection via Web Audio), so each utterance is sent
// to the transcribeAudio server action right after it ends — snappy, and we
// never send silent clips (which Whisper would hallucinate text for). The
// browser's own Web Speech API is avoided: it relies on Google's backend,
// which is blocked on some networks.
const MIN_SEGMENT_BYTES = 1600; // skip near-empty blobs
const VAD_RMS_THRESHOLD = 0.018; // loudness above this counts as speech
const VAD_SILENCE_MS = 600; // a pause this long ends an utterance
const VAD_MIN_UTTERANCE_MS = 350; // ignore blips shorter than this
const VAD_MAX_SEGMENT_MS = 9000; // flush long continuous speech anyway

function pickAudioMime(): string {
  const MR = typeof window !== "undefined" ? window.MediaRecorder : undefined;
  if (!MR) return "";
  for (const m of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"]) {
    if (MR.isTypeSupported(m)) return m;
  }
  return "";
}

// When Groq's free-tier rate limit (429) hits, pause uploads until this time
// instead of hammering the quota every utterance.
let sttCooldownUntil = 0;

async function sendSegment(blob: Blob) {
  if (blob.size < MIN_SEGMENT_BYTES) return;
  if (Date.now() < sttCooldownUntil) return; // backing off after a 429
  posStore.set({ interim: "Transcribiendo…" });
  try {
    const fd = new FormData();
    fd.append("audio", blob, "segment.webm");
    const res = await transcribeAudio(fd);
    if (res.ok) {
      const t = res.text.trim();
      if (t) appendTranscript("cliente", t);
      // A success clears any lingering rate-limit / error note.
      if (posStore.get().micNote) posStore.set({ micNote: null });
    } else if (res.fatal) {
      posStore.set({ listening: false, micNote: res.error });
    } else if (res.rateLimited) {
      sttCooldownUntil = Date.now() + (res.retryAfterMs ?? 6000);
      posStore.set({ micNote: res.error });
    } else if (res.error) {
      posStore.set({ micNote: res.error });
    }
  } catch (err) {
    console.warn("[pos stt] segment failed:", err);
  } finally {
    if (posStore.get().interim === "Transcribiendo…") posStore.set({ interim: "" });
  }
}

function micErrorNote(err: unknown): string {
  const name = (err as { name?: string })?.name;
  if (name === "NotAllowedError" || name === "SecurityError")
    return "Micrófono bloqueado. Toca el candado 🔒 junto a la URL → Micrófono → Permitir, y reactiva el micrófono.";
  if (name === "NotFoundError" || name === "OverconstrainedError")
    return "No se detectó ningún micrófono. Conecta uno y reactiva el micrófono.";
  if (typeof window !== "undefined" && !window.isSecureContext)
    return "El micrófono solo funciona en HTTPS (o localhost). Ábrelo en el sitio seguro, o escribe abajo.";
  return "No se pudo acceder al micrófono. Revisa los permisos, o escribe la conversación abajo.";
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export function useMicTranscribe(listening: boolean) {
  React.useEffect(() => {
    if (!listening) return;
    const AudioCtx =
      typeof window !== "undefined"
        ? window.AudioContext || (window as any).webkitAudioContext
        : undefined;
    if (typeof window === "undefined" || !navigator.mediaDevices || !window.MediaRecorder || !AudioCtx) {
      posStore.set({
        listening: false,
        micNote: "Este navegador no permite grabar audio. Usa un navegador moderno, o escribe abajo.",
      });
      return;
    }

    let cancelled = false;
    let stream: MediaStream | null = null;
    let recorder: MediaRecorder | null = null;
    let audioCtx: AudioContext | null = null;
    let raf = 0;
    const mime = pickAudioMime();

    // VAD state for the current segment.
    let chunks: BlobPart[] = [];
    let segStart = 0;
    let hadSpeech = false;
    let silenceSince = 0;

    const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

    const startSegment = () => {
      if (cancelled || !stream) return;
      chunks = [];
      hadSpeech = false;
      silenceSince = 0;
      segStart = now();
      recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size) chunks.push(e.data);
      };
      recorder.onstop = () => {
        const sawSpeech = hadSpeech;
        const blob = new Blob(chunks, { type: recorder?.mimeType || mime || "audio/webm" });
        // Open the next segment immediately so we never miss the next utterance.
        if (!cancelled && posStore.get().listening) startSegment();
        // Only transcribe segments that actually contained speech — sending
        // silence makes Whisper hallucinate phantom phrases.
        if (sawSpeech) void sendSegment(blob);
      };
      recorder.start();
    };

    const cutSegment = () => {
      if (recorder && recorder.state === "recording") recorder.stop();
    };

    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        posStore.set({ micNote: null });

        audioCtx = new AudioCtx();
        if (audioCtx.state === "suspended") await audioCtx.resume().catch(() => {});
        const source = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 512;
        source.connect(analyser);
        const buf = new Uint8Array(analyser.fftSize);

        startSegment();

        const tick = () => {
          if (cancelled) return;
          analyser.getByteTimeDomainData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) {
            const x = (buf[i] - 128) / 128;
            sum += x * x;
          }
          const rms = Math.sqrt(sum / buf.length);
          const t = now();

          if (rms > VAD_RMS_THRESHOLD) {
            hadSpeech = true;
            silenceSince = 0;
            if (posStore.get().interim !== "Escuchando…") posStore.set({ interim: "Escuchando…" });
          } else if (hadSpeech && !silenceSince) {
            silenceSince = t;
          }

          const endedByPause =
            hadSpeech && silenceSince && t - silenceSince > VAD_SILENCE_MS && t - segStart > VAD_MIN_UTTERANCE_MS;
          const tooLong = t - segStart > VAD_MAX_SEGMENT_MS;
          if (endedByPause || tooLong) cutSegment();

          raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
      } catch (err) {
        console.warn("[pos stt] getUserMedia failed:", err);
        posStore.set({ listening: false, micNote: micErrorNote(err) });
      }
    })();

    return () => {
      cancelled = true;
      if (raf) cancelAnimationFrame(raf);
      try {
        if (recorder && recorder.state !== "inactive") {
          recorder.onstop = null;
          recorder.stop();
        }
      } catch {}
      if (audioCtx) audioCtx.close().catch(() => {});
      if (stream) stream.getTracks().forEach((t) => t.stop());
      posStore.set({ interim: "" });
    };
  }, [listening]);
}
/* eslint-enable @typescript-eslint/no-explicit-any */

// ── Pedidos · Cancelar · Combinar · Personas (package C) ────────
/**
 * «Combinar pedidos» overlay: tap an open order in or out. The target is
 * always the oldest number among the picked ones (computed from the queue,
 * whichever Pedidos tab is showing).
 */
export function toggleCombinar(id: string) {
  posStore.set((st) => {
    const sel = st.merge.sel.includes(id) ? st.merge.sel.filter((x) => x !== id) : [...st.merge.sel, id];
    const pool = [...st.pendientes, ...st.ordenes.filter((o) => !st.pendientes.some((p) => p.id === o.id))];
    const target = defaultMergeTarget(pool.filter((o) => sel.includes(o.id)));
    return { ...st, merge: { ...st.merge, on: true, sel, target, targetChosen: false, error: null } };
  });
}

/** «Se lo llevamos» on a stored order (card menu). Optimistic; a refusal flips it back. */
export async function toggleSeLoLlevamos(id: string, value: boolean) {
  const flip = (list: PosOrder[], v: boolean) => list.map((o) => (o.id === id ? { ...o, seLoLlevamos: v } : o));
  posStore.set((st) => ({ ...st, ordenes: flip(st.ordenes, value), pendientes: flip(st.pendientes, value), ordenesError: null }));
  let res: Awaited<ReturnType<typeof marcarSeLoLlevamos>>;
  try {
    res = await marcarSeLoLlevamos({ ordenId: id, value });
  } catch {
    res = { ok: false, error: "Sin conexión: no se guardó «Se lo llevamos»." };
  }
  if (!res.ok) {
    const error = res.error;
    posStore.set((st) => ({ ...st, ordenes: flip(st.ordenes, !value), pendientes: flip(st.pendientes, !value), ordenesError: error }));
    return;
  }
  nudge("ordenes");
}

/** «Completados · N» while the queue is showing: how many orders of that day are paid and delivered. */
export async function countCompletados(day: string, estado: "completada" | "cancelada" = "completada"): Promise<number | null> {
  try {
    const res = await contarCompletados({ day, estado });
    return res.ok ? res.count : null;
  } catch {
    return null;
  }
}

/** Personas → «Volver»: drop the order from the ticket and go back to Pedidos. */
export function closePersonas() {
  resetConversation();
  openOrdenes();
}

let personasSave: Promise<void> | null = null;
let personasAgain = false;
/**
 * Save who each line belongs to on the stored order being split (same
 * guardarPendiente as «Editar»: the number and the payments stay). Saves
 * run one at a time; taps during a save are folded into one more.
 */
function savePersonas(): Promise<void> {
  if (personasSave) {
    personasAgain = true;
    return personasSave;
  }
  personasSave = (async () => {
    try {
      do {
        personasAgain = false;
        const s = posStore.get();
        if (!s.pending || s.pending.mode !== "charge") return;
        posStore.set({ sending: true, sendError: null });
        const res = await safeAction(guardarPendiente({
          ordenId: s.pending.id,
          orderType: s.orderType,
          sinGluten: s.noteSinGluten,
          lines: linesPayload(s.order),
          customerName: s.customerName.trim() || undefined,
          customerNames: s.people.length ? s.people : undefined,
          note: s.note.trim() || undefined,
          seLoLlevamos: s.seLoLlevamos,
        }));
        if (!res.ok) {
          posStore.set({ sending: false, sendError: res.error });
          break;
        }
        const total = res.total;
        posStore.set((st) => ({ ...st, sending: false, pending: st.pending ? { ...st.pending, total } : st.pending }));
      } while (personasAgain);
    } finally {
      personasSave = null;
      personasAgain = false;
    }
    // The stored lines (new ids, same people) come back with the queue.
    await refreshPendientes();
    nudge("ordenes");
  })();
  return personasSave;
}

/**
 * Personas: give a line of the stored order to a person (null = nobody).
 * The split on the right follows at once; the order is saved behind.
 */
export function assignLinePersona(idx: number, name: string | null) {
  const s = posStore.get();
  if (!s.pending || s.pending.mode !== "charge" || !s.order[idx]) return;
  setLinePerson(idx, name);
  posStore.set((st) => {
    if (!st.pending) return st;
    // rebuildLines keeps the stored order (by position): line idx ↔ item idx.
    const sorted = [...st.pending.items].sort((a, b) => a.position - b.position);
    const items = sorted.map((it, k) => (k === idx ? { ...it, customer: name ?? "" } : it));
    const people = name && !st.pending.people.includes(name) ? [...st.pending.people, name] : st.pending.people;
    return { ...st, pending: { ...st.pending, items, people } };
  });
  void savePersonas();
}

/** Personas «+ Persona»: add someone to the stored order and select them. */
export function addPersonaToOrder(raw: string): string | null {
  const name = addPerson(raw, { activate: true });
  if (!name) return null;
  posStore.set((st) => (st.pending && !st.pending.people.includes(name) ? { ...st, pending: { ...st.pending, people: [...st.pending.people, name] } } : st));
  void savePersonas();
  return name;
}
