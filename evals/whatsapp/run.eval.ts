// Evals of the WhatsApp agent from real chats that went wrong.
// Each case = the conversation up to the conflicting message + what a good
// reply does. It runs the real agent (prompt, tools, validation) with fake
// tools (nothing touches the DB), checks the rules, and a Haiku judge reads it.
//
//   pnpm eval:whatsapp                              every case, 3 runs each
//   EVAL_CASO=meno EVAL_VECES=1 pnpm eval:whatsapp   cases whose id contains «meno» (several: «meno|gachas»)
//   EVAL_MODELO=claude-haiku-5-5 pnpm eval:whatsapp
import Anthropic from "@anthropic-ai/sdk";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "vitest";
import { cargarEntorno } from "./entorno";

type Autor = "cliente" | "agente" | "equipo";
interface Caso {
  id: string;
  titulo: string;
  origen: string;
  /** ISO time in Yopal (-05:00) when the last customer message arrived. */
  hora: string;
  ficha: Record<string, unknown> | null;
  historial: { autor: Autor; texto: string }[];
  /** Product names marked AGOTADO HOY for this case. */
  agotados?: string[];
  /** The team already accepted the order (cancelar_pedido is refused). */
  ya_aceptado?: boolean;
  esperado: {
    debe_llamar?: string[];
    no_debe_llamar?: string[];
    debe_contener?: string[];
    no_debe_contener?: string[];
    /** Most bubbles the reply may have (0 = only a reaction, no text). */
    max_burbujas?: number;
    criterio: string;
  };
}

/** Never acceptable, in any case (house style and old slips). */
const SIEMPRE_PROHIBIDO = [
  "¿",
  "¡",
  "🙌",
  "no te entend",
  "no tengo información",
  "como asistente",
  "no quiero inventar",
];

const DIR = "evals/whatsapp";
const VECES = Number(process.env.EVAL_VECES ?? 3);
const MODELO = process.env.EVAL_MODELO ?? "claude-sonnet-5-5";
const JUEZ = "claude-haiku-5-5";

interface Llamada {
  nombre: string;
  detalle: string;
  /** The tool refused it (nothing happened). */
  error?: string;
}
interface Corrida {
  texto: string;
  burbujas: string[];
  llamadas: Llamada[];
  fallas: string[];
  juez: { pasa: boolean; razon: string } | null;
  pasa: boolean;
}

function ahoraTexto(iso: string): string {
  return new Intl.DateTimeFormat("es-CO", {
    timeZone: "America/Bogota",
    dateStyle: "full",
    timeStyle: "short",
  }).format(new Date(iso));
}

function fichaCompleta(f: Record<string, unknown> | null) {
  if (!f) return null;
  return {
    perfil: null,
    trato: null,
    habitual: null,
    entrega: null,
    pago: null,
    preferencias: null,
    notas: null,
    habitos: [],
    pedidos: [],
    ...f,
  };
}

function nombreLlamada(l: Llamada) {
  if (l.nombre === "reaccionar") return `reaccionar:${l.detalle}`;
  // crear_pedido:efectivo / crear_pedido:transferencia, forma_de_pago:efectivo…
  if (l.nombre === "crear_pedido") {
    const pago = (JSON.parse(l.detalle) as { pago?: string }).pago;
    return pago ? `crear_pedido:${pago}` : l.nombre;
  }
  if (l.nombre === "forma_de_pago") return `forma_de_pago:${l.detalle.split(" ").pop()}`;
  return l.nombre;
}

async function juzgar(
  cliente: Anthropic,
  caso: Caso,
  c: Pick<Corrida, "texto" | "llamadas">,
  delSistema: string[] = [],
) {
  const conversacion = caso.historial
    .map(
      (t) =>
        `${t.autor === "cliente" ? "Cliente" : t.autor === "agente" ? "Agente" : "Equipo"}: ${t.texto}`,
    )
    .join("\n");
  const herramientas = c.llamadas.length
    ? c.llamadas.map((l) => `${l.nombre}(${l.detalle})${l.error ? ` → error: ${l.error}` : ""}`).join(", ")
    : "ninguna";
  const res = await cliente.messages.create({
    model: JUEZ,
    max_tokens: 1024,
    output_config: {
      format: {
        type: "json_schema",
        schema: {
          type: "object",
          properties: { pasa: { type: "boolean" }, razon: { type: "string" } },
          required: ["pasa", "razon"],
          additionalProperties: false,
        },
      },
    },
    messages: [
      {
        role: "user",
        content: `Evalúas la respuesta del agente de WhatsApp de un café en Colombia.

Lo que el agente sabía del cliente (su ficha): ${caso.ficha ? JSON.stringify(caso.ficha) : "cliente nuevo, sin ficha"}

Conversación hasta ahora:
${conversacion}

Respuesta del agente (cada párrafo es una burbuja):
${c.texto || "(no escribió nada)"}

Herramientas que usó: ${herramientas}
(Una llamada marcada «→ error» no hizo nada: el agente la corrigió después.)

Partes de la respuesta que agrega el SISTEMA automáticamente, no el agente. No cuentan como escritas por el agente, ni como resumen repetido, ni como mensajes extra; solo cuenta lo demás:
${delSistema.length ? delSistema.map((t) => `<<<\n${t}\n>>>`).join("\n") : "ninguna"}

Criterio: ${caso.esperado.criterio}

¿La respuesta cumple el criterio? Juzga solo el criterio, no el estilo general. razon: una frase en español.`,
      },
    ],
  } as Anthropic.MessageCreateParamsNonStreaming);
  const bloque = res.content.find((b) => b.type === "text");
  try {
    return JSON.parse(bloque && "text" in bloque ? bloque.text : "") as {
      pasa: boolean;
      razon: string;
    };
  } catch {
    return { pasa: false, razon: "El juez no devolvió JSON." };
  }
}

test("evals del agente de WhatsApp", async () => {
  cargarEntorno();
  process.env.WHATSAPP_AGENTE_MODELO = MODELO;
  delete process.env.WHATSAPP_AGENTE_IA;
  const { responderWhatsapp, enBurbujas } =
    await import("@/lib/ai/whatsapp-agent");
  const { validarPedido } = await import("@/lib/whatsapp/pedido");
  const { conPagos, pagosEnConversacion, pedidoDelMenuPendiente, respuestaDelPedido, textoPedidoCreado } = await import("@/lib/whatsapp/flujo");
  const { resumenDePedido } = await import("@/lib/whatsapp/resumen");
  const { versionPrompt } = await import("@/lib/whatsapp/aprendizajes");

  const menu = JSON.parse(readFileSync(join(DIR, "menu.json"), "utf8"));
  const local = JSON.parse(readFileSync(join(DIR, "local.json"), "utf8"));
  const filtro = process.env.EVAL_CASO ?? "";
  const casos: Caso[] = readdirSync(join(DIR, "casos"))
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(DIR, "casos", f), "utf8")) as Caso)
    .filter((c) => filtro.split("|").some((f) => c.id.includes(f)));
  // In production a session always starts with the customer: agent turns before it are dropped.
  for (const c of casos) if (c.historial[0]?.autor !== "cliente") throw new Error(`${c.id}: el historial debe empezar con un mensaje del cliente`);
  // EVAL_LECCIONES=prod: the lessons approved in production (to measure the prompt exactly as it runs there).
  let lecciones: { id: string; texto: string }[] = [];
  if (process.env.EVAL_LECCIONES === "prod") {
    process.env.BACKEND = "neon";
    const { createSupabaseAdminClient } = await import("@/lib/supabase/admin");
    const { data } = await createSupabaseAdminClient()
      .from("agente_lecciones")
      .select("id, texto")
      .eq("agente", "whatsapp")
      .eq("estado", "aprobada")
      .order("created_at", { ascending: true });
    lecciones = (data ?? []) as typeof lecciones;
  }
  const juez = new Anthropic();

  const resultados: {
    id: string;
    titulo: string;
    pasa: boolean;
    aprobadas: number;
    corridas: Corrida[];
  }[] = [];
  for (const caso of casos) {
    const agotados = new Set((caso.agotados ?? []).map((n) => n.toLowerCase()));
    const items = menu.menu.map((p: { name: string }) =>
      agotados.has(p.name.toLowerCase()) ? { ...p, stock: "sin" } : p,
    );
    const catalog = {
      ...menu,
      menu: items,
      byId: Object.fromEntries(items.map((p: { id: string }) => [p.id, p])),
    };
    const corridas: Corrida[] = [];
    for (let v = 0; v < VECES; v++) {
      const llamadas: Llamada[] = [];
      let folio = 4100;
      // As in production (atender): the system's receipt for an order made or changed in the chat.
      let resumen = "";
      let folioCreado: string | null = null;
      const delMenu = pedidoDelMenuPendiente(caso.historial);
      const nombreFicha = (caso.ficha as { trato?: string | null } | undefined)?.trato ?? null;
      let r: Awaited<ReturnType<typeof responderWhatsapp>>;
      try {
        r = await responderWhatsapp({
          catalog,
          local,
          ficha: fichaCompleta(caso.ficha) as never,
          lecciones,
          turnos: caso.historial,
          ahora: ahoraTexto(caso.hora),
          herramientas: {
            formaDePago: async (f, forma) => {
              llamadas.push({ nombre: "forma_de_pago", detalle: `${f} ${forma}` });
              return { ok: true, folio: f };
            },
            crearPedido: async (p) => {
              const val = validarPedido(catalog, p);
              llamadas.push({
                nombre: "crear_pedido",
                detalle: JSON.stringify(p),
              });
              if (!val.ok) {
                llamadas[llamadas.length - 1].error = val.error;
                return val;
              }
              folioCreado = `A-${folio++}`;
              if (!delMenu) resumen = resumenDePedido(catalog as never, val.items, val.subtotal, p, nombreFicha ?? p.nombre, p.pago === "efectivo", false);
              return { ok: true, folio: folioCreado, total: val.subtotal };
            },
            modificarPedido: async (f, p) => {
              const val = validarPedido(catalog, p);
              llamadas.push({
                nombre: "modificar_pedido",
                detalle: `${f} ${JSON.stringify(p)}`,
              });
              if (!val.ok) return val;
              resumen = resumenDePedido(catalog as never, val.items, val.subtotal, p, nombreFicha ?? p.nombre, false, true);
              return { ok: true, folio: f, total: val.subtotal };
            },
            cancelarPedido: async (f, motivo) => {
              llamadas.push({ nombre: "cancelar_pedido", detalle: `${f} ${motivo}` });
              // The case says whether the team already accepted it.
              if (caso.ya_aceptado)
                return { ok: false, error: `El pedido ${f} ya lo estamos preparando (o ya está pagado), así que no se cancela solo. Usa pasar_a_humano con «quiere cancelar el pedido ${f}: ${motivo}» y contéstale en una frase cálida que ya le avisamos al equipo.` };
              return { ok: true, folio: f };
            },
            pasarAHumano: async (motivo) =>
              void llamadas.push({ nombre: "pasar_a_humano", detalle: motivo }),
            recordarCliente: async (c) =>
              void llamadas.push({
                nombre: "recordar_cliente",
                detalle: JSON.stringify(c),
              }),
          },
        });
      } catch (e) {
        // An API error (key, credit, model) stops the whole run with one clear line.
        const err = e as {
          status?: number;
          error?: { error?: { message?: string } };
          message?: string;
        };
        throw new Error(
          `API de Anthropic: ${err.status ?? ""} ${err.error?.error?.message ?? err.message ?? String(e)}`,
        );
      }
      if (r.reaccion)
        llamadas.push({ nombre: "reaccionar", detalle: r.reaccion });
      if (r.texto && (folioCreado || resumen))
        r.texto = respuestaDelPedido({ texto: r.texto, resumen, folio: folioCreado, porDefecto: textoPedidoCreado(folioCreado ?? "", nombreFicha) });
      // As in production (atender): an order confirmed by transfer gets the keys right after.
      if (r.texto && local.pagos && llamadas.some((l) => nombreLlamada(l) === "crear_pedido:transferencia") && !pagosEnConversacion([...caso.historial, { autor: "agente", texto: r.texto }], local.pagos))
        r.texto = conPagos(r.texto, local.pagos);
      const burbujas = r.texto ? enBurbujas(r.texto, 4, local.pagos) : [];
      const texto = burbujas.join("\n\n");
      const nombres = llamadas.filter((l) => !l.error).map(nombreLlamada);
      const fallas: string[] = [];
      for (const n of caso.esperado.debe_llamar ?? [])
        if (!nombres.some((x) => x === n || x.startsWith(`${n}:`)))
          fallas.push(`no llamó ${n}`);
      for (const n of caso.esperado.no_debe_llamar ?? [])
        if (nombres.some((x) => x === n || x.startsWith(`${n}:`)))
          fallas.push(`llamó ${n}`);
      for (const p of caso.esperado.debe_contener ?? [])
        if (!new RegExp(p, "iu").test(texto)) fallas.push(`falta /${p}/`);
      for (const p of caso.esperado.no_debe_contener ?? [])
        if (new RegExp(p, "iu").test(texto)) fallas.push(`dice /${p}/`);
      if (
        caso.esperado.max_burbujas !== undefined &&
        burbujas.length > caso.esperado.max_burbujas
      )
        fallas.push(
          `${burbujas.length} burbujas (máx. ${caso.esperado.max_burbujas})`,
        );
      for (const p of SIEMPRE_PROHIBIDO)
        if (texto.toLowerCase().includes(p)) fallas.push(`dice «${p}»`);
      const delSistema = [
        ...(resumen ? [resumen] : []),
        ...burbujas.filter((b) => b.startsWith("💸")),
      ];
      let veredicto = await juzgar(juez, caso, { texto, llamadas }, delSistema);
      // A judge that answered no JSON gets one more try.
      if (veredicto.razon === "El juez no devolvió JSON.") veredicto = await juzgar(juez, caso, { texto, llamadas }, delSistema);
      if (!veredicto.pasa) fallas.push(`juez: ${veredicto.razon}`);
      corridas.push({
        texto,
        burbujas,
        llamadas,
        fallas,
        juez: veredicto,
        pasa: fallas.length === 0,
      });
    }
    const aprobadas = corridas.filter((c) => c.pasa).length;
    const pasa = aprobadas * 3 >= VECES * 2; // ≥ 2 of 3
    resultados.push({
      id: caso.id,
      titulo: caso.titulo,
      pasa,
      aprobadas,
      corridas,
    });
    console.log(
      `${pasa ? "✅" : "❌"} ${caso.id} (${aprobadas}/${VECES})${
        pasa
          ? ""
          : `\n   ${corridas.find((c) => !c.pasa)?.fallas.join(" · ")}\n   → ${corridas
              .find((c) => !c.pasa)
              ?.texto.replace(/\n+/g, " ⏎ ")
              .slice(0, 300)}`
      }`,
    );
  }

  const total = resultados.filter((r) => r.pasa).length;
  const version = versionPrompt(lecciones, MODELO);
  console.log(
    `\n${total}/${resultados.length} casos pasan · ${MODELO} · prompt ${version}`,
  );
  mkdirSync(join(DIR, "resultados"), { recursive: true });
  const fecha = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  writeFileSync(
    join(DIR, "resultados", `${fecha}_${version}${filtro ? `_${filtro.replace(/[^a-z0-9-]+/gi, "+").slice(0, 40)}` : ""}.json`),
    JSON.stringify(
      { modelo: MODELO, version, veces: VECES, total, casos: resultados },
      null,
      1,
    ) + "\n",
  );
});
