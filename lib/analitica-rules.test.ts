import { describe, expect, it } from "vitest";
import { limpiar, limpiarTexto, seGraba, taparAtributo } from "./analitica-rules";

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

describe("limpiar en una grabación", () => {
  it("no toca los datos comprimidos, pero sí el resto del evento", () => {
    const datos = [{ type: 2, data: "\u001f\u008b/a?b#c" }];
    expect(limpiar({ $snapshot_data: datos, $current_url: "/x?t=1" })).toEqual({ $snapshot_data: datos, $current_url: "/x" });
  });
});

describe("seGraba", () => {
  it("solo la portada y el menú", () => {
    expect(seGraba("cafepayo.com", "/")).toBe(true);
    expect(seGraba("cafepayo.com", "/menu")).toBe(true);
    for (const p of ["/puntos", "/menu/puntos", "/menu/puntos/vincular", "/c/abc", "/pos", "/login", "/turno/caja"]) expect(seGraba("cafepayo.com", p)).toBe(false);
    expect(seGraba("www.co-manda.com", "/")).toBe(false);
    expect(seGraba("payo.co-manda.com", "/")).toBe(false);
  });
});

describe("taparAtributo", () => {
  it("tapa el pedido del enlace y el nombre sugerido, y deja lo demás", () => {
    expect(taparAtributo("href", "https://wa.me/57300?text=Laura", "A")).toBe("https://wa.me/57300");
    expect(taparAtributo("placeholder", "Laura", "INPUT")).toBe("…");
    expect(taparAtributo("href", "/_next/a.css?dpl=1", "LINK")).toBe("/_next/a.css?dpl=1");
    expect(taparAtributo("class", "pyt-card", "DIV")).toBe("pyt-card");
  });
});
