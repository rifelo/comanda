import { describe, expect, it } from "vitest";
import { disponibles, porQueNoPuede, seCruzan, semanaDe, yaEmpezo, type Celda } from "./reglas";

const celda = (fecha: string, templateId: string, turno: string, inicio: string, fin: string, personaId: string | null): Celda => ({
  fecha,
  ...(() => {
    const s = semanaDe(fecha);
    return { weekStart: s.weekStart, diaIdx: s.diaIdx };
  })(),
  templateId,
  turno,
  inicio,
  fin,
  personaId,
  persona: personaId,
});

const MAT = (f: string, p: string | null) => celda(f, "mat", "Matutino", "06:00:00", "13:30:00", p);
const NOC = (f: string, p: string | null) => celda(f, "noc", "Noche", "12:30:00", "20:00:00", p);
const MADRU = (f: string, p: string | null) => celda(f, "mad", "Madrugada", "22:00:00", "06:30:00", p);

describe("reglas de turnos", () => {
  it("semanaDe: lunes como inicio", () => {
    expect(semanaDe("2026-12-13")).toEqual({ weekStart: "2026-12-07", diaIdx: 6 });
    expect(semanaDe("2026-12-07")).toEqual({ weekStart: "2026-12-07", diaIdx: 0 });
  });

  it("seCruzan: horas del mismo día y turnos que pasan la medianoche", () => {
    expect(seCruzan(MAT("2026-12-08", null), NOC("2026-12-08", null))).toBe(true);
    expect(seCruzan(MAT("2026-12-08", null), NOC("2026-12-09", null))).toBe(false);
    expect(seCruzan(MADRU("2026-12-07", null), MAT("2026-12-08", null))).toBe(true);
    expect(seCruzan(MADRU("2026-12-07", null), NOC("2026-12-08", null))).toBe(false);
  });

  it("porQueNoPuede / disponibles", () => {
    const cs = [MAT("2026-12-08", "ana"), NOC("2026-12-08", "beto"), MAT("2026-12-09", "carla")];
    const pedido = cs[1];
    expect(porQueNoPuede(cs, pedido, "beto")).toBe("Ese turno ya es tuyo.");
    expect(porQueNoPuede(cs, pedido, "ana")).toMatch(/Matutino/);
    expect(porQueNoPuede(cs, pedido, "carla")).toBeNull();
    const equipo = ["ana", "beto", "carla", "dani"].map((id) => ({ id, nombre: id }));
    expect(disponibles(cs, pedido, equipo).map((p) => p.id)).toEqual(["carla", "dani"]);
  });

  it("yaEmpezo", () => {
    expect(yaEmpezo({ fecha: "2026-12-08", inicio: "12:30:00" }, "2026-12-08", "12:29")).toBe(false);
    expect(yaEmpezo({ fecha: "2026-12-08", inicio: "12:30:00" }, "2026-12-08", "12:30")).toBe(true);
    expect(yaEmpezo({ fecha: "2026-12-07", inicio: "12:30:00" }, "2026-12-08", "05:00")).toBe(true);
    expect(yaEmpezo({ fecha: "2026-12-09", inicio: "06:00:00" }, "2026-12-08", "23:00")).toBe(false);
  });
});
