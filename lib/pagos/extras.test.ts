import { describe, expect, it } from "vitest";
import { horasTurno } from "./barista";
import { lineaExtra, minutosExtra } from "./extras";

describe("extras", () => {
  it("rounds real time to 15 minutes", () => {
    expect(minutosExtra("2026-12-11T20:05:00Z", "2026-12-11T23:12:00Z")).toBe(180);
    expect(minutosExtra("2026-12-11T20:05:00Z", "2026-12-11T23:15:00Z")).toBe(195);
    expect(minutosExtra("2026-12-11T20:05:00Z", "2026-12-11T20:06:00Z")).toBe(0);
  });
  it("reads as a turno «Extra» from arrival, so horasTurno gives the paid hours", () => {
    const l = lineaExtra({ id: "p1", fecha: "2026-12-11", llego_at: "2026-12-11T20:05:00Z", salio_at: "2026-12-11T23:15:00Z" }, "America/Bogota");
    expect(l).toMatchObject({ nombre: "Extra", inicio: "15:05", fin: "18:20", date: "2026-12-11" });
    expect(horasTurno(l!.inicio, l!.fin)).toBe(3.25);
  });
  it("under 8 minutes pays nothing", () => {
    expect(lineaExtra({ id: "p", fecha: "2026-12-11", llego_at: "2026-12-11T20:00:00Z", salio_at: "2026-12-11T20:07:00Z" }, "America/Bogota")).toBeNull();
  });
});
