import { describe, expect, it } from "vitest";
import { esperaRafagaMs, pedidoDelMenuPendiente, pideConfirmacion, sinResumenDelModelo, textoPedidoCreado, waEnEspera } from "./flujo";

describe("«deseas algo más o así estaría bien?» (owner, 18-dic)", () => {
  it("is the question the single reminder waits on", () => {
    expect(pideConfirmacion("Listo, deseas algo más o así estaría bien?")).toBe(true);
    expect(pideConfirmacion("Algo más o así está bien?")).toBe(true);
    expect(pideConfirmacion("Laura, te lo preparamos así?")).toBe(true);
    expect(pideConfirmacion("Lo quieres de 12 oz o de 16 oz?")).toBe(false);
  });
  it("a short answer to it goes out after 2 s", () => {
    for (const t of ["Sí", "no", "Así está bien", "nada más", "No gracias", "Asi", "Meno", "Listo"]) expect(esperaRafagaMs(t, true)).toBe(1_000);
    expect(esperaRafagaMs("Sí", false)).toBe(2_000);
    expect(esperaRafagaMs("Ah y un pastel de pollo", true)).toBe(4_000);
  });
});

describe("textoPedidoCreado", () => {
  it("says it is being prepared, with the name and the number", () => {
    expect(textoPedidoCreado("A-1234", "Laura Gómez")).toBe("Super Laura, ya te lo estamos preparando! Tu pedido es el A-1234");
    expect(textoPedidoCreado("A-1234", null)).toBe("Super, ya te lo estamos preparando! Tu pedido es el A-1234");
  });
});

describe("pedidoDelMenuPendiente", () => {
  const web = { autor: "cliente", texto: "Hola, quiero hacer este pedido:\n• 1 × Latte" };
  it("a web order after our last order number", () => {
    expect(pedidoDelMenuPendiente([web])).toBe(true);
    expect(pedidoDelMenuPendiente([web, { autor: "agente", texto: "Caliente o frío?" }, { autor: "cliente", texto: "Frío" }])).toBe(true);
  });
  it("not once that order was made, nor in a chat order", () => {
    expect(pedidoDelMenuPendiente([web, { autor: "agente", texto: "Super, ya te lo estamos preparando! Tu pedido es el A-1234" }, { autor: "cliente", texto: "Un tinto" }])).toBe(false);
    expect(pedidoDelMenuPendiente([{ autor: "cliente", texto: "Un tinto porfa" }])).toBe(false);
  });
});

describe("sinResumenDelModelo", () => {
  it("drops a summary the model wrote anyway (ours goes first)", () => {
    expect(sinResumenDelModelo("1 Tinto — $3.000\n*Total: $3.000*\n\nSuper, ya te lo estamos preparando! Tu pedido es el A-1")).toBe("Super, ya te lo estamos preparando! Tu pedido es el A-1");
  });
});

describe("waEnEspera", () => {
  const base = { canal: "whatsapp", waEstado: "por_aceptar", status: "pendiente" };
  const ahora = Date.parse("2026-12-18T15:00:00Z");
  it("hides a WhatsApp order during its minute", () => {
    expect(waEnEspera({ ...base, waVisibleAt: "2026-12-18T15:00:30Z" }, ahora)).toBe(true);
  });
  it("shows it after, and never hides old rows, accepted orders or the register's", () => {
    expect(waEnEspera({ ...base, waVisibleAt: "2026-12-18T14:59:59Z" }, ahora)).toBe(false);
    expect(waEnEspera({ ...base, waVisibleAt: null }, ahora)).toBe(false);
    expect(waEnEspera({ ...base, waEstado: "en_preparacion", waVisibleAt: "2026-12-18T15:00:30Z" }, ahora)).toBe(false);
    expect(waEnEspera({ ...base, canal: "pos", waVisibleAt: "2026-12-18T15:00:30Z" }, ahora)).toBe(false);
  });
});
