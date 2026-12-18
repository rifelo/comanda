import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { conPagos, mensajePagos, pagosEnConversacion, PREGUNTA_CAMBIO, PREGUNTA_PEDIDO } from "@/lib/whatsapp/flujo";
import { enBurbujas, esNotaInterna, fichaParaAgente, historialComoMensajes, motivoValido, pulirBurbuja } from "./whatsapp-agent";

describe("enBurbujas", () => {
  it("splits on blank lines and trims", () => {
    expect(enBurbujas("¡Buen día, Doc! ☕\n\n  ¿Te preparamos algo?  ")).toEqual(["Buen día, Doc! ☕", "Te preparamos algo?"]);
  });
  it("keeps single line breaks inside a bubble", () => {
    expect(enBurbujas("1 americano\nTotal: $5.000")).toEqual(["1 americano\nTotal: $5.000"]);
  });
  it("folds extra bubbles into the last one", () => {
    expect(enBurbujas("a\n\nb\n\nc\n\nd\n\ne", 3)).toEqual(["a", "b", "c\n\nd\n\ne"]);
  });
  it("returns nothing for an empty reply", () => {
    expect(enBurbujas("  \n\n ")).toEqual([]);
  });
});

describe("fichaParaAgente", () => {
  it("says the customer is new without a file", () => {
    expect(fichaParaAgente(null)).toContain("cliente nuevo");
  });
  it("lists what we know and the latest orders", () => {
    const t = fichaParaAgente({
      perfil: "Bibiana Perez",
      trato: "Doc. Bibiana",
      habitual: "Americano",
      entrega: "portería",
      pago: "Nequi",
      preferencias: "leche deslactosada; 12 oz",
      notas: null,
      habitos: ["Tamaño: 12 oz (3 de 3 veces)"],
      pedidos: ["14 nov: 1 Americano (a portería)"],
    });
    expect(t).toContain("Doc. Bibiana");
    expect(t).toContain("Pedido de siempre: Americano");
    expect(t).toContain("Notas: —");
    expect(t).toContain("Preferencias: leche deslactosada; 12 oz");
    expect(t).toContain("Tamaño: 12 oz (3 de 3 veces)");
    expect(t).toContain("14 nov: 1 Americano");
  });
});

describe("motivoValido", () => {
  it("refuses placeholders", () => {
    for (const m of ["placeholder", "", "test", "Sin motivo"]) expect(motivoValido(m)).toBe(false);
    expect(motivoValido("La clienta envió un audio que no podemos escuchar")).toBe(true);
  });
});

describe("historialComoMensajes", () => {
  it("keeps agent bubbles apart with a blank line", () => {
    const m = historialComoMensajes([
      { autor: "cliente", texto: "Hola" },
      { autor: "agente", texto: "¡Buen día!" },
      { autor: "agente", texto: "¿Te preparamos algo?" },
    ]);
    expect(m[1]).toEqual({ role: "assistant", content: "¡Buen día!\n\n¿Te preparamos algo?" });
  });
});

describe("pulirBurbuja", () => {
  it("drops opening ¡ ¿ and the full stop that closes a line", () => {
    expect(pulirBurbuja("¡Listo! Tu pedido quedó.")).toBe("Listo! Tu pedido quedó");
    expect(pulirBurbuja("Hola, ¿cómo estás?")).toBe("Hola, cómo estás?");
    expect(pulirBurbuja("1 americano\nTotal: $5.000.")).toBe("1 americano\nTotal: $5.000");
  });
  it("keeps prices, ellipses and emojis", () => {
    expect(pulirBurbuja("Son $12.500")).toBe("Son $12.500");
    expect(pulirBurbuja("Déjame ver...")).toBe("Déjame ver...");
    expect(pulirBurbuja("Gracias. ☕")).toBe("Gracias. ☕");
  });
});

describe("esNotaInterna", () => {
  it("drops the model thinking out loud, keeps real greetings", () => {
    expect(enBurbujas('Buenos días 11:24 am, saludo según hora: "buenos días" hasta las 12 m\n\nBuenos días\n\nCómo te podemos ayudar?')).toEqual(["Buenos días", "Cómo te podemos ayudar?"]);
    expect(esNotaInterna("Buenos días Doc. Bibiana ☕")).toBe(false);
    expect(esNotaInterna("Abrimos a las 6:00 a. m.")).toBe(false);
  });
});

describe("enBurbujas: the confirmation question goes out alone, last", () => {
  const resumen = "1 Tinto (para Sonia) — $3.000\n*Total: $3.000*\nEntrega gratis en la droguería, pagas al recibir";
  it("splits it from the summary", () => {
    expect(enBurbujas(`${resumen}\nLo enviamos así?`)).toEqual([resumen, PREGUNTA_PEDIDO]);
    expect(enBurbujas(`Listo doc\n\n${resumen}\n\n¿Te lo envío así?`)).toEqual(["Listo doc", resumen, PREGUNTA_PEDIDO]);
  });
  it("splits a sentence before it, keeps a short name with it", () => {
    expect(enBurbujas("Perfecto, para recoger en el café. Lo enviamos así, con el jugo a nombre de Ana?")).toEqual(["Perfecto, para recoger en el café", "Lo enviamos así, con el jugo a nombre de Ana?"]);
    expect(enBurbujas(`${resumen}\nDoc, lo dejamos así?`)).toEqual([resumen, "Doc, lo dejamos así?"]);
  });
  it("stays last after payment details and when bubbles fold", () => {
    expect(enBurbujas(`${resumen}\nLo enviamos así?\n\nNequi: 310\nBold: @b`)).toEqual([resumen, "Nequi: 310\nBold: @b", PREGUNTA_PEDIDO]);
    expect(enBurbujas("a\n\nb\n\nc\n\nd\n\nLo cambiamos así?", 4)).toEqual(["a", "b", "c\n\nd", PREGUNTA_CAMBIO]);
  });
  it("recognises the new question, glued or apart", () => {
    expect(enBurbujas(`${resumen}\n${PREGUNTA_PEDIDO}`)).toEqual([resumen, PREGUNTA_PEDIDO]);
    expect(enBurbujas(`${resumen}\n\n${PREGUNTA_PEDIDO}`)).toEqual([resumen, PREGUNTA_PEDIDO]);
  });
  it("leaves the reminder and other messages alone", () => {
    expect(enBurbujas("Marielita, te lo enviamos así?", 1)).toEqual(["Marielita, te lo enviamos así?"]);
    expect(enBurbujas("Lo enviamos así como pediste")).toEqual(["Lo enviamos así como pediste"]);
  });
});

describe("enBurbujas: payment details in their own formatted message", () => {
  const P = "Nequi: 3106059758\nBold: @bold3106059758";
  const M = "💸 Para el pago por transferencia puedes usar las siguientes llaves:\n\n📱 *Nequi:* 3106059758\n🔑 *Bold:* @bold3106059758";
  const resumen = "1 Jugo de guanábana (para Leni) — $8.000\n*Total: $8.000*\nEntrega gratis en la droguería BARCO";
  it("has the owner's format", () => expect(mensajePagos(P)).toBe(M));
  it("out of the summary, before the question", () => {
    expect(enBurbujas(`${resumen}\nPago por transferencia: Nequi 3106059758 o Bold @bold3106059758\nLo enviamos así?`, 4, P)).toEqual([resumen, M, PREGUNTA_PEDIDO]);
    expect(enBurbujas(`Listo, a Urgencias la entrega es gratis\n\nEstos son los datos para la transferencia: Nequi: 3106059758, o Bold: @bold3106059758\n\n${resumen}\n${PREGUNTA_PEDIDO}`, 4, P).slice(-3)).toEqual([resumen, M, PREGUNTA_PEDIDO]);
  });
  it("drops the lead-in left alone", () => {
    expect(enBurbujas(`Con gusto\n\nEsta es la info para la transferencia:\n${P}`, 4, P)).toEqual(["Con gusto", M]);
    expect(enBurbujas(P, 4, P)).toEqual([M]);
    expect(enBurbujas(M, 4, P)).toEqual([M]);
    expect(enBurbujas(`Va\n\n${M}`, 4, P)).toEqual(["Va", M]);
  });
  it("a POS notice stays one message plus the details", () => {
    expect(enBurbujas("Listo Jesus El domicilio vale $7.000, puedes sumarlo (total $42.000) o pagarlo al recibir. Nequi: 3106059758 o Bold: @bold3106059758. Apenas confirmemos tu pago lo preparamos", 1, P)).toEqual(["Listo Jesus El domicilio vale $7.000, puedes sumarlo (total $42.000) o pagarlo al recibir. Apenas confirmemos tu pago lo preparamos", M]);
  });
  it("the same number as somebody's phone is not a payment key", () => {
    const t = "Domicilio a Cl. 24 #16-48, recibe Esmer, teléfono 3106059758";
    expect(enBurbujas(t, 4, P)).toEqual([t]);
    expect(pagosEnConversacion([{ autor: "agente", texto: t }], P)).toBe(false);
  });
  it("leaves no loose words around a key, keeps what matters", () => {
    expect(enBurbujas("El Nequi es 3106059758\n\nSi quieres, también está la llave Bold: @bold3106059758", 4, P)).toEqual([M]);
    expect(enBurbujas("Bold también: @bold3106059758\n\n" + P, 4, P)).toEqual([M]);
    expect(enBurbujas("Claro que sí! Nequi: 3106059758", 4, P)).toEqual(["Claro que sí!", M]);
    expect(enBurbujas("Listo, tu pedido es el A-2401, Nequi: 3106059758", 4, P)).toEqual(["Listo, tu pedido es el A-2401", M]);
  });
  it("a notice without them gets them added once", () => {
    expect(enBurbujas(conPagos("Apenas nos llegue la transferencia lo preparamos", P), 1, P)).toEqual(["Apenas nos llegue la transferencia lo preparamos", M]);
    expect(conPagos(M, P)).toBe(M);
  });
  it("the new format counts as already sent", () => {
    expect(pagosEnConversacion([{ autor: "agente", texto: M }], P)).toBe(true);
    expect(pagosEnConversacion([{ autor: "equipo", texto: "Metodos de pago:\n*Llaves:*\n\nNequi: 3106059758" }], P)).toBe(true);
  });
});

describe("pulirBurbuja sin 🙌", () => {
  it("quita las manos levantadas (también con tono de piel)", async () => {
    const { pulirBurbuja } = await import("./whatsapp-agent");
    expect(pulirBurbuja("Listo 🙌 ya va")).toBe("Listo ya va");
    expect(pulirBurbuja("Con gusto 🙌🏽")).toBe("Con gusto");
  });
});

describe("enBurbujas: our order receipt is one message (18-dic)", () => {
  const resumen = "*Laura, tu pedido es:*\n\n1 Tinto 12 oz — $3.000\n1 Pastel de pollo — $5.000\n\n*Total: $8.000*\nLo recoges en el café";
  it("keeps the receipt whole and the confirmation after it", () => {
    expect(enBurbujas(`${resumen}\n\nSuper Laura, ya te lo estamos preparando! Tu pedido es el A-1`)).toEqual([resumen, "Super Laura, ya te lo estamos preparando! Tu pedido es el A-1"]);
  });
  it("and the payment keys still go apart, after", () => {
    const b = enBurbujas(`${resumen}\n\nSuper, ya te lo estamos preparando! Tu pedido es el A-1\n\nNequi: 300 000 0000\nBold: @bold3000000000`, 4, "Nequi: 300 000 0000\nBold: @bold3000000000");
    expect(b[0]).toBe(resumen);
    expect(b[1]).toBe("Super, ya te lo estamos preparando! Tu pedido es el A-1");
    expect(b[2]).toContain("💸");
  });
});
