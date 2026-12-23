import type { WaEstado } from "@/lib/pos/types";

/**
 * The team's steps on a WhatsApp order (owner, 17-nov; POS paso a paso).
 *   domicilio: Nuevo → Preparar → Domiciliario → Entregado
 *   recoger:   Nuevo → Preparar → Listo → Entregado (paga al recoger)
 *   cercano:   Nuevo → Preparar → Llevar → Entregado (paga al recibir)
 * Since 16-dic a delivery no longer waits for the admin to approve the
 * transfer: accepting sends it straight to preparation and the payment is
 * recorded when it arrives (register or /whatsapp/pagos), without blocking.
 * «esperando_pago» only remains on orders accepted before. Pure, so tested.
 */
export type EventoWa = "aceptar" | "aprobar_pago" | "listo" | "salio";

/** How the order reaches the customer. */
export type TipoWa = "domicilio" | "recoge" | "cercano";

/**
 * From the stored order: a free nearby point is a «llevar» order the team
 * walks over (se_lo_llevamos + the point as its address).
 */
export function tipoWa(o: { orderType: string; seLoLlevamos?: boolean | null; direccion?: string | null }): TipoWa {
  if (o.orderType === "domicilio") return "domicilio";
  return o.seLoLlevamos && !!o.direccion ? "cercano" : "recoge";
}

/** The next state, or null when that step doesn't apply from here. */
export function siguienteEstado(estado: WaEstado | null | undefined, tipo: TipoWa | string, evento: EventoWa): WaEstado | null {
  const domicilio = tipo === "domicilio";
  const preparando = estado === "en_preparacion" || estado === "aceptado";
  if (evento === "aceptar") return estado === "por_aceptar" ? "en_preparacion" : null;
  if (evento === "aprobar_pago") return estado === "esperando_pago" ? "en_preparacion" : null;
  // A nearby point goes out as soon as it is ready («Listo · llevarlo» = salió).
  if (evento === "listo") return preparando && tipo !== "cercano" ? "listo" : null;
  if (evento === "salio") {
    if (domicilio) return preparando || estado === "listo" ? "en_camino" : null;
    if (tipo === "cercano") return preparando || estado === "listo" ? "en_camino" : null;
    return null;
  }
  return null;
}

/** Ready for the bar: its comanda and labels should print once. */
export const listoParaPreparar = (estado: WaEstado | null | undefined) => estado === "en_preparacion";

/** How the agent and the POS name each state. */
export const ESTADO_WA_TEXTO: Record<WaEstado, string> = {
  por_aceptar: "esperando que lo aceptemos",
  aceptado: "aceptado",
  esperando_pago: "confirmando su pago",
  en_preparacion: "en preparación",
  listo: "listo (para recoger, o esperando al domiciliario si es domicilio)",
  en_camino: "en camino",
  rechazado: "rechazado (ya se le explicó)",
};

/** States the WhatsApp board shows (the rest are done, turned down, or older orders). */
export const ESTADOS_TABLERO: readonly WaEstado[] = ["por_aceptar", "esperando_pago", "en_preparacion", "aceptado", "listo", "en_camino"];

export type PasoWa = {
  tipo: TipoWa;
  /** Step names for the stepper, in order. */
  pasos: string[];
  /** Index of the step the order is on now. */
  actual: number;
  /** Board column: 1 Por aceptar · 2 Esperando pago (only orders from before 16-dic) · 3 Preparar · 4 Salida y entrega. */
  columna: 1 | 2 | 3 | 4;
};

const PASOS: Record<TipoWa, string[]> = {
  domicilio: ["Nuevo", "Preparar", "Domiciliario", "Entregado"],
  recoge: ["Nuevo", "Preparar", "Listo", "Entregado"],
  cercano: ["Nuevo", "Preparar", "Llevar", "Entregado"],
};

/**
 * Where a WhatsApp order stands in its flow, or null when it isn't on the
 * board (turned down, delivered and paid, or not a WhatsApp flow order).
 */
export function pasoWa(o: {
  orderType: string;
  seLoLlevamos?: boolean | null;
  direccion?: string | null;
  waEstado?: WaEstado | null;
  entregadaAt?: string | null;
}): PasoWa | null {
  const e = o.waEstado;
  if (!e || !ESTADOS_TABLERO.includes(e)) return null;
  const tipo = tipoWa(o);
  const pasos = PASOS[tipo];
  if (e === "por_aceptar") return { tipo, pasos, actual: 0, columna: 1 };
  // An order accepted before 16-dic, still waiting for the admin.
  if (e === "esperando_pago") return { tipo, pasos, actual: 1, columna: 2 };
  if (e === "en_preparacion" || e === "aceptado") return { tipo, pasos, actual: 1, columna: 3 };
  if (e === "listo") return { tipo, pasos, actual: 2, columna: 4 };
  // en_camino: a delivery is on its last step; a nearby point is being walked over.
  return { tipo, pasos, actual: tipo === "domicilio" ? 3 : 2, columna: 4 };
}

/** Did we already send the payment details in this session? (any line of them, from the agent or the team). */
export function pagosEnConversacion(turnos: { autor: string; texto: string }[], pagos: string | null): boolean {
  const re = mencionPago(pagos);
  return !!re && turnos.some((t) => t.autor !== "cliente" && new RegExp(re, "iu").test(t.texto));
}

/** «Nequi: 310…» lines of the settings as name + key (a line without «:» stays whole). */
function llavesPago(pagos: string | null): { nombre: string | null; valor: string }[] {
  return (pagos ?? "")
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l.length >= 6)
    .map((l) => {
      const m = /^([^:]{2,30}):\s*(.+)$/.exec(l);
      return m ? { nombre: m[1].trim(), valor: m[2].trim() } : { nombre: null, valor: l };
    });
}

/**
 * How one of our keys shows up in a message: its name right before its value
 * («Nequi: 310…», «*Bold:* @bold…», «Nequi 310…»). A key that is only digits never counts alone: the same number
 * can be somebody's phone in an order. One like «@bold…» always does.
 */
function mencionPago(pagos: string | null): string | null {
  const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&").replace(/ /g, "\\s+");
  const una = llavesPago(pagos).map((k) => (k.nombre && !/^[\d\s+-]+$/.test(k.valor) ? `(?:\\*?\\b${esc(k.nombre)}\\b[^\\n@.]{0,15}?)?\\*?${esc(k.valor)}\\*?` : k.nombre ? `\\*?${esc(k.nombre)}\\s*:?\\*?\\s*(?::|\\bes\\b:?)?\\s*\\*?${esc(k.valor)}\\*?` : esc(k.valor)));
  return una.length ? `(?:${una.join("|")})` : null;
}

const EMOJI_LLAVE: [RegExp, string][] = [[/nequi/i, "📱"], [/bold/i, "🔑"], [/davi/i, "❤️"], [/banco|cuenta|ahorros/i, "🏦"]];

/** The payment details as the customer gets them, always alone in their own message. */
export function mensajePagos(pagos: string): string {
  const lineas = llavesPago(pagos).map((k) => {
    const emoji = EMOJI_LLAVE.find(([re]) => re.test(k.nombre ?? k.valor))?.[1] ?? "🔑";
    return k.nombre ? `${emoji} *${k.nombre}:* ${k.valor}` : `${emoji} ${k.valor}`;
  });
  return `💸 Para el pago por transferencia puedes usar las siguientes llaves:\n\n${lineas.join("\n")}`;
}

/** The text with the payment details in it, added when it doesn't carry them. */
export const conPagos = (texto: string, pagos: string) =>
  pagosEnConversacion([{ autor: "agente", texto }], pagos) ? texto : `${texto.trim()}\n\n${pagos.trim()}`;

/** The reply without the payment details it carries (they go out with mensajePagos); null when it has none. */
export function separarPagos(texto: string, pagos: string | null): string | null {
  const una = mencionPago(pagos);
  if (!una || !new RegExp(una, "iu").test(texto)) return null;
  const todas = new RegExp(`${una}(?:\\s*(?:,|;|·|\\||/|\\b[oyu]\\b)+\\s*${una})*\\.?`, "giu");
  const out: string[] = [];
  for (const linea of texto.split("\n")) {
    if (!new RegExp(una, "iu").test(linea)) {
      out.push(linea);
      continue;
    }
    const queda = linea.replace(todas, " ").replace(/\s{2,}/g, " ").replace(/\s+([.,])/g, "$1").replace(/[\s:,;·–—-]+$/, "").trim();
    // A few words around the key («También está la llave …») mean nothing without it.
    if (/[\p{L}\d]/u.test(queda) && (queda.length > 60 || /[\d$.!?]/.test(queda))) {
      out.push(queda);
      continue;
    }
    // Only the details: their lead-in («Estos son los datos:») goes with them.
    let k = out.length - 1;
    while (k >= 0 && !out[k].trim()) k--;
    if (k >= 0 && /:\s*$/.test(out[k])) {
      if (out[k].length <= 80 && !/\d/.test(out[k])) out.splice(k);
      else out[k] = out[k].replace(/:\s*$/, "");
    }
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** $7.000 — by hand so server and browser agree. */
export const pesosCop = (n: number) => `$${Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;

/** Who pays the courier of a WhatsApp delivery, for the team (null = no fee set). */
export function textoDomicilio(cop: number | null | undefined, transferido: boolean | null | undefined): string | null {
  if (cop == null) return null;
  if (cop === 0) return "Sin costo";
  const v = pesosCop(cop);
  // Orders from before 14-dic, when the customer paid the courier.
  if (transferido === true) return `${v} · vino en la transferencia: se lo pagamos al domiciliario`;
  if (transferido === false) return `${v} · el cliente se lo paga al domiciliario`;
  return `${v} · lo paga el café al domiciliario`;
}

/** «gracias», «muchas gracias», «mil gracias», «Dios le pague»… */
export function agradece(texto: string): boolean {
  return /\bgraci+a+s*\b|\bdios (?:le|te|les) pague\b|\bthank/i.test(texto.normalize("NFD").replace(/[\u0300-\u036f]/g, ""));
}

/**
 * How long the agent waits for the customer to finish a burst before
 * answering, by what the last message looks like. Measured on 45 days of
 * chats (2026-12-14), share of messages followed by another one within 10 s:
 * menu order 0 %, a question «…?» 12 %, a «sí»/«ok» 27 %, other text 26–32 %,
 * a bare greeting 39 % (and only 47 % by 15 s: most people who greet then
 * wait for us). A message that comes anyway is still caught: the reply is
 * redone or cut (hayMensajeNuevo). 14-dic the owner tried 3 s / 2 s / 1 s; on
 * 15-dic ~22 % of the replies landed while the customer was still typing and
 * felt robotic («too fast»), so: greeting 8 s, other text 7 s, a question or a
 * short «sí/ok/listo/gracias» 4–5 s, menu order 2 s. 17-dic: the owner asked a faster greeting → 5 s.
 * 23-dic, faster again: other text 4 s, greeting and question 3 s, short answer
 * 2 s, menu order and the answer that closes an order 1 s. The model still takes
 * a few seconds after this, and a message that lands meanwhile redoes the reply.
 */
export function esperaRafagaMs(texto: string | null | undefined, trasPregunta = false): number {
  const crudo = (texto ?? "").trim();
  const t = crudo.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-zñ ]+/g, " ").replace(/\s+/g, " ").trim();
  if (esPedidoDelMenu(crudo)) return 1_000;
  // «Deseas algo más o así estaría bien?» answered «sí», «no», «así está bien»: the order goes out fast (owner, 18-dic).
  if (trasPregunta && /^(?:(?:s+i+|no+|asi|asi esta bien|asi esta|esta bien|asi nomas|nada mas|eso es todo|solo eso|eso|listo|dale|ok+|okey|perfecto|de una|claro|bueno|gracias|porfa|por favor|m+e+n+o+)\s?)+$/.test(t)) return 1_000;
  if (/^(?:(?:hola|holi|ola|buenas|buen dia|buenos dias|buenas tardes|buenas noches|buen diaa|que mas|oye|doc|vecina?|veci|una pregunta|pregunta|disculpa|disculpe)\s?)+$/.test(t)) return 3_000;
  if (/^(?:(?:s+i+|si senor|sisas|ok+|okey|vale|dale|listo|perfecto|de una|claro|bueno|gracias|muchas gracias|mil gracias|por favor|porfa|porfis|m+e+n+o+)\s?)+$/.test(t)) return 2_000;
  if (/\?\s*$/.test(crudo)) return 3_000;
  return 4_000;
}

const sinTildes = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** The order the cafepayo.com menu sends («Hola, quiero hacer este pedido: …»). */
export const esPedidoDelMenu = (texto: string | null) => !!texto && /^hola, quiero hacer este pedido:/i.test(texto.trim());

/** A web-menu order came in after our last order number: it is still being made (no receipt for it, it came built). */
export function pedidoDelMenuPendiente(turnos: { autor: string; texto: string }[]): boolean {
  const ultimoFolio = turnos.map((t) => t.autor !== "cliente" && /\bA-\d{2,}\b/.test(t.texto)).lastIndexOf(true);
  return turnos.slice(ultimoFolio + 1).some((t) => t.autor === "cliente" && esPedidoDelMenu(t.texto));
}

/** The customer asks how to pay by transfer (llave, Nequi, cuenta, QR…). */
export function pidePagos(texto: string): boolean {
  const t = sinTildes(texto);
  return /\bllaves?\b|\bnequi\b|\bdaviplata\b|\bbold\b|\bqr\b|numero de cuenta|(#|\bnumero\b|\bdatos\b|\bcuenta\b)[^.?!\n]{0,20}\bpaga(rte|rles|r)?\b|\bcomo (te|les) pago\b|^\W*para cancelar\b|\bcomo (te|les) cancelo\b|\bcancel(o|ar) (por|con) (transferencia|nequi|bold)\b|\bdonde (te|les) (pago|transfiero)\b|\bcuenta\b.*\b(transfer|consign)|\b(transferir|transfiero|transferencia|consignar|consigno|consignacion)\b/.test(t);
}

/** Everything the customer wrote since our last message (the burst being answered). */
export function textoDesdeRespuesta(turnos: { autor: string; texto: string }[]): string {
  // Up to their last message: a reply the run of an earlier message sent while
  // they kept writing (the order number) doesn't count as answering them.
  const ultimo = turnos.map((t) => t.autor).lastIndexOf("cliente");
  const hasta = turnos.slice(0, ultimo + 1);
  const i = hasta.map((t) => t.autor).lastIndexOf("agente");
  return hasta.slice(i + 1).filter((t) => t.autor === "cliente").map((t) => t.texto).join("\n");
}

/** The question that closes a summary: it says what to answer, and fits pick-up and deliveries alike. */
export const PREGUNTA_PEDIDO = "Listo, deseas algo más o así estaría bien?";
export const PREGUNTA_CAMBIO = "Así estaría bien?";

/** That question, the older «Confírmanos con un *sí*…», or «Lo enviamos así?», «Te lo envío así?», «Lo enviamos así, con el jugo a nombre de Ana?»… */
const PREGUNTA_CONFIRMAR = /^.*\balgo m[aá]s\b[^?\n]*\?[^\n]*|^.*\bas[ií] (?:estar[ií]a|est[aá]|queda|quedar[ií]a) bien\s*\?[^\n]*|^.*\bte lo preparamos as[ií]\s*\?[^\n]*|^.*\bescr[ií]be(?:nos|me)? \*?listo\b.*$|^.*\bconf[ií]rma(?:nos|me|s)? con un \*?s[ií](?![\p{L}]).*$|\b(?:te )?lo (?:env[ií]o|enviamos|mandamos|cambiamos|cambio|dejamos|dejo) as[ií](?![\p{L}])[^?\n]*\?[^\n]*/imu;

/** Our reply is an order summary waiting for the customer's «sí». */
export const pideConfirmacion = (texto: string) => PREGUNTA_CONFIRMAR.test(texto);

/**
 * A summary («*Total: …*») the model sent without the closing question: add it.
 * Without it Andrea and Paula answered anything («Gachas») and the order was
 * created anyway (4 and 6-dic).
 */
export function conPreguntaFinal(texto: string): string {
  if (!/^\s*\*Total:/im.test(texto) || pideConfirmacion(texto)) return texto;
  return `${texto.trimEnd()}\n\n${PREGUNTA_PEDIDO}`;
}

/** A bare «Lo enviamos así?» becomes the clear question; one with more in it stays as written. */
function claraPregunta(p: string): string {
  const m = /^(?:te )?lo (\S+) as[ií]\s*\?\s*[^\p{L}\d]*$/iu.exec(p);
  return !m ? p : /^cambi/i.test(m[1]) ? PREGUNTA_CAMBIO : PREGUNTA_PEDIDO;
}

/**
 * The confirmation question apart from the rest: customers skipped it at the
 * end of the summary, so it goes out alone, as the last message. null when the
 * reply doesn't ask, or is only the question.
 */
export function separarPregunta(texto: string): { resto: string; pregunta: string } | null {
  const lineas = texto.split("\n");
  for (let i = lineas.length - 1; i >= 0; i--) {
    const m = PREGUNTA_CONFIRMAR.exec(lineas[i]);
    if (!m) continue;
    const antes = lineas[i].slice(0, m.index);
    // «Marielita, » or «Listo, » stay with the question; a real sentence before it doesn't.
    const junto = antes.trim().length <= 25 && !/[.!?:$\d]/.test(antes);
    const pregunta = (junto ? lineas[i] : m[0]).replace(/[¡¿]/g, "").trim();
    const resto = [...lineas.slice(0, i), ...(junto ? [] : [antes]), ...lineas.slice(i + 1)].join("\n").trim();
    return resto ? { resto, pregunta: claraPregunta(pregunta[0].toUpperCase() + pregunta.slice(1)) } : null;
  }
  return null;
}

/** The reply after creating an order, when the model wrote none. */
export function textoPedidoCreado(folio: string, nombre: string | null = null): string {
  const n = tratoCorto(nombre);
  return `Super${n ? ` ${n}` : ""}, ya te lo estamos preparando! Tu pedido es el ${folio}`;
}

/** «Doc. Bibiana» stays whole; a profile name gives its first word if it is a name (not «❤️» or «[]»). */
function tratoCorto(nombre: string | null): string | null {
  const t = (nombre ?? "").trim();
  const n = /^(doc|dr|dra|don|doña|profe|seño)\.?\s/i.test(t) ? t : (t.split(/\s+/)[0] ?? "");
  return /^\p{L}/u.test(n) ? n : null;
}

/** The one reminder after an unanswered summary. */
export function textoRecordarConfirmacion(nombre: string | null): string {
  const n = tratoCorto(nombre);
  return n ? `${n}, te lo preparamos así?` : "Te lo preparamos así?";
}

/** What every purchase order sent from Compras says (lib/compras/compras.ts): the old text and, since 22-dic, the title with its code. */
export const PEDIDO_A_PROVEEDOR = "para hacer un nuevo pedido (n.º";
export const PEDIDO_A_PROVEEDOR_CODIGO = "· N.º ";

/** The burst is only attachments the agent can't see (audio, image, file, sticker). */
export function esSoloAdjunto(texto: string): boolean {
  // A placeholder may run several lines; anything typed by the customer breaks it.
  const bloques = texto.split(/\n(?=\[)/).map((b) => b.trim()).filter(Boolean);
  return bloques.length > 0 && bloques.every((b) => /^\[(El cliente envió|El cliente editó|Sticker|Reaccionó)/.test(b) && b.endsWith("]"));
}

/** A WhatsApp order still in its minute before the POS sees it (the customer can change or cancel it). */
export function waEnEspera(o: { canal?: string | null; waEstado?: string | null; status?: string | null; waVisibleAt?: string | null }, ahora: number): boolean {
  return o.canal === "whatsapp" && o.waEstado === "por_aceptar" && o.status === "pendiente" && !!o.waVisibleAt && Date.parse(o.waVisibleAt) > ahora;
}

/** A summary the model wrote anyway («*Total: …*» block): ours already went out. */
export function sinResumenDelModelo(texto: string): string {
  return texto
    .split(/\n\s*\n/)
    .filter((b) => !/^\s*\*?Total:/im.test(b) && !/ — \$[\d.]+\s*$/m.test(b))
    .join("\n\n")
    .trim();
}

/**
 * What goes out after the agent creates or changes an order: the system's
 * receipt first (if any), then the model's own words, always with the order
 * number (the fallback is added if the model left it out).
 */
export function respuestaDelPedido(a: { texto: string; resumen: string; folio: string | null; porDefecto: string }): string {
  let t = a.texto.trim();
  if (a.folio && !t.includes(a.folio)) t = `${t}\n\n${a.porDefecto}`.trim();
  return a.resumen ? `${a.resumen}\n\n${sinResumenDelModelo(t)}`.trim() : t;
}
