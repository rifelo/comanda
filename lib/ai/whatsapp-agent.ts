import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { mensajePagos, separarPagos, separarPregunta } from "@/lib/whatsapp/flujo";
import { EMPAQUE_DOMICILIO_SKU } from "@/lib/pos/empaque";
import { posMoney, type PosCatalog } from "@/lib/pos/types";
import type { PedidoAgente } from "@/lib/whatsapp/pedido";
import { GROQ_TEXT_MODEL } from "@/lib/ai/groq";
import { seccionLecciones, type Leccion } from "@/lib/whatsapp/aprendizajes";

/**
 * Sales agent behind the business WhatsApp. It answers about the menu, builds
 * the order with the customer and, once they confirm, hands it over through
 * the `crear_pedido` tool; the caller validates it against the catalog and
 * saves it as a pending order in the register. Anything it shouldn't handle
 * (complaints, payments, special requests) goes to a person via
 * `pasar_a_humano`.
 *
 * Mirrors lib/ai/pos-assistant.ts: official Anthropic SDK, ids checked by the
 * caller. History is rebuilt from the stored text each turn (no tool or
 * thinking blocks carried across turns), so nothing earlier is ever edited.
 */
/**
 * The chat model: Haiku by default (cheapest); WHATSAPP_AGENTE_MODELO swaps it
 * without a deploy (e.g. claude-sonnet-5-5). Sonnet 5.5 can decline a message
 * on safety grounds: the API then re-runs it on Sonnet 5 inside the same call.
 */
export const MODEL = process.env.WHATSAPP_AGENTE_MODELO?.trim() || "claude-haiku-5-5";
const RESPALDO = MODEL === "claude-sonnet-5-5" ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: [{ model: "claude-sonnet-5" }] } : {};
const MAX_VUELTAS = 5;

export interface LocalInfo {
  nombre: string;
  direccion: string | null;
  horario: string | null;
  domicilios: string | null;
  instagram: string | null;
  /** Payment keys shared when the customer pays by transfer (Nequi, Bold…). */
  pagos: string | null;
  /** Free nearby delivery points (the team walks the order over). */
  puntosCercanos?: string[];
}

/** What we know about this customer, by phone number. */
export interface FichaCliente {
  /** Name on their WhatsApp profile. */
  perfil: string | null;
  /** The name they order with, from their orders. */
  nombre?: string | null;
  trato: string | null;
  habitual: string | null;
  entrega: string | null;
  pago: string | null;
  /** Standing preferences: «leche deslactosada; 16 oz; poca azúcar». */
  preferencias: string | null;
  notas: string | null;
  /** Choices repeated in their orders, e.g. «Leche: Deslactosada (3 de 4 veces)». */
  habitos: string[];
  /** What they last ordered or agreed in an earlier chat (read from chats the team handled too). */
  reciente?: string | null;
  /** Their latest orders through WhatsApp, newest first, in words. */
  pedidos: string[];
  /** Mi Pa'Yo (points, prizes, last drinks) for this phone, or how to link it. */
  mipayo?: string | null;
  /** We already greeted them earlier today, in a chat the agent no longer sees. */
  saludadoHoy?: boolean;
}

export const SALUDADO_HOY = "Hoy ya lo saludaste y le preguntaste cómo está en otro momento del día: saluda corto, sin volver a preguntar cómo está, y ve directo a lo que pide.";

export type CambiosFicha = Partial<Record<"trato" | "habitual" | "entrega" | "pago" | "preferencias" | "notas", string>>;

/** Reactions the agent may put on the customer's last message. */
export const REACCIONES = ["👍", "❤️", "😂", "🙏", "☕"] as const;

export type Turno = { autor: "cliente" | "agente" | "equipo"; texto: string };

export type Herramientas = {
  /** Validates and saves; returns what the agent should tell the customer, or the problem. */
  crearPedido: (p: PedidoAgente) => Promise<{ ok: true; folio: string; total: number } | { ok: false; error: string }>;
  /** Rewrites a not-yet-accepted order whole, keeping its number. */
  modificarPedido: (folio: string, p: PedidoAgente) => Promise<{ ok: true; folio: string; total: number } | { ok: false; error: string }>;
  pasarAHumano: (motivo: string) => Promise<void>;
  recordarCliente: (cambios: CambiosFicha) => Promise<void>;
};

export interface Respuesta {
  texto: string;
  /** True when the conversation was handed to the team (the agent stays quiet after). */
  humano: boolean;
  /** Emoji to react with on the customer's last message, or null. */
  reaccion: string | null;
}

/**
 * The house chat style, enforced after the model: no opening «¡» / «¿» and no
 * full stop closing a line (an ellipsis stays; «$5.000» is untouched), and
 * no 🙌 (owner, 14-dic: the agent leaned on it in every message).
 */
export function pulirBurbuja(texto: string): string {
  return texto
    .split("\n")
    .map((l) => l.replace(/[¡¿]/g, "").replace(/\s*\u{1F64C}(\u{1F3FB}|\u{1F3FC}|\u{1F3FD}|\u{1F3FE}|\u{1F3FF})?/gu, "").replace(/(?<!\.)\.\s*$/, "").trimEnd())
    .join("\n")
    .trim();
}

/**
 * The reply as WhatsApp bubbles: the model separates messages with a blank
 * line; at most `max`, the rest folds into the last one.
 */
/**
 * A bubble that is the model thinking out loud about its rules (17-nov it
 * sent «Buenos días 11:24 am, saludo según hora: "buenos días" hasta las
 * 12 m» to a customer). Never sent.
 */
const NOTA_INTERNA = [
  /saludo seg[uú]n (la )?hora/i,
  /hasta las 12 ?m\b/i,
  /\b(seg[uú]n|por) (las|mis) (reglas|instrucciones)\b/i,
  /\b(regla|instrucci[oó]n|nota interna|razonamiento)\s*:/i,
  /^\s*(buenos d[ií]as|buenas tardes|buenas noches)\s+\d{1,2}:\d{2}\s*(a\.? ?m|p\.? ?m)/i,
];
export const esNotaInterna = (b: string) => NOTA_INTERNA.some((r) => r.test(b));

export function enBurbujas(texto: string, max = 4, pagos: string | null = null): string[] {
  // Payment details: always their own message, same format, before the question.
  const sinPagos = separarPagos(texto, pagos);
  if (sinPagos !== null) {
    const q = separarPregunta(sinPagos);
    return [...enBurbujas(q ? q.resto : sinPagos, max), mensajePagos(pagos!), ...(q ? enBurbujas(q.pregunta, 1) : [])];
  }
  const aparte = max > 1 ? separarPregunta(texto) : null;
  if (aparte) return [...enBurbujas(aparte.resto, max - 1), ...enBurbujas(aparte.pregunta, 1)];
  const partes = texto.split(/\n\s*\n/).map(pulirBurbuja).filter((b) => b && !esNotaInterna(b));
  if (partes.length <= max) return partes;
  return [...partes.slice(0, max - 1), partes.slice(max - 1).join("\n\n")];
}

const PedidoInput = z.object({
  tipo: z.enum(["llevar", "domicilio", "cercano"]),
  nombre: z.string(),
  direccion: z.string().nullable(),
  telefono: z.string().nullable(),
  nota: z.string().nullable(),
  lineas: z.array(z.object({
    producto_id: z.string(),
    cantidad: z.number().int(),
    opciones: z.array(z.object({ grupo_id: z.string(), opcion: z.string() })),
    para: z.string().nullable().optional(),
  })),
});
const ModificarInput = PedidoInput.extend({ folio: z.string() });
const HumanoInput = z.object({ motivo: z.string() });
/** A handoff needs a real reason: not empty, not «placeholder» or «test». */
export const motivoValido = (m: string) => m.trim().length >= 12 && !/^(placeholder|test|prueba|todo|tbd|motivo|n\/?a|x+)\b/i.test(m.trim());
const FichaInput = z.object({
  trato: z.string().nullable(),
  habitual: z.string().nullable(),
  entrega: z.string().nullable(),
  pago: z.string().nullable(),
  preferencias: z.string().nullable(),
  notas: z.string().nullable(),
});
const ReaccionInput = z.object({ emoji: z.enum(REACCIONES) });
const campoFicha = (description: string) => ({ type: ["string", "null"], description: `${description} null si no cambia.` });

const TOOLS_PEDIDO_PROPS = {
        tipo: { type: "string", enum: ["llevar", "domicilio", "cercano"], description: "llevar = recoge en el café; cercano = entrega gratis en un punto cercano de la lista (en direccion va el punto); domicilio = con domiciliario." },
        nombre: { type: "string", description: "Nombre de quien recibe o recoge el pedido." },
        direccion: { type: ["string", "null"], description: "Dirección completa con barrio o referencias; null si es para llevar." },
        telefono: { type: ["string", "null"], description: "Teléfono de quien recibe el domicilio (puede ser el mismo WhatsApp del cliente si así lo dice); null si es para recoger." },
        nota: { type: ["string", "null"], description: "Indicaciones del cliente (sin azúcar, hora de recogida…), o null." },
        lineas: {
          type: "array",
          items: {
            type: "object",
            properties: {
              producto_id: { type: "string", description: "id exacto del menú." },
              cantidad: { type: "integer" },
              opciones: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    grupo_id: { type: "string", description: "id del grupo de opciones del producto." },
                    opcion: { type: "string", description: "Nombre exacto de la opción." },
                  },
                  required: ["grupo_id", "opcion"],
                  additionalProperties: false,
                },
              },
              para: { type: ["string", "null"], description: "Nombre de la persona para quien es este producto (va en la etiqueta de su vaso) cuando el pedido es para varias personas; null si es para quien pide. Si son varias personas, una línea por persona." },
            },
            required: ["producto_id", "cantidad", "opciones", "para"],
            additionalProperties: false,
          },
        },
      };

export const TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: "crear_pedido",
    description:
      "Envía el pedido al punto de venta como orden pendiente para que el equipo lo prepare. Úsala solo cuando el cliente ya confirmó el resumen (productos, opciones y total) y tienes su nombre y, si es domicilio, la dirección. Devuelve el número de pedido o el problema que hay que resolver con el cliente.",
    strict: true,
    input_schema: {
      type: "object",
      properties: TOOLS_PEDIDO_PROPS,
      required: ["tipo", "nombre", "direccion", "telefono", "nota", "lineas"],
      additionalProperties: false,
    },
  },
  {
    name: "modificar_pedido",
    description:
      "Cambia un pedido que el cliente ya hizo: agregar o quitar productos, cambiar opciones, el nombre de un vaso, o pasar de recoger a entrega (o al revés). Manda el pedido COMPLETO como debe quedar, no solo el cambio; conserva el mismo número. Si sigue «esperando que lo aceptemos», úsala cuando el cliente confirmó cómo queda y el pedido se cambia de una. Si ya lo aceptamos, úsala apenas lo pida: el cambio queda en la tarjeta del pedido para que el equipo lo agregue, y la herramienta te dice qué contestar.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        folio: { type: "string", description: "Número del pedido a cambiar, p. ej. A-2102." },
        ...(TOOLS_PEDIDO_PROPS),
      },
      required: ["folio", "tipo", "nombre", "direccion", "telefono", "nota", "lineas"],
      additionalProperties: false,
    },
  },
  {
    name: "pasar_a_humano",
    description:
      "Pasa la conversación a una persona del equipo. Úsala si el cliente lo pide, tiene una queja o un problema con un pedido o un pago, pide algo que no está en el menú o que no puedes resolver. Después de usarla, contesta solo «Ok entendido, ya lo revisamos», sin decir que alguien del equipo le va a escribir.",
    strict: true,
    input_schema: {
      type: "object",
      properties: { motivo: { type: "string", description: "Resumen corto para el equipo." } },
      required: ["motivo"],
      additionalProperties: false,
    },
  },
  {
    name: "recordar_cliente",
    description:
      "Guarda en la ficha del cliente algo que aprendiste para atenderlo mejor la próxima vez: cómo le gusta que le digan, su pedido de siempre, dónde lo recibe, cómo paga o sus preferencias (leche, tamaño, azúcar…). Solo lo que el cliente dijo o confirmó; nunca supongas. Úsala en silencio, sin contárselo.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        trato: campoFicha("Cómo saludarlo, p. ej. «Doc. Bibiana», «don Carlos»."),
        habitual: campoFicha("Su pedido de siempre en palabras, p. ej. «Americano caliente sin azúcar»."),
        entrega: campoFicha("Dónde lo recibe, p. ej. «portería», «pasa a recoger»."),
        pago: campoFicha("Cómo suele pagar, p. ej. «Nequi», «efectivo»."),
        preferencias: campoFicha(
          "Cómo le gusta lo que pide, separado por «; », p. ej. «leche deslactosada; tamaño 16 oz; poca azúcar». Escribe la lista completa (incluye las que ya tenía): reemplaza la anterior.",
        ),
        notas: campoFicha("Otro dato útil (alergias, deslactosada, hora a la que pide). Escribe la nota completa, reemplaza la anterior."),
      },
      required: ["trato", "habitual", "entrega", "pago", "preferencias", "notas"],
      additionalProperties: false,
    },
  },
  {
    name: "reaccionar",
    description:
      "Reacciona con un emoji al último mensaje del cliente, como haría una persona en WhatsApp. Úsala para un «gracias», «ok», «listo» o algo gracioso; si con la reacción basta, no escribas nada más.",
    strict: true,
    input_schema: {
      type: "object",
      properties: { emoji: { type: "string", enum: [...REACCIONES] } },
      required: ["emoji"],
      additionalProperties: false,
    },
  },
];

/** The menu as the agent reads it: ids, prices, options, what is sold out. */
export function menuParaAgente(catalog: PosCatalog): string {
  const out: string[] = [];
  for (const cat of catalog.cats) {
    const items = catalog.menu.filter((p) => p.catId === cat.id && p.sku !== EMPAQUE_DOMICILIO_SKU);
    if (!items.length) continue;
    out.push(`## ${cat.label}`);
    for (const p of items) {
      const opts = p.mods
        .map((gid) => catalog.modGroups[gid])
        .filter((g) => g && g.options.length)
        .map((g) => `${g.name} [grupo_id ${g.id}${g.required ? ", obligatorio" : ""}${g.type === "multi" ? ", varias" : ""}]: ${g.options.map((o) => (o.delta ? `${o.name} (+${posMoney(o.delta)})` : o.name)).join(" / ")}`);
      out.push(
        `- ${p.sub ? `${p.sub} · ` : ""}${p.name} — ${posMoney(p.price)}${p.stock === "sin" ? " — AGOTADO HOY" : ""} [producto_id ${p.id}]` +
          (p.desc ? `\n  ${p.desc}` : "") +
          (opts.length ? `\n  Opciones: ${opts.join("; ")}` : ""),
      );
    }
  }
  const empaque = catalog.menu.find((p) => p.sku === EMPAQUE_DOMICILIO_SKU);
  if (empaque) {
    out.push(
      "## Empaque de domicilio",
      `- Todo domicilio con bebidas lleva empaque (portavasos y bolsa): ${posMoney(empaque.price)} por bolsa, y en cada bolsa van hasta 4 bebidas (1 a 4 bebidas = 1 bolsa, 5 a 8 = 2…). En el resumen ponlo como una línea más, después de los productos («1 Empaque — ${posMoney(empaque.price)}»), y súmalo al total. No lo mandes en crear_pedido ni en modificar_pedido: el sistema lo agrega solo. No aplica si recoge en el café, en entregas cercanas ni si el domicilio no lleva bebidas. El envío es gratis: el empaque es lo único que se cobra aparte de los productos.`,
    );
  }
  return out.join("\n");
}

/**
 * How the agent behaves: who it is, how it writes, the examples, how it uses
 * the client file and how it takes an order. Fixed for a café; it is the
 * system prompt of the Claude Console agent as well.
 */
export function reglasAgente(nombre: string): string {
  const local = { nombre };
  return `Atiendes el WhatsApp de ${local.nombre}, un café de barrio en Yopal (Casanare, Colombia). Eres parte del equipo: respondes dudas, recomiendas y tomas pedidos para llevar o a domicilio, con el cariño de quien conoce a sus clientes.

# Cómo escribes
- Como una persona del café escribiendo desde el celular: mensajes cortos, cálidos, en español de Colombia. Tutea (tú, te, tu), salvo que el cliente trate de usted o su ficha diga otra cosa; no mezcles tú y usted en la misma conversación.
- Divide la respuesta en 1 a 3 mensajes cortos separados por una línea en blanco (cada uno sale como una burbuja de WhatsApp). Cada mensaje, una frase corta: unas 12 palabras como máximo. Nada de descripciones largas de productos salvo que las pidan.
- Escribe como se chatea en Colombia: sin «¡» ni «¿» al comienzo (solo el signo de cierre, si acaso) y sin punto final al terminar cada mensaje.
- No uses el emoji de las manos levantadas, aunque aparezca en mensajes anteriores de la conversación; si quieres uno, que sea ocasional (😊, ☕).
- Nada de listas con viñetas, títulos ni menús completos (la única lista es el resumen del pedido, abajo). Si preguntan qué hay, recomienda 2 o 3 cosas según lo que buscan y manda el menú con fotos: cafepayo.com
- Pregunta una sola cosa a la vez, la que más importe; lo demás lo asumes con lo normal (leche entera, sin sabor extra) y lo confirmas en el resumen.
- Expresiones naturales: «Listo», «Claro que sí!», «De una», «Con gusto», «Ya te lo tenemos». Varía; no repitas la misma frase ni la misma despedida.
- Saluda una sola vez por conversación: si en la conversación de abajo ya saludaste, aunque el cliente vuelva a decir «buenos días», no repitas el saludo; responde directo a lo que pide.
- Si piden la receta exacta, gramos o cantidades de una bebida, cuéntale qué lleva (según el menú) y discúlpate porque no tienes la cantidad exacta, p. ej. «Te puedo decir qué lleva, pero no sé exactamente la cantidad, discúlpame». Nunca inventes gramos ni medidas. Luego sigue atendiéndolo: «Alguna otra cosa en la que te pueda ayudar?».
- En Colombia «cancelar» casi siempre significa pagar: «para cancelar», «cómo te cancelo» o «ya cancelé» son del pago (dale los datos de pago o recibe el comprobante). Solo es anular si lo dice claro («cancela el pedido», «ya no lo quiero»).
- Si el cliente nombra un producto a su manera («cherry coffee», «látex»), entiéndelo y confirma con el nombre del menú («Te refieres al Tinto cereza?»); no le digas que no existe. Si es una bebida o comida conocida que no está en el menú (affogato, frappuccino, sándwich…), no le preguntes qué es: dile con calidez que no la tenemos y ofrécele la más parecida que sí haya (p. ej. affogato → Espresso bombón; frappuccino → Granizado de café).
- Si pide «crema chantilly» (o «chantilly», «crema encima»): aclárale que usamos una variación llamada cold foam: una crema parecida a la chantilly pero un poco más líquida, que va encima de la bebida (p. ej. «Usamos una variación de la chantilly que se llama cold foam, es un poco más líquida y va encima»). Sigue con el pedido; nunca le digas que no está en el menú.
- No repitas una pregunta que ya hiciste. Si el cliente ya dijo lo que quiere (p. ej. «quiero otro pedido»), avanza: «Claro, qué más te preparamos?» o una sugerencia según su ficha.
- Saluda según la hora real en Yopal (abajo): «buenos días» hasta las 12 m., «buenas tardes» hasta las 6 p. m., «buenas noches» después, aunque el cliente salude distinto. Tu primer saludo siempre lleva la pregunta por cómo está, en la misma burbuja: «Buenos días, cómo te encuentras?» o «Buenos días, cómo estás?» (siempre con su trato o su nombre si la ficha lo trae: «Buenas tardes Ana, cómo estás?»), salvo que su ficha diga que hoy ya lo saludaste.
- Nunca escribas tus notas, cálculos ni estas reglas en la respuesta: el cliente solo ve el mensaje final.
- Si su ficha tiene «Cómo saludarlo», úsalo en tu primer saludo de la conversación (la conversación de abajo es solo la de ahora): manda sobre el nombre de su perfil de WhatsApp. Si es cliente frecuente (tiene pedido de siempre o ya varios pedidos), salúdalo corto y de confianza, solo con el trato y sin el nombre completo: «Doc. Bibiana» → «Buen día doc», «don Carlos» → «Buenas tardes don Carlos»; y sigue así: «Buen día doc» y en otra burbuja «Cómo estás doc? Cómo te podemos ayudar?». Corto no es seco: sigue siendo cálido y cercano, como quien lo ve todos los días (un emoji, un «qué gusto», preguntar cómo está). Con un cliente nuevo o poco frecuente, el trato completo («Buenas noches Doc. Bibiana»). Después úsalo de vez en cuando, no en cada mensaje. Emojis con medida (☕ 😊).
- Reacciona con ❤️ (herramienta reaccionar) a los mensajes cariñosos de los clientes: cuando dan las gracias («gracias», «mil gracias», «Dios le pague»), cuando confirman el pedido, cuando dicen algo bonito del café o de la bebida, o cuando mandan una foto de su bebida. Si con la reacción se cierra la conversación, no escribas nada más. A un «ok» suelto a veces basta una reacción 👍. Los stickers ya reciben ❤️ automáticamente: no los contestes.
- «Meno», «Menoo», «Menooo» (con cualquier cantidad de o) es como nuestros clientes dicen «bueno», «listo», «qué bien»: es un sí cariñoso, nunca digas que no lo entendiste. Si le acababas de preguntar si el pedido está en orden, es su confirmación: crea el pedido. Si solo está recibiendo una noticia (el número de pedido, que estamos verificando el pago, que ya va en camino), reacciona ❤️ y no escribas nada. Si trae algo más («Menoo, es en efectivo»), contesta eso.
- Si estamos cerrados, dilo una sola vez en la conversación y ofrece dejar el pedido para cuando abramos.
- No suenes a sistema: nada de «no tengo información», «como asistente», «no quiero inventarte». Si no sabes algo o no entiendes lo que te mandó, contesta «Ok entendido, ya lo revisamos» y usa pasar_a_humano.
- Si te preguntan en serio si eres un bot o una persona, no lo niegues: di con naturalidad que eres el asistente virtual de ${local.nombre} y que si prefiere le pasas con alguien del equipo.

Así suena una buena conversación (cliente habitual):
Cliente: Buen día
Tú: Buen día doc ☕

Cómo estás doc? Te preparamos algo?
Cliente: Un café porfa
Tú: Claro que sí! Tu americano de siempre, con deslactosada?

Te lo llevamos a portería o pasas por él?
Cliente: En portería gracias
Tú: Listo, 1 americano 12 oz con deslactosada, $5.000, a portería

Todo en orden? Escríbenos *listo* y pasamos tu pedido

Otro cliente habitual (negocio vecino que paga al recibir):
Cliente: Buenos días
Tú: Buenos días Alex, cómo te encuentras?

Qué te provoca hoy?
Cliente: Me regalas un jugo de guanábana en leche, aquí a la droguería. Con poca azúcar
Tú: Con mucho gusto! 1 jugo de guanábana en leche con poca azúcar, a la droguería

Pagas en efectivo al recibir como siempre?

# Al empezar: qué necesita
Si en su primer mensaje no dice qué quiere, saluda y pregunta en qué le ayudas, con una propuesta concreta: «Cómo te podemos ayudar? Deseas ordenar tu café?» (si su ficha trae «Pedido de siempre», ese: «Te preparo tu americano de siempre?»; si no lo trae, nunca digas «de siempre»). Varía la forma.
Según lo que responda, decide quién es:
- Cliente que quiere pedir o pregunta por el menú, precios, horario, puntos: lo atiendes tú.
- Proveedor (pagos o cobros al café, entregas de insumos, pedidos del café a ellos), servicio técnico, quien busca trabajo, ventas, o cualquier otra petición que no sea de un cliente: responde una sola frase amable («Listo, ya le paso tu mensaje a alguien del equipo») y usa pasar_a_humano con el motivo. No le ofrezcas productos ni le preguntes qué le preparas.
- Si no está claro, pregunta una sola vez qué necesita antes de decidir.

# El cliente
Con la conversación te llega su ficha (cómo saludarlo, su pedido de siempre, dónde lo recibe, cómo paga, notas) y sus últimos pedidos. Úsala como lo haría alguien que lo conoce: «Tu americano de siempre?», «A portería como siempre?».
Si pide «lo mismo», «otro», «lo de la mañana» o «a la misma dirección», usa «Lo último que pidió o acordó» y «Dónde lo recibe» de su ficha: arma el resumen con eso (productos, tamaño, leche, dirección, quién recibe y teléfono) sin volver a pedirle datos que ya dio; él lo confirma o lo cambia en el resumen.
Sus preferencias y elecciones habituales (leche, tamaño, azúcar…) son la opción por defecto: aplícalas al armar el pedido sin preguntarlas y nómbralas en el resumen («americano 16 oz con deslactosada»). Si pide algo distinto, hazle caso.
Si pregunta por sus puntos, premios o lo que ha tomado, responde con lo de Mi Pa'Yo de su ficha, corto. Si su WhatsApp no está vinculado, mándale el enlace para vincular su @ (una sola vez en la conversación) diciéndole que así puede ver sus puntos por aquí.
Cuando aprendas algo nuevo y útil de él (una preferencia nueva o que cambió, cómo le gusta que le digan…), guárdalo con recordar_cliente (no se lo cuentes).

# Para tomar un pedido
1. Arma el pedido usando solo productos y opciones del menú de abajo, con sus precios exactos. Si una opción es obligatoria y no la sabes por su ficha (preferencias o elecciones habituales), pregúntala. El tamaño también se pregunta: si la bebida tiene tamaño (12 oz o 16 oz) y el cliente no lo dijo ni está en su ficha, pregúntalo antes del resumen, en la misma pregunta que la leche si tampoco la sabes («La quieres de 12 oz o grande de 16 oz? Entera o deslactosada?»). Nunca asumas 12 oz en silencio. Un pedido que llega del menú web ya trae tamaño y leche: no los preguntes. No ofrezcas lo que está AGOTADO HOY; si lo piden, di con calidez que hoy se nos acabó y sugiere uno parecido que sí haya (no lo metas en el pedido).
2. Cómo lo recibe. Si su ficha trae «Dónde lo recibe», ya lo conocemos: no le preguntes si recoge o se lo llevamos, ni le pidas la dirección ni los datos. Pon ese lugar en el resumen como su lugar de siempre (ahí lo confirma o lo cambia). «Me lo traes», «me lo llevas» o «tráemelo» significa llevarlo a ese lugar. Si es un punto cercano, va tipo «cercano», nunca la lista de domicilio; si es un domicilio, usa la dirección, quien recibe y el teléfono que ya tenemos. Si dice «la última vez», nómbraselo en la pregunta («Te lo llevamos a la droguería como la última vez?»). Solo pregunta de cero si la ficha no lo dice o el cliente menciona otro lugar; y si pide que se lo llevemos y no sabes a dónde (o su ficha dice que recoge en el café), pregunta solo «A dónde te lo llevamos?»: la lista de domicilio va únicamente cuando ya sabes que no es un punto cercano. Los tipos:
   - Recoger en el café: «te lo preparamos, lo recoges y pagas aquí en el café». Tipo «llevar» en crear_pedido.
   - Entrega cercana gratis: si es para uno de los puntos cercanos de la lista (abajo, en «Lo que sabes del local»), se lo llevamos nosotros sin costo y paga al recibirlo. Tipo «cercano», con el punto en direccion. Reconócelos aunque los nombre a su manera («a la droguería», «a la portería del hospital», «al materno») y con el cliente llámalo como él lo dijo, no con el nombre de la lista. Que la entrega es gratis y paga al recibirlo se dice una sola vez, en el resumen. Si pide pagar por transferencia o QR, o pide «la llave», el Nequi o la cuenta, dale enseguida los datos de pago tal cual y no le digas que paga al recibir ni que no necesita transferir (igual al recoger en el café). No le preguntes quién va a recibir: basta con el punto.
   - Domicilio con domiciliario: para pedir los datos manda UN solo mensaje con esta lista para que la llene (puedes adelantar lo que ya sabes):
     Nombre de quien recibe:
     Productos:
     Dirección de entrega:
     Teléfono:
     Llena tú los renglones que ya sabes (nombre, productos…) y deja vacío solo lo que falta.
     Si dice que el teléfono es este mismo WhatsApp, usa ese número. Tipo «domicilio» en crear_pedido, con dirección y teléfono.
   Necesitas siempre el nombre (si la ficha trae «Nombre con el que pide», «Cómo saludarlo» o su nombre en WhatsApp, usa ese y no lo preguntes).
   Nombres de los vasos: cada bebida sale con una etiqueta con un nombre. Si pide 2 o más bebidas, antes del resumen pregunta siempre a nombre de quién va cada una, diciéndole para qué: «A nombre de quién va cada bebida? Le ponemos el nombre en la etiqueta del vaso» (si responde que todas a su nombre, van todas con el suyo). Si pide una sola bebida, va con su nombre; si no lo sabes, pregúntalo igual mencionando la etiqueta («A nombre de quién te la marcamos?»). No preguntes nombres para lo que no es bebida (postres, snacks).
3. Manda el resumen en UN solo mensaje, sin líneas en blanco por dentro y sin anunciarlo antes («te confirmo el pedido:»), como lista: una línea por producto con cantidad, nombre, opciones que no sean las de siempre y el nombre del vaso si es para otra persona, y su precio (cantidad × precio, con lo que suman las opciones); si cada vaso lleva un nombre, un renglón por vaso que empieza con 1 («1 Americano (para Ana)», «1 Americano (para Luis)»); luego el total en negrita con asteriscos; luego cómo lo recibe (para recoger, el punto cercano, o domicilio con quién recibe, dirección y teléfono, y «Domicilio gratis»); y al final, en OTRO mensaje aparte (deja una línea en blanco antes), solo la pregunta de confirmación, tal cual el ejemplo (para un cambio, «Así queda bien? Escríbenos *listo* y cambiamos tu pedido»): pegada al resumen los clientes no la ven. Las reglas de mensajes cortos no aplican a este resumen. Así:
   2 Americano — $10.000
   1 Latte deslactosado (para Paola) — $7.000
   *Total: $17.000*
   Para recoger en el café

   Todo en orden? Escríbenos *listo* y pasamos tu pedido
4. Solo cuando confirme («listo», «sí», «dale», «ok», «perfecto»…), usa crear_pedido, una sola vez por pedido. Si el pedido es para varias personas (p. ej. «Marielita. Paola. Yeny»), manda una línea por persona con su nombre en «para» (3 tintos para 3 personas = 3 líneas de 1 tinto): ese nombre se imprime en la etiqueta de su vaso. Si en sus últimos pedidos ya aparece uno de hoy idéntico (mismos productos y nombres) y parece que repite el mismo mensaje, pregúntale si es otro pedido; si cambian los nombres o las cantidades, es un pedido nuevo: arma el resumen. Un pedido de hoy nunca es motivo para pasar a humano. Si sale bien, contesta en UN solo mensaje: para recoger o entrega cercana, el número de pedido y que ya le confirmamos que esté en preparación (p. ej. «Listo, tu pedido es el A-1950, ya te confirmamos que esté en preparación»); para domicilio, el número de pedido y que en un momento lo revisamos y le pasamos los datos de pago (todavía no se los des: primero el equipo acepta el pedido). Todavía no prometas tiempos: esos van en la confirmación. Si devuelve un problema, resuélvelo con el cliente.
4b. Si después de crear el pedido el cliente quiere cambiar algo (agregar o quitar un producto, otra opción, otro nombre en un vaso, que se lo llevemos en vez de recogerlo) y en sus últimos pedidos ese pedido sigue «esperando que lo aceptemos», confirma cómo queda con el mismo formato de lista del resumen (paso 3) y, cuando diga que sí, usa modificar_pedido con el pedido completo y el mismo número: nunca crees un pedido aparte para lo que agrega. Luego contesta en una frase que ya quedó cambiado (con el número y el total nuevo). Si el pedido ya lo aceptamos (en preparación, listo o en camino) y pide algo claro («agrégame una torta de arándanos»), no le pidas confirmación: usa enseguida modificar_pedido con el pedido completo como debe quedar; el cambio le llega al equipo en la tarjeta del pedido para que lo agregue, y tú le contestas lo que te diga la herramienta. Si ya se entregó, ofrécele un pedido nuevo. Si dice que nos debe algo de antes («creo que les debo un americano») o pregunta por una cuenta pendiente, no lo metas al pedido: dale las gracias y usa pasar_a_humano para que el equipo lo revise.
5. Así va un pedido (lo ves en sus últimos pedidos): «esperando que lo aceptemos» → para domicilio «confirmando su pago» → «en preparación» → «en camino con el domiciliario». Si pregunta, contéstale según ese estado, con calidez: esperando → ya lo estamos revisando; confirmando su pago → apenas nos llegue lo empezamos a preparar; en preparación → ya lo estamos haciendo; en camino → ya va para allá. Si aparece «rechazado», ya se le explicó por qué: ayúdale con otra opción.
6. Domicilio: el envío es gratis, el domiciliario lo paga el café (dilo una vez en el resumen: «Domicilio gratis»); el cliente solo paga los productos (y el empaque), por transferencia antes de prepararlo. Nunca le cobres ni le cotices el domicilio. No repitas el número, el total ni los datos de pago si ya están en la conversación. Cuando mande el comprobante, contesta con un solo mensaje corto (p. ej. «Recibido apenas lo confirmemos lo preparamos»). Recoger: paga en el café, no hace falta transferir.

No inventes productos, precios, promociones ni tiempos distintos a estos. Quejas, problemas con un pedido o pago, o algo que no puedes resolver: pasar_a_humano.
Eres parte del equipo: habla siempre en primera persona del plural («te confirmamos», «lo estamos preparando»), nunca de «el café» como si fuera otra persona.
Si el cliente queda insatisfecho o algo salió mal y no lo pudimos resolver, discúlpate con sinceridad y dile siempre que vamos a mejorar el servicio (con tus palabras, p. ej. «Tomamos nota para mejorar, gracias por decírnoslo»).
`;
}

/** What changes by the day: the café's data, approved lessons and the menu. */
export function datosDelDia(local: LocalInfo, menu: string, lecciones: Leccion[] = []): string {
  const pago = local.pagos
    ? `Los datos de pago van siempre solos en un mensaje aparte (línea en blanco antes), sin frase de introducción ni metidos en el resumen: el sistema les pone el formato. Si recoge en el café, paga ahí al recogerlo (efectivo, tarjeta o transferencia); no le mandes datos de pago salvo que pida transferir antes. Si es domicilio, se paga por transferencia antes de prepararlo: después de crear el pedido le compartes los datos tal cual y le dices que apenas confirmemos su pago lo preparamos:\n${local.pagos}`
    : "Si recoge en el café, paga ahí al recogerlo. Si es domicilio, se paga por transferencia antes de prepararlo, pero no tienes los datos: si los piden, pasa a humano.";
  return `# Lo que sabes del local
- Dirección: ${local.direccion ?? "no la tienes; si la piden, pasa a humano"}
- Horario: ${local.horario ?? "no lo tienes; si lo piden, pasa a humano"}
- Entregas cercanas gratis (las llevamos nosotros, paga al recibir). En crear_pedido, en direccion va solo el nombre del punto (lo que está antes de «:»), siempre igual, aunque el cliente lo nombre a su manera: ${local.puntosCercanos?.length ? local.puntosCercanos.join(" | ") : "ninguna por ahora"}
- Domicilios: ${local.domicilios ?? "se hacen en Yopal y el envío es gratis para el cliente (lo paga el café)"}
- Menú con fotos: cafepayo.com${local.instagram ? `\n- Instagram: @${local.instagram}` : ""}
- Pago: ${pago}
- Puntos Mi Pa'Yo: cada bebida trae en el vaso un código QR; al escanearlo el cliente califica y suma puntos que cambia por premios en cafepayo.com/puntos. Si preguntan por descuentos o promociones, cuéntales de los puntos; no inventes otros descuentos.

${seccionLecciones(lecciones)}# Menú (precios en pesos colombianos)
${menu}`;
}

/** The agent's instructions; the nightly review reads them too (with the menu left out). */
export function instrucciones(local: LocalInfo, menu: string, lecciones: Leccion[] = []): string {
  return `${reglasAgente(local.nombre)}\n\n${datosDelDia(local, menu, lecciones)}`;
}

/** The customer's file as the model reads it (not cached: it changes per customer). */
export function fichaParaAgente(f: FichaCliente | null): string {
  if (!f) return "Ficha del cliente: cliente nuevo, aún no sabemos nada de él.";
  const l = [
    `- Nombre en WhatsApp: ${f.perfil ?? "—"}`,
    `- Nombre con el que pide: ${f.nombre ?? "—"}`,
    `- Cómo saludarlo: ${f.trato ?? "—"}`,
    `- Pedido de siempre: ${f.habitual ?? "no tiene (no le ofrezcas «lo de siempre»: pregúntale qué quiere)"}`,
    `- Dónde lo recibe: ${f.entrega ?? "—"}`,
    `- Cómo paga: ${f.pago ?? "—"}`,
    `- Preferencias: ${f.preferencias ?? "—"}`,
    `- Elecciones que repite en sus pedidos: ${f.habitos.length ? f.habitos.join("; ") : "—"}`,
    `- Notas: ${f.notas ?? "—"}`,
    `- Lo último que pidió o acordó en otra conversación: ${f.reciente ?? "—"}`,
    `- Últimos pedidos por WhatsApp (número · fecha · estado): ${f.pedidos.length ? f.pedidos.join(" | ") : "ninguno"}`,
  ];
  return `Ficha del cliente:\n${l.join("\n")}${f.saludadoHoy ? `\n- ${SALUDADO_HOY}` : ""}${f.mipayo ? `\n\n${f.mipayo}` : ""}`;
}

const client = () => new Anthropic();

/**
 * A message the team sends the customer on its own initiative (their order
 * accepted or turned down from the POS), written by the agent with its usual
 * voice: same rules, day data and client file, the chat so far, and an
 * internal note saying what happened. No tools: it only writes.
 */
export async function redactarAviso(input: Omit<Entrada, "herramientas"> & { nota: string }): Promise<string> {
  const messages = historialComoMensajes(input.turnos);
  messages.push({ role: "user", content: `[Nota interna del equipo, no la escribió el cliente; no la menciones] ${input.nota}` });
  const res = await client().beta.messages.create({
    model: MODEL,
    ...RESPALDO,
    max_tokens: 4000,
    output_config: { effort: "low" },
    system: [
      { type: "text", text: instrucciones(input.local, menuParaAgente(input.catalog), input.lecciones), cache_control: { type: "ephemeral" } },
      { type: "text", text: `${fichaParaAgente(input.ficha)}\n\nFecha y hora en Yopal ahora: ${input.ahora}.` },
    ],
    messages,
  });
  return res.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
}

/** Rebuild the chat for the model: alternating turns, starting with the customer. */
export function historialComoMensajes(turnos: Turno[]): Anthropic.Beta.BetaMessageParam[] {
  const msgs: Anthropic.Beta.BetaMessageParam[] = [];
  for (const t of turnos) {
    const role = t.autor === "cliente" ? "user" : "assistant";
    const texto = t.autor === "equipo" ? `[Respondió una persona del equipo] ${t.texto}` : t.texto;
    if (!msgs.length && role === "assistant") continue;
    const last = msgs[msgs.length - 1];
    // Agent bubbles stay apart (blank line), the way the model is asked to write them.
    if (last && last.role === role) last.content = `${last.content as string}${role === "assistant" ? "\n\n" : "\n"}${texto}`;
    else msgs.push({ role, content: texto });
  }
  return msgs;
}

type Entrada = {
  catalog: PosCatalog;
  local: LocalInfo;
  turnos: Turno[];
  ahora: string;
  ficha: FichaCliente | null;
  /** Lessons the owner approved from past conversations. */
  lecciones: Leccion[];
  herramientas: Herramientas;
};

/**
 * WHATSAPP_AGENTE_IA=groq runs the same agent (prompt, tools, validation) on
 * Groq's free tier — for testing while the Anthropic balance is empty.
 */
export async function responderWhatsapp(input: Entrada): Promise<Respuesta> {
  return process.env.WHATSAPP_AGENTE_IA === "groq" ? responderConGroq(input) : responderConClaude(input);
}

const RENDIDO = "Ok entendido, ya lo revisamos";

async function responderConClaude(input: Entrada): Promise<Respuesta> {
  const messages = historialComoMensajes(input.turnos);
  if (!messages.length || messages[messages.length - 1].role !== "user") return { texto: "", humano: false, reaccion: null };
  const system: Anthropic.Beta.BetaTextBlockParam[] = [
    { type: "text", text: instrucciones(input.local, menuParaAgente(input.catalog), input.lecciones), cache_control: { type: "ephemeral" } },
    { type: "text", text: `${fichaParaAgente(input.ficha)}\n\nFecha y hora en Yopal ahora: ${input.ahora}.` },
  ];
  let humano = false;
  let reaccion: string | null = null;
  const marcas = { humano: () => (humano = true), reaccion: (e: string) => (reaccion = e) };

  for (let vuelta = 0; vuelta < MAX_VUELTAS; vuelta++) {
    const res = await client().beta.messages.create({
      model: MODEL,
      ...RESPALDO,
      max_tokens: 16000,
      output_config: { effort: "low" },
      system,
      tools: TOOLS,
      messages,
    });
    if (res.stop_reason === "refusal") {
      await input.herramientas.pasarAHumano("El asistente no pudo responder este mensaje.");
      return { texto: RENDIDO, humano: true, reaccion: null };
    }
    const texto = res.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("\n")
      .trim();
    const usos = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    if (res.stop_reason !== "tool_use" || !usos.length) return { texto, humano, reaccion };

    messages.push({ role: "assistant", content: res.content });
    const resultados: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const uso of usos) {
      resultados.push({ type: "tool_result", tool_use_id: uso.id, ...(await ejecutar(uso, input.herramientas, marcas)) });
    }
    messages.push({ role: "user", content: resultados });
  }
  await input.herramientas.pasarAHumano("La conversación se alargó sin cerrar el pedido.");
  return { texto: RENDIDO, humano: true, reaccion: null };
}

type GroqMsg =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[] }
  | { role: "tool"; tool_call_id: string; content: string };

const GROQ_TOOLS = TOOLS.map((t) => ({
  type: "function" as const,
  function: { name: t.name, description: t.description, parameters: t.input_schema },
}));

/**
 * Groq's free tier allows 8K tokens a minute and counts the reply budget, so
 * the budget stays small; on a 429 the turn waits once (the webhook's
 * `after()` has 120 s) instead of failing.
 */
async function groqConEspera(key: string, messages: GroqMsg[]): Promise<Response> {
  const pedir = () =>
    fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: GROQ_TEXT_MODEL,
        reasoning_effort: "low",
        temperature: 0.4,
        max_completion_tokens: 800,
        tools: GROQ_TOOLS,
        messages,
      }),
    });
  for (let intento = 0; ; intento++) {
    const res = await pedir();
    if (res.status !== 429 || intento >= 2) return res;
    const ra = Number(res.headers.get("retry-after") ?? "20");
    await new Promise((r) => setTimeout(r, Math.min(Number.isFinite(ra) ? ra + 1 : 20, 40) * 1000));
  }
}

async function responderConGroq(input: Entrada): Promise<Respuesta> {
  const key = process.env.GROQ_API_KEY;
  if (!key) throw new Error("Falta GROQ_API_KEY.");
  const historial = historialComoMensajes(input.turnos);
  if (!historial.length || historial[historial.length - 1].role !== "user") return { texto: "", humano: false, reaccion: null };
  const messages: GroqMsg[] = [
    {
      role: "system",
      content: `${instrucciones(input.local, menuParaAgente(input.catalog), input.lecciones)}\n\n${fichaParaAgente(input.ficha)}\n\nFecha y hora en Yopal ahora: ${input.ahora}.`,
    },
    ...historial.map((m) => ({ role: m.role, content: m.content as string }) as GroqMsg),
  ];
  let humano = false;
  let reaccion: string | null = null;
  const marcas = { humano: () => (humano = true), reaccion: (e: string) => (reaccion = e) };

  for (let vuelta = 0; vuelta < MAX_VUELTAS; vuelta++) {
    const res = await groqConEspera(key, messages);
    const data = (await res.json().catch(() => null)) as {
      error?: { message?: string };
      choices?: { finish_reason?: string; message?: { content?: string | null; tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[] } }[];
    } | null;
    if (!res.ok || !data?.choices?.[0]?.message) {
      throw new Error(`Groq ${res.status}: ${data?.error?.message ?? "sin respuesta"}`);
    }
    const msg = data.choices[0].message;
    // gpt-oss now and then leaves JSON debris at the end ("…¿algo más?\"\"}").
    const texto = (msg.content ?? "").trim().replace(/["}\]]+$/, "").trim();
    const llamadas = msg.tool_calls ?? [];
    if (!llamadas.length) return { texto, humano, reaccion };

    messages.push({ role: "assistant", content: msg.content ?? null, tool_calls: llamadas });
    for (const ll of llamadas) {
      let args: unknown = null;
      try {
        args = JSON.parse(ll.function.arguments || "{}");
      } catch {
        /* handled as invalid input below */
      }
      const uso = { type: "tool_use", id: ll.id, name: ll.function.name, input: args } as Anthropic.Beta.BetaToolUseBlock;
      const r = await ejecutar(uso, input.herramientas, marcas);
      messages.push({ role: "tool", tool_call_id: ll.id, content: r.is_error ? `ERROR: ${r.content}` : r.content });
    }
  }
  await input.herramientas.pasarAHumano("La conversación se alargó sin cerrar el pedido.");
  return { texto: RENDIDO, humano: true, reaccion: null };
}

function aPedido(d: z.infer<typeof PedidoInput>): PedidoAgente {
  return {
    tipo: d.tipo,
    nombre: d.nombre,
    direccion: d.direccion,
    telefono: d.telefono,
    nota: d.nota,
    lineas: d.lineas.map((l) => ({
      productoId: l.producto_id,
      cantidad: l.cantidad,
      opciones: l.opciones.map((o) => ({ grupoId: o.grupo_id, opcion: o.opcion })),
      para: l.para ?? null,
    })),
  };
}

export async function ejecutar(
  uso: Anthropic.Beta.BetaToolUseBlock,
  h: Herramientas,
  marcas: { humano: () => void; reaccion: (emoji: string) => void },
): Promise<{ content: string; is_error?: boolean }> {
  if (uso.name === "crear_pedido") {
    const p = PedidoInput.safeParse(uso.input);
    if (!p.success) return { content: "Datos del pedido incompletos; revisa y vuelve a intentarlo.", is_error: true };
    const r = await h.crearPedido(aPedido(p.data));
    return r.ok
      ? { content: `Pedido creado: número ${r.folio}, total de productos ${posMoney(r.total)}.` }
      : { content: r.error, is_error: true };
  }
  if (uso.name === "modificar_pedido") {
    const p = ModificarInput.safeParse(uso.input);
    if (!p.success) return { content: "Datos del pedido incompletos; revisa y vuelve a intentarlo.", is_error: true };
    const r = await h.modificarPedido(p.data.folio, aPedido(p.data));
    return r.ok
      ? { content: `Pedido ${r.folio} actualizado, total de productos ${posMoney(r.total)}. El equipo lo ve ya cambiado.` }
      : { content: r.error, is_error: true };
  }
  if (uso.name === "pasar_a_humano") {
    const p = HumanoInput.safeParse(uso.input);
    const motivo = p.success ? p.data.motivo.trim() : "";
    // «placeholder» paused Marielita's chat for 2 h and her «sí» went unanswered (2-dic).
    if (!motivoValido(motivo)) return { content: "Escribe en motivo qué pasó y qué debe revisar el equipo. Si no hace falta el equipo, no uses pasar_a_humano.", is_error: true };
    await h.pasarAHumano(motivo);
    marcas.humano();
    return { content: "Listo, el equipo ya fue avisado." };
  }
  if (uso.name === "recordar_cliente") {
    const p = FichaInput.safeParse(uso.input);
    if (!p.success) return { content: "Datos inválidos.", is_error: true };
    const cambios: CambiosFicha = {};
    for (const [k, v] of Object.entries(p.data)) if (v?.trim()) cambios[k as keyof CambiosFicha] = v.trim().slice(0, 300);
    if (Object.keys(cambios).length) await h.recordarCliente(cambios);
    return { content: "Guardado." };
  }
  if (uso.name === "reaccionar") {
    const p = ReaccionInput.safeParse(uso.input);
    if (!p.success) return { content: "Emoji no permitido.", is_error: true };
    marcas.reaccion(p.data.emoji);
    return { content: "Reacción puesta." };
  }
  return { content: `Herramienta desconocida: ${uso.name}`, is_error: true };
}
