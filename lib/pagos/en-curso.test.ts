import { describe, expect, it } from "vitest";
import { enCurso, minutosEnCurso } from "./en-curso";

const noche = { fecha: "2026-12-21", nombre: "Noche", inicio: "12:30:00", fin: "20:00:00" };
const a = (hhmm: string, dia = "2026-12-21") => Date.parse(`${dia}T${hhmm}:00-05:00`);

describe("enCurso", () => {
  it("counts from the scheduled start when the person came early", () => {
    const e = enCurso({ ...noche, abiertoAt: "2026-12-21T17:20:00.000Z" }, 7.5); // 12:20
    expect(minutosEnCurso(e, a("12:25"))).toBe(0);
    expect(minutosEnCurso(e, a("14:00"))).toBe(90);
  });
  it("counts from the arrival when they came late, and stops at the end", () => {
    const e = enCurso({ ...noche, abiertoAt: "2026-12-21T18:00:00.000Z" }, 7.5); // 13:00
    expect(minutosEnCurso(e, a("14:00"))).toBe(60);
    expect(minutosEnCurso(e, a("23:00"))).toBe(420);
  });
  it("runs past midnight", () => {
    const e = enCurso({ fecha: "2026-12-21", nombre: "Noche", inicio: "18:00", fin: "02:30", abiertoAt: null }, 8.5);
    expect(minutosEnCurso(e, a("01:00", "2026-12-22"))).toBe(420);
  });
});
