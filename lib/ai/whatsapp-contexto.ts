import "server-only";
import Anthropic from "@anthropic-ai/sdk";

/**
 * Reads a past WhatsApp chat the agent never processed (the team handled it,
 * or it happened in an earlier session) and returns what the client file
 * should learn from it: where they receive, how they pay, their preferences,
 * and a short note of what they last ordered or agreed. Cheap model, one call.
 */
const MODEL = "claude-haiku-5-5";

export type FichaActual = {
  nombre: string | null;
  trato: string | null;
  entrega: string | null;
  pago: string | null;
  preferencias: string | null;
  notas: string | null;
  reciente: string | null;
};

export type ContextoExtraido = {
  /** What they last ordered or agreed, in one or two sentences; null when the chat had nothing new. */
  reciente: string | null;
  entrega: string | null;
  pago: string | null;
  preferencias: string | null;
  trato: string | null;
  notas: string | null;
};

const CAMPO = { anyOf: [{ type: "string" }, { type: "null" }] };
const SCHEMA = {
  type: "object",
  properties: { reciente: CAMPO, entrega: CAMPO, pago: CAMPO, preferencias: CAMPO, trato: CAMPO, notas: CAMPO },
  required: ["reciente", "entrega", "pago", "preferencias", "trato", "notas"],
  additionalProperties: false,
};

const SISTEMA = `Llevas la ficha de los clientes de un café de barrio en Yopal (Colombia) que piden por WhatsApp. Te llega la ficha actual de un cliente y una conversación suya que todavía nadie pasó a la ficha (a veces la atendió una persona del equipo, a veces el asistente).

Devuelve qué hay que cambiar en la ficha. Reglas:
- Solo hechos que el cliente dijo o confirmó, o que el equipo le acordó. Nunca supongas.
- Cada campo que devuelvas reemplaza al anterior: escríbelo completo (lo que ya tenía y sigue valiendo, más lo nuevo). Si la conversación no cambia un campo, devuelve null.
- entrega: dónde recibe y los datos para llevárselo. Domicilio: «domicilio a <dirección>, recibe <nombre>, tel <número>». Punto cercano: con el nombre de la lista del café, «Portería de urgencias del Hospital Materno Infantil (ESE Salud Yopal)» (también le dicen urgencias, la ESE, el Materno) o «Droguería Multisalud» (antes «droguería BARCO»). Recoger: «recoge en el café».
- pago: cómo paga («Nequi», «efectivo al recibir»…).
- preferencias: cómo le gusta lo que pide, separado por «; » («leche entera; tamaño 16 oz»).
- trato: cómo se presenta el cliente o cómo le dice el equipo («Laura», «Doc. Bibiana»), solo si quedó claro. Los nombres para la etiqueta del vaso («para Alejandra», «a nombre de Dra. Pilar») son de quien se toma la bebida, no del cliente: no los pongas en trato.
- notas: otro dato útil y duradero (alergias, horario en que pide, acuerdos como «el domicilio le sale gratis»).
- reciente: lo último que pidió o acordó, en una o dos frases con la fecha y hora que trae la conversación, p. ej. «13-dic 7:40: 1 latte frío caramelo 16 oz (entera) + 1 pastel de pollo, domicilio a Calle 10 #5-20, $19.000, pagó en efectivo, domicilio gratis». Si no pidió ni acordó nada, null.
- Nunca guardes los datos de pago del café (Nequi/Bold del café), códigos ni datos de tarjetas.
- Si la conversación no es de un cliente que pide para él o su gente (un proveedor, un domiciliario o empresa de domicilios que recoge pedidos para llevarlos a otros, publicidad, un número equivocado), devuelve todo en null.
- Cada campo es texto plano: nada de JSON, comillas sueltas ni nombres de campos dentro del texto.`;

export async function extraerContexto(input: { ficha: FichaActual; conversacion: string; ahora: string }): Promise<ContextoExtraido | null> {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  const client = new Anthropic();
  const res = await client.messages.create({
    model: MODEL,
    max_tokens: 4000,
    system: SISTEMA,
    output_config: { format: { type: "json_schema", schema: SCHEMA }, effort: "low" },
    messages: [
      {
        role: "user",
        content: `Hoy: ${input.ahora}.\n\nFicha actual:\n${Object.entries(input.ficha)
          .map(([k, v]) => `- ${k}: ${v ?? "—"}`)
          .join("\n")}\n\nConversación sin pasar a la ficha:\n${input.conversacion}`,
      },
    ],
  });
  if (res.stop_reason === "refusal") return null;
  const texto = res.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
  try {
    return JSON.parse(texto) as ContextoExtraido;
  } catch {
    return null;
  }
}
