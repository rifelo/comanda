import { describe, expect, it } from "vitest";
import { acumulado, diaLabel, horasTurno, pesos, proximoTurno, semanaDe, PAGOS_DESDE } from "./barista";

describe("horasTurno", () => {
  it("counts scheduled hours, past midnight too", () => {
    expect(horasTurno("06:00:00", "13:30:00")).toBe(7.5);
    expect(horasTurno("12:30", "20:00")).toBe(7.5);
    expect(horasTurno("18:00:00", "02:30:00")).toBe(8.5);
  });
});

describe("acumulado", () => {
  const t = (id: string, closedAt: string) => ({ id, date: closedAt.slice(0, 10), nombre: "Matutino", inicio: "06:00:00", fin: "13:30:00", closedAt });
  it("prices closed turnos after counting started at hours × rate", () => {
    const a = acumulado([t("old", "2026-11-05T19:00:00Z"), t("a", "2026-12-02T18:40:00Z"), t("b", "2026-12-03T18:40:00Z")], null, 8750);
    expect(a.lineas.map((l) => l.id)).toEqual(["b", "a"]);
    expect(a.horas).toBe(15);
    expect(a.monto).toBe(131250);
    expect(a.desde).toBe(PAGOS_DESDE);
  });
  it("starts again after the last payment", () => {
    const a = acumulado([t("a", "2026-12-02T18:40:00Z"), t("b", "2026-12-05T18:40:00Z")], "2026-12-04T00:00:00Z", 8750);
    expect(a.lineas.map((l) => l.id)).toEqual(["b"]);
    expect(a.monto).toBe(65625);
  });
});

describe("proximoTurno", () => {
  const plantillas = [
    { id: "mat", nombre: "Matutino", inicio: "06:00:00", fin: "13:30:00", dias: [true, true, true, true, true, true, true] },
    { id: "noc", nombre: "Noche", inicio: "12:30:00", fin: "20:00:00", dias: [true, true, true, true, true, true, true] },
  ];
  // 2026-12-02 is a Wednesday (diaIdx 2), week of 2026-11-30.
  it("finds today's turno while it hasn't ended", () => {
    const asig = [{ weekStart: "2026-11-30", diaIdx: 2, templateId: "noc" }];
    expect(proximoTurno(asig, plantillas, "2026-12-02", "10:00", new Set())?.date).toBe("2026-12-02");
    expect(proximoTurno(asig, plantillas, "2026-12-02", "20:30", new Set())).toBeNull();
  });
  it("skips a closed one and crosses into next week", () => {
    const asig = [
      { weekStart: "2026-11-30", diaIdx: 2, templateId: "mat" },
      { weekStart: "2026-12-07", diaIdx: 0, templateId: "noc" },
    ];
    expect(proximoTurno(asig, plantillas, "2026-12-02", "09:00", new Set(["mat"]))).toMatchObject({ date: "2026-12-07", nombre: "Noche" });
  });
});

describe("format", () => {
  it("formats pesos, weeks and day labels", () => {
    expect(pesos(65625)).toBe("$65.625");
    expect(semanaDe("2026-12-06")).toEqual({ weekStart: "2026-11-30", diaIdx: 6 });
    expect(diaLabel("2026-12-03", "2026-12-02")).toBe("Mañana");
    expect(diaLabel("2026-12-07", "2026-12-02")).toBe("lunes 7 dic");
  });
});
