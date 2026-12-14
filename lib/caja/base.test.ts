import { describe, expect, it } from "vitest";
import { describirLineas, mismasLineas, planBase, sencilloDe } from "./base";

const sum = (xs: { valor: number; cantidad: number }[]) => xs.reduce((s, x) => s + x.valor * x.cantidad, 0);

describe("planBase", () => {
  it("leaves the smallest pieces that reach the target exactly", () => {
    const contado = [
      { valor: 50000, cantidad: 2 },
      { valor: 20000, cantidad: 3 },
      { valor: 10000, cantidad: 4 },
      { valor: 2000, cantidad: 10 },
      { valor: 1000, cantidad: 6 },
      { valor: 500, cantidad: 8 },
    ];
    const p = planBase(contado, 50000);
    expect(p.exacto).toBe(true);
    expect(p.total).toBe(50000);
    // all coins and small bills first: 8×500 + 6×1000 + 10×2000 = 30.000, then 2×10.000
    expect(p.lineas).toEqual([
      { valor: 10000, cantidad: 2 },
      { valor: 2000, cantidad: 10 },
      { valor: 1000, cantidad: 6 },
      { valor: 500, cantidad: 8 },
    ]);
    expect(sum(p.resto)).toBe(sum(contado) - 50000);
    expect(p.resto).toEqual([
      { valor: 50000, cantidad: 2 },
      { valor: 20000, cantidad: 3 },
      { valor: 10000, cantidad: 2 },
    ]);
  });

  it("always keeps coins and small bills first (owner rule 14-dic)", () => {
    const contado = [
      { valor: 50000, cantidad: 3 },
      { valor: 20000, cantidad: 4 },
      { valor: 10000, cantidad: 3 },
      { valor: 5000, cantidad: 4 },
      { valor: 2000, cantidad: 10 },
      { valor: 1000, cantidad: 20 },
      { valor: 500, cantidad: 40 },
    ];
    const p = planBase(contado, 50000);
    expect(p.exacto).toBe(true);
    const by = Object.fromEntries(p.lineas.map((l) => [l.valor, l.cantidad]));
    // every coin and every $1.000 stays, then $2.000 completes the base
    expect(by[500]).toBe(40);
    expect(by[1000]).toBe(20);
    expect(by[2000]).toBe(5);
    expect(by[5000] ?? 0).toBe(0);
    expect(by[20000] ?? 0).toBe(0);
    expect(sencilloDe(p.lineas, 50000).grandes).toBe(0);
  });

  it("builds a $350.000 base from the smallest pieces, big bills only to finish", () => {
    const contado = [
      { valor: 100000, cantidad: 2 },
      { valor: 50000, cantidad: 6 },
      { valor: 20000, cantidad: 8 },
      { valor: 10000, cantidad: 10 },
      { valor: 5000, cantidad: 12 },
      { valor: 2000, cantidad: 25 },
      { valor: 1000, cantidad: 30 },
      { valor: 500, cantidad: 40 },
      { valor: 200, cantidad: 40 },
      { valor: 100, cantidad: 20 },
    ];
    const p = planBase(contado, 350000);
    expect(p.exacto).toBe(true);
    expect(p.total).toBe(350000);
    const by = Object.fromEntries(p.lineas.map((l) => [l.valor, l.cantidad]));
    // coins 30.000 + 1.000s 30.000 + 2.000s 50.000 + 5.000s 60.000 + 10.000s 100.000 = 270.000 → 4 × $20.000
    for (const v of [100, 200, 500, 1000, 2000, 5000, 10000]) expect(by[v]).toBe(contado.find((c) => c.valor === v)!.cantidad);
    expect(by[100000] ?? 0).toBe(0);
    expect(by[20000]).toBe(4);
    expect(by[50000] ?? 0).toBe(0);
    expect(sum(p.resto)).toBe(sum(contado) - 350000);
  });

  it("uses a big bill only when the small ones cannot form the target", () => {
    const p = planBase([{ valor: 50000, cantidad: 1 }, { valor: 10000, cantidad: 2 }, { valor: 1000, cantidad: 3 }], 50000);
    expect(p.exacto).toBe(true);
    // the 3 coins stay; only the $50.000 completes it (base $53.000)
    expect(p.lineas).toEqual([{ valor: 50000, cantidad: 1 }, { valor: 1000, cantidad: 3 }]);
    expect(p.total).toBe(53000);
    expect(p.resto).toEqual([{ valor: 10000, cantidad: 2 }]);
  });

  it("rounds the base up to what the bills allow instead of leaving it short", () => {
    const p = planBase([{ valor: 50000, cantidad: 2 }, { valor: 20000, cantidad: 1 }], 30000);
    expect(p.exacto).toBe(true);
    expect(p.total).toBe(50000);
    expect(p.faltante).toBe(0);
    expect(p.lineas).toEqual([{ valor: 50000, cantidad: 1 }]);
  });

  it("keeps everything when the drawer holds less than the target", () => {
    const p = planBase([{ valor: 2000, cantidad: 3 }], 50000);
    expect(p.exacto).toBe(false);
    expect(p.total).toBe(6000);
    expect(p.faltante).toBe(44000);
    expect(p.resto).toEqual([]);
  });

  it("handles a zero target and an empty count", () => {
    expect(planBase([], 50000)).toMatchObject({ total: 0, exacto: false, faltante: 50000, lineas: [] });
    expect(planBase([{ valor: 1000, cantidad: 2 }], 0)).toMatchObject({ total: 0, exacto: true, lineas: [], resto: [{ valor: 1000, cantidad: 2 }] });
  });

  it("ignores denominations with zero pieces", () => {
    const p = planBase([{ valor: 20000, cantidad: 0 }, { valor: 5000, cantidad: 4 }], 20000);
    expect(p.lineas).toEqual([{ valor: 5000, cantidad: 4 }]);
    expect(p.exacto).toBe(true);
  });
});

describe("sencilloDe", () => {
  it("flags a base made of big bills", () => {
    const sen = sencilloDe([{ valor: 50000, cantidad: 1 }], 50000);
    expect(sen.ok).toBe(false);
    expect(sen.grandes).toBe(50000);
    expect(sen.escasea).toEqual([500, 1000, 2000, 5000]);
  });
});

describe("describirLineas / mismasLineas", () => {
  it("formats and compares compositions", () => {
    const fmt = (n: number) => `$${n}`;
    expect(describirLineas([{ valor: 2000, cantidad: 5 }, { valor: 500, cantidad: 2 }], fmt)).toBe("5 × $2000 · 2 × $500");
    expect(mismasLineas([{ valor: 2000, cantidad: 5 }, { valor: 500, cantidad: 2 }], [{ valor: 500, cantidad: 2 }, { valor: 2000, cantidad: 5 }, { valor: 100, cantidad: 0 }])).toBe(true);
    expect(mismasLineas([{ valor: 2000, cantidad: 5 }], [{ valor: 2000, cantidad: 4 }])).toBe(false);
  });
});

describe("planBase · las monedas se quedan", () => {
  it("never sends a coin to the sobre, even if the base ends above the target", () => {
    const contado = [
      { valor: 50000, cantidad: 4 },
      { valor: 20000, cantidad: 5 },
      { valor: 10000, cantidad: 6 },
      { valor: 5000, cantidad: 4 },
      { valor: 2000, cantidad: 10 },
      { valor: 1000, cantidad: 15 },
      { valor: 500, cantidad: 21 },
      { valor: 200, cantidad: 17 },
      { valor: 100, cantidad: 33 },
    ];
    // coins = 15.000 + 10.500 + 3.400 + 3.300 = 32.200
    const p = planBase(contado, 350000);
    const by = Object.fromEntries(p.lineas.map((l) => [l.valor, l.cantidad]));
    for (const v of [100, 200, 500, 1000]) expect(by[v]).toBe(contado.find((c) => c.valor === v)!.cantidad);
    expect(p.resto.every((r) => r.valor >= 2000)).toBe(true);
    expect(p.exacto).toBe(true);
    // coins 32.200 + every $2.000/$5.000/$10.000 (100.000) + 5 × $20.000 + 3 × $50.000 = 382.200,
    // then bills ≥ $10.000 go back, biggest first, while ≥ $350.000: one $20.000 and one $10.000 → 352.200
    expect(by[2000]).toBe(10);
    expect(by[5000]).toBe(4);
    expect(by[10000]).toBe(5);
    expect(by[20000]).toBe(4);
    expect(by[50000]).toBe(3);
    expect(p.total).toBe(352200);
    expect(sum(p.resto)).toBe(sum(contado) - p.total);
  });

  it("keeps every coin when coins alone pass the target", () => {
    const p = planBase([{ valor: 50000, cantidad: 2 }, { valor: 500, cantidad: 100 }], 30000);
    expect(p.lineas).toEqual([{ valor: 500, cantidad: 100 }]);
    expect(p.total).toBe(50000);
    expect(p.resto).toEqual([{ valor: 50000, cantidad: 2 }]);
  });
});
