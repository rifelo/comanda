import { describe, expect, it } from "vitest";
import { comisiones, llevaTortaOPastel, vasosQueCuentan, type PedidoComision, type VasoComision } from "./comisiones";

const tinto = { nombre: "Tinto", cat: "bebida" };
const torta = { nombre: "Torta de naranja", cat: "Postres" };
const pastel = { nombre: "Pastel de pollo", cat: "Salados" };
const carne = { nombre: "Pastel de carne", cat: "Salados" };
const alfajor = { nombre: "Alfajor de coco", cat: "Postres" };
const ped = (id: string, hora: string, lineas = [tinto, torta]): PedidoComision => ({ id, at: `2026-12-14T${hora}:00-05:00`, fecha: "2026-12-14", lineas });
const vaso = (hora: string, uso: string | null, estrellas: number | null, cliente: string | null): VasoComision => ({
  ordenAt: `2026-12-14T${hora}:00-05:00`,
  fecha: "2026-12-14",
  usadaAt: uso,
  estrellas,
  clienteId: cliente,
});
const presencias = [
  { profileId: "pipe", desde: "2026-12-14T06:00:00-05:00", hasta: "2026-12-14T13:00:00-05:00" },
  { profileId: "estiben", desde: "2026-12-14T08:00:00-05:00", hasta: "2026-12-14T12:00:00-05:00" },
  { profileId: "andres", desde: "2026-12-14T12:30:00-05:00", hasta: "2026-12-14T19:30:00-05:00" },
];

describe("llevaTortaOPastel", () => {
  it("bebida con torta o pastel de pollo", () => {
    expect(llevaTortaOPastel([tinto, torta])).toBe(true);
    expect(llevaTortaOPastel([tinto, pastel])).toBe(true);
  });
  it("no cuentan otros pasteles, el alfajor ni la torta sin bebida", () => {
    expect(llevaTortaOPastel([tinto, carne])).toBe(false);
    expect(llevaTortaOPastel([tinto, alfajor])).toBe(false);
    expect(llevaTortaOPastel([torta])).toBe(false);
  });
});

describe("vasosQueCuentan", () => {
  it("4–5 estrellas, cliente identificado, dentro de 24 h y uno por cliente al día", () => {
    const v = vasosQueCuentan([
      vaso("09:00", "2026-12-14T09:20:00-05:00", 5, "ana"),
      vaso("09:00", "2026-12-14T09:21:00-05:00", 5, "ana"),
      vaso("10:00", "2026-12-14T10:30:00-05:00", 3, "beto"),
      vaso("10:00", "2026-12-14T10:30:00-05:00", 5, null),
      vaso("10:00", "2026-12-16T10:30:00-05:00", 5, "caro"),
      vaso("10:00", null, null, null),
      vaso("11:00", "2026-12-14T11:10:00-05:00", 4, "dani"),
    ]);
    expect(v.map((x) => x.clienteId)).toEqual(["ana", "dani"]);
  });
});

describe("comisiones", () => {
  it("paga $500 por pedido con torta y $300 por vaso, repartidos entre los presentes", () => {
    const r = comisiones(
      [ped("a", "07:00"), ped("b", "10:00", [tinto, pastel]), ped("c", "15:00"), ped("d", "16:00", [tinto])],
      [vaso("10:00", "2026-12-14T10:15:00-05:00", 5, "ana"), vaso("15:00", "2026-12-14T15:20:00-05:00", 5, "beto")],
      presencias,
      { ahora: "2026-12-15T00:00:00-05:00" },
    );
    expect(r.dias).toEqual([{ fecha: "2026-12-14", pedidos: 4, conTorta: 3, vasos: 2, total: 2100 }]);
    // 7:00 pipe 500 · 10:00 pipe+estiben 250 c/u (torta) y 150 c/u (vaso) · 15:00 andrés 500 + 300
    expect(r.porPersona.get("pipe")).toEqual({ torta: 750, vasos: 150, total: 900 });
    expect(r.porPersona.get("estiben")).toEqual({ torta: 250, vasos: 150, total: 400 });
    expect(r.porPersona.get("andres")).toEqual({ torta: 500, vasos: 300, total: 800 });
    expect(r.sinAsignar).toBe(0);
    expect(r.total).toBe(2100);
  });

  it("si nadie marcó llegada, esa parte queda sin asignar", () => {
    const r = comisiones([ped("a", "05:30")], [], presencias, { ahora: "2026-12-15T00:00:00-05:00" });
    expect(r.porPersona.size).toBe(0);
    expect(r.sinAsignar).toBe(500);
  });
});
