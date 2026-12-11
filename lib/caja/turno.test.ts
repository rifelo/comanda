import { describe, expect, it } from "vitest";
import { elegirTurnoCaja, esRelevo, esTurnoCorto } from "./turno";

// Earliest start first, as listInstancesForCaja returns them.
const matutino = { id: "mat", status: "open" as const };
const noche = { id: "noc", status: "open" as const };
const limpieza = { id: "lim", status: "open" as const };
const dia = [matutino, noche, limpieza];

describe("elegirTurnoCaja", () => {
  it("uses the person's turno when given (the Matutino barista at 13:00)", () => {
    expect(elegirTurnoCaja(dia, {}, "mat")).toBe("mat");
  });

  it("without it, guesses the open turno that started last — the bug the team app avoids", () => {
    expect(elegirTurnoCaja(dia, {})).toBe("lim");
  });

  it("ignores a preferId that is not one of today's turnos", () => {
    expect(elegirTurnoCaja(dia, {}, "ayer")).toBe("lim");
  });

  it("keeps the person's turno even when its arqueo is already sent", () => {
    expect(elegirTurnoCaja(dia, { mat: { status: "pendiente" } }, "mat")).toBe("mat");
  });

  it("skips turnos with a live cierre, but not rejected ones", () => {
    const closed = [matutino, { ...noche, status: "closed" as const }];
    expect(elegirTurnoCaja(closed, { mat: { status: "pendiente" } })).toBe("noc");
    expect(elegirTurnoCaja(closed, { mat: { status: "rechazado" } })).toBe("mat");
  });

  it("falls back to the last turno, and null on an empty day", () => {
    expect(elegirTurnoCaja([matutino], { mat: { status: "aprobado" } })).toBe("mat");
    expect(elegirTurnoCaja([], {})).toBeNull();
  });
});

describe("short task turnos don't hold the drawer", () => {
  const mat = { id: "mat", status: "open" as const, inicio: "06:00", fin: "13:30" };
  const basura = { id: "bas", status: "open" as const, inicio: "06:30", fin: "07:30" };
  const noche = { id: "noc", status: "open" as const, inicio: "12:30", fin: "20:00" };
  it("tells a task slot from a shift", () => {
    expect(esTurnoCorto(basura)).toBe(true);
    expect(esTurnoCorto({ inicio: "11:00", fin: "13:50" })).toBe(false);
    expect(esTurnoCorto({ inicio: "22:00", fin: "06:00" })).toBe(false);
    expect(esTurnoCorto({})).toBe(false);
  });
  it("«Sacar la basura» as the person's turno moves to the real one", () => {
    expect(elegirTurnoCaja([mat, basura, noche], {}, "bas")).toBe("noc");
    expect(elegirTurnoCaja([mat, basura, noche], {}, "mat")).toBe("mat");
    // A day with only task turnos still has somewhere to count.
    expect(elegirTurnoCaja([basura], {}, "bas")).toBe("bas");
  });
});

describe("esRelevo", () => {
  const hoy = [
    { id: "mat", inicio: "06:00:00", fin: "13:30:00" },
    { id: "aux", inicio: "07:00:00", fin: "08:00:00" },
    { id: "noc", inicio: "13:30:00", fin: "20:00:00" },
  ];
  it("the Matutino hands the drawer to the Noche", () => {
    expect(esRelevo(hoy, "mat")).toBe(true);
  });
  it("the Noche closes the day; short task turnos never hold the drawer", () => {
    expect(esRelevo(hoy, "noc")).toBe(false);
    expect(esRelevo(hoy, "aux")).toBe(false);
  });
  it("an auxiliar turno later in the day is not a relevo", () => {
    expect(esRelevo([hoy[0], { id: "auxt", nombre: "Barista auxiliar tarde", inicio: "12:00:00", fin: "18:00:00" }], "mat")).toBe(false);
  });
  it("a day with one turno has no relevo", () => {
    expect(esRelevo([hoy[0]], "mat")).toBe(false);
  });
});

describe("maneja_caja (mig 0115)", () => {
  const mat = { id: "mat", status: "open" as const, inicio: "06:00", fin: "13:30", template_name: "Matutino", maneja_caja: true };
  const noc = { id: "noc", status: "open" as const, inicio: "12:30", fin: "20:00", template_name: "Noche", maneja_caja: true };
  const auxT = { id: "auxt", status: "open" as const, inicio: "14:00", fin: "18:00", template_name: "Barista auxiliar · tarde", maneja_caja: false };
  it("the Noche's arqueo never lands on the later auxiliar (bug 8–10 dic)", () => {
    expect(elegirTurnoCaja([mat, noc, auxT], {}, "auxt")).toBe("noc");
    expect(elegirTurnoCaja([mat, noc, auxT], {})).toBe("noc");
  });
  it("relevo only between turnos that hold the drawer", () => {
    expect(esRelevo([mat, noc, auxT], "mat")).toBe(true);
    expect(esRelevo([mat, auxT], "mat")).toBe(false);
  });
});
