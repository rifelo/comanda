import { describe, expect, it } from "vitest";
import { FIRMA_VIGENTE_MS, firmar, leerFirma } from "./firma";

const S = "secreto-de-prueba";
const P = "40ed5d6e-0000-4000-8000-000000000001";
const R = "21e07a47-4936-46d3-9ae5-b12c7219861d";
const T = 1_765_000_000_000;

describe("firma de la caja", () => {
  it("names the person who typed the code", () => {
    expect(leerFirma(S, firmar(S, P, R, T), R, T + 60_000)).toBe(P);
  });
  it("still works hours later (offline queue) but not after it expires", () => {
    const f = firmar(S, P, R, T);
    expect(leerFirma(S, f, R, T + FIRMA_VIGENTE_MS - 1)).toBe(P);
    expect(leerFirma(S, f, R, T + FIRMA_VIGENTE_MS + 1)).toBeNull();
  });
  it("does not sign in another sede", () => {
    expect(leerFirma(S, firmar(S, P, R, T), "11111111-1111-4111-8111-111111111111", T)).toBeNull();
  });
  it("rejects a tampered person or a different secret", () => {
    const f = firmar(S, P, R, T);
    expect(leerFirma(S, f.replace(P, "40ed5d6e-0000-4000-8000-000000000002"), R, T)).toBeNull();
    expect(leerFirma("otro", f, R, T)).toBeNull();
    expect(leerFirma(S, "basura", R, T)).toBeNull();
  });
});
