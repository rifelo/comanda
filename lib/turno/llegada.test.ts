import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { turnoLibre, type TurnoDeHoy } from "./llegada";

const t = (o: Partial<TurnoDeHoy>): TurnoDeHoy => ({
  instanceId: "x", nombre: "T", inicio: "06:00", fin: "13:00", auxiliar: false, manejaCaja: true, cuentaPago: true,
  templateId: "tpl", personaId: null, abiertoPor: null, abiertoAt: null, cerrado: false, cerradoAt: null, ...o,
});

describe("turnoLibre", () => {
  // 15-dic-2026: Andrés covered Pipe's Matutino at 6:02; his own Noche stayed in his name and Pipe, arriving at 12:42, had nothing.
  const matutino = t({ instanceId: "m", nombre: "Matutino", inicio: "06:00", fin: "13:00", personaId: "andres", abiertoPor: "andres" });
  const noche = t({ instanceId: "n", nombre: "Noche", inicio: "12:30", fin: "19:30", personaId: "andres" });

  it("ofrece la Noche cuando su dueño está trabajando otro turno que abrió", () => {
    expect(turnoLibre([matutino, noche], new Set(["andres"]), "12:42")?.instanceId).toBe("n");
  });

  it("no la ofrece si su dueño está en el local y no tiene otro turno abierto", () => {
    const solo = t({ ...matutino, cerrado: true });
    expect(turnoLibre([solo, noche], new Set(["andres"]), "12:42")).toBeNull();
  });

  it("la ofrece si su dueño no ha llegado y ya empezó la hora", () => {
    expect(turnoLibre([noche], new Set(), "12:42")?.instanceId).toBe("n");
    expect(turnoLibre([noche], new Set(), "12:10")).toBeNull();
  });
});
