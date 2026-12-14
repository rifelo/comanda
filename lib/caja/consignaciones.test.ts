import { describe, expect, it } from "vitest";
import { errorConsignacion, montoSobre, siguienteNumero, totalSobres } from "./consignaciones";

describe("consignaciones", () => {
  it("el sobre es lo que pasa de la base", () => {
    expect(montoSobre(244700, 200000)).toBe(44700);
    expect(montoSobre(190000, 200000)).toBe(0);
  });
  it("numera desde la #6", () => {
    expect(siguienteNumero(null)).toBe(6);
    expect(siguienteNumero(6)).toBe(7);
  });
  it("suma los sobres", () => {
    expect(totalSobres([{ monto: 27000 }, { monto: 44700 }])).toBe(71700);
  });
  it("pide explicación si el monto no coincide", () => {
    expect(errorConsignacion({ sobres: 71700, monto: 71700, nota: "", cantidad: 2 })).toBeNull();
    expect(errorConsignacion({ sobres: 71700, monto: 70000, nota: "", cantidad: 2 })).toMatch(/explica/);
    expect(errorConsignacion({ sobres: 71700, monto: 70000, nota: "faltó un billete de mil", cantidad: 2 })).toBeNull();
    expect(errorConsignacion({ sobres: 0, monto: 1, nota: "", cantidad: 0 })).toMatch(/No hay/);
  });
});
