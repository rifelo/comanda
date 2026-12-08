import { describe, expect, it } from "vitest";
import { codigoActual, codigoPara, VENTANA_MS, verificarCodigo } from "./codigo";

const S = "secreto-de-prueba";
const A = "11111111-1111-1111-1111-111111111111";
const B = "22222222-2222-2222-2222-222222222222";
const T = 1_796_000_000_000;

describe("código de Payo", () => {
  it("son 4 dígitos y depende de la persona y del minuto", () => {
    const c = codigoPara(S, A, 5);
    expect(c).toMatch(/^\d{4}$/);
    expect(codigoPara(S, A, 5)).toBe(c);
    // Over many windows the two people almost never share the code.
    let iguales = 0;
    for (let v = 0; v < 200; v++) if (codigoPara(S, A, v) === codigoPara(S, B, v)) iguales++;
    expect(iguales).toBeLessThan(3);
  });

  it("acepta el minuto actual y el anterior, no otros", () => {
    const { codigo } = codigoActual(S, A, T);
    const v = Math.floor(T / VENTANA_MS);
    expect(verificarCodigo(S, A, codigo, T)).toBe(v);
    expect(verificarCodigo(S, A, codigo, T + VENTANA_MS)).toBe(v);
    expect(verificarCodigo(S, A, codigo, T + 2 * VENTANA_MS)).toBeNull();
    expect(verificarCodigo(S, B, codigo, T) === null || codigoPara(S, B, v) === codigo).toBe(true);
    expect(verificarCodigo("otro", A, codigo, T) === null || codigoPara("otro", A, v) === codigo).toBe(true);
  });

  it("rechaza lo que no son 4 dígitos", () => {
    expect(verificarCodigo(S, A, "12a4", T)).toBeNull();
    expect(verificarCodigo(S, A, "12345", T)).toBeNull();
  });

  it("dice cuánto falta para cambiar", () => {
    const { cambiaEnMs } = codigoActual(S, A, T);
    expect(cambiaEnMs).toBeGreaterThan(0);
    expect(cambiaEnMs).toBeLessThanOrEqual(VENTANA_MS);
  });
});
