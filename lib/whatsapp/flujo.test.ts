import { describe, expect, it } from "vitest";
import { conPreguntaFinal, esSoloAdjunto, esPedidoDelMenu, listoParaPreparar, pasoWa, pideConfirmacion, pidePagos, separarPregunta, PREGUNTA_CAMBIO, PREGUNTA_PEDIDO, siguienteEstado, textoDesdeRespuesta, textoRecordarConfirmacion, tipoWa, pagosEnConversacion, textoDomicilio } from "./flujo";

describe("siguienteEstado", () => {
  it("every accepted order goes straight to preparation (deliveries no longer wait for the payment, 16-dic)", () => {
    expect(siguienteEstado("por_aceptar", "domicilio", "aceptar")).toBe("en_preparacion");
    expect(siguienteEstado("por_aceptar", "llevar", "aceptar")).toBe("en_preparacion");
  });
  it("an order accepted before 16-dic still starts with the admin approval", () => {
    expect(siguienteEstado("esperando_pago", "domicilio", "aprobar_pago")).toBe("en_preparacion");
    expect(siguienteEstado("por_aceptar", "domicilio", "aprobar_pago")).toBeNull();
  });
  it("only a delivery being prepared can leave with the courier", () => {
    expect(siguienteEstado("en_preparacion", "domicilio", "salio")).toBe("en_camino");
    expect(siguienteEstado("en_preparacion", "llevar", "salio")).toBeNull();
    expect(siguienteEstado("esperando_pago", "domicilio", "salio")).toBeNull();
  });
  it("can't repeat a step", () => {
    expect(siguienteEstado("en_preparacion", "llevar", "aceptar")).toBeNull();
    expect(siguienteEstado("rechazado", "domicilio", "aprobar_pago")).toBeNull();
  });
  it("prints only when it enters preparation", () => {
    expect(listoParaPreparar("en_preparacion")).toBe(true);
    expect(listoParaPreparar("esperando_pago")).toBe(false);
  });
  it("ready: pick-up waits for the customer, delivery for the courier, a nearby point just goes", () => {
    expect(siguienteEstado("en_preparacion", "recoge", "listo")).toBe("listo");
    expect(siguienteEstado("en_preparacion", "domicilio", "listo")).toBe("listo");
    expect(siguienteEstado("en_preparacion", "cercano", "listo")).toBeNull();
    expect(siguienteEstado("en_preparacion", "cercano", "salio")).toBe("en_camino");
    expect(siguienteEstado("listo", "domicilio", "salio")).toBe("en_camino");
    expect(siguienteEstado("listo", "recoge", "salio")).toBeNull();
    expect(siguienteEstado("esperando_pago", "domicilio", "listo")).toBeNull();
  });
});

describe("tipoWa", () => {
  it("a llevar order with a nearby point is walked over", () => {
    expect(tipoWa({ orderType: "domicilio" })).toBe("domicilio");
    expect(tipoWa({ orderType: "llevar", seLoLlevamos: true, direccion: "La droguería BARCO" })).toBe("cercano");
    expect(tipoWa({ orderType: "llevar", seLoLlevamos: false, direccion: null })).toBe("recoge");
  });
});

describe("pasoWa", () => {
  const dom = { orderType: "domicilio", direccion: "Calle 19" };
  it("puts each state in its board column and step", () => {
    expect(pasoWa({ ...dom, waEstado: "por_aceptar" })).toMatchObject({ columna: 1, actual: 0 });
    expect(pasoWa({ ...dom, waEstado: "esperando_pago" })).toMatchObject({ columna: 2, actual: 1 });
    expect(pasoWa({ ...dom, waEstado: "en_preparacion" })).toMatchObject({ columna: 3, actual: 1 });
    expect(pasoWa({ ...dom, waEstado: "listo" })).toMatchObject({ columna: 4, actual: 2 });
    expect(pasoWa({ ...dom, waEstado: "en_camino" })).toMatchObject({ columna: 4, actual: 3 });
    expect(pasoWa({ orderType: "llevar", waEstado: "en_preparacion" })).toMatchObject({ tipo: "recoge", columna: 3, actual: 1 });
    expect(pasoWa({ orderType: "llevar", waEstado: "listo" })).toMatchObject({ columna: 4, actual: 2 });
    expect(pasoWa({ orderType: "llevar", seLoLlevamos: true, direccion: "Portería", waEstado: "en_camino" })).toMatchObject({ tipo: "cercano", columna: 4, actual: 2 });
  });
  it("leaves out turned-down and non-WhatsApp orders", () => {
    expect(pasoWa({ ...dom, waEstado: "rechazado" })).toBeNull();
    expect(pasoWa({ ...dom, waEstado: null })).toBeNull();
  });
});

describe("pagosEnConversacion", () => {
  const pagos = "Nequi: 3106059758\nBold: @bold3106059758";
  it("sees the payment details we already sent", () => {
    expect(pagosEnConversacion([{ autor: "agente", texto: "Para el domicilio:\nNequi:  3106059758\nBold: @bold3106059758" }], pagos)).toBe(true);
  });
  it("ignores the customer quoting them and empty config", () => {
    expect(pagosEnConversacion([{ autor: "cliente", texto: "Nequi: 3106059758" }], pagos)).toBe(false);
    expect(pagosEnConversacion([{ autor: "agente", texto: "Hola" }], pagos)).toBe(false);
    expect(pagosEnConversacion([{ autor: "agente", texto: "Nequi: 3106059758" }], null)).toBe(false);
  });
});

describe("textoDomicilio", () => {
  it("says who pays the courier", () => {
    expect(textoDomicilio(null, null)).toBeNull();
    expect(textoDomicilio(7000, true)).toBe("$7.000 · vino en la transferencia: se lo pagamos al domiciliario");
    expect(textoDomicilio(7000, false)).toBe("$7.000 · el cliente se lo paga al domiciliario");
    expect(textoDomicilio(12500, null)).toContain("$12.500");
  });
});

describe("agradece", () => {
  it("reconoce los agradecimientos", async () => {
    const { agradece } = await import("./flujo");
    for (const t of ["Gracias", "muchas gracias!!", "Mil gracias 🙏", "graciass", "Dios le pague", "ok gracias doc"]) expect(agradece(t)).toBe(true);
    for (const t of ["Hola", "un americano", "Engracia está aquí"]) expect(agradece(t)).toBe(false);
  });
});

describe("esperaRafagaMs", () => {
  it("espera más tras un saludo suelto", async () => {
    const { esperaRafagaMs } = await import("./flujo");
    for (const t of ["Hola", "Buen día", "Buenos días!!", "Hola buenas tardes 😊", "Doc", "Una pregunta"]) expect(esperaRafagaMs(t)).toBe(8_000);
    for (const t of ["Me ayudas con un americano por fis", "Hola, un latte para recoger", ""]) expect(esperaRafagaMs(t)).toBe(7_000);
  });
  it("contesta rápido lo que ya está completo", async () => {
    const { esperaRafagaMs } = await import("./flujo");
    expect(esperaRafagaMs("Hola, quiero hacer este pedido:\n• 1 × Latte")).toBe(2_000);
    for (const t of ["A como el milo frio?", "Tienen servicio hoy ?", "cuánto vale el domicilio??", "?"]) expect(esperaRafagaMs(t)).toBe(5_000);
    for (const t of ["Sí", "Si", "Siii", "si por favor", "Dale", "ok", "Listo", "Gracias", "Meno", "Menoooo", "Menoo!!"]) expect(esperaRafagaMs(t)).toBe(4_000);
  });
});

describe("pidePagos", () => {
  it.each(["Me envía llave para transferir por favor", "Llave por favor", "me pasas el nequi?", "Me regalas código qr", "Voy a hacerlo por transferencia", "a qué cuenta transfiero", "Me envías # para pagarte por favor", "me pasas el número para pagar", "cómo te pago?", "Para cancelar", "cómo te cancelo?"])("%s", (t) => expect(pidePagos(t)).toBe(true));
  it.each(["Dos tintos", "Pero no voy a pagar en efectivo", "Gracias", "llévalo a la droguería", "cancela el pedido por favor"])("no: %s", (t) => expect(pidePagos(t)).toBe(false));
});
describe("esSoloAdjunto", () => {
  it("audio and images only", () => {
    expect(esSoloAdjunto("[El cliente envió un audio que no puedes ver: contesta «Ok».]\n[El cliente envió una imagen. El equipo la ve.]")).toBe(true);
    expect(esSoloAdjunto("[El cliente envió una imagen.]\nSi no regálame un Milo frío")).toBe(false);
    expect(esSoloAdjunto("Hola")).toBe(false);
    expect(esSoloAdjunto("")).toBe(false);
  });
});

describe("textoDesdeRespuesta", () => {
  it("still counts a message answered only by the order number of an earlier run", () => {
    expect(textoDesdeRespuesta([{ autor: "agente", texto: "Está todo bien?" }, { autor: "cliente", texto: "Si" }, { autor: "cliente", texto: "Me envías # para pagarte" }, { autor: "agente", texto: "Listo, tu pedido es el A-2472" }])).toBe("Si\nMe envías # para pagarte");
  });
  it("only what the customer wrote after our last message", () => {
    expect(textoDesdeRespuesta([{ autor: "cliente", texto: "llave" }, { autor: "agente", texto: "x" }, { autor: "cliente", texto: "Si" }, { autor: "cliente", texto: "dos" }])).toBe("Si\ndos");
  });
});
describe("pideConfirmacion / recordatorio", () => {
  it("detects an order summary", () => {
    expect(pideConfirmacion("1 Tinto — $3.000\n*Total: $3.000*\nLo enviamos así?")).toBe(true);
    expect(pideConfirmacion("Lo cambiamos así?")).toBe(true);
    expect(pideConfirmacion(PREGUNTA_PEDIDO) && pideConfirmacion(PREGUNTA_CAMBIO)).toBe(true);
    expect(pideConfirmacion("Qué te preparamos hoy?")).toBe(false);
    expect(pideConfirmacion(`Buenas tardes\n\n1 Tinto — $3.000\n*Total: $3.000*\n\n${PREGUNTA_PEDIDO}`)).toBe(true);
    expect(pideConfirmacion(`1 Tinto\n${PREGUNTA_CAMBIO}\n\nNequi: 310`)).toBe(true);
    expect(pideConfirmacion("Me confirmas la dirección?")).toBe(false);
    expect(pideConfirmacion("Listo, ya te confirmamos que esté en preparación")).toBe(false);
  });
  it("names the customer when it can", () => {
    expect(textoRecordarConfirmacion("Marielita")).toBe("Marielita, solo nos falta tu visto bueno para pasar el pedido");
    expect(textoRecordarConfirmacion("Doc. Bibiana")).toBe("Doc. Bibiana, solo nos falta tu visto bueno para pasar el pedido");
    expect(textoRecordarConfirmacion("❤️")).toBe("Solo nos falta tu visto bueno para pasar el pedido");
    expect(textoRecordarConfirmacion(null)).toBe("Solo nos falta tu visto bueno para pasar el pedido");
  });
  it("menu orders", () => {
    expect(esPedidoDelMenu("Hola, quiero hacer este pedido:\n• 2 × Milo")).toBe(true);
    expect(esPedidoDelMenu("Hola")).toBe(false);
  });
});

describe("conPreguntaFinal", () => {
  it("closes a summary that came without the question", () => {
    expect(conPreguntaFinal("1 Latte frío — $8.500\n*Total: $8.500*\nEntrega gratis")).toBe(`1 Latte frío — $8.500\n*Total: $8.500*\nEntrega gratis\n\n${PREGUNTA_PEDIDO}`);
    const con = `1 Latte — $8.500\n*Total: $8.500*\n\n${PREGUNTA_PEDIDO}`;
    expect(conPreguntaFinal(con)).toBe(con);
    expect(conPreguntaFinal("Hola, qué te preparamos?")).toBe("Hola, qué te preparamos?");
  });
});

describe("pregunta «Escríbenos listo»", () => {
  it("la reconoce, y también la anterior del historial", () => {
    expect(pideConfirmacion(PREGUNTA_PEDIDO)).toBe(true);
    expect(pideConfirmacion(PREGUNTA_CAMBIO)).toBe(true);
    expect(pideConfirmacion("Está todo bien? Confírmanos con un *sí* y pasamos tu pedido")).toBe(true);
    expect(separarPregunta(`1 Tinto — $3.000\n*Total: $3.000*\nPara recoger en el café\n\n${PREGUNTA_PEDIDO}`)?.pregunta).toBe(PREGUNTA_PEDIDO);
  });
});
