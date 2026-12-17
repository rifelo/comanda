import { requireAdmin } from "@/lib/auth";
import { PageHeader } from "@/components/ui";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { BUCKET_MEDIOS } from "@/lib/whatsapp/atender";
import { AutoRefresh } from "../../hoy/_components/auto-refresh";
import { PagosClient, type PagoPorAprobar } from "./pagos-client";

export const dynamic = "force-dynamic";
export const metadata = { title: "Pagos WhatsApp · Comanda" };

/** Bogotá is UTC−5 all year; by hand so server and browser agree. */
function hora(iso: string): string {
  const d = new Date(Date.parse(iso) - 5 * 3600_000);
  const h = d.getUTCHours();
  return `${((h + 11) % 12) + 1}:${String(d.getUTCMinutes()).padStart(2, "0")} ${h < 12 ? "a. m." : "p. m."}`;
}

/** The request's clock (kept out of the component body). */
const reloj = () => Date.now();

/**
 * WhatsApp deliveries the barista accepted whose transfer isn't recorded yet.
 * Since 16-dic they are made right away (no waiting); the owner checks the
 * Nequi/Bold app and records the payment here when it lands, or the barista
 * does it at the register. Refreshes every 20 s.
 */
export default async function PagosWhatsappPage() {
  const { profile } = await requireAdmin();
  const db = createSupabaseAdminClient();
  const { data: ords } = await db
    .from("ordenes")
    .select("id, folio, customer_name, customer_phone, telefono_recibe, delivery_address, total_cop, paid_cop, domicilio_cop, created_at, wa_decidido_at, orden_items(name, qty)")
    .eq("organization_id", profile.organization_id)
    .eq("order_type", "domicilio")
    .eq("status", "pendiente")
    .in("wa_estado", ["esperando_pago", "en_preparacion", "aceptado", "listo", "en_camino"])
    // Pays cash on receipt (wa_pago, 17-dic): no transfer to record.
    .or("wa_pago.is.null,wa_pago.neq.efectivo")
    .order("created_at", { ascending: true })
    .limit(50);
  const ordenes = (ords ?? []) as Record<string, unknown>[];
  const telefonos = [...new Set(ordenes.map((o) => o.customer_phone as string | null).filter((t): t is string => !!t))];
  const { data: convs } = telefonos.length
    ? await db.from("whatsapp_conversaciones").select("id, wa_id").eq("organization_id", profile.organization_id).in("wa_id", telefonos)
    : { data: [] };
  const convDe = new Map<string, string[]>();
  for (const c of convs ?? []) convDe.set(c.wa_id as string, [...(convDe.get(c.wa_id as string) ?? []), c.id as string]);
  const desde = ordenes.length ? new Date(Date.parse(ordenes[0].created_at as string) - 3 * 3600_000).toISOString() : null;
  const ids = [...convDe.values()].flat();
  const { data: msgs } = ids.length && desde
    ? await db.from("whatsapp_mensajes").select("conversacion_id, autor, texto, created_at, media_path, media_mime").in("conversacion_id", ids).gte("created_at", desde).order("created_at", { ascending: true }).limit(600)
    : { data: [] };

  // Receipts and photos the customers sent: short-lived signed links.
  const firmados = new Map<string, string>();
  await Promise.all(
    (msgs ?? [])
      .filter((m) => m.media_path)
      .map(async (m) => {
        const { data: f } = await db.storage.from(BUCKET_MEDIOS).createSignedUrl(m.media_path as string, 3600);
        if (f?.signedUrl) firmados.set(m.media_path as string, f.signedUrl);
      }),
  );
  const ahora = reloj();
  const pagos: PagoPorAprobar[] = ordenes.map((o) => {
    const convIds = convDe.get(o.customer_phone as string) ?? [];
    const desdeOrden = Date.parse(o.created_at as string) - 3 * 3600_000;
    return {
      id: o.id as string,
      folio: o.folio as string,
      cliente: (o.customer_name as string | null) ?? "",
      telefono: (o.customer_phone as string | null) ?? null,
      direccion: (o.delivery_address as string | null) ?? null,
      telefonoRecibe: (o.telefono_recibe as string | null) ?? null,
      total: Number(o.total_cop),
      falta: Math.max(0, Number(o.total_cop) - Number(o.paid_cop ?? 0)),
      domicilio: (o.domicilio_cop as number | null) ?? null,
      items: ((o.orden_items ?? []) as { name: string; qty: number }[]).map((i) => `${i.qty} × ${i.name}`),
      hora: hora(o.created_at as string),
      minutos: Math.max(0, Math.floor((ahora - Date.parse((o.wa_decidido_at as string | null) ?? (o.created_at as string))) / 60_000)),
      chat: (msgs ?? [])
        .filter((m) => convIds.includes(m.conversacion_id as string) && Date.parse(m.created_at as string) >= desdeOrden)
        .map((m) => ({
          autor: m.autor as "cliente" | "agente" | "equipo",
          texto: m.texto as string,
          hora: hora(m.created_at as string),
          media: m.media_path && firmados.has(m.media_path as string) ? { url: firmados.get(m.media_path as string)!, mime: (m.media_mime as string | null) ?? "" } : null,
        })),
    };
  });

  return (
    <div className="mx-auto w-full max-w-[1180px]">
      <AutoRefresh seconds={20} />
      <PageHeader title="Pagos WhatsApp" sub="Domicilios de WhatsApp sin pago registrado. Ya se están preparando: confirma en Nequi o Bold cuando llegue la transferencia." back="/whatsapp" />
      <div className="px-4 sm:px-7 pb-12">
        <PagosClient pagos={pagos} />
      </div>
    </div>
  );
}
