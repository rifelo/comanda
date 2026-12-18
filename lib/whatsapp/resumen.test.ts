import { describe, expect, it } from "vitest";
import { resumenPedido, type LineaResumen } from "./resumen";

const chai: LineaResumen = { cantidad: 1, nombre: "Chai latte frío", detalle: ["12 oz", "leche entera"], para: "Laura", total: 9_000 };
const latte: LineaResumen = { cantidad: 1, nombre: "Latte frío vainilla", detalle: ["12 oz", "leche entera"], para: "Paola", total: 10_000 };

describe("resumenPedido (owner's format, 18-dic)", () => {
  it("heading with the name, a line per product with its price, bold total, delivery", () => {
    expect(resumenPedido({ nombre: "Laura", lineas: [chai, latte], total: 19_000, entrega: { tipo: "cercano", punto: "Portería de urgencias del Hospital Materno Infantil" }, efectivo: false })).toBe(
      "*Laura, tu pedido es:*\n\n1 Chai latte frío 12 oz, leche entera (para Laura) — $9.000\n1 Latte frío vainilla 12 oz, leche entera (para Paola) — $10.000\n\n*Total: $19.000*\nTe lo llevamos a Portería de urgencias del Hospital Materno Infantil",
    );
  });
  it("pick-up, no name, cash", () => {
    const t = resumenPedido({ nombre: null, lineas: [chai], total: 9_000, entrega: { tipo: "llevar" }, efectivo: true });
    expect(t.startsWith("*Tu pedido es:*\n\n")).toBe(true);
    expect(t.endsWith("*Total: $9.000*\nLo recoges en el café\nPagas en efectivo al recibir")).toBe(true);
  });
  it("delivery with who receives and the phone, free", () => {
    const t = resumenPedido({ nombre: "Laura", lineas: [chai], total: 9_000, entrega: { tipo: "domicilio", direccion: "Calle 10 #5-20", recibe: "Laura", telefono: "300 000 0000" }, efectivo: false });
    expect(t).toContain("Te lo llevamos a Calle 10 #5-20, recibe Laura, tel. 300 000 0000 · domicilio gratis");
  });
  it("after a change", () => {
    expect(resumenPedido({ nombre: "Laura", lineas: [chai], total: 9_000, entrega: { tipo: "llevar" }, efectivo: false, cambio: true }).split("\n")[0]).toBe("*Laura, así quedó tu pedido:*");
  });
});

describe("resumenPedido: names on the cups", () => {
  it("one cup for the customer: no «(para …)»", () => {
    const chai: LineaResumen = { cantidad: 1, nombre: "Chai latte frío", detalle: ["12 oz"], para: "Laura", total: 9_000 };
    expect(resumenPedido({ nombre: "Laura", lineas: [chai], total: 9_000, entrega: { tipo: "llevar" }, efectivo: false })).not.toContain("para Laura");
  });
});
