import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { getActiveSede } from "@/lib/data/sede";
import { agruparPorProveedor, waLink } from "@/lib/compras/compras";
import { evidenciaDe } from "./chat-pedido";
import { cantidadLegible, nombrePaquete, piezaDe } from "@/lib/inventario/niveles";
import { todayIdxOf } from "@/lib/turno/state";
import { fechaCorta, todayInTz } from "@/lib/utils";
import { buttonClass } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/top-bar";
import { ComprasClient, type GrupoView, type PedidoView } from "./compras-client";
import { Recibidos } from "./recibidos";
import { PorPedirMobile } from "./por-pedir-mobile";
import { totalCompra } from "@/lib/compras/pagos";
import { cargarPedidos } from "./cargar";

export const dynamic = "force-dynamic";
export const metadata = { title: "Pedidos · Comanda" };

/**
 * Purchasing for the owner: what there is to order, by supplier (levels,
 * faltantes and what the team asked for from the tablet), with whoever is due
 * today first; one tap turns a supplier's lines into an order with the
 * WhatsApp message ready. Then the orders sent, confirmed and received.
 * The phone view is the same one Payo shows the admin (/payo/pedidos).
 */
export default async function ComprasPage() {
  const [{ profile, supabase }, sede] = await Promise.all([requireAdmin(), getActiveSede()]);
  const tz = sede?.tz ?? "America/Bogota";
  const { today, raw, movil } = await cargarPedidos(supabase, profile.organization_id, tz, sede?.name ?? null);
  const { data, pedidos, recibidos, chats, porConfirmar, mensajeDe, lineasDe } = raw;
  const itemById = new Map(data.items.map((i) => [i.id, i]));

  const grupos: GrupoView[] = agruparPorProveedor(data.lineas, data.proveedores, todayIdxOf(today)).map((g) => ({
    proveedor: g.proveedor ? { id: g.proveedor.id, name: g.proveedor.name, whatsapp: g.proveedor.whatsapp, dias: g.proveedor.dias_pedido_idx } : null,
    toca: g.toca,
    faltan: g.faltan,
    lineas: g.lineas.map((l) => {
      const it = l.ingredienteId ? itemById.get(l.ingredienteId) : undefined;
      const pieza = it ? piezaDe(it) : null;
      return {
        key: l.key,
        nombre: l.nombre,
        nivel: l.nivel,
        motivos: l.motivos,
        notas: l.notas,
        solicitudId: l.ingredienteId ? null : l.solicitudIds[0] ?? null,
        hay: it ? (it.stock < 0 ? "sin dato" : cantidadLegible(it.stock, it)) : null,
        qty: l.qty,
        // What the quantity is typed in: pieces when the item has one, else its unit.
        pieza,
        enQue: it ? (pieza ? nombrePaquete(it, 2) : it.unit) : "und",
      };
    }),
  }));

  const enCamino: PedidoView[] = pedidos.map((c) => {
    const lineas = lineasDe(c);
    return {
      id: c.id,
      folio: c.folio,
      proveedor: c.proveedor_name ?? "Sin proveedor",
      pedido: fechaCorta(todayInTz(tz, new Date(c.pedido_at))),
      llega: c.entrega_esperada ? fechaCorta(c.entrega_esperada) : null,
      atrasado: !!c.entrega_esperada && c.entrega_esperada < today,
      lineas,
      wa: waLink(c.proveedor_whatsapp, mensajeDe(c, lineas)),
      total: totalCompra(c),
      pagos: c.pagos,
      evidencia: evidenciaDe(c, chats[c.id]),
    };
  });

  return (
    <div>
      <div className="md:hidden">
        <PorPedirMobile {...movil} />
      </div>
      <div className="hidden md:block">
      <PageHeader
        title="Pedidos"
        sub="Por pedir, confirmados y recibidos"
        actions={
          <>
            <Link href="/importar-factura" className={buttonClass({ variant: "ghost", size: "sm" })}>Desde una foto</Link>
            <Link href="/inventario/proveedores" className={buttonClass({ variant: "ghost", size: "sm" })}>Proveedores</Link>
          </>
        }
      />
      <ComprasClient
        grupos={grupos}
        enCamino={enCamino}
        porConfirmar={porConfirmar}
        proveedores={data.proveedores.map((p) => ({ id: p.id, name: p.name, whatsapp: p.whatsapp, dias: p.dias_pedido_idx, entregaDias: p.entrega_dias }))}
        items={data.items.map((i) => { const pieza = piezaDe(i); return { id: i.id, name: i.name, enQue: pieza ? nombrePaquete(i, 2) : i.unit }; })}
        today={today}
        recibidos={<Recibidos compras={recibidos} tz={tz} today={today} chats={chats} />}
      />
      </div>
    </div>
  );
}
