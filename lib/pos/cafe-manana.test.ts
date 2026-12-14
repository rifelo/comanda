import { describe, expect, it } from "vitest";
import { esHoraCafeManana, grupoCafeManana, sinCafeMananaFueraDeHora, CAFE_MANANA_OPCION } from "./cafe-manana";
import { defaultMods } from "./pending";
import { priceLines } from "./lineas";
import { cupOptionsLine } from "./detalle";
import type { PosCatalog, PosMenuItem } from "./types";

const at = (hhmm: string) => new Date(`2026-12-15T${hhmm}:00-05:00`);
const tinto = { id: "t", name: "Tinto", price: 3000, mods: ["g"] } as unknown as PosMenuItem;
const catalog = {
  byId: { t: tinto },
  comboById: {},
  modGroups: { g: { id: "g", name: "Café de la mañana", type: "single", required: false, options: [{ name: CAFE_MANANA_OPCION, delta: -1000 }] } },
} as unknown as PosCatalog;

describe("café de la mañana", () => {
  it("rige antes de las 9 en Bogotá", () => {
    expect(esHoraCafeManana(at("06:30"))).toBe(true);
    expect(esHoraCafeManana(at("08:59"))).toBe(true);
    expect(esHoraCafeManana(at("09:00"))).toBe(false);
    expect(esHoraCafeManana(at("15:00"))).toBe(false);
  });

  it("viene marcado por defecto solo antes de las 9", () => {
    expect(defaultMods(tinto, catalog, at("07:10"))).toEqual({ g: CAFE_MANANA_OPCION });
    expect(defaultMods(tinto, catalog, at("10:00"))).toEqual({ g: null });
  });

  it("el servidor lo quita de un pedido nuevo después de las 9 (con 10 min de gracia)", () => {
    const linea = () => [{ kind: "item" as const, id: "t", qty: 2, mods: { g: CAFE_MANANA_OPCION } }];
    const a = priceLines(catalog, linea(), { cafeMananaAt: at("08:40") });
    const b = priceLines(catalog, linea(), { cafeMananaAt: at("09:05") });
    const c = priceLines(catalog, linea(), { cafeMananaAt: at("09:30") });
    const w = priceLines(catalog, linea(), { cafeMananaAt: null });
    const edit = priceLines(catalog, linea());
    expect(a.ok && a.subtotal).toBe(4000);
    expect(b.ok && b.subtotal).toBe(4000);
    expect(c.ok && c.subtotal).toBe(6000);
    expect(w.ok && w.subtotal).toBe(6000);
    expect(edit.ok && edit.subtotal).toBe(4000);
  });

  it("no sale en la etiqueta del vaso", () => {
    expect(cupOptionsLine({ g: CAFE_MANANA_OPCION }, catalog.modGroups)).toBe("");
  });

  it("encuentra el grupo y no toca otras opciones", () => {
    expect(grupoCafeManana(catalog)).toBe("g");
    expect(sinCafeMananaFueraDeHora({ x: "Deslactosada" }, "g", null)).toEqual({ x: "Deslactosada" });
  });
});
