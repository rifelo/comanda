import { describe, expect, it } from "vitest";
import { horasTurno } from "./barista";
import { fechaCorta, filasTurnos, horaTxt, semanaAnterior, semanaTxt, totales } from "./comprobante";

describe("comprobante semanal", () => {
  it("pays last week (Monday → Sunday) from any day of this week", () => {
    expect(semanaAnterior("2026-12-07")).toBe("2026-11-30"); // Monday
    expect(semanaAnterior("2026-12-13")).toBe("2026-11-30"); // Sunday
    expect(semanaAnterior("2026-12-14")).toBe("2026-12-07");
  });

  it("writes the week and dates like the approved receipts", () => {
    expect(semanaTxt("2026-11-30")).toBe("30 nov al 6 dic de 2026");
    expect(semanaTxt("2026-12-07")).toBe("7 al 13 dic de 2026");
    expect(semanaTxt("2026-12-28")).toBe("28 dic de 2026 al 3 ene de 2027");
    expect(fechaCorta("2026-12-07")).toBe("7 dic 2026");
    expect(horaTxt("06:00:00")).toBe("6:00 a. m.");
    expect(horaTxt("12:00")).toBe("12:00 m.");
    expect(horaTxt("13:30:00")).toBe("1:30 p. m.");
    expect(horaTxt("12:30")).toBe("12:30 p. m.");
  });

  it("orders turnos by day then start, marks auxiliar, hours from the template", () => {
    const filas = filasTurnos(
      [
        { date: "2026-12-07", nombre: "Barista auxiliar · tarde", inicio: "14:00", fin: "18:00" },
        { date: "2026-12-07", nombre: "Barista auxiliar · mañana", inicio: "08:00", fin: "12:00" },
        { date: "2026-12-06", nombre: "Noche", inicio: "12:30", fin: "20:00" },
      ],
      horasTurno,
    );
    expect(filas.map((f) => [f.dia, f.fecha, f.turno, f.horario, f.horas, f.tipo])).toEqual([
      ["Domingo", "6 de diciembre", "Noche", "12:30 p. m. – 8:00 p. m.", 7.5, undefined],
      ["Lunes", "7 de diciembre", "Barista auxiliar · mañana", "8:00 a. m. – 12:00 m.", 4, "auxiliar"],
      ["Lunes", "7 de diciembre", "Barista auxiliar · tarde", "2:00 p. m. – 6:00 p. m.", 4, "auxiliar"],
    ]);
  });

  it("deducts advances from the gross", () => {
    const t = totales({
      persona: "X",
      semana: "",
      fechaPago: "",
      tarifa: 8750,
      turnos: [{ dia: "Lunes", fecha: "", turno: "", horario: "", horas: 7.5 }, { dia: "Martes", fecha: "", turno: "", horario: "", horas: 4 }],
      adelantos: [{ monto: 50000 }],
    });
    expect(t).toEqual({ horas: 11.5, turnos: 100625, comision: 0, bruto: 100625, descuento: 50000, neto: 50625 });
  });

  it("adds the team commission to the gross", () => {
    const t = totales({
      persona: "X",
      semana: "",
      fechaPago: "",
      tarifa: 8750,
      turnos: [{ dia: "Lunes", fecha: "", turno: "", horario: "", horas: 7 }],
      comisiones: [{ concepto: "Comisiones del equipo", monto: 9900 }],
      adelantos: [{ monto: 10000 }],
    });
    expect(t).toEqual({ horas: 7, turnos: 61250, comision: 9900, bruto: 71150, descuento: 10000, neto: 61150 });
  });
});
