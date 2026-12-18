import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { mensajePagos, separarPagos, separarPregunta } from "@/lib/whatsapp/flujo";
import { ES_ENCABEZADO_RESUMEN } from "@/lib/whatsapp/resumen";
import { EMPAQUE_DOMICILIO_SKU } from "@/lib/pos/empaque";
import { posMoney, type PosCatalog } from "@/lib/pos/types";
import type { PedidoAgente } from "@/lib/whatsapp/pedido";
import { GROQ_TEXT_MODEL } from "@/lib/ai/groq";
import { seccionLecciones, type Leccion } from "@/lib/whatsapp/aprendizajes";
import { BASE, GLOSARIO, PLAYBOOKS } from "@/lib/ai/prompts/whatsapp.generated";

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
  /** How the customer pays an order already made (cash on receipt or transfer). */
  formaDePago: (folio: string, forma: "transferencia" | "efectivo") => Promise<{ ok: true; folio: string } | { ok: false; error: string }>;
  /** The customer cancels an order nobody has accepted yet. */
  cancelarPedido: (folio: string, motivo: string) => Promise<{ ok: true; folio: string } | { ok: false; error: string }>;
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

/**
 * Our order receipt has blank lines inside (heading, lines, total): it is one
 * message, never split at them (owner, 18-dic).
 */
export function juntarResumen(partes: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < partes.length; i++) {
    const primera = partes[i].split("\n")[0] ?? "";
    if (!ES_ENCABEZADO_RESUMEN.test(primera)) {
      out.push(partes[i]);
      continue;
    }
    let j = i;
    while (j < partes.length - 1 && !/^\*Total:/m.test(partes[j])) j++;
    out.push(partes.slice(i, j + 1).join("\n\n"));
    i = j;
  }
  return out;
}

export function enBurbujas(texto: string, max = 4, pagos: string | null = null): string[] {
  // Payment details: always their own message, same format, before the question.
  const sinPagos = separarPagos(texto, pagos);
  if (sinPagos !== null) {
    const q = separarPregunta(sinPagos);
    return [...enBurbujas(q ? q.resto : sinPagos, max), mensajePagos(pagos!), ...(q ? enBurbujas(q.pregunta, 1) : [])];
  }
  const aparte = max > 1 ? separarPregunta(texto) : null;
  if (aparte) return [...enBurbujas(aparte.resto, max - 1), ...enBurbujas(aparte.pregunta, 1)];
  const partes = juntarResumen(texto.split(/\n\s*\n/).map(pulirBurbuja).filter((b) => b && !esNotaInterna(b)));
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
const CrearInput = PedidoInput.extend({ pago: z.enum(["transferencia", "efectivo"]) });
const PagoInput = z.object({ folio: z.string(), forma: z.enum(["transferencia", "efectivo"]) });
const CancelarInput = z.object({ folio: z.string(), motivo: z.string() });
const PAGO_PROP = {
  type: "string",
  enum: ["transferencia", "efectivo"],
  description: "efectivo si el cliente dijo que paga en efectivo o al recibir (o su ficha dice que paga así); si no, transferencia: al crear el pedido el sistema le manda los datos de pago.",
};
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
      "Envía el pedido al punto de venta para que el equipo lo prepare. Úsala cuando ya tienes todo (productos con sus opciones, nombres de los vasos, cómo lo recibe y, si es domicilio, quién recibe, dirección y teléfono) y el cliente respondió a «deseas algo más o así estaría bien?» con un sí, un no o algo parecido; o enseguida si es un pedido completo del menú web. El sistema le manda el resumen y, si paga por transferencia, los datos de pago. Devuelve el número de pedido o el problema que hay que resolver con el cliente.",
    strict: true,
    input_schema: {
      type: "object",
      properties: { ...TOOLS_PEDIDO_PROPS, pago: PAGO_PROP },
      required: ["tipo", "nombre", "direccion", "telefono", "nota", "pago", "lineas"],
      additionalProperties: false,
    },
  },
  {
    name: "modificar_pedido",
    description:
      "Cambia un pedido que el cliente ya hizo: agregar o quitar productos, cambiar opciones, el nombre de un vaso, o pasar de recoger a entrega (o al revés). Manda el pedido COMPLETO como debe quedar, no solo el cambio; conserva el mismo número. Si sigue «esperando que lo aceptemos», úsala apenas lo pida y el pedido se cambia de una (el sistema le manda el resumen nuevo). Si ya lo aceptamos, úsala apenas lo pida: el cambio queda en la tarjeta del pedido para que el equipo lo agregue, y la herramienta te dice qué contestar.",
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
    name: "cancelar_pedido",
    description:
      "Cancela un pedido que el cliente ya hizo, cuando él lo pide («cancélalo», «ya no lo quiero», «mejor no»). Solo funciona si el equipo todavía no lo aceptó y no ha pagado; si no se puede, la herramienta te dice qué hacer. Ojo: «cancelar» casi siempre es pagar (Glosario): úsala solo si dice claro que ya no quiere el pedido.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        folio: { type: "string", description: "Número del pedido a cancelar, p. ej. A-2102." },
        motivo: { type: "string", description: "Por qué lo cancela, en pocas palabras (lo que dijo el cliente)." },
      },
      required: ["folio", "motivo"],
      additionalProperties: false,
    },
  },
  {
    name: "forma_de_pago",
    description:
      "Guarda cómo paga un pedido que ya hizo. Úsala apenas diga que paga en efectivo o al recibir (o que mejor transfiere): el pedido queda marcado y nadie le vuelve a pedir la transferencia. No hace falta modificar_pedido ni el equipo.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        folio: { type: "string", description: "Número del pedido, p. ej. A-2102." },
        forma: { type: "string", enum: ["efectivo", "transferencia"], description: "efectivo = paga en efectivo al recibir o al recoger; transferencia = va a transferir." },
      },
      required: ["folio", "forma"],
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
 * How the agent behaves: base prompt, glossary and playbooks, written as
 * markdown in lib/ai/prompts/whatsapp/ and compiled by
 * scripts/agente-prompts.mjs. Fixed for a café (cached with the day data).
 */
export function reglasAgente(nombre: string): string {
  const playbooks = PLAYBOOKS.map((p) => `## ${p.titulo}\n${p.texto}`).join("\n\n");
  return `${BASE}\n\n# Glosario\n${GLOSARIO}\n\n# Playbooks\n${playbooks}\n`.replaceAll("{{nombre_local}}", nombre);
}

/** What changes by the day: the café's data, approved lessons and the menu. */
export function datosDelDia(local: LocalInfo, menu: string, lecciones: Leccion[] = []): string {
  const pago = local.pagos
    ? `Los datos de pago van siempre solos en un mensaje aparte (línea en blanco antes), sin frase de introducción ni metidos en el resumen: el sistema les pone el formato. Cuando confirma un pedido que paga por transferencia, el sistema le manda estos datos solo, justo después de tu mensaje; si dijo que paga en efectivo o al recibir, no se los mandes (ver playbook Pagos):\n${local.pagos}`
    : "No tienes los datos de pago: el cliente paga al recibir o al recoger; si piden datos para transferir, pasa a humano.";
  return `# Lo que sabes del local
- Dirección: ${local.direccion ?? "no la tienes; si la piden, pasa a humano"}
- Horario: ${local.horario ?? "no lo tienes; si lo piden, pasa a humano"}
- Entregas cercanas gratis (las llevamos nosotros; eso no quiere decir que paguen al recibir). En crear_pedido, en direccion va solo el nombre del punto (lo que está antes de «:»), siempre igual, aunque el cliente lo nombre a su manera: ${local.puntosCercanos?.length ? local.puntosCercanos.join(" | ") : "ninguna por ahora"}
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
    const p = CrearInput.safeParse(uso.input);
    if (!p.success) return { content: "Datos del pedido incompletos; revisa y vuelve a intentarlo.", is_error: true };
    const r = await h.crearPedido({ ...aPedido(p.data), pago: p.data.pago });
    return r.ok
      ? {
          content:
            `Pedido creado: número ${r.folio}, total de productos ${posMoney(r.total)}. El sistema le manda el resumen del pedido (salvo si vino armado del menú web): no lo escribas tú. ` +
            "Escribe solo un mensaje corto y cálido, a tu manera, con su nombre y el número, de que ya lo estamos preparando (p. ej. «Super Laura, ya te lo estamos preparando! Tu pedido es el " + r.folio + "»). Si vino del menú web, antes una frase corta sobre su elección según la hora (p. ej. «Buena elección para empezar el día ☕»)." +
            (p.data.pago === "transferencia"
              ? " El sistema le manda los datos de pago en un mensaje aparte: no los escribas tú."
              : " Paga en efectivo al recibir: no le mandes datos de pago."),
        }
      : { content: r.error, is_error: true };
  }
  if (uso.name === "modificar_pedido") {
    const p = ModificarInput.safeParse(uso.input);
    if (!p.success) return { content: "Datos del pedido incompletos; revisa y vuelve a intentarlo.", is_error: true };
    const r = await h.modificarPedido(p.data.folio, aPedido(p.data));
    return r.ok
      ? { content: `Pedido ${r.folio} actualizado, total de productos ${posMoney(r.total)}. El sistema le manda el resumen nuevo: no lo escribas tú; contesta solo una frase corta (p. ej. «Listo, ya quedó cambiado»).` }
      : { content: r.error, is_error: true };
  }
  if (uso.name === "forma_de_pago") {
    const p = PagoInput.safeParse(uso.input);
    if (!p.success) return { content: "Falta el número del pedido o la forma de pago.", is_error: true };
    const r = await h.formaDePago(p.data.folio, p.data.forma);
    if (!r.ok) return { content: r.error, is_error: true };
    return {
      content:
        p.data.forma === "efectivo"
          ? `Listo, el pedido ${r.folio} queda para pagar en efectivo al recibir. Contesta en una frase corta (p. ej. «Listo, lo pagas en efectivo al recibir 😊»), guarda en su ficha con recordar_cliente que paga en efectivo, y no le vuelvas a mandar datos de pago ni a preguntar cómo paga.`
          : `Listo, el pedido ${r.folio} queda para pagar por transferencia. Si aún no tiene los datos de pago, dáselos tal cual.`,
    };
  }
  if (uso.name === "cancelar_pedido") {
    const p = CancelarInput.safeParse(uso.input);
    if (!p.success) return { content: "Falta el número del pedido.", is_error: true };
    const r = await h.cancelarPedido(p.data.folio, p.data.motivo.trim().slice(0, 160));
    if (!r.ok) return { content: r.error, is_error: true };
    return { content: `Listo, el pedido ${r.folio} quedó cancelado y el equipo ya no lo ve. Contesta en una frase corta y cálida que ya lo cancelamos (p. ej. «Listo, ya cancelamos tu pedido ${r.folio}, cuando quieras aquí estamos 😊»).` };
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
    return { content: "Reacción puesta. Si con eso basta, no escribas nada (nunca menciones la reacción)." };
  }
  return { content: `Herramienta desconocida: ${uso.name}`, is_error: true };
}
