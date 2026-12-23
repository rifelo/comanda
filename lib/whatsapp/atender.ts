import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getPosCatalog } from "@/lib/pos/catalog";
import { syncOrderConsumption } from "@/lib/pos/stock";
import { extraerContexto } from "@/lib/ai/whatsapp-contexto";
import { enBurbujas, redactarAviso, responderWhatsapp, type CambiosFicha, type FichaCliente, type Turno } from "@/lib/ai/whatsapp-agent";
import { enlaceVincular, resumenMiPayoPorTelefono, textoMiPayoParaAgente } from "@/lib/clientes/mi-payo-whatsapp";
import { descargarMedia, enviarReaccion, enviarTexto, marcarLeidoEscribiendo, type Eco, type Entrante, type EstadoEntrega } from "./cloud-api";
import { cambiarPagoWhatsapp, cancelarPedidoWhatsapp, guardarPedidoWhatsapp, modificarPedidoWhatsapp, validarPedido } from "./pedido";
import { resumenDePedido } from "./resumen";
import { atiendeA } from "./probadores";
import { chatComoTexto, ESPERA_LIMITE_MS, limpiarCampo, esLimitePorNumero, inicioDiaBogota, ultimaSesion } from "./sesion";
import { versionPrompt, type Leccion } from "./aprendizajes";
import { agradece, conPagos, esPedidoDelMenu, pedidoDelMenuPendiente, respuestaDelPedido, esperaRafagaMs, ESTADO_WA_TEXTO, pagosEnConversacion, pesosCop, pideConfirmacion, pidePagos, textoDesdeRespuesta, textoPedidoCreado, textoRecordarConfirmacion, conPreguntaFinal, esSoloAdjunto, PEDIDO_A_PROVEEDOR } from "./flujo";
import { codigoEnMensaje } from "@/lib/compras/compras";
import type { WaEstado } from "@/lib/pos/types";
import { enlazarClaves, entregaDeSiempre, esTelefono, habitosDePedidos, lugarDeOrden, nombreDeSiempre, pedidoDeSiempre, telefonoDe, usuario, type ClavesCliente, type FilaClaves } from "./ficha";

/**
 * What happens to a webhook once Meta's signature checked out.
 *
 * `registrar` runs inside the request: it stores every message once (Meta
 * retries, `wa_message_id` is unique) and returns the customer messages that
 * still need an answer. `responder` runs after the 200 went back: it waits for
 * the customer to finish a burst (esperaRafagaMs) so they get one answer, then
 * lets the agent reply — unless someone from the team is already in the chat.
 */
/**
 * The team wrote from the phone: the agent steps back this long, counted again
 * from each team message (owner, 14-dic: 2 h left customers unanswered after
 * the team replied once).
 */
const PAUSA_EQUIPO_MS = 5 * 60 * 1000;
/** Handed over to a person: the agent stays out as long as when the team writes. */
const PAUSA_HUMANO_MS = PAUSA_EQUIPO_MS;
/**
 * A customer who writes during the pause is answered when it ends, if the team
 * didn't write again — waiting at most this long, so the run fits the
 * function's 300 s. Written within the first minute after the team, the team
 * is in the chat: it's theirs.
 */
const ESPERA_FIN_PAUSA_MAX_MS = 230_000;
/** Chat the agent re-reads; older context lives in the client file instead. */
const HISTORIAL_HORAS = 8;
const HISTORIAL_MAX = 40;

type Numero = {
  phone_number_id: string;
  organization_id: string;
  restaurant_id: string;
  direccion: string | null;
  horario: string | null;
  domicilios: string | null;
  pagos: string | null;
  agente_activo: boolean;
};

const db = () => createSupabaseAdminClient();

async function numero(phoneNumberId: string): Promise<Numero | null> {
  const { data, error } = await db()
    .from("whatsapp_numeros")
    .select("phone_number_id, organization_id, restaurant_id, direccion, horario, domicilios, pagos, agente_activo")
    .eq("phone_number_id", phoneNumberId)
    .maybeSingle();
  if (error) console.error("[whatsapp] numero:", error);
  return (data as Numero | null) ?? null;
}

async function conversacion(
  n: Numero,
  waId: string,
  nombre: string | null,
  entrante: Date | null,
  ids: { userId?: string | null; username?: string | null } = {},
): Promise<string | null> {
  const { data, error } = await db()
    .from("whatsapp_conversaciones")
    .upsert(
      {
        organization_id: n.organization_id,
        phone_number_id: n.phone_number_id,
        wa_id: waId,
        ...(nombre ? { nombre } : {}),
        ...(ids.userId ? { user_id: ids.userId } : {}),
        ...(ids.username ? { username: ids.username } : {}),
        ...(entrante ? { ultimo_entrante_at: entrante.toISOString() } : {}),
      },
      { onConflict: "phone_number_id,wa_id" },
    )
    .select("id")
    .single();
  if (error) console.error("[whatsapp] conversacion:", error);
  return (data?.id as string | undefined) ?? null;
}

/** Insert once; false when Meta already delivered this message. */
async function guardarMensaje(row: {
  organization_id: string;
  conversacion_id: string;
  wa_message_id: string | null;
  autor: Turno["autor"];
  texto: string;
  orden_id?: string | null;
  estado?: EstadoEntrega["estado"];
  error?: string;
  estado_at?: string;
  prompt_version?: string;
}): Promise<boolean> {
  const { error } = await db().from("whatsapp_mensajes").insert(row);
  if (error?.code === "23505") return false;
  if (error) {
    console.error("[whatsapp] mensaje:", error);
    return false;
  }
  return true;
}

const textoCliente = (e: Entrante) => {
  if (e.tipo === "reaction") return `${SENAL_REACCION} ${e.reaccion ?? ""} a nuestro mensaje]`;
  if (e.tipo === "sticker") return SENAL_STICKER;
  if (e.tipo === "image" || e.tipo === "document") {
    const que = e.tipo === "image" ? "una imagen" : "un archivo";
    return `[El cliente envió ${que}${e.texto ? ` con el texto «${e.texto}»` : ""}. El equipo la ve en el POS; tú no la puedes ver. Si parece un comprobante de pago, dile que ya lo recibimos y que lo estamos verificando; si no, pregúntale con naturalidad qué necesita.]`;
  }
  if (e.texto) return e.texto;
  if (e.tipo === "audio" || e.tipo === "video") {
    return `[El cliente envió ${e.tipo === "audio" ? "un audio" : "un video"} que no puedes ver: contesta «Ok entendido, ya lo revisamos» y usa pasar_a_humano para que alguien del equipo lo revise.]`;
  }
  // An edited message, a poll, a view-once… (Meta sends «unsupported»): 8 chats
  // handed to the team and paused for nothing, 7–14 dic. Keep talking.
  return MENSAJE_NO_VISIBLE;
};

/** What the agent reads for a message WhatsApp doesn't show (usually an edit). */
export const MENSAJE_NO_VISIBLE =
  "[El cliente editó o envió un mensaje que no puedes ver (casi siempre es un mensaje corregido). No lo pases al equipo: si con lo demás de la conversación ya sabes qué necesita, sigue normal sin mencionarlo; si te falta algo, pídele con naturalidad que te lo escriba otra vez.]";

/** Exported for tests: what gets stored (and the agent reads) for each kind of message. */
export const textoDeEntrante = (e: Entrante) => textoCliente(e);

/**
 * Reactions and stickers are signals, not messages: they are kept in the
 * chat for context but never get a reply, and never count as the customer's
 * «last message» (a ❤️ right after a question must not swallow its answer).
 */
const SENAL_REACCION = "[Reaccionó con";
const SENAL_STICKER = "[Sticker]";
export const esSoloSenal = (texto: string) => texto.startsWith(SENAL_REACCION) || texto === SENAL_STICKER;

/** Media to download after the webhook answered (the link lasts minutes). */
export type MedioPendiente = { organizationId: string; messageId: string; media: NonNullable<Entrante["media"]> };

export interface Pendiente {
  phoneNumberId: string;
  waId: string;
  conversacionId: string;
  messageId: string;
}

export async function registrar(entrantes: Entrante[], ecos: Eco[]): Promise<{ pendientes: Pendiente[]; medios: MedioPendiente[] }> {
  const pendientes: Pendiente[] = [];
  const medios: MedioPendiente[] = [];
  for (const e of entrantes) {
    const n = await numero(e.phoneNumberId);
    if (!n) {
      console.warn("[whatsapp] número sin configurar:", e.phoneNumberId);
      continue;
    }
    const convId = await conversacion(n, e.waId, e.nombre, e.at, { userId: e.userId, username: e.username });
    if (!convId) continue;
    // A removed reaction carries no emoji: nothing to keep.
    if (e.tipo === "reaction" && !e.reaccion) continue;
    const texto = textoCliente(e);
    const nuevo = await guardarMensaje({
      organization_id: n.organization_id,
      conversacion_id: convId,
      wa_message_id: e.messageId,
      autor: "cliente",
      texto,
    });
    if (!nuevo) continue;
    if (e.media && e.tipo !== "sticker") medios.push({ organizationId: n.organization_id, messageId: e.messageId, media: e.media });
    if (!["text", "image", "document", "audio", "video", "sticker", "reaction", "location", "contacts", "button", "interactive"].includes(e.tipo)) {
      console.info("[whatsapp] tipo de mensaje no visible:", e.tipo, e.waId);
    }
    // A sticker gets a ❤️, like a person would (owner, 14-dic); it never gets a text reply.
    if (e.tipo === "sticker" && atiendeA(n.agente_activo, e.waId) && !(await esProveedor(n.organization_id, e.waId, convId))) {
      await enviarReaccion(e.phoneNumberId, e.waId, e.messageId, "❤️").catch((err) => console.warn("[whatsapp] reacción sticker:", err));
    }
    if (!esSoloSenal(texto)) pendientes.push({ phoneNumberId: e.phoneNumberId, waId: e.waId, conversacionId: convId, messageId: e.messageId });
  }
  for (const e of ecos) {
    const n = await numero(e.phoneNumberId);
    if (!n) continue;
    const convId = await conversacion(n, e.waId, null, null);
    if (!convId) continue;
    const nuevo = await guardarMensaje({
      organization_id: n.organization_id,
      conversacion_id: convId,
      wa_message_id: e.messageId,
      autor: "equipo",
      texto: e.texto ?? "[mensaje del equipo]",
    });
    if (nuevo) {
      await db()
        .from("whatsapp_conversaciones")
        .update({ agente_pausado_hasta: new Date(Date.now() + PAUSA_EQUIPO_MS).toISOString() })
        .eq("id", convId);
      await vincularPedido(n.organization_id, convId, e.messageId, e.texto, e.at);
    }
  }
  return { pendientes, medios };
}

/**
 * An order to a supplier sent from the café's WhatsApp Business app: its
 * code ties the echo to the order, which is then «enviado» with the message
 * and the conversation (the chat from here on is its evidence). Only the
 * first send counts; a resend keeps the original.
 */
async function vincularPedido(orgId: string, convId: string, messageId: string, texto: string | null, at: Date): Promise<void> {
  const codigo = codigoEnMensaje(texto);
  if (!codigo) return;
  const { data, error } = await db()
    .from("compras")
    .update({ wa_enviado_at: at.toISOString(), wa_mensaje_id: messageId, wa_conversacion_id: convId })
    .eq("organization_id", orgId)
    .eq("wa_codigo", codigo)
    .is("wa_enviado_at", null)
    .in("status", ["borrador", "pedido"])
    .select("folio");
  if (error) console.warn("[whatsapp] pedido a proveedor:", codigo, error);
  else if (data?.length) console.info("[whatsapp] pedido enviado por WhatsApp:", codigo, "n.º", data[0].folio);
}

/** Pause between bubbles, like someone typing: longer for longer messages. */
const pausaEscribiendo = (texto: string) => Math.min(5_000, 1_500 + texto.length * 30);
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

const CAMPOS_FICHA = "id, wa_id, user_id, username, trato, habitual, entrega, pago, preferencias, notas, contexto_hasta, reciente, reciente_at";
type FilaFicha = FilaClaves & { id: string; contexto_hasta?: string | null; reciente?: string | null; reciente_at?: string | null } & Partial<Record<keyof CambiosFicha, string | null>>;

/**
 * Their file by phone, then by business-scoped id, then by @username (one
 * the owner may have pre-loaded); the keys it lacks are filled in on the way.
 */
async function buscarFicha(orgId: string, c: ClavesCliente): Promise<FilaFicha | null> {
  const base = () => db().from("whatsapp_clientes").select(CAMPOS_FICHA).eq("organization_id", orgId);
  let fila = ((await base().eq("wa_id", c.waId).maybeSingle()).data as FilaFicha | null) ?? null;
  if (!fila && c.userId) fila = ((await base().eq("user_id", c.userId).maybeSingle()).data as FilaFicha | null) ?? null;
  const u = usuario(c.username);
  if (!fila && u) fila = ((await base().ilike("username", u.replace(/[\\%_]/g, (x) => `\\${x}`)).maybeSingle()).data as FilaFicha | null) ?? null;
  if (!fila) return null;
  const cambios = enlazarClaves(fila, c);
  if (Object.keys(cambios).length) {
    const { error } = await db().from("whatsapp_clientes").update({ ...cambios, updated_at: new Date().toISOString() }).eq("id", fila.id);
    if (error) console.error("[whatsapp] enlazar ficha:", error);
    else Object.assign(fila, cambios);
  }
  return fila;
}

/** How far back an unread chat is still worth reading into the file. */
const CONTEXTO_MAX_DIAS = 7;
/** The customer is waiting: past this, answer with the file as it is. */
const CONTEXTO_ESPERA_MS = 5_000;

/**
 * Keeps the client file up to date with chats the agent never processed: an
 * earlier session today (Laura ordered at 7:40 with the team and came back at
 * 13:58), or one the team handled by hand. Reads what came after the file's
 * `contexto_hasta` and before `hasta` (the start of the chat being answered),
 * and saves where they receive, how they pay, preferences and what they last
 * ordered. Cheap model, only when there is something new from the customer.
 */
export async function ponerFichaAlDia(orgId: string, conversacionId: string, c: ClavesCliente, hasta: Date): Promise<boolean> {
  const fila = await buscarFicha(orgId, c);
  const limite = Date.now() - CONTEXTO_MAX_DIAS * 24 * 3600_000;
  const desde = new Date(Math.max(limite, fila?.contexto_hasta ? new Date(fila.contexto_hasta).getTime() : 0));
  if (desde >= hasta) return false;
  const { data } = await db()
    .from("whatsapp_mensajes")
    .select("autor, texto, created_at")
    .eq("conversacion_id", conversacionId)
    .gt("created_at", desde.toISOString())
    .lt("created_at", hasta.toISOString())
    .order("created_at", { ascending: false })
    .limit(80);
  const mensajes = ((data ?? []) as { autor: Turno["autor"]; texto: string; created_at: string }[])
    .reverse()
    .map((m) => ({ ...m, at: new Date(m.created_at) }));
  if (!mensajes.some((m) => m.autor === "cliente" && !esSoloSenal(m.texto))) return false;
  const ultimo = mensajes[mensajes.length - 1];
  const extraido = await Promise.race([
    extraerContexto({
      ficha: {
        nombre: null,
        trato: fila?.trato ?? null,
        entrega: fila?.entrega ?? null,
        pago: fila?.pago ?? null,
        preferencias: fila?.preferencias ?? null,
        notas: fila?.notas ?? null,
        reciente: fila?.reciente ?? null,
      },
      conversacion: chatComoTexto(mensajes),
      ahora: ahoraYopal(),
    }).catch((e) => {
      console.error("[whatsapp] contexto:", e);
      return null;
    }),
    new Promise<null>((r) => setTimeout(() => r(null), CONTEXTO_ESPERA_MS)),
  ]);
  if (!extraido) return false;
  const cambios: Record<string, string | null> = { contexto_hasta: ultimo.created_at, updated_at: new Date().toISOString() };
  for (const k of ["entrega", "pago", "preferencias", "trato", "notas"] as const) {
    const v = limpiarCampo(extraido[k]);
    if (v) cambios[k] = v.slice(0, 500);
  }
  const reciente = limpiarCampo(extraido.reciente);
  if (reciente) {
    cambios.reciente = reciente.slice(0, 600);
    cambios.reciente_at = ultimo.created_at;
  }
  // Nothing learned about someone without a file (a supplier, an ad): no file for them.
  if (!fila && Object.keys(cambios).length === 2) return false;
  if (fila) {
    const { error } = await db().from("whatsapp_clientes").update(cambios).eq("id", fila.id);
    if (error) console.error("[whatsapp] contexto ficha:", error);
    return !error;
  }
  const { error } = await db()
    .from("whatsapp_clientes")
    .insert({
      organization_id: orgId,
      wa_id: c.waId,
      user_id: c.userId ?? (esTelefono(c.waId) ? null : c.waId),
      username: usuario(c.username),
      ...cambios,
    });
  if (error) console.error("[whatsapp] contexto ficha nueva:", error);
  return !error;
}

/** The customer's file plus their latest WhatsApp orders, in words. */
export async function cargarFicha(
  orgId: string,
  c: ClavesCliente,
  perfil: string | null,
  grupos: Record<string, { name: string }>,
): Promise<{ ficha: FichaCliente; filaId: string | null }> {
  const f = await buscarFicha(orgId, c);
  const tel = telefonoDe(c, f);
  // An order is stored under the id the chat had: the phone, or WhatsApp's own id («CO.119…»).
  const numeros = [...new Set([tel, c.waId, c.userId, f?.user_id].filter((x): x is string => !!x))];
  const { data: ords } = numeros.length
    ? await db()
        .from("ordenes")
        .select("folio, status, wa_estado, total_cop, domicilio_cop, created_at, order_type, se_lo_llevamos, delivery_address, telefono_recibe, customer_name, orden_items(name, qty, mods)")
        .eq("organization_id", orgId)
        .in("customer_phone", numeros)
        .neq("status", "cancelada")
        .order("created_at", { ascending: false })
        .limit(10)
    : { data: [] };
  type Orden = {
    folio: string;
    status: string;
    wa_estado: string | null;
    created_at: string;
    order_type: string;
    se_lo_llevamos: boolean | null;
    delivery_address: string | null;
    telefono_recibe: string | null;
    customer_name: string | null;
    total_cop: number | null;
    domicilio_cop: number | null;
    orden_items: { name: string; qty: number; mods: Record<string, string | string[]> | null }[];
  };
  const ordenes = (ords ?? []) as Orden[];
  // Last 10 orders feed the repeated choices; only the last 3 are listed.
  const habitos = habitosDePedidos(
    ordenes.flatMap((o) => (o.orden_items ?? []).map((i) => ({ producto: i.name, mods: i.mods ?? {} }))),
    grupos,
  );
  const pedidos = ordenes.slice(0, 3).map((o) => {
    const dia = new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(o.created_at));
    const items = (o.orden_items ?? []).map((i) => `${i.qty} ${i.name}`).join(", ");
    const estado = o.wa_estado ? ESTADO_WA_TEXTO[o.wa_estado as WaEstado] ?? o.status : o.status;
    const valor = o.total_cop != null ? ` · ${pesosCop(o.total_cop)}${o.domicilio_cop ? ` + domicilio ${pesosCop(o.domicilio_cop)}` : ""}` : "";
    const lugar = lugarDeOrden(o);
    return `${o.folio} · ${dia} · ${estado}: ${items}${valor}${lugar ? ` (${lugar})` : ""}`;
  });
  return {
    filaId: f?.id ?? null,
    ficha: {
      perfil,
      nombre: nombreDeSiempre(ordenes),
      trato: f?.trato ?? null,
      // From what they really order, not a note saved after one order.
      habitual: pedidoDeSiempre(ordenes.map((o) => (o.orden_items ?? []).map((i) => i.name))),
      // Also from their orders: the agent often never saved it (Aleja, 30-nov).
      entrega: entregaDeSiempre(ordenes, f?.entrega ?? null),
      pago: f?.pago ?? null,
      preferencias: f?.preferencias ?? null,
      notas: f?.notas ?? null,
      reciente: f?.reciente ?? null,
      habitos,
      pedidos,
    },
  };
}

/**
 * A number on the café's Proveedores list (their WhatsApp), or a chat where we
 * sent a purchase order (Compras › «Pedir por WhatsApp»): a supplier whose
 * number isn't on the list yet (Acttua answered «Siii disponibles» on 30-nov
 * and the agent told her we were closed).
 */
async function esProveedor(orgId: string, waId: string, conversacionId: string): Promise<boolean> {
  const { data: compra } = await db()
    .from("whatsapp_mensajes")
    .select("id")
    .eq("conversacion_id", conversacionId)
    .eq("autor", "equipo")
    .ilike("texto", `%${PEDIDO_A_PROVEEDOR}%`)
    .gte("created_at", new Date(Date.now() - 45 * 24 * 60 * 60 * 1000).toISOString())
    .limit(1);
  if (compra?.length) return true;
  // Since 22-dic the order carries a code and the echo links it to this chat.
  const { data: conPedido } = await db().from("compras").select("id").eq("organization_id", orgId).eq("wa_conversacion_id", conversacionId).limit(1);
  if (conPedido?.length) return true;
  if (!esTelefono(waId)) return false;
  const { data, error } = await db()
    .from("proveedores")
    .select("id")
    .eq("organization_id", orgId)
    .eq("whatsapp", waId)
    .eq("archived", false)
    .limit(1);
  if (error) console.warn("[whatsapp] proveedores:", error);
  return !!data?.length;
}

/** One entry per non-empty line (settings text fields). */
const lineas = (t: string | null | undefined) => (t ?? "").split("\n").map((l) => l.trim()).filter(Boolean);

const ahoraYopal = () =>
  new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", dateStyle: "full", timeStyle: "short" }).format(new Date());

export async function responder(p: Pendiente): Promise<void> {
  // Checked before the read receipt: a customer the agent won't answer must
  // not see "escribiendo…".
  const antes = await numero(p.phoneNumberId);
  if (!antes || !atiendeA(antes.agente_activo, p.waId)) return;
  // Suppliers write to the same number: those on the Proveedores list are
  // left to the team (no read receipt, no reply).
  if (await esProveedor(antes.organization_id, p.waId, p.conversacionId)) return;
  await marcarLeidoEscribiendo(p.phoneNumberId, p.messageId);
  // What doesn't depend on the chat (menu, café, lessons) loads while we wait
  // for the customer to finish typing, so it costs no extra time.
  const cargarPrevio = () => Promise.all([
    db().from("organizations").select("name, instagram, puntos_cercanos").eq("id", antes.organization_id).single().then(async ({ data: org }) => {
      const orgName = ((org?.name as string | undefined) ?? "").replace(/'s org$/, "") || "el café";
      const catalog = await getPosCatalog({ organizationId: antes.organization_id, userId: null, orgName, client: db() });
      return { org, orgName, catalog };
    }),
    db()
      .from("agente_lecciones")
      .select("id, texto")
      .eq("organization_id", antes.organization_id)
      .eq("agente", "whatsapp")
      .eq("estado", "aprobada")
      .order("created_at", { ascending: true }),
  ]);
  let previo = cargarPrevio();
  // Many runs stop before using it (a later message answers): no unhandled rejection then.
  previo.catch(() => {});
  // Wait for the customer to finish a burst («Hola» / «Buen día» / the order):
  // only the run of the last message answers, once, for all of them.
  const { data: este } = await db().from("whatsapp_mensajes").select("texto").eq("conversacion_id", p.conversacionId).eq("wa_message_id", p.messageId).maybeSingle();
  // Our last message asked «deseas algo más o así estaría bien?»: a short answer closes the order, fast.
  const { data: nuestro } = await db()
    .from("whatsapp_mensajes")
    .select("texto")
    .eq("conversacion_id", p.conversacionId)
    .eq("autor", "agente")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const trasPregunta = pideConfirmacion((nuestro?.texto as string | null) ?? "");
  await new Promise((r) => setTimeout(r, esperaRafagaMs((este?.texto as string | null) ?? null, trasPregunta)));

  const n = await numero(p.phoneNumberId);
  if (!n || !atiendeA(n.agente_activo, p.waId)) return;
  const { data: conv } = await db()
    .from("whatsapp_conversaciones")
    .select("agente_pausado_hasta, nombre, username, user_id")
    .eq("id", p.conversacionId)
    .single();
  // An order sent from the menu (cafepayo.com) is always taken, even while the
  // agent stepped back: the customer is waiting for its number.
  const pausadoHasta = conv?.agente_pausado_hasta ? new Date(conv.agente_pausado_hasta as string).getTime() : 0;
  if (pausadoHasta > Date.now() && !esPedidoDelMenu((este?.texto as string | null) ?? null)) {
    const resta = pausadoHasta - Date.now();
    if (resta > ESPERA_FIN_PAUSA_MAX_MS) return;
    await new Promise((r) => setTimeout(r, resta + 1_000));
    // The team wrote again (or handed over again): the pause moved on, still theirs.
    const { data: otra } = await db().from("whatsapp_conversaciones").select("agente_pausado_hasta").eq("id", p.conversacionId).single();
    if (otra?.agente_pausado_hasta && new Date(otra.agente_pausado_hasta as string).getTime() > Date.now()) return;
    // Minutes went by: the team may have marked something sold out meanwhile.
    previo = cargarPrevio();
    previo.catch(() => {});
  }

  const desde = new Date(Date.now() - HISTORIAL_HORAS * 60 * 60 * 1000).toISOString();
  const { data: filas } = await db()
    .from("whatsapp_mensajes")
    .select("autor, texto, wa_message_id, created_at, prompt_version")
    .eq("conversacion_id", p.conversacionId)
    .gte("created_at", desde)
    .order("created_at", { ascending: false })
    .limit(HISTORIAL_MAX);
  const turnos = ultimaSesion(
    ((filas ?? []) as { autor: Turno["autor"]; texto: string; wa_message_id: string | null; created_at: string; prompt_version: string | null }[])
      .reverse()
      .map((f) => ({ ...f, at: new Date(f.created_at) })),
  );
  // A later message of the burst arrived: its own run answers all of them.
  const ultimoCliente = [...turnos].reverse().find((t) => t.autor === "cliente" && !esSoloSenal(t.texto));
  if (ultimoCliente?.wa_message_id !== p.messageId) return;

  const [{ org, orgName, catalog }, { data: lecc }] = await previo;

  const claves: ClavesCliente = {
    waId: p.waId,
    userId: (conv?.user_id as string | null) ?? null,
    username: (conv?.username as string | null) ?? null,
  };
  const lecciones = (lecc ?? []) as Leccion[];
  const version = versionPrompt(lecciones);
  // An earlier chat nobody read into the file (the team took it, or another session today).
  if (turnos.length) await ponerFichaAlDia(n.organization_id, p.conversacionId, claves, turnos[0].at);
  const cargada = await cargarFicha(n.organization_id, claves, (conv?.nombre as string | null) ?? null, catalog.modGroups);
  const ficha = cargada.ficha;
  // Mi Pa'Yo by phone: points and prizes, or the link to tie this WhatsApp to their @.
  if (esTelefono(p.waId)) {
    try {
      const resumen = await resumenMiPayoPorTelefono(db(), n.organization_id, p.waId);
      ficha.mipayo = resumen
        ? textoMiPayoParaAgente(resumen)
        : `${textoMiPayoParaAgente(null)}\nEnlace: ${enlaceVincular(n.organization_id, p.waId)}`;
    } catch (e) {
      console.warn("[whatsapp] mi pa'yo:", e);
    }
  }
  // Greeted earlier today in a chat the agent no longer sees: not «cómo estás» again.
  if (turnos.length) {
    const { data: antesHoy } = await db()
      .from("whatsapp_mensajes")
      .select("id")
      .eq("conversacion_id", p.conversacionId)
      .eq("autor", "agente")
      .not("prompt_version", "like", "%·aviso")
      .gte("created_at", inicioDiaBogota(new Date()).toISOString())
      .lt("created_at", turnos[0].at.toISOString())
      .limit(1);
    ficha.saludadoHoy = !!antesHoy?.length;
  }
  let filaId = cargada.filaId;
  let ordenId: string | null = null;
  let pedidoCreado = false;
  let folioCreado: string | null = null;
  // The order just made is paid by transfer: its keys go out with the confirmation.
  let pagoTransferencia = false;
  // What to say if the model creates or changes an order and then writes nothing.
  let porDefecto = "";
  // The receipt the system sends first when an order is created or changed (owner, 18-dic).
  let resumen = "";
  // An order from the web menu comes built: no receipt, the agent just confirms.
  const delMenu = pedidoDelMenuPendiente(turnos);
  // Asked how to transfer (llave, Nequi, QR…): the details always go out.
  const quierePagos = !!n.pagos && pidePagos(textoDesdeRespuesta(turnos));
  if (quierePagos) {
    const ult = [...turnos].reverse().find((t) => t.autor === "cliente" && !esSoloSenal(t.texto));
    if (ult) ult.texto = `${ult.texto}\n[Nota interna, no la escribió el cliente: pide los datos para transferir. Dáselos tal cual y no le digas que no necesita transferir ni que paga en efectivo.]`;
  }
  const entrada: Parameters<typeof responderWhatsapp>[0] = {
    catalog,
    local: {
      nombre: orgName,
      direccion: n.direccion,
      horario: n.horario,
      domicilios: n.domicilios,
      instagram: ((org?.instagram as string | null) ?? "").replace(/^@/, "") || null,
      pagos: n.pagos,
      puntosCercanos: lineas(org?.puntos_cercanos as string | null),
    },
    ficha,
    lecciones,
    turnos,
    ahora: ahoraYopal(),
    herramientas: {
      crearPedido: async (pedido) => {
        const v = validarPedido(catalog, pedido);
        if (!v.ok) return v;
        const r = await guardarPedidoWhatsapp(db(), { organizationId: n.organization_id, restaurantId: n.restaurant_id, telefono: p.waId }, pedido, v);
        if (!r.ok) return r;
        ordenId = r.ordenId;
        pedidoCreado = true;
        folioCreado = r.folio;
        pagoTransferencia = pedido.pago !== "efectivo";
        porDefecto = textoPedidoCreado(r.folio, ficha.trato ?? pedido.nombre);
        if (!delMenu) resumen = resumenDePedido(catalog, v.items, v.subtotal, pedido, ficha.trato ?? pedido.nombre, pedido.pago === "efectivo", false);
        await syncOrderConsumption(db(), n.organization_id, r.ordenId, null);
        await avisarPos(n.organization_id);
        return { ok: true, folio: r.folio, total: v.subtotal };
      },
      modificarPedido: async (folio, pedido) => {
        const v = validarPedido(catalog, pedido);
        if (!v.ok) return v;
        const r = await modificarPedidoWhatsapp(db(), { organizationId: n.organization_id, telefono: p.waId }, folio, pedido, v);
        if (!r.ok) return r;
        if ("pendienteEquipo" in r) {
          // Accepted already: the change waits on the order's card in the POS.
          await avisarPos(n.organization_id);
          return {
            ok: false,
            error: `El pedido ${r.folio} ya lo estamos preparando, así que el cambio (${r.texto}) le quedó al equipo en la tarjeta del pedido para que lo agregue. Contéstale en una frase cálida que ya le avisamos al equipo y que le confirmamos apenas quede (p. ej. «Listo, ya le avisamos al equipo para agregarla a tu pedido ${r.folio}, te confirmamos»). No uses pasar_a_humano.`,
          };
        }
        ordenId = r.ordenId;
        porDefecto = `Listo, ya quedó cambiado tu pedido ${r.folio}`;
        resumen = resumenDePedido(catalog, v.items, v.subtotal, pedido, ficha.trato ?? pedido.nombre, false, true);
        // Lines changed → take or give back only the difference.
        await syncOrderConsumption(db(), n.organization_id, r.ordenId, null);
        await avisarPos(n.organization_id);
        return { ok: true, folio: r.folio, total: v.subtotal };
      },
      cancelarPedido: async (folio, motivo) => {
        const r = await cancelarPedidoWhatsapp(db(), { organizationId: n.organization_id, telefono: p.waId }, folio, motivo);
        if (!r.ok) return r;
        ordenId = r.ordenId;
        // Voided → the ingredients go back.
        await syncOrderConsumption(db(), n.organization_id, r.ordenId, null);
        await avisarPos(n.organization_id);
        return { ok: true, folio: r.folio };
      },
      formaDePago: async (folio, forma) => {
        const r = await cambiarPagoWhatsapp(db(), { organizationId: n.organization_id, telefono: p.waId }, folio, forma);
        if (r.ok) await avisarPos(n.organization_id);
        return r;
      },
      recordarCliente: async (cambios) => {
        // Update the file we recognised; only a brand-new customer gets a row.
        const ahora = new Date().toISOString();
        if (filaId) {
          const { error } = await db().from("whatsapp_clientes").update({ ...cambios, updated_at: ahora }).eq("id", filaId);
          if (error) console.error("[whatsapp] ficha:", error);
          return;
        }
        const { data, error } = await db()
          .from("whatsapp_clientes")
          .insert({
            organization_id: n.organization_id,
            wa_id: p.waId,
            user_id: claves.userId ?? (esTelefono(p.waId) ? null : p.waId),
            username: usuario(claves.username),
            ...cambios,
            updated_at: ahora,
          })
          .select("id")
          .single();
        if (error) console.error("[whatsapp] ficha:", error);
        filaId = (data?.id as string | undefined) ?? null;
      },
      pasarAHumano: async (motivo) => {
        console.info("[whatsapp] a humano:", p.waId, motivo);
        // Only an audio or image we can't see: the team is told, but the agent keeps
        // answering what they write next (Doc. Bibiana's order waited 1 h on 3-dic).
        const soloAdjuntos = esSoloAdjunto(textoDesdeRespuesta(turnos));
        await db()
          .from("whatsapp_conversaciones")
          .update({
            ...(soloAdjuntos ? {} : { agente_pausado_hasta: new Date(Date.now() + PAUSA_HUMANO_MS).toISOString() }),
            traspaso_at: new Date().toISOString(),
            traspaso_motivo: motivo.slice(0, 300),
          })
          .eq("id", p.conversacionId);
      },
    },
  };
  const res = await responderWhatsapp(entrada);
  // The customer wrote again while this reply was being written: that message's
  // own run answers everything together (no double greeting, no repeated
  // question). A reply that created an order or handed over still goes out.
  if (!ordenId && !res.humano && (await hayMensajeNuevo(p.conversacionId, ultimoCliente.at, p.messageId))) {
    console.info("[whatsapp] respuesta descartada: el cliente escribió de nuevo", p.waId);
    return;
  }
  if (!ordenId && !res.humano && !quierePagos && (await hayAvisoDespues(p.conversacionId, ultimoCliente.at))) {
    console.info("[whatsapp] respuesta descartada: ya salió un aviso del pedido", p.waId);
    return;
  }
  // The team answered while this reply was being written (the pause only stops
  // later runs): stay quiet instead of talking over them.
  if (!ordenId && !res.humano && (await hayEquipoDespues(p.conversacionId, ultimoCliente.at))) {
    console.info("[whatsapp] respuesta descartada: el equipo ya le escribió", p.waId);
    return;
  }
  if (porDefecto && !sinNotasInternas(res.texto).trim()) res.texto = porDefecto;
  // The receipt goes first, and the order number always goes out.
  if (pedidoCreado || resumen) res.texto = respuestaDelPedido({ texto: res.texto, resumen, folio: pedidoCreado ? folioCreado : null, porDefecto });
  if (!ordenId && !res.humano) res.texto = conPreguntaFinal(res.texto);
  // 3) The model forgot the details the customer asked for: add them.
  if (quierePagos && n.pagos) res.texto = conPagos(res.texto, n.pagos);
  // 4) An order confirmed to pay by transfer: the keys go out right after it
  // (owner, 17-dic), unless they're already in this conversation.
  else if (pedidoCreado && pagoTransferencia && n.pagos && !pagosEnConversacion([...turnos, { autor: "agente", texto: res.texto }], n.pagos)) res.texto = conPagos(res.texto, n.pagos);
  // A thank-you always gets a heart, even when the model forgot to react.
  // …and so does the «sí» that confirmed an order (owner, 14-dic).
  const reaccion = res.reaccion ?? (agradece(ultimoCliente.texto) || pedidoCreado ? "❤️" : null);
  if (reaccion) await enviarReaccion(p.phoneNumberId, p.waId, p.messageId, reaccion);
  // Payment details asked for, orders and handovers always go out whole.
  const interrumpible = !ordenId && !res.humano && !quierePagos;
  const completo = await enviarBurbujas({
    phoneNumberId: p.phoneNumberId,
    waId: p.waId,
    organizationId: n.organization_id,
    conversacionId: p.conversacionId,
    texto: sinNotasInternas(res.texto),
    pagos: n.pagos,
    ordenId,
    version,
    conReaccion: !!reaccion,
    ...(interrumpible ? { seguir: async () => !(await hayMensajeNuevo(p.conversacionId, ultimoCliente.at, p.messageId)) && !(await hayEquipoDespues(p.conversacionId, ultimoCliente.at)) } : {}),
  });
  // A summary waiting for «sí»: if nobody writes, ask once more before it's lost.
  if (completo && !ordenId && !res.humano && pideConfirmacion(res.texto)) {
    await recordarConfirmacion({ ...p, organizationId: n.organization_id, version, nombre: ficha.trato ?? ficha.perfil ?? null });
  }
}

/** How long a summary waits for «sí» before one reminder (inside this run's time limit). */
const ESPERA_CONFIRMACION_MS = 210_000;

/**
 * Nothing came after our summary (no «sí», no team message, no order): one
 * gentle «solo nos falta tu sí» so the order isn't silently lost.
 */
async function recordarConfirmacion(a: Pendiente & { organizationId: string; version: string; nombre: string | null }): Promise<void> {
  const enviado = new Date();
  await dormir(ESPERA_CONFIRMACION_MS);
  const { data: despues } = await db()
    .from("whatsapp_mensajes")
    .select("id")
    .eq("conversacion_id", a.conversacionId)
    .gt("created_at", enviado.toISOString())
    .limit(1);
  if (despues?.length) return;
  const { data: conv } = await db().from("whatsapp_conversaciones").select("agente_pausado_hasta").eq("id", a.conversacionId).single();
  if (conv?.agente_pausado_hasta && new Date(conv.agente_pausado_hasta as string) > new Date()) return;
  await enviarBurbujas({
    phoneNumberId: a.phoneNumberId,
    waId: a.waId,
    organizationId: a.organizationId,
    conversacionId: a.conversacionId,
    texto: textoRecordarConfirmacion(a.nombre),
    ordenId: null,
    version: `${a.version}·recordatorio`,
    maxBurbujas: 1,
  });
}

/**
 * The Console session sometimes narrates its own actions («Reaccioné con ❤️ …
 * No envié texto…») instead of staying silent: that is never for the customer.
 */
export function sinNotasInternas(texto: string): string {
  return texto
    .split(/\n\s*\n/)
    .filter((b) => !/^\s*(reaccion[eé]|no envi[eé]|no respond[ií]|\[?nota interna|us[eé] (la herramienta|pasar_a_humano|crear_pedido|reaccionar))/i.test(b) && !/\bno envi[eé] (texto|mensaje)\b/i.test(b))
    .join("\n\n")
    .trim();
}

/** An order notice (aceptado, listo…) went out after `desde`: it already answered that message. */
async function hayAvisoDespues(conversacionId: string, desde: Date): Promise<boolean> {
  const { data, error } = await db()
    .from("whatsapp_mensajes")
    .select("id")
    .eq("conversacion_id", conversacionId)
    .eq("autor", "agente")
    .like("prompt_version", "%·aviso")
    .gte("created_at", desde.toISOString())
    .limit(1);
  return !error && !!data?.length;
}

/** Someone from the team wrote to the customer after `desde`: they took the chat over. */
async function hayEquipoDespues(conversacionId: string, desde: Date): Promise<boolean> {
  const { data, error } = await db()
    .from("whatsapp_mensajes")
    .select("id")
    .eq("conversacion_id", conversacionId)
    .eq("autor", "equipo")
    .gte("created_at", desde.toISOString())
    .limit(1);
  return !error && !!data?.length;
}

/** True when the customer sent something (not just a reaction or sticker) after `desde`. */
async function hayMensajeNuevo(conversacionId: string, desde: Date, respondido: string): Promise<boolean> {
  // created_at has microseconds and `desde` only milliseconds: the message being
  // answered is itself «after» it, so it is excluded by id.
  const { data, error } = await db()
    .from("whatsapp_mensajes")
    .select("texto")
    .eq("conversacion_id", conversacionId)
    .eq("autor", "cliente")
    .neq("wa_message_id", respondido)
    .gte("created_at", desde.toISOString())
    .limit(10);
  if (error) return false;
  return ((data ?? []) as { texto: string }[]).some((m) => !esSoloSenal(m.texto));
}

/**
 * Sends a reply as WhatsApp bubbles and stores each one. WhatsApp lets a
 * business send ~1 message every 6 s to the same person: bubbles go out with
 * a typing-sized pause, and on a 429 we wait and retry once with whatever is
 * left merged into one message, so nothing is lost.
 */
async function enviarBurbujas(a: {
  phoneNumberId: string;
  waId: string;
  organizationId: string;
  conversacionId: string;
  texto: string;
  ordenId: string | null;
  version: string;
  conReaccion?: boolean;
  /** Team notices go out as a single message (payment details still apart). */
  maxBurbujas?: number;
  /** The café's payment keys: found in the text, they go out in their own formatted message. */
  pagos?: string | null;
  /** Asked before every bubble after the first: false = the customer wrote, leave the rest to that answer. */
  seguir?: () => Promise<boolean>;
}): Promise<boolean> {
  const cola = enBurbujas(a.texto, a.maxBurbujas, a.pagos ?? null);
  if (a.conReaccion && cola.length) await dormir(500);
  for (let i = 0; cola.length; i++) {
    const burbuja = cola.shift()!;
    if (i > 0) {
      await dormir(pausaEscribiendo(burbuja));
      if (a.seguir && !(await a.seguir())) {
        console.info("[whatsapp] burbujas restantes descartadas: el cliente escribió", a.waId);
        return false;
      }
    }
    let waId: string | null = null;
    let fallo: string | null = null;
    let texto = burbuja;
    try {
      waId = await enviarTexto(a.phoneNumberId, a.waId, texto);
    } catch (e) {
      fallo = (e instanceof Error ? e.message : String(e)).slice(0, 500);
      if (esLimitePorNumero(fallo)) {
        await dormir(ESPERA_LIMITE_MS);
        texto = [burbuja, ...cola.splice(0)].join("\n\n");
        try {
          waId = await enviarTexto(a.phoneNumberId, a.waId, texto);
          fallo = null;
        } catch (e2) {
          fallo = (e2 instanceof Error ? e2.message : String(e2)).slice(0, 500);
        }
      }
      if (fallo) console.error("[whatsapp] envío:", fallo);
    }
    await guardarMensaje({
      organization_id: a.organizationId,
      conversacion_id: a.conversacionId,
      wa_message_id: waId,
      autor: "agente",
      texto,
      orden_id: i === 0 ? a.ordenId : null,
      prompt_version: a.version,
      ...(fallo ? { estado: "failed", error: fallo, estado_at: new Date().toISOString() } : {}),
    });
    if (fallo) return false;
  }
  return true;
}

const RANGO: Record<EstadoEntrega["estado"], number> = { sent: 1, delivered: 2, read: 3, failed: 4 };

/**
 * Delivery receipts for what we sent. They can arrive out of order (read
 * before delivered), so a status only replaces a lower one; failed wins.
 */
export async function guardarEstados(estados: EstadoEntrega[]): Promise<void> {
  if (!estados.length) return;
  const ids = [...new Set(estados.map((e) => e.messageId))];
  const { data, error } = await db().from("whatsapp_mensajes").select("id, wa_message_id, estado").in("wa_message_id", ids);
  if (error) {
    console.error("[whatsapp] estados:", error);
    return;
  }
  for (const fila of (data ?? []) as { id: string; wa_message_id: string; estado: EstadoEntrega["estado"] | null }[]) {
    const nuevo = estados
      .filter((e) => e.messageId === fila.wa_message_id)
      .sort((a, b) => RANGO[b.estado] - RANGO[a.estado])[0];
    if (!nuevo || (fila.estado && RANGO[fila.estado] >= RANGO[nuevo.estado])) continue;
    await db()
      .from("whatsapp_mensajes")
      .update({ estado: nuevo.estado, error: nuevo.error, estado_at: (nuevo.at ?? new Date()).toISOString() })
      .eq("id", fila.id);
  }
}

/** Same nudge the stations send each other (app/pos/pos-live.ts), so the order shows at once. */
export async function avisarPos(organizationId: string): Promise<void> {
  try {
    await db().channel(`pos:${organizationId}`).httpSend("ordenes", {});
  } catch (e) {
    console.warn("[whatsapp] aviso POS:", e);
  }
}

/**
 * A step of the team on a WhatsApp order: the agent tells the customer, as
 * one of the team and warmly, according to the order's state — we're
 * confirming your payment, it's being made, it's on its way, or why we can't
 * make it (with an apology, a promise to improve and an alternative).
 * `recordar_pago` kindly reminds a delivery customer to transfer. Best
 * effort: a failure here never undoes the step.
 */
export async function avisarPedido(ordenId: string, extra?: AvisoExtra, cambio?: string): Promise<void> {
  const { data: o } = await db()
    .from("ordenes")
    .select("organization_id, folio, status, customer_phone, customer_name, order_type, delivery_address, se_lo_llevamos, wa_estado, wa_motivo, wa_motivo_detalle, total_cop, domicilio_cop, domicilio_transferido, wa_pago, orden_items(name, qty)")
    .eq("id", ordenId)
    .maybeSingle();
  if (!o?.customer_phone || !o.wa_estado || o.wa_estado === "por_aceptar") return;
  // Pays cash on receipt: no transfer reminder ever.
  const efectivo = o.wa_pago === "efectivo";
  if (efectivo && extra === "recordar_pago") return;
  const orgId = o.organization_id as string;
  const { data: c } = await db()
    .from("whatsapp_conversaciones")
    .select("id, phone_number_id, nombre, username, user_id")
    .eq("organization_id", orgId)
    .eq("wa_id", o.customer_phone as string)
    .order("ultimo_entrante_at", { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle();
  if (!c) return;
  const n = await numero(c.phone_number_id as string);
  if (!n) return;

  const desde = new Date(Date.now() - HISTORIAL_HORAS * 60 * 60 * 1000).toISOString();
  const { data: filas } = await db()
    .from("whatsapp_mensajes")
    .select("autor, texto, created_at")
    .eq("conversacion_id", c.id as string)
    .gte("created_at", desde)
    .order("created_at", { ascending: false })
    .limit(HISTORIAL_MAX);
  const turnos = ultimaSesion(
    ((filas ?? []) as { autor: Turno["autor"]; texto: string; created_at: string }[]).reverse().map((f) => ({ ...f, at: new Date(f.created_at) })),
  );

  const { data: org } = await db().from("organizations").select("name, instagram, puntos_cercanos").eq("id", orgId).single();
  const orgName = ((org?.name as string | undefined) ?? "").replace(/'s org$/, "") || "el café";
  const catalog = await getPosCatalog({ organizationId: orgId, userId: null, orgName, client: db() });
  const { data: lecc } = await db().from("agente_lecciones").select("id, texto").eq("organization_id", orgId).eq("agente", "whatsapp").eq("estado", "aprobada").order("created_at", { ascending: true });
  const lecciones = (lecc ?? []) as Leccion[];
  const { ficha } = await cargarFicha(
    orgId,
    { waId: o.customer_phone as string, userId: (c.user_id as string | null) ?? null, username: (c.username as string | null) ?? null },
    (c.nombre as string | null) ?? null,
    catalog.modGroups,
  );

  const items = ((o.orden_items ?? []) as { name: string; qty: number }[]).map((i) => `${i.qty} ${i.name}`).join(", ");
  const recoge = o.order_type !== "domicilio";
  const pagosYaEnviados = pagosEnConversacion(turnos, n.pagos);
  const nota = notaAviso({
    estado: o.wa_estado as string,
    extra,
    cambio,
    folio: o.folio as string,
    items,
    recoge,
    direccion: (o.delivery_address as string | null) ?? null,
    motivo: (o.wa_motivo as string | null) ?? null,
    detalle: (o.wa_motivo_detalle as string | null) ?? null,
    pagos: n.pagos,
    cercano: Boolean(o.se_lo_llevamos) && !!o.delivery_address,
    pagosYaEnviados,
    total: Number(o.total_cop ?? 0),
    domicilioCop: (o.domicilio_cop as number | null) ?? null,
    domicilioTransferido: (o.domicilio_transferido as boolean | null) ?? null,
    pagado: o.status === "pagada",
    efectivo,
  });
  if (!nota) return;
  const texto = await redactarAviso({
    catalog,
    local: {
      nombre: orgName,
      direccion: n.direccion,
      horario: n.horario,
      domicilios: n.domicilios,
      instagram: ((org?.instagram as string | null) ?? "").replace(/^@/, "") || null,
      pagos: n.pagos,
      puntosCercanos: lineas(org?.puntos_cercanos as string | null),
    },
    ficha,
    lecciones,
    turnos,
    ahora: ahoraYopal(),
    nota,
  });
  if (!texto) return;
  await enviarBurbujas({
    phoneNumberId: n.phone_number_id,
    waId: o.customer_phone as string,
    organizationId: orgId,
    conversacionId: c.id as string,
    // A delivery waiting for its transfer always gets the keys (once; again in the reminder).
    texto: n.pagos && !efectivo && avisoLlevaPagos(o.wa_estado as string, extra, pagosYaEnviados, !recoge && o.status === "pendiente") ? conPagos(texto, n.pagos) : texto,
    pagos: n.pagos,
    ordenId: null,
    version: `${versionPrompt(lecciones)}·aviso`,
    maxBurbujas: 1,
  });
}

/** A notice outside the normal steps: payment reminder, or the change the team just added. */
export type AvisoExtra = "recordar_pago" | "cambio_aplicado";

/**
 * The notice goes with the payment keys: the payment reminder, or a delivery
 * still unpaid that is told it's accepted (now «en_preparacion» straight away;
 * «esperando_pago» before 16-dic) and hasn't had the keys yet.
 */
export const avisoLlevaPagos = (estado: string, extra: AvisoExtra | undefined, yaEnviados: boolean, domicilioSinPagar = false): boolean =>
  extra === "recordar_pago" ||
  (!extra && !yaEnviados && (estado === "esperando_pago" || (domicilioSinPagar && estado === "en_preparacion")));

/** What the agent should tell the customer at each step (internal note for redactarAviso). */
export function notaAviso(a: {
  estado: string;
  extra?: AvisoExtra;
  /** cambio_aplicado: what changed, in words. */
  cambio?: string;
  folio: string;
  items: string;
  recoge: boolean;
  direccion: string | null;
  motivo: string | null;
  detalle: string | null;
  pagos: string | null;
  /** A free nearby point the team walks the order to. */
  cercano?: boolean;
  /** The payment details are already in this conversation (sent by us). */
  pagosYaEnviados?: boolean;
  /** Products total (what the café charges). */
  total?: number;
  /** Courier fee the barista set (deliveries). */
  domicilioCop?: number | null;
  /** true = came in the transfer; false = the customer pays the courier. */
  domicilioTransferido?: boolean | null;
  /** The order is already paid (a delivery whose transfer was recorded). */
  pagado?: boolean;
  /** The customer pays cash on receipt (ordenes.wa_pago): never ask for a transfer. */
  efectivo?: boolean;
}): string | null {
  // Pick-up / nearby point: pays on receipt unless the conversation settled a
  // transfer (we sent the payment keys, or the customer said they'd transfer).
  const pagoAlRecibir = (x: { pagosYaEnviados?: boolean; efectivo?: boolean }, cuando: string) =>
    x.efectivo
      ? "Paga en efectivo " + cuando + ": ya lo acordamos, no le mandes datos de pago ni le pidas comprobante (solo menciónalo si aún no se lo dijimos)."
      : x.pagosYaEnviados
      ? "Ya le mandamos los datos de pago en la conversación: NO le digas que paga " + cuando + "; si en la conversación quedó que paga por transferencia y todavía no mandó el comprobante, recuérdale con cariño que nos lo mande cuando la haga."
      : "Si en la conversación quedó que paga por transferencia (QR, Nequi, llaves), no le digas que paga " + cuando + "; si no, dile que paga " + cuando + " solo si aún no se lo dijimos.";
  const tono = "Escríbele como parte del equipo, con calidez humana y cercana, en UN solo mensaje corto, sin repetir el resumen del pedido, el total ni los datos de pago que ya le dimos. Solo da este aviso: no le contestes lo último que escribió el cliente (eso lo responde otro mensaje).";
  // Delivery is free for the customer since 14-dic (the café pays the courier):
  // the fee the barista sets is the café's cost and is never mentioned.
  const dom = "";
  if (a.extra === "cambio_aplicado") {
    return `Ya agregamos al pedido ${a.folio} el cambio que pidió (${a.cambio ?? "su cambio"}); ahora el pedido es ${a.items} y el total queda en ${pesosCop(a.total ?? 0)}. Confírmaselo con alegría en una frase, con el total nuevo. ${tono}`;
  }
  if (a.extra === "recordar_pago") {
    return `El pedido ${a.folio} (${a.items}) a domicilio sigue esperando su transferencia. Recuérdale con amabilidad, sin presionar, que nos mande el comprobante cuando la haga.${dom ? ` ${dom}` : ""}${a.pagos ? ` Compártele los datos tal cual:\n${a.pagos}` : ""} ${tono}`;
  }
  switch (a.estado) {
    case "esperando_pago":
      if (dom) {
        // The courier's fee is new for the customer: amounts and payment details go together.
        return `Aceptamos el pedido ${a.folio} (${a.items}, a domicilio). En un solo mensaje dile que ya lo aceptamos y lo del domicilio: ${dom}${a.pagos && !a.pagosYaEnviados ? ` Compártele los datos de transferencia tal cual:\n${a.pagos}\n` : " Los datos de pago ya se los dimos: no los repitas."} Cierra con que apenas confirmemos su pago lo preparamos. ${tono}`;
      }
      // Nothing new to say if the agent already gave the payment details (or it's cash).
      if (a.pagosYaEnviados || a.efectivo) return null;
      return `Aceptamos el pedido ${a.folio} (${a.items}, a domicilio; el domicilio es gratis, no le cobres envío). Dile algo como «Super, recibimos tu pedido, es el ${a.folio}, estamos confirmando tu pago para empezar a prepararlo».${a.total != null ? ` Lo que transfiere es ${pesosCop(a.total)}.` : ""}${a.pagos ? ` Compártele al final los datos de transferencia tal cual (el sistema los manda en un mensaje aparte):\n${a.pagos}` : ""} ${tono}`;
    case "en_preparacion":
    case "aceptado":
      if (a.cercano) return `El pedido ${a.folio} (${a.items}) ya está en preparación y en unos minutos se lo llevamos a su punto (${a.direccion ?? "el que dijo"}; nómbralo como lo dijo el cliente), sin costo. ${pagoAlRecibir(a, "al recibirlo")} Este mensaje es la confirmación, no digas «te confirmamos». ${tono}`;
      return a.recoge
        ? `El pedido ${a.folio} (${a.items}) para recoger ya está en preparación: este mensaje es la confirmación, no digas «te confirmamos». Lo tiene listo en unos 10 minutos. ${pagoAlRecibir(a, "al recogerlo aquí")} ${tono}`
        : a.pagado || a.efectivo
          ? `El pedido ${a.folio} (${a.items}) a domicilio ya está ${a.pagado ? "pagado" : "acordado para pagar en efectivo al recibir (no le pidas transferencia ni comprobante)"} y en preparación. Dile algo como «Tu pedido ya está en preparación, te avisamos apenas salga con nuestro domiciliario». Este mensaje es la confirmación. ${tono}`
          : `Aceptamos el pedido ${a.folio} (${a.items}, a domicilio; el domicilio es gratis, no le cobres envío) y ya lo estamos preparando: no esperamos el pago para empezar. Dile algo como «Super, recibimos tu pedido, es el ${a.folio}, ya lo estamos preparando y te avisamos apenas salga con nuestro domiciliario».${a.total != null ? ` Lo que transfiere es ${pesosCop(a.total)}.` : ""}${a.pagos && !a.pagosYaEnviados ? ` Pídele con amabilidad que nos mande el comprobante cuando haga la transferencia, y compártele al final los datos tal cual (el sistema los manda en un mensaje aparte):\n${a.pagos}` : " Los datos de pago ya se los dimos: no los repitas; solo pídele con amabilidad el comprobante cuando haga la transferencia, si aún no lo mandó."} Este mensaje es la confirmación, no digas «te confirmamos». ${tono}`;
    case "listo":
      // Only pick-up is told: a delivery hears from us when it leaves with the courier.
      return a.recoge && !a.cercano
        ? `El pedido ${a.folio} (${a.items}) para recoger ya está listo. Cuéntale con alegría que ya puede pasar por él y que lo esperamos${a.pagosYaEnviados ? "" : ", y que paga al recogerlo"} (p. ej. «Tu pedido ya está listo te esperamos»). ${tono}`
        : null;
    case "en_camino":
      if (a.cercano) return `El pedido ${a.folio} ya va en camino a su punto (${a.direccion ?? "el que dijo"}; nómbralo como lo dijo el cliente): uno de nosotros se lo lleva ahora mismo. Cuéntaselo con alegría y cercanía, sin volver a decir que es sin costo ni que paga al recibir. ${tono}`;
      return `El pedido ${a.folio} ya salió con nuestro domiciliario hacia ${a.direccion ?? "su dirección"}. Cuéntale que ya va en camino, con alegría y cercanía (p. ej. «Tu pedido ya va en camino 🛵 nuestro domiciliario va para allá, que lo disfrutes mucho»).${tono}`;
    case "rechazado":
      return `No podemos preparar el pedido ${a.folio} (${a.items}). Motivo que dejó el barista: ${a.motivo ?? "otro"}${a.detalle ? ` — ${a.detalle}` : ""}. Escríbele, como parte del equipo: discúlpate con calidez, explícale el motivo con tus palabras y sin tecnicismos, dile que vamos a mejorar el servicio, y recomiéndale una alternativa del menú que sí esté disponible y se parezca a lo que pidió (si el motivo es mucha demanda, ofrece prepararlo un poco más tarde). Pregúntale si quiere que se la preparemos. Dos o tres mensajes cortos. Si en la conversación alguien del equipo ya le explicó y el cliente ya contestó (p. ej. «entonces no traiga nada»), no le ofrezcas nada más: solo una disculpa corta y cálida.`;
    default:
      return null;
  }
}

/** Private storage bucket for what customers send (images, receipts, files). */
export const BUCKET_MEDIOS = "whatsapp-media";

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf", "audio/ogg": "ogg", "video/mp4": "mp4" };

/**
 * Downloads what customers sent (the link lasts minutes) into storage and
 * ties it to its message, so the barista and the admin see it in the chat.
 * Best effort, one by one; a failure only leaves the placeholder text.
 */
export async function guardarMedios(medios: MedioPendiente[]): Promise<void> {
  for (const m of medios) {
    try {
      const archivo = await descargarMedia(m.media);
      if (!archivo) continue;
      const mime = (m.media.mime ?? archivo.mime).split(";")[0].trim();
      const mes = new Date().toISOString().slice(0, 7);
      const ruta = `${m.organizationId}/${mes}/${m.messageId.replace(/[^A-Za-z0-9_-]/g, "").slice(-60)}.${EXT[mime] ?? "bin"}`;
      const { error } = await db().storage.from(BUCKET_MEDIOS).upload(ruta, archivo.bytes, { contentType: mime, upsert: true });
      if (error) throw error;
      await db().from("whatsapp_mensajes").update({ media_path: ruta, media_mime: mime }).eq("wa_message_id", m.messageId);
    } catch (e) {
      console.warn("[whatsapp] medio:", m.messageId, e);
    }
  }
}

