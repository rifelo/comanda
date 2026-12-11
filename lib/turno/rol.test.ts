import { describe, expect, it } from "vitest";
import { esCorto, esLocal, manejaCaja } from "./rol";

describe("manejaCaja", () => {
  it("uses the column when the row has it", () => {
    expect(manejaCaja({ nombre: "Barista auxiliar · tarde", maneja_caja: true })).toBe(true);
    expect(manejaCaja({ nombre: "Matutino", maneja_caja: false })).toBe(false);
    expect(manejaCaja({ nombre: "Noche", manejaCaja: true })).toBe(true);
  });
  it("the local's task list never holds the drawer", () => {
    expect(manejaCaja({ tipo: "local", maneja_caja: true })).toBe(false);
    expect(esLocal({ tipo: "local" })).toBe(true);
    expect(esLocal({ tipo: "turno" })).toBe(false);
  });
  it("falls back to the old rule: not auxiliar and 2 h or more", () => {
    expect(manejaCaja({ nombre: "Matutino", inicio: "06:00:00", fin: "13:30:00" })).toBe(true);
    expect(manejaCaja({ template_name: "Barista auxiliar · tarde", inicio: "14:00", fin: "18:00" })).toBe(false);
    expect(manejaCaja({ name: "Sacar la basura · camión", inicio: "06:30", fin: "07:30" })).toBe(false);
    expect(manejaCaja({ nombre: "Turno nocturno", inicio: "22:00", fin: "02:00" })).toBe(true);
  });
  it("esCorto", () => {
    expect(esCorto({ inicio: "06:30", fin: "07:30" })).toBe(true);
    expect(esCorto({ inicio: "06:00", fin: "13:30" })).toBe(false);
    expect(esCorto({})).toBe(false);
  });
});
