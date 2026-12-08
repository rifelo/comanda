import { describe, expect, it } from "vitest";
import { decidirCierre, minutosVencido, type TurnoAbierto } from "./cierre-auto";

const noche: TurnoAbierto = { date: "2026-12-10", inicio: "12:30:00", fin: "20:00:00", nombre: "Noche", cuentaPago: true, openedBy: "andres", contoArqueo: "andres", llegoAsignado: null };
const h = (hhmm: string) => {
  const [a, b] = hhmm.split(":").map(Number);
  return a * 60 + b;
};

describe("decidirCierre", () => {
  it("waits an hour after the end", () => {
    expect(decidirCierre(noche, "2026-12-10", h("20:30"))).toEqual({ cerrar: false });
    expect(decidirCierre(noche, "2026-12-10", h("21:00"))).toEqual({ cerrar: true, by: "andres" });
  });
  it("the next day it closes too (nightly run)", () => {
    expect(decidirCierre(noche, "2026-12-11", h("00:05"))).toEqual({ cerrar: true, by: "andres" });
  });
  it("prefers whoever counted the arqueo, then who opened, then who arrived", () => {
    expect(decidirCierre({ ...noche, contoArqueo: "pipe" }, "2026-12-11", 5)).toEqual({ cerrar: true, by: "pipe" });
    expect(decidirCierre({ ...noche, contoArqueo: null, openedBy: null, llegoAsignado: "estiben" }, "2026-12-11", 5)).toEqual({ cerrar: true, by: "estiben" });
  });
  it("with no evidence of anyone it stays open for the owner", () => {
    expect(decidirCierre({ ...noche, contoArqueo: null, openedBy: null }, "2026-12-11", 5)).toEqual({ cerrar: false });
  });
  it("an auxiliar turno goes to who opened it on arrival", () => {
    const aux = { ...noche, nombre: "Barista auxiliar · tarde", inicio: "14:00", fin: "18:00", contoArqueo: "andres", openedBy: "pipe" };
    expect(decidirCierre(aux, "2026-12-10", h("19:00"))).toEqual({ cerrar: true, by: "pipe" });
  });
  it("task lists close the day after, with nobody's name unless someone opened them", () => {
    const lista = { ...noche, nombre: "Regar las plantas", cuentaPago: false, openedBy: null, contoArqueo: null };
    expect(decidirCierre(lista, "2026-12-10", h("23:00"))).toEqual({ cerrar: false });
    expect(decidirCierre(lista, "2026-12-11", 5)).toEqual({ cerrar: true, by: null });
  });
  it("never touches turnos from before it shipped", () => {
    expect(decidirCierre({ ...noche, date: "2026-12-02" }, "2026-12-10", 5)).toEqual({ cerrar: false });
  });
  it("a turno past midnight ends the next day", () => {
    expect(decidirCierre({ ...noche, inicio: "18:00", fin: "02:30" }, "2026-12-11", h("03:00"))).toEqual({ cerrar: false });
    expect(decidirCierre({ ...noche, inicio: "18:00", fin: "02:30" }, "2026-12-11", h("03:30"))).toEqual({ cerrar: true, by: "andres" });
  });
});

describe("minutosVencido", () => {
  it("counts from the end", () => {
    expect(minutosVencido(noche, "2026-12-10", h("20:07"))).toBe(7);
    expect(minutosVencido(noche, "2026-12-10", h("19:00"))).toBe(-60);
  });
});
