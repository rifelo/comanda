import "server-only";
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { revalidatePath } from "next/cache";
import type { TurnoContext } from "@/lib/turno/server";
import { carpetaFotosPayo } from "@/lib/asistente/db";
import { piezaDe, nombrePaquete } from "@/lib/inventario/niveles";
import { PAGOS_RECEPCION, PAGO_RECEPCION } from "@/lib/compras/recepcion";
import { recibirCompra } from "@/lib/compras/recibir";
import { pesos } from "@/lib/pagos/barista";

/**
 * Payo's «Recibir pedidos» module: someone tells Payo an order arrived and
 * sends the invoice photo; Payo reads it, matches it to the order waiting to
 * arrive (or a supplier, for a purchase that had no order), asks how much was
 * paid and how, shows the summary and — only after a yes — receives it with
 * the same logic as the tablet (lib/compras/recibir).
 */
type Ctx = TurnoContext;
type Resultado = { content: string; is_error?: boolean };

export const REGLAS_RECEPCION = `

# Recibir pedidos de proveedores
Cualquier persona del equipo puede recibir aquí un pedido que llegó. Lo que se recibe suma al inventario, actualiza el costo de las recetas y, si se pagó con plata del cajón, queda la salida de caja.
1. Cuando digan que llegó un pedido, pide las fotos si no las mandaron: **la factura** y **lo que llegó** (dos fotos; si mandan una sola, pide la otra).
2. Llama pedidos_por_llegar y busca el del proveedor. Si no hay pedido de ese proveedor, dilo y ofrece registrarlo como compra nueva (con buscar_proveedor para su id).
3. Lee la factura de la foto TÚ MISMO: cada renglón con su cantidad y su valor total, y el TOTAL de la factura. Empareja cada renglón con una línea del pedido; lo que no esté en el pedido búscalo con buscar_insumos. Si no existe en el inventario va como línea con nombre libre: queda en la compra con su valor, pero NO suma al inventario (dilo así; el dueño lo enlaza o lo crea después en Compras). Nunca inventes cantidades ni precios: si algo no se lee, pregúntalo.
4. Las cantidades van en lo que dice cada línea («pieza»: bolsas, paquetes, botellas…). Si la factura trae paquetes y el inventario cuenta unidades sueltas, conviértelo y dilo.
5. Pregunta SIEMPRE cómo se pagó (efectivo de la caja, transferencia, ya lo pagó el dueño, o queda debiendo) y **cuánto se pagó**. Si pagaron menos que el total, el resto queda debiendo. «Efectivo de la caja» solo si la plata salió del cajón.
6. Antes de recibir, muestra un resumen corto: proveedor y n.º de pedido, cada línea (llegó · valor), diferencias con lo pedido, total de la factura, cómo y cuánto se pagó, y cuánto queda debiendo. Pregunta «¿Lo recibo así?». Llama recibir_pedido solo cuando la persona diga que sí en su siguiente mensaje.
7. Después confirma en una o dos líneas: n.º de pedido, la salida de caja si hubo y lo que queda debiendo.
Las rutas de las fotos vienen en el mensaje como «foto 1: …»; úsalas tal cual en recibir_pedido (foto_factura y foto_recibido).`;

export const TOOLS_RECEPCION: Anthropic.Beta.BetaTool[] = [
  {
    name: "pedidos_por_llegar",
    description: "Pedidos a proveedores que están por llegar (solicitados y no recibidos): n.º, proveedor, fecha esperada, lo que ya pagó el dueño y cada línea (item_id, insumo, cantidad pedida, en qué se cuenta). Úsala cuando digan que llegó un pedido.",
    strict: true,
    input_schema: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
  {
    name: "buscar_insumos",
    description: "Busca insumos del inventario por nombre (para emparejar un renglón de la factura que no está en el pedido). Devuelve insumo_id, nombre, unidad, en qué se cuenta (pieza) y último costo.",
    strict: true,
    input_schema: {
      type: "object",
      properties: { texto: { type: "string", description: "Parte del nombre, p. ej. «leche», «vaso 12»." } },
      required: ["texto"],
      additionalProperties: false,
    },
  },
  {
    name: "buscar_proveedor",
    description: "Busca proveedores por nombre. Úsala solo para registrar una compra que no tenía pedido.",
    strict: true,
    input_schema: {
      type: "object",
      properties: { texto: { type: "string" } },
      required: ["texto"],
      additionalProperties: false,
    },
  },
  {
    name: "recibir_pedido",
    description:
      "Recibe un pedido (o registra y recibe una compra sin pedido): suma al inventario, guarda las fotos y el total de la factura, y registra el pago. SOLO después de mostrar el resumen y de que la persona diga que sí. Las líneas del pedido que no mandes quedan como «no llegó».",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        compra_id: { type: ["string", "null"], description: "id del pedido (de pedidos_por_llegar); null para una compra sin pedido." },
        proveedor_id: { type: ["string", "null"], description: "id del proveedor (de buscar_proveedor) cuando compra_id es null." },
        lineas: {
          type: "array",
          items: {
            type: "object",
            properties: {
              item_id: { type: ["string", "null"], description: "item_id de la línea del pedido; null si es algo que no estaba en el pedido." },
              insumo_id: { type: ["string", "null"], description: "insumo_id (de buscar_insumos) para algo que no estaba en el pedido; null si es una línea del pedido o no existe en inventario." },
              nombre: { type: ["string", "null"], description: "Nombre del renglón cuando no existe en inventario." },
              recibida: { type: "number", description: "Cuánto llegó, en lo que dice la línea (piezas o unidad)." },
              costo: { type: ["integer", "null"], description: "Valor total del renglón en la factura (COP), o null si no se ve." },
            },
            required: ["item_id", "insumo_id", "nombre", "recibida", "costo"],
            additionalProperties: false,
          },
        },
        foto_factura: { type: "string", description: "Ruta de la foto de la factura." },
        foto_recibido: { type: "string", description: "Ruta de la foto de lo que llegó." },
        factura_total: { type: "integer", description: "Total de la factura en COP." },
        pago: { type: "string", enum: [...PAGOS_RECEPCION], description: "efectivo_caja = salió del cajón; transferencia; dueno = ya lo había pagado el dueño; pendiente = queda debiendo." },
        monto_pagado: { type: ["integer", "null"], description: "Cuánto se pagó ahora (COP). null = todo lo que se debía. 0 o menos que el total = el resto queda debiendo." },
        nota: { type: ["string", "null"], description: "Novedad corta (faltó algo, llegó dañado…)." },
      },
      required: ["compra_id", "proveedor_id", "lineas", "foto_factura", "foto_recibido", "factura_total", "pago", "monto_pagado", "nota"],
      additionalProperties: false,
    },
  },
];

export const ACCIONES_RECEPCION = ["recibir_pedido"];

const one = <T,>(v: unknown) => (Array.isArray(v) ? v[0] : v) as T | null;
type Ing = { id: string; name: string; unit: string; pack_qty: number | null; pieza_qty: number | null; pack_label: string | null; cost_cop: number | null };
const enQue = (i: Ing | null) => {
  if (!i) return "und";
  const p = piezaDe({ unit: i.unit, pack_qty: i.pack_qty, pieza_qty: i.pieza_qty });
  return p ? `${nombrePaquete(i)} de ${p} ${i.unit}` : i.unit;
};
const sinTildes = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export async function ejecutarRecepcion(ctx: Ctx, nombre: string, input: unknown): Promise<Resultado | null> {
  const err = (content: string) => ({ content, is_error: true });
  const db = ctx.admin;
  const org = ctx.organizationId;
  switch (nombre) {
    case "pedidos_por_llegar": {
      const { data } = await db
        .from("compras")
        .select("id, folio, entrega_esperada, pedido_at, proveedor:proveedores(id, name), compra_pagos(monto_cop), compra_items(id, nombre, qty_pedida, ingrediente:ingredientes(id, name, unit, pack_qty, pieza_qty, pack_label, cost_cop))")
        .eq("organization_id", org)
        .eq("status", "pedido")
        .order("pedido_at", { ascending: false })
        .limit(15);
      if (!data?.length) return { content: "No hay pedidos por llegar." };
      return {
        content: data
          .map((c) => {
            const prov = one<{ id: string; name: string }>(c.proveedor);
            const pagado = ((c.compra_pagos ?? []) as Array<{ monto_cop: number }>).reduce((a, p) => a + Number(p.monto_cop), 0);
            const lineas = ((c.compra_items ?? []) as Array<{ id: string; nombre: string | null; qty_pedida: number; ingrediente: unknown }>).map((it) => {
              const ing = one<Ing>(it.ingrediente);
              const p = ing ? piezaDe({ unit: ing.unit, pack_qty: ing.pack_qty, pieza_qty: ing.pieza_qty }) : null;
              const pedida = p ? Math.round((Number(it.qty_pedida) / p) * 100) / 100 : Number(it.qty_pedida);
              return `  - item_id ${it.id} · ${ing?.name ?? it.nombre} · pedido ${pedida} · se cuenta en ${enQue(ing)}${ing?.cost_cop ? ` · último costo ${pesos(Number(ing.cost_cop) * (p ?? 1))} por ${p ? nombrePaquete(ing) : ing.unit}` : ""}`;
            });
            return `Pedido n.º ${c.folio} (compra_id ${c.id}) · ${prov?.name ?? "sin proveedor"} (proveedor_id ${prov?.id ?? "—"}) · esperado ${c.entrega_esperada ?? "—"}${pagado ? ` · el dueño ya pagó ${pesos(pagado)}` : ""}\n${lineas.join("\n")}`;
          })
          .join("\n\n"),
      };
    }
    case "buscar_insumos": {
      const t = z.object({ texto: z.string().trim().min(2).max(60) }).safeParse(input);
      if (!t.success) return err("Escribe al menos 2 letras.");
      const { data } = await db.from("ingredientes").select("id, name, unit, pack_qty, pieza_qty, pack_label, cost_cop, archived").eq("organization_id", org).eq("archived", false).limit(800);
      const q = sinTildes(t.data.texto).split(/\s+/);
      const hits = ((data ?? []) as Ing[]).filter((i) => q.every((w) => sinTildes(i.name).includes(w))).slice(0, 12);
      if (!hits.length) return { content: `No hay insumos con «${t.data.texto}». Si no existe en inventario, mándalo como línea con nombre libre.` };
      return { content: hits.map((i) => `- insumo_id ${i.id} · ${i.name} · se cuenta en ${enQue(i)}${i.cost_cop ? ` · último costo ${pesos(Number(i.cost_cop))}/${i.unit}` : ""}`).join("\n") };
    }
    case "buscar_proveedor": {
      const t = z.object({ texto: z.string().trim().min(2).max(60) }).safeParse(input);
      if (!t.success) return err("Escribe al menos 2 letras.");
      const { data } = await db.from("proveedores").select("id, name").eq("organization_id", org).order("name");
      const q = sinTildes(t.data.texto);
      const hits = (data ?? []).filter((p) => sinTildes(p.name as string).includes(q)).slice(0, 8);
      if (!hits.length) return { content: `No hay un proveedor «${t.data.texto}». El dueño lo crea en Inventario › Proveedores; mientras tanto recíbelo en la tablet o pídele que lo cree.` };
      return { content: hits.map((p) => `- proveedor_id ${p.id} · ${p.name}`).join("\n") };
    }
    case "recibir_pedido": {
      const s = z
        .object({
          compra_id: z.string().uuid().nullable(),
          proveedor_id: z.string().uuid().nullable(),
          lineas: z.array(z.object({ item_id: z.string().uuid().nullable(), insumo_id: z.string().uuid().nullable(), nombre: z.string().nullable(), recibida: z.number(), costo: z.number().int().nullable() })),
          foto_factura: z.string(),
          foto_recibido: z.string(),
          factura_total: z.number().int(),
          pago: z.enum(PAGOS_RECEPCION),
          monto_pagado: z.number().int().nullable(),
          nota: z.string().nullable(),
        })
        .safeParse(input);
      if (!s.success) return err("Datos incompletos para recibir el pedido.");
      const d = s.data;
      if (d.factura_total <= 0) return err("Falta el total de la factura.");
      if (!d.lineas.length) return err("Falta lo que llegó.");
      const r = await recibirCompra(
        ctx,
        {
          compraId: d.compra_id ?? undefined,
          proveedorId: d.compra_id ? undefined : (d.proveedor_id ?? undefined),
          lineas: d.lineas.map((l) => ({ itemId: l.item_id ?? undefined, ingredienteId: l.item_id ? undefined : (l.insumo_id ?? undefined), nombre: l.item_id || l.insumo_id ? undefined : (l.nombre?.trim().slice(0, 120) || undefined), recibida: Math.max(0, l.recibida), costo: l.costo != null && l.costo > 0 ? l.costo : null })),
          fotoRecibido: d.foto_recibido,
          fotoFactura: d.foto_factura,
          facturaTotal: d.factura_total,
          pago: d.pago,
          montoPagado: d.monto_pagado ?? undefined,
          nota: d.nota?.trim().slice(0, 300) || undefined,
        },
        { origen: "payo", fotoPrefijos: [carpetaFotosPayo(ctx)] },
      );
      if (!r.ok) return err(r.error);
      const sueltas = d.lineas.filter((l) => !l.item_id && !l.insumo_id && l.nombre).map((l) => l.nombre!.trim());
      for (const p of ["/turno/pedidos", "/turno/caja", "/inventario/pedidos", "/caja"]) revalidatePath(p);
      revalidatePath("/inventario", "layout");
      return {
        content: `Recibido el pedido n.º ${r.folio}${r.proveedor ? ` de ${r.proveedor}` : ""} (${r.lineas} líneas). Pago: ${PAGO_RECEPCION[d.pago].label}${r.pagado ? ` ${pesos(r.pagado)}` : ""}${r.salida ? ` · salida de caja ${pesos(r.salida)}` : ""}${r.debe ? ` · queda debiendo ${pesos(r.debe)}` : " · no queda debiendo"}.${sueltas.length ? ` Sin insumo en inventario (quedan en la compra, NO suman al inventario; el dueño los enlaza en Compras): ${sueltas.join(", ")}.` : ""}`,
      };
    }
    default:
      return null;
  }
}

/** The user's photos, as the model sees them: the images plus their paths for the tools. */
export async function contenidoConFotos(ctx: Ctx, texto: string, rutas: string[], conImagenes: boolean): Promise<Anthropic.Beta.BetaContentBlockParam[] | string> {
  if (!rutas.length) return texto;
  const lista = rutas.map((r, i) => `foto ${i + 1}: ${r}`).join("\n");
  const bloques: Anthropic.Beta.BetaContentBlockParam[] = [];
  if (conImagenes) {
    const { data } = await ctx.admin.storage.from("compras-fotos").createSignedUrls(rutas, 15 * 60);
    for (const f of data ?? []) if (f.signedUrl) bloques.push({ type: "image", source: { type: "url", url: f.signedUrl } });
  }
  bloques.push({ type: "text", text: `${texto}\n\n(Fotos adjuntas${conImagenes ? "" : ", ya vistas antes"}:\n${lista})` });
  return bloques;
}
