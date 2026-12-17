import { describe, expect, it } from "vitest";
import { comisiones, llevaTortaOPastel, parteDelEquipo, vasosQueCuentan, type PedidoComision, type VasoComision } from "./comisiones";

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
  it("suma $500 por pedido con torta y $300 por vaso en la bolsa de la semana", () => {
    const r = comisiones(
      [ped("a", "07:00"), ped("b", "10:00", [tinto, pastel]), ped("c", "15:00"), ped("d", "16:00", [tinto])],
      [vaso("10:00", "2026-12-14T10:15:00-05:00", 5, "ana"), vaso("15:00", "2026-12-14T15:20:00-05:00", 5, "beto")],
    );
    expect(r.dias).toEqual([{ fecha: "2026-12-14", pedidos: 4, conTorta: 3, vasos: 2, total: 2100 }]);
    expect(r).toMatchObject({ torta: 1500, vasos: 600, total: 2100 });
  });

  it("desglosa cada pedido con torta y cada vaso, lo más reciente primero", () => {
    const r = comisiones(
      [ped("a", "07:00"), ped("b", "10:00", [tinto, pastel]), ped("d", "16:00", [tinto])],
      [vaso("10:00", "2026-12-14T10:15:00-05:00", 5, "ana"), vaso("10:00", "2026-12-14T11:00:00-05:00", 5, "ana")],
    );
    expect(r.detalle!.pedidos.map((p) => p.id)).toEqual(["b", "a"]);
    expect(r.detalle!.pedidos[0]).toMatchObject({ monto: 500, productos: ["Pastel de pollo"] });
    expect(r.detalle!.pedidos[0].items.map((i) => i.tipo)).toContain("torta");
    expect(r.detalle!.vasos).toHaveLength(1);
    expect(r.detalle!.vasos[0]).toMatchObject({ estrellas: 5, monto: 300 });
  });

  it("la bolsa se reparte en partes iguales", () => {
    expect(parteDelEquipo(29700, 3)).toBe(9900);
    expect(parteDelEquipo(1000, 3)).toBe(333);
    expect(parteDelEquipo(1000, 0)).toBe(0);
  });
});
