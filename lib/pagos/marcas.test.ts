import { describe, expect, it } from "vitest";
import { horasMarcadas, marcaDe } from "./marcas";

const z = (s: string) => `2026-12-${s}:00.000Z`;

describe("marcaDe", () => {
  it("shows arrival and exit in Colombian time", () => {
    const m = marcaDe({ abierto: z("16T17:32"), cerrado: z("17T01:47"), auto: false });
    expect(m.texto).toBe("Marcó 12:32 p. m. – 8:47 p. m.");
    expect(m.horas).toBeCloseTo(8.25, 5);
  });
  it("says so when the system closed a turno nobody started", () => {
    expect(marcaDe({ abierto: z("15T17:00"), cerrado: z("15T17:00"), auto: true })).toEqual({ texto: "No marcó llegada", horas: 0 });
    expect(marcaDe({ abierto: null, cerrado: z("15T17:00"), auto: false }).horas).toBe(0);
  });
  it("marks an automatic exit", () => {
    expect(marcaDe({ abierto: z("14T17:28"), cerrado: z("15T00:30"), auto: true }).texto).toBe("Marcó 12:28 p. m. – 7:30 p. m. (salida automática)");
  });
  it("gives no hours when the turno was closed much later", () => {
    expect(marcaDe({ abierto: z("14T13:00"), cerrado: z("15T13:00"), auto: false }).horas).toBeNull();
  });
});

describe("horasMarcadas", () => {
  it("adds them up, and gives nothing if one is missing", () => {
    expect(horasMarcadas([{ texto: "", horas: 3.88 }, { texto: "", horas: 3.77 }])).toBe(7.65);
    expect(horasMarcadas([{ texto: "", horas: 4 }, null])).toBeNull();
    expect(horasMarcadas([])).toBeNull();
  });
});
