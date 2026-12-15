import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * WhatsApp Cloud API (Meta) — the thin layer the sales agent talks through:
 * checking that a webhook really comes from Meta, reading what it carries, and
 * sending replies. No Supabase or Claude in here, so the parsing is unit-tested.
 *
 * Two ways in, same payloads (360dialog forwards Meta's webhooks as they are):
 *   · 360dialog (BSP): D360_API_KEY. It doesn't sign webhooks, so the URL is
 *     registered with an `Authorization: Bearer <WHATSAPP_WEBHOOK_SECRET>`
 *     header (POST /v1/configs/webhook) and checked here.
 *   · Meta directly: WHATSAPP_TOKEN (system-user token), WHATSAPP_APP_SECRET
 *     (signs the webhooks), WHATSAPP_VERIFY_TOKEN, WHATSAPP_GRAPH_VERSION.
 */
const GRAPH_VERSION = process.env.WHATSAPP_GRAPH_VERSION || "v23.0";
const D360_URL = "https://waba-v2.360dialog.io/messages";

/** `X-Hub-Signature-256: sha256=<hex>` is an HMAC of the raw body with the app secret. */
export function isValidSignature(rawBody: string, header: string | null, appSecret: string): boolean {
  if (!header?.startsWith("sha256=") || !appSecret) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody, "utf8").digest();
  const got = Buffer.from(header.slice("sha256=".length), "hex");
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/** `Authorization: Bearer <secret>` — the header the webhook was registered with at 360dialog. */
export function isValidBearer(header: string | null, secret: string): boolean {
  if (!header?.startsWith("Bearer ") || secret.length < 16) return false;
  const got = Buffer.from(header.slice("Bearer ".length));
  const expected = Buffer.from(secret);
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/** A webhook comes from 360dialog (our secret header) or from Meta (its signature). */
export function isAuthorizedWebhook(rawBody: string, headers: { get(name: string): string | null }): boolean {
  const secret = process.env.WHATSAPP_WEBHOOK_SECRET ?? "";
  if (secret && isValidBearer(headers.get("authorization"), secret)) return true;
  const appSecret = process.env.WHATSAPP_APP_SECRET ?? "";
  return Boolean(appSecret) && isValidSignature(rawBody, headers.get("x-hub-signature-256"), appSecret);
}

/** Delivery receipt for a message we sent. */
export interface EstadoEntrega {
  messageId: string;
  estado: "sent" | "delivered" | "read" | "failed";
  /** Meta's code · title · details, when it failed. */
  error: string | null;
  at: Date | null;
}

/** Something a customer wrote to the business. */
export interface Entrante {
  phoneNumberId: string;
  /** Customer's number, E.164 without «+»; their business-scoped id («RS.…») when they hide it behind a username. */
  waId: string;
  /** Business-scoped user id (BSUID), when Meta sends it. */
  userId: string | null;
  /** WhatsApp @username, without «@», when they have one. */
  username: string | null;
  nombre: string | null;
  messageId: string;
  /** Text, or null when it was a sticker, audio, location… */
  texto: string | null;
  /** An image, document, audio, video or sticker: its WhatsApp media id (and the download URL when the webhook brings it). */
  media: { id: string; mime: string | null; url: string | null } | null;
  /** A reaction to one of our messages: the emoji (null = the reaction was removed). */
  reaccion: string | null;
  tipo: string;
  at: Date;
}

/** Something the team wrote from the WhatsApp Business app (coexistence echo). */
export interface Eco {
  phoneNumberId: string;
  waId: string;
  messageId: string;
  texto: string | null;
  at: Date;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const when = (ts: unknown): Date => {
  const n = Number(ts);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000) : new Date();
};

/** Text of a message of any type that carries some (text, button reply, list reply, caption). */
function textoDe(m: Obj): string | null {
  const t = str(m.type);
  if (t === "text") return str(obj(m.text).body);
  if (t === "button") return str(obj(m.button).text);
  if (t === "interactive") {
    const i = obj(m.interactive);
    return str(obj(i.button_reply).title) ?? str(obj(i.list_reply).title);
  }
  if (t === "image" || t === "video" || t === "document") return str(obj(m[t]).caption);
  // A shared location: useful as a delivery address.
  if (t === "location") {
    const l = obj(m.location);
    const lat = Number(l.latitude), lng = Number(l.longitude);
    const lugar = [str(l.name), str(l.address)].filter(Boolean).join(", ");
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return lugar ? `Mi ubicación: ${lugar}` : null;
    return `Mi ubicación: ${lugar ? `${lugar} ` : ""}(https://maps.google.com/?q=${lat},${lng})`;
  }
  // A shared contact card: name and number.
  if (t === "contacts") {
    const cs = arr(m.contacts).map((c) => {
      const o = obj(c);
      const tel = arr(o.phones).map((p) => str(obj(p).phone)).find(Boolean);
      return [str(obj(o.name).formatted_name), tel].filter(Boolean).join(" ");
    }).filter(Boolean);
    return cs.length ? `Contacto: ${cs.join("; ")}` : null;
  }
  // An edited message, when Meta sends the new text.
  if (t === "edit" || m.edit) {
    const nuevo = str(obj(obj(obj(m.edit).message).text).body) ?? str(obj(obj(m.edit).text).body);
    return nuevo ? `(corrigió su mensaje anterior) ${nuevo}` : null;
  }
  return null;
}

const CON_MEDIA = new Set(["image", "document", "audio", "video", "sticker"]);
/** The media a message carries (id, mime type, download URL when present). */
function mediaDe(m: Obj): Entrante["media"] {
  const t = str(m.type);
  if (!t || !CON_MEDIA.has(t)) return null;
  const o = obj(m[t]);
  const id = str(o.id);
  return id ? { id, mime: str(o.mime_type), url: str(o.url) } : null;
}

/**
 * Downloads a customer's media through 360dialog: the media object gives a
 * Meta URL, served by 360dialog on its own host with the API key. The link
 * lasts minutes, so this runs right after the webhook.
 */
export async function descargarMedia(media: { id: string; url: string | null }): Promise<{ bytes: ArrayBuffer; mime: string } | null> {
  const key = process.env.D360_API_KEY;
  if (!key) return null;
  let url = media.url;
  if (!url) {
    const res = await fetch(`https://waba-v2.360dialog.io/${encodeURIComponent(media.id)}`, { headers: { "D360-API-KEY": key } });
    if (!res.ok) throw new Error(`media ${res.status}`);
    url = str(obj(await res.json()).url);
  }
  if (!url) return null;
  const directo = url.replace(/\\/g, "").replace("https://lookaside.fbsbx.com", "https://waba-v2.360dialog.io");
  const res = await fetch(directo, { headers: { "D360-API-KEY": key } });
  if (!res.ok) throw new Error(`descarga ${res.status}`);
  return { bytes: await res.arrayBuffer(), mime: res.headers.get("content-type") ?? "application/octet-stream" };
}

/** Customer messages and team echoes in one webhook (failed delivery statuses are logged; the rest is ignored). */
export function leerWebhook(body: unknown): { entrantes: Entrante[]; ecos: Eco[]; estados: EstadoEntrega[] } {
  const entrantes: Entrante[] = [];
  const ecos: Eco[] = [];
  const estados: EstadoEntrega[] = [];
  for (const entry of arr(obj(body).entry)) {
    for (const change of arr(obj(entry).changes)) {
      const c = obj(change);
      const value = obj(c.value);
      const phoneNumberId = str(obj(value.metadata).phone_number_id);
      if (!phoneNumberId) continue;
      if (c.field === "messages") {
        // Contacts carry the profile; keyed by phone and by BSUID, since
        // either one may be the only id a message has.
        const contactos = new Map<string, { name: string | null; username: string | null; userId: string | null }>();
        for (const ct of arr(value.contacts)) {
          const o = obj(ct);
          const info = {
            name: str(obj(o.profile).name),
            username: str(obj(o.profile).username)?.replace(/^@/, "") ?? null,
            userId: str(o.user_id),
          };
          for (const k of [str(o.wa_id), info.userId]) if (k) contactos.set(k, info);
        }
        // Delivery receipts: a reply WhatsApp accepted but could not deliver
        // only shows up here, so log the failures with Meta's reason.
        for (const raw of arr(value.statuses)) {
          const st = obj(raw);
          const estado = str(st.status);
          const id = str(st.id);
          if (id && (estado === "sent" || estado === "delivered" || estado === "read" || estado === "failed")) {
            const errores = arr(st.errors).map((e) => {
              const o = obj(e);
              const detalle = str(obj(o.error_data).details);
              return [o.code, str(o.title) ?? str(o.message), detalle].filter(Boolean).join(" · ");
            });
            estados.push({ messageId: id, estado, error: errores.length ? errores.join(" | ") : null, at: when(st.timestamp) });
          }
          if (estado === "failed") {
            console.warn("[whatsapp] entrega fallida:", str(st.recipient_id), str(st.id), JSON.stringify(st.errors ?? null).slice(0, 500));
          } else if (process.env.WHATSAPP_LOG_ESTADOS) {
            console.info("[whatsapp] estado:", str(st.status), str(st.recipient_id), str(st.id));
          }
        }
        for (const raw of arr(value.messages)) {
          const m = obj(raw);
          const waId = str(m.from) ?? str(m.from_user_id);
          const messageId = str(m.id);
          if (!waId || !messageId) continue;
          const ct = contactos.get(waId) ?? (str(m.from_user_id) ? contactos.get(str(m.from_user_id)!) : undefined);
          entrantes.push({
            phoneNumberId,
            waId,
            userId: str(m.from_user_id) ?? ct?.userId ?? null,
            username: ct?.username ?? null,
            nombre: ct?.name ?? null,
            messageId,
            texto: textoDe(m),
            tipo: str(m.type) ?? "unknown",
            media: mediaDe(m),
            reaccion: str(m.type) === "reaction" ? str(obj(m.reaction).emoji) : null,
            at: when(m.timestamp),
          });
        }
      } else if (c.field === "smb_message_echoes") {
        for (const raw of arr(value.message_echoes)) {
          const m = obj(raw);
          const waId = str(m.to) ?? str(m.to_user_id);
          const messageId = str(m.id);
          if (!waId || !messageId) continue;
          ecos.push({ phoneNumberId, waId, messageId, texto: textoDe(m), at: when(m.timestamp) });
        }
      }
    }
  }
  return { entrantes, ecos, estados };
}

/** POST to the messages endpoint of whichever provider is configured. */
async function graph(phoneNumberId: string, payload: object): Promise<Obj> {
  const d360 = process.env.D360_API_KEY;
  const token = process.env.WHATSAPP_TOKEN;
  if (!d360 && !token) throw new Error("Falta D360_API_KEY (o WHATSAPP_TOKEN) en el entorno.");
  // A 360dialog key belongs to one number, so its URL carries no phone number id.
  const url = d360 ? D360_URL : `https://graph.facebook.com/${GRAPH_VERSION}/${phoneNumberId}/messages`;
  const auth: Record<string, string> = d360 ? { "D360-API-KEY": d360 } : { Authorization: `Bearer ${token}` };
  const res = await fetch(url, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", ...payload }),
  });
  const json = obj(await res.json().catch(() => ({})));
  if (!res.ok) throw new Error(`WhatsApp ${res.status}: ${JSON.stringify(json.error ?? json).slice(0, 300)}`);
  return json;
}

/** A phone number goes in `to`; a business-scoped id («RS.…») in `recipient`. */
export function destino(id: string): { to: string } | { recipient: string } {
  return /^\d+$/.test(id) ? { to: id } : { recipient: id };
}

/** Send a text reply; returns Meta's message id. */
export async function enviarTexto(phoneNumberId: string, to: string, body: string): Promise<string | null> {
  const json = await graph(phoneNumberId, { recipient_type: "individual", ...destino(to), type: "text", text: { body, preview_url: true } });
  return str(obj(arr(json.messages)[0]).id);
}

/** React with an emoji to a customer's message. Never throws. */
export async function enviarReaccion(phoneNumberId: string, to: string, messageId: string, emoji: string): Promise<void> {
  try {
    await graph(phoneNumberId, { recipient_type: "individual", ...destino(to), type: "reaction", reaction: { message_id: messageId, emoji } });
  } catch (e) {
    console.warn("[whatsapp] reacción:", e);
  }
}

/** Blue ticks plus «escribiendo…» while the agent thinks. Never throws. */
export async function marcarLeidoEscribiendo(phoneNumberId: string, messageId: string): Promise<void> {
  try {
    await graph(phoneNumberId, { status: "read", message_id: messageId, typing_indicator: { type: "text" } });
  } catch (e) {
    console.warn("[whatsapp] read/typing:", e);
  }
}
