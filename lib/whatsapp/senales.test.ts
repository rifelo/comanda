import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { avisoLlevaPagos, esSoloSenal, sinNotasInternas } from "./atender";

describe("esSoloSenal", () => {
  it("reactions and stickers never get a reply", () => {
    expect(esSoloSenal("[Reaccionó con ❤️ a nuestro mensaje]")).toBe(true);
    expect(esSoloSenal("[Sticker]")).toBe(true);
    expect(esSoloSenal("Gracias!")).toBe(false);
    expect(esSoloSenal("[El cliente envió una imagen. El equipo la ve en el POS…]")).toBe(false);
  });
});

describe("sinNotasInternas", () => {
  it("drops the console's narration of its own actions", () => {
    expect(sinNotasInternas("Reaccioné con ❤️ al mensaje de Jesus. No envié texto, porque el agradecimiento cierra la conversación")).toBe("");
    expect(sinNotasInternas("Con gusto\n\nNo envié texto adicional")).toBe("Con gusto");
  });
  it("keeps normal replies", () => {
    expect(sinNotasInternas("Listo, tu pedido es el A-2201\n\nTe lo llevamos a la droguería")).toBe("Listo, tu pedido es el A-2201\n\nTe lo llevamos a la droguería");
    expect(sinNotasInternas("No te preocupes, ya lo revisamos")).toBe("No te preocupes, ya lo revisamos");
  });
});

describe("avisoLlevaPagos", () => {
  it("only a delivery waiting for its transfer, once, and the reminder", () => {
    expect(avisoLlevaPagos("esperando_pago", undefined, false)).toBe(true);
    expect(avisoLlevaPagos("esperando_pago", undefined, true)).toBe(false);
    expect(avisoLlevaPagos("esperando_pago", "recordar_pago", true)).toBe(true);
    expect(avisoLlevaPagos("en_preparacion", undefined, false)).toBe(false);
    // Since 16-dic a delivery is accepted straight into preparation, still unpaid.
    expect(avisoLlevaPagos("en_preparacion", undefined, false, true)).toBe(true);
    expect(avisoLlevaPagos("en_preparacion", undefined, true, true)).toBe(false);
    expect(avisoLlevaPagos("esperando_pago", "cambio_aplicado", false)).toBe(false);
  });
});

import { textoDeEntrante, MENSAJE_NO_VISIBLE } from "./atender";
import { leerWebhook } from "./cloud-api";
import { esSoloAdjunto } from "./flujo";

describe("mensajes que no son texto (14-dic)", () => {
  const base = { phoneNumberId: "PN", waId: "573001112233", userId: null, username: null, nombre: "Ana", messageId: "wamid.1", texto: null, media: null, reaccion: null, at: new Date() };
  const hook = (msg: Record<string, unknown>) => ({
    entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "PN" }, contacts: [{ wa_id: "573001112233", profile: { name: "Ana" } }], messages: [{ from: "573001112233", id: "wamid.x", timestamp: "1", ...msg }] } }] }],
  });

  it("an edited / unsupported message does not hand the chat to the team", () => {
    const t = textoDeEntrante({ ...base, tipo: "unsupported" });
    expect(t).toBe(MENSAJE_NO_VISIBLE);
    expect(t).not.toMatch(/pasar_a_humano|Ok entendido/);
    expect(esSoloSenal(t)).toBe(false);
    expect(esSoloAdjunto(t)).toBe(true);
  });
  it("an edit with its new text reads as a correction", () => {
    const [e] = leerWebhook(hook({ type: "edit", edit: { original_message_id: "wamid.0", message: { type: "text", text: { body: "Mejor de 16 oz" } } } })).entrantes;
    expect(textoDeEntrante(e)).toBe("(corrigió su mensaje anterior) Mejor de 16 oz");
  });
  it("a sticker and a reaction are signals: kept, never answered", () => {
    expect(esSoloSenal(textoDeEntrante({ ...base, tipo: "sticker" }))).toBe(true);
    const r = textoDeEntrante({ ...base, tipo: "reaction", reaccion: "❤️" });
    expect(r).toBe("[Reaccionó con ❤️ a nuestro mensaje]");
    expect(esSoloSenal(r)).toBe(true);
  });
  it("a shared location becomes a usable address", () => {
    const [e] = leerWebhook(hook({ type: "location", location: { latitude: 5.34, longitude: -72.39, name: "Conjunto Los Lagos" } })).entrantes;
    expect(textoDeEntrante(e)).toBe("Mi ubicación: Conjunto Los Lagos (https://maps.google.com/?q=5.34,-72.39)");
  });
  it("a shared contact gives name and phone", () => {
    const [e] = leerWebhook(hook({ type: "contacts", contacts: [{ name: { formatted_name: "Pedro" }, phones: [{ phone: "+57 300 000 0000" }] }] })).entrantes;
    expect(textoDeEntrante(e)).toBe("Contacto: Pedro +57 300 000 0000");
  });
  it("audio still goes to the team", () => {
    expect(textoDeEntrante({ ...base, tipo: "audio" })).toMatch(/pasar_a_humano/);
  });
});

describe("notaAviso · paga en efectivo (wa_pago, 17-dic)", () => {
  const base = { folio: "A-4001", items: "1 Latte frío", direccion: "Calle 10 #5-20", motivo: null, detalle: null, pagos: "Nequi: 300 000 0000", total: 10000 };
  it("a cash delivery is never asked for a transfer or a receipt", async () => {
    const { notaAviso } = await import("./atender");
    const n = notaAviso({ ...base, estado: "en_preparacion", recoge: false, efectivo: true })!;
    expect(n).toMatch(/efectivo al recibir/);
    expect(n).not.toMatch(/comprobante cuando haga|compártele al final los datos/i);
  });
  it("a cash pick-up / nearby point is told it pays in cash, without keys", async () => {
    const { notaAviso } = await import("./atender");
    const n = notaAviso({ ...base, estado: "en_preparacion", recoge: true, cercano: true, efectivo: true, pagosYaEnviados: true })!;
    expect(n).toMatch(/Paga en efectivo al recibirlo/);
    expect(n).not.toMatch(/recuérdale/);
  });
  it("a transfer delivery still gets the keys when they weren't sent", async () => {
    const { notaAviso } = await import("./atender");
    expect(notaAviso({ ...base, estado: "en_preparacion", recoge: false })!).toMatch(/compártele al final los datos/i);
  });
});
