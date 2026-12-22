import "server-only";
import { mensajePedido, waLink } from "@/lib/compras/compras";
import { chatsDePedidos, datosPedido, listCompras, listRecibidosSemana, loadPorPedir } from "@/lib/compras/compras-db";
import { evidenciaDe } from "./chat-pedido";
import { cantidadLegible } from "@/lib/inventario/niveles";
import { fechaCorta, todayInTz } from "@/lib/utils";
import { buildPorPedirMovil, qtyLegible, totales } from "@/lib/compras/por-pedir";
import { cuando, horaLocal, llegaLabel } from "@/lib/inventario/acabando";
import type { CaminoView, ItemUnidad, NuevoView, RecibidoView } from "./por-pedir-mobile";
import type { BorradorView } from "./confirmar-pedido";

type Db = Parameters<typeof loadPorPedir>[0];

/**
 * Everything «Pedidos» needs on a phone (admin panel and Payo): «Por pedir»
 * by supplier, the orders sent and not confirmed, the confirmed ones and the
 * ones received this week, each with its WhatsApp chat as evidence. Also returns the raw
 * rows so the desktop view can reuse them without querying twice.
 */
export async function cargarPedidos(db: Db, orgId: string, tz: string, sedeName: string | null) {
  const today = todayInTz(tz);
  const [data, borradores, pedidos, recibidos, { data: sugeridos }] = await Promise.all([
    loadPorPedir(db, orgId),
    listCompras(db, orgId, ["borrador"]),
    listCompras(db, orgId, ["pedido"]),
    listRecibidosSemana(db, orgId, tz),
    db
      .from("inventario_sugerencias")
      .select("id, nombre, estado, nota, created_at, quien:profiles!inventario_sugerencias_sugerido_por_fkey(full_name)")
      .eq("organization_id", orgId)
      .eq("tipo", "nuevo")
      .eq("status", "pendiente")
      .order("created_at"),
  ]);
  const [datos, chats] = await Promise.all([
    datosPedido(db, orgId),
    chatsDePedidos(db, orgId, [...borradores, ...pedidos, ...recibidos]),
  ]);
  const negocio = datos.nombre ?? sedeName ?? "la cafetería";
  const mensajeDe = (c: (typeof pedidos)[number], lineas: { nombre: string; cantidad: string }[]) =>
    mensajePedido({ negocio, codigo: c.wa_codigo, direccion: datos.direccion, recibe: datos.recibe, lineas, nota: c.note });
  const lineasDe = (c: (typeof pedidos)[number]) =>
    c.items.map((it) => ({ nombre: it.nombre, cantidad: it.unit ? cantidadLegible(it.qty_pedida, { unit: it.unit, pack_qty: it.pack_qty, pieza_qty: it.pieza_qty, pack_label: it.pack_label }) : String(it.qty_pedida) }));
  // Sent by WhatsApp, waiting for the owner to confirm them.
  const porConfirmar: BorradorView[] = borradores.map((c) => {
    const lineas = lineasDe(c);
    return {
      id: c.id,
      folio: c.folio,
      proveedor: c.proveedor_name ?? "Sin proveedor",
      armado: fechaCorta(todayInTz(tz, new Date(c.pedido_at))),
      llegaSugerida: c.entrega_esperada ?? today,
      lineas,
      wa: waLink(c.proveedor_whatsapp, mensajeDe(c, lineas)),
      evidencia: evidenciaDe(c, chats[c.id]),
    };
  });

  const movil = buildPorPedirMovil({ lineas: data.lineas, items: data.items, faltantes: data.faltantes, proveedores: data.proveedores, today });
  const unidades: Record<string, ItemUnidad> = Object.fromEntries(data.items.map((i) => [i.id, i]));
  const nuevos: NuevoView[] = (sugeridos ?? []).map((n) => {
    const who = n.quien as unknown as { full_name: string | null } | { full_name: string | null }[] | null;
    const by = (Array.isArray(who) ? who[0]?.full_name : who?.full_name) ?? null;
    return {
      id: n.id as string,
      nombre: n.nombre as string,
      estado: (n.estado as "bajo" | "agotado" | null) ?? null,
      meta: [n.estado === "bajo" ? "Poco" : n.estado === "agotado" ? "Agotado" : "Falta en la lista", by ? `lo agregó ${by}` : null, cuando(n.created_at as string, today)].filter(Boolean).join(" · "),
      nota: (n.nota as string | null) ?? null,
    };
  });
  const camino: CaminoView[] = pedidos.map((c) => {
    const first = c.items[0];
    const qty = c.items.length === 1 && first?.unit ? qtyLegible(first.qty_pedida, { unit: first.unit, pack_qty: first.pack_qty, pieza_qty: first.pieza_qty, pack_label: first.pack_label, stock_critico: 0, stock_min: 0, stock_objetivo: null }) : `${c.items.length} productos`;
    return {
      id: c.id,
      nombre: c.items.length > 1 ? `${first?.nombre ?? "Pedido"} y ${c.items.length - 1} más` : first?.nombre ?? `Pedido n.º ${c.folio}`,
      qty,
      meta: `${c.proveedor_name ?? "Sin proveedor"} · ${llegaLabel(c.entrega_esperada, today)} · n.º ${c.folio}`,
      evidencia: evidenciaDe(c, chats[c.id]),
    };
  });
  const recibidosMovil: RecibidoView[] = recibidos.map((c) => ({
    id: c.id,
    nombre: c.items.length > 1 ? `${c.items[0]?.nombre} y ${c.items.length - 1} más` : c.items[0]?.nombre ?? `Pedido n.º ${c.folio}`,
    meta: `${c.proveedor_name ?? "Sin proveedor"} · n.º ${c.folio}${c.recibido_at ? ` · recibido ${fechaCorta(todayInTz(tz, new Date(c.recibido_at)))}` : ""}`,
    evidencia: evidenciaDe(c, chats[c.id]),
  }));
  const recibidosHoy = recibidos
    .filter((c) => c.recibido_at && horaLocal(c.recibido_at).fecha === today)
    .map((c) => ({ id: c.id, nombre: c.items.length > 1 ? `${c.items[0]?.nombre} y ${c.items.length - 1} más` : c.items[0]?.nombre ?? `Pedido n.º ${c.folio}` }));
  const resumen = totales(movil, nuevos);

  return {
    today,
    raw: { data, pedidos, recibidos, chats, porConfirmar, mensajeDe, lineasDe },
    movil: {
      negocio,
      datos: { direccion: datos.direccion, recibe: datos.recibe },
      recibidos: recibidosMovil,
      hora: horaLocal(new Date().toISOString()).hora,
      grupos: movil,
      unidades,
      nuevos,
      camino,
      porConfirmar,
      today,
      recibidosHoy,
      proveedores: data.proveedores.map((p) => ({ id: p.id, name: p.name })),
      total: resumen.total,
      agotados: resumen.agotados,
    },
  };
}
