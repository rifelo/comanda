import { describe, expect, it } from "vitest";
import { debeRecargar, QUIETO_MS, type EstadoActualizar } from "./actualizar";

const base: EstadoActualizar = { cargada: "a", servidor: "b", carritoVacio: true, outboxVacio: true, enPantallaPrincipal: true, quietoMs: QUIETO_MS };

describe("debeRecargar", () => {
  it("reloads after a deploy when the register is idle", () => {
    expect(debeRecargar(base)).toBe(true);
  });
  it("stays when the deploy is the same or unknown", () => {
    expect(debeRecargar({ ...base, servidor: "a" })).toBe(false);
    expect(debeRecargar({ ...base, servidor: null })).toBe(false);
  });
  it("never interrupts a sale", () => {
    expect(debeRecargar({ ...base, carritoVacio: false })).toBe(false);
    expect(debeRecargar({ ...base, outboxVacio: false })).toBe(false);
    expect(debeRecargar({ ...base, enPantallaPrincipal: false })).toBe(false);
    expect(debeRecargar({ ...base, quietoMs: QUIETO_MS - 1 })).toBe(false);
  });
});
