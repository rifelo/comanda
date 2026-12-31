import { describe, expect, it } from "vitest";
import { limpiar, limpiarTexto } from "./analitica-rules";

describe("limpiarTexto", () => {
  it("quita el código de un solo uso del vaso", () => {
    expect(limpiarTexto("https://cafepayo.com/c/aB3xYz")).toBe("https://cafepayo.com/c/[codigo]");
    expect(limpiarTexto("/c/aB3xYz")).toBe("/c/[codigo]");
  });
  it("quita el token de vincular y el pedido de WhatsApp", () => {
    expect(limpiarTexto("https://cafepayo.com/menu/puntos/vincular?t=secreto")).toBe("https://cafepayo.com/menu/puntos/vincular");
    expect(limpiarTexto("/login?next=/c/abc")).toBe("/login");
    expect(limpiarTexto("https://wa.me/573000000000?text=Calle%201%20Laura")).toBe("https://wa.me/573000000000");
    expect(limpiarTexto("https://cafepayo.com/#t=secreto")).toBe("https://cafepayo.com/");
  });
  it("deja igual lo que no es una dirección", () => {
    for (const s of ["BC-010", "$pageview", "/menu", "/caja/cierres", "¿Cómo va?", "https://cafepayo.com/menu"]) expect(limpiarTexto(s)).toBe(s);
  });
});

describe("limpiar", () => {
  it("entra en objetos y listas, y respeta números, fechas y nulos", () => {
    const d = new Date(0);
    expect(limpiar({ a: "/c/x", b: [{ u: "/x?t=1" }], n: 2, z: null, d })).toEqual({ a: "/c/[codigo]", b: [{ u: "/x" }], n: 2, z: null, d });
  });
});
