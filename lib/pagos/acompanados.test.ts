import { describe, expect, it } from "vitest";
import { bonoAcompanados, esAcompanado, type PedidoBono } from "./acompanados";

const tinto = { cat: "Caliente", precio: 3000 };
const pastel = { cat: "Salados", precio: 7000 };
const alfajor = { cat: "Postres", precio: 1500 };
const agua = { cat: "Envasadas", precio: 3000 };

const ped = (id: string, hora: string, lineas = [tinto, pastel], fecha = "2026-12-14"): PedidoBono => ({
  id,
  at: `${fecha}T${hora}:00-05:00`,
  fecha,
  lineas,
});

describe("esAcompanado", () => {
  it("bebida + comida de verdad", () => {
    expect(esAcompanado([tinto, pastel])).toBe(true);
    expect(esAcompanado([agua, { cat: "Postres", precio: 7000 }])).toBe(true);
  });
  it("un alfajor no acompaña, ni la comida sola, ni la bebida sola", () => {
    expect(esAcompanado([tinto, alfajor])).toBe(false);
    expect(esAcompanado([pastel])).toBe(false);
    expect(esAcompanado([tinto, tinto])).toBe(false);
  });
});

describe("bonoAcompanados", () => {
  const solo = (id: string, hora: string) => ped(id, hora, [tinto]);

  it("paga solo lo que pasa de la meta del día y lo reparte entre los presentes", () => {
    // 10 pedidos, 5 acompañados → base 3, extra 2 → $400 repartidos en 5 = $80 por pedido
    const pedidos = [
      ped("a", "07:30"), ped("b", "10:00"), ped("c", "10:30"), ped("d", "15:00"), ped("e", "18:30"),
      solo("f", "08:00"), solo("g", "09:00"), solo("h", "11:00"), solo("i", "16:00"), solo("j", "17:00"),
    ];
    const presencias = [
      { profileId: "pipe", desde: "2026-12-14T06:00:00-05:00", hasta: "2026-12-14T13:00:00-05:00" },
      { profileId: "estiben", desde: "2026-12-14T08:00:00-05:00", hasta: "2026-12-14T12:00:00-05:00" },
      { profileId: "andres", desde: "2026-12-14T12:30:00-05:00", hasta: "2026-12-14T19:30:00-05:00" },
    ];
    const r = bonoAcompanados(pedidos, presencias, { umbral: 0.27, ahora: "2026-12-15T00:00:00-05:00" });
    expect(r.dias).toEqual([{ fecha: "2026-12-14", pedidos: 10, acompanados: 5, base: 3, extra: 2, bono: 400 }]);
    // 7:30 pipe 80 · 10:00 y 10:30 pipe+estiben 40 c/u · 15:00 y 18:30 andrés 80 c/u
    expect(r.porPersona.get("pipe")).toBe(160);
    expect(r.porPersona.get("estiben")).toBe(80);
    expect(r.porPersona.get("andres")).toBe(160);
    expect(r.sinAsignar).toBe(0);
    expect(r.total).toBe(400);
  });

  it("sin pasar la meta no hay bono", () => {
    const pedidos = [ped("a", "07:30"), solo("b", "08:00"), solo("c", "09:00"), solo("d", "10:00")];
    const r = bonoAcompanados(pedidos, [], { umbral: 0.27 });
    expect(r.dias[0]).toMatchObject({ pedidos: 4, acompanados: 1, base: 1, extra: 0, bono: 0 });
    expect(r.porPersona.size).toBe(0);
  });

  it("si nadie marcó llegada, esa parte queda sin asignar", () => {
    const pedidos = [ped("a", "07:30"), ped("b", "08:30")];
    const r = bonoAcompanados(pedidos, [{ profileId: "pipe", desde: "2026-12-14T08:00:00-05:00", hasta: null }], {
      umbral: 0.27,
      ahora: "2026-12-14T09:00:00-05:00",
    });
    // base round(0.54)=1, extra 1 → $200 / 2 pedidos
    expect(r.porPersona.get("pipe")).toBe(100);
    expect(r.sinAsignar).toBe(100);
  });

  it("la meta por defecto es 22 %", () => {
    const pedidos = Array.from({ length: 10 }, (_, i) => ped(String(i), "09:00", i < 3 ? [tinto, pastel] : [tinto]));
    expect(bonoAcompanados(pedidos, [], {}).dias[0]).toMatchObject({ base: 2, extra: 1, bono: 200 });
  });
});
