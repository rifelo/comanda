"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronLeft, Minus, Plus } from "lucide-react";
import { toast } from "@/components/ui";
import { armarPedido, cancelarPedidoAction, confirmarPedido, nuevoALista, recibirRapido } from "@/app/(admin)/inventario/pedidos/actions";
import type { BorradorView } from "@/app/(admin)/inventario/pedidos/confirmar-pedido";
import type { ItemUnidad, NuevoView } from "@/app/(admin)/inventario/pedidos/por-pedir-mobile";
import { descartarSugerencia } from "@/app/(admin)/inventario/sugerencias/actions";
import type { Pedido, PedidoRecibido } from "@/app/turno/pedidos/pedidos-screen";
import { parseMonto } from "@/lib/caja/movimientos";
import { ajustar, qtyLegible, type PorPedirGrupo } from "@/lib/compras/por-pedir";
import { posMoney } from "@/lib/pos/types";
import { Boton, CAFE, campo, Chat, CREMA, enlace, Opciones, PAPEL, ROJO, Tarjeta } from "./piezas";
import { Recibir } from "./recibir";

interface Pedir {
  grupos: PorPedirGrupo[];
  unidades: Record<string, ItemUnidad>;
  nuevos: NuevoView[];
  porConfirmar: BorradorView[];
  proveedores: { id: string; name: string }[];
  today: string;
}
type Vista = "pedir" | "confirmados" | "recibidos";
type Resultado = { ok: true } | { ok: false; error: string };

const num = (n: number) => String(n).replace(".", ",");
const cuantos = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;

/**
 * Supplier orders in Payo: one list per state, each row two lines; tapping it
 * opens only what has to be done with it. `pedir` = the admin's part; without
 * it the team sees «Confirmados» (to receive them) and «Recibidos».
 */
export function PedidosPayo({ pedir, pedidos, recibidos }: { pedir: Pedir | null; pedidos: Pedido[]; recibidos: PedidoRecibido[] }) {
  const router = useRouter();
  const [vista, setVista] = React.useState<Vista>(pedir ? "pedir" : "confirmados");
  const [abierta, setAbierta] = React.useState<string | null>(null);
  const [ocupado, setOcupado] = React.useState<string | null>(null);
  // Done here and not yet gone from the server's lists: hidden right away.
  const [listas, setListas] = React.useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) => ({ abierta: abierta === id, onToggle: () => setAbierta((a) => (a === id ? null : id)) });
  const mal = (texto: string) => toast(texto, "late", 5000);
  const hecho = (id: string, texto: string) => {
    toast(texto, "ok", 5000);
    setListas((l) => new Set(l).add(`${vista}:${id}`));
    setAbierta(null);
    router.refresh();
  };
  const quedan = <T extends { id: string }>(v: Vista, filas: T[]) => filas.filter((f) => !listas.has(`${v}:${f.id}`));
  const porConfirmar = quedan("pedir", pedir?.porConfirmar ?? []);
  const nuevos = quedan("pedir", pedir?.nuevos ?? []);
  const grupos = pedir?.grupos ?? [];
  const porLlegar = quedan("confirmados", pedidos);

  async function hacer(id: string, accion: () => Promise<Resultado>, listo: string) {
    if (ocupado) return;
    setOcupado(id);
    try {
      const r = await accion();
      if (r.ok) hecho(id, listo);
      else mal(r.error);
    } catch {
      mal("Sin conexión. Intenta otra vez.");
    } finally {
      setOcupado(null);
    }
  }

  const tabs: [Vista, string, number][] = [
    ...(pedir ? [["pedir", "Por pedir", porConfirmar.length + nuevos.length + grupos.length] as [Vista, string, number]] : []),
    ["confirmados", "Confirmados", porLlegar.length],
    ["recibidos", "Recibidos", 0],
  ];

  return (
    <div className="min-h-dvh" style={{ background: CREMA, color: CAFE, fontFamily: "var(--pym-body), system-ui, sans-serif" }}>
      <div className="max-w-2xl mx-auto px-4 pt-3.5 pb-10 flex flex-col gap-3">
        <header className="flex items-center gap-3">
          <Link href="/payo" aria-label="Volver a Payo" className="size-11 shrink-0 grid place-items-center rounded-full border-2 border-[#502b1c]" style={{ color: CAFE }}>
            <ChevronLeft size={22} strokeWidth={2.4} />
          </Link>
          <h1 className="m-0 uppercase text-[30px] leading-none font-normal" style={{ fontFamily: "var(--pym-display), 'Arial Black', sans-serif" }}>Pedidos</h1>
        </header>

        <div role="tablist" aria-label="Pedidos" className="flex rounded-full border-2 border-[#502b1c] p-1" style={{ background: PAPEL }}>
          {tabs.map(([id, texto, n]) => (
            <button key={id} type="button" role="tab" aria-selected={vista === id} onClick={() => { setVista(id); setAbierta(null); }} className="flex-auto min-h-11 rounded-full px-2 text-[15px] font-bold whitespace-nowrap" style={vista === id ? { background: CAFE, color: CREMA } : { color: CAFE }}>
              {texto}{n > 0 ? ` ${n}` : ""}
            </button>
          ))}
        </div>

        {vista === "pedir" && pedir && (
          <>
            {tabs[0][2] === 0 && <Vacio>No hay nada por pedir.</Vacio>}
            {porConfirmar.map((p) => (
              <Tarjeta key={p.id} titulo={p.proveedor} sub={`Enviado el ${p.armado} · falta confirmar`} {...toggle(p.id)}>
                <PorConfirmar p={p} today={pedir.today} ocupado={ocupado === p.id} hacer={(a, listo) => void hacer(p.id, a, listo)} mal={mal} />
              </Tarjeta>
            ))}
            {nuevos.map((n) => (
              <Tarjeta key={n.id} titulo={n.nombre} sub="Nuevo · no está en la lista" {...toggle(n.id)}>
                <Nuevo n={n} proveedores={pedir.proveedores} ocupado={ocupado === n.id} hacer={(a, listo) => void hacer(n.id, a, listo)} />
              </Tarjeta>
            ))}
            {grupos.map((g) => {
              const id = `g:${g.proveedorId ?? ""}`;
              return (
                <Tarjeta key={id} titulo={g.nombre} sub={`${cuantos(g.lineas.length, "insumo", "insumos")}${g.agotados ? ` · ${cuantos(g.agotados, "agotado", "agotados")}` : ""}`} alerta={g.agotados > 0} {...toggle(id)}>
                  <Proveedor g={g} unidades={pedir.unidades} onHecho={(t) => hecho(id, t)} mal={mal} />
                </Tarjeta>
              );
            })}
          </>
        )}

        {vista === "confirmados" && (
          <>
            {porLlegar.length === 0 && <Vacio>No hay pedidos por llegar.</Vacio>}
            {porLlegar.map((p) => (
              <Tarjeta key={p.id} titulo={p.proveedor} sub={p.llega ? `${p.atrasado ? "Debía llegar" : "Llega"} ${p.llega === "hoy" ? "hoy" : `el ${p.llega}`}` : "Sin fecha"} alerta={p.atrasado} {...toggle(p.id)}>
                {pedir ? (
                  <>
                    <Productos lineas={p.lineas.map((l) => ({ id: l.id, nombre: l.nombre, cantidad: `${num(l.pedida)} ${l.enQue}` }))} />
                    <Chat e={p.evidencia} />
                    <Boton ocupado={ocupado === p.id} onClick={() => { if (window.confirm(`¿Llegó completo el pedido de ${p.proveedor}? Se suma al inventario.`)) void hacer(p.id, () => recibirRapido(p.id), `Pedido de ${p.proveedor} recibido.`); }}>Llegó completo</Boton>
                    <Cancelar p={p} disabled={!!ocupado} hacer={(a, listo) => void hacer(p.id, a, listo)} />
                  </>
                ) : (
                  <Recibir p={p} onHecho={(t) => hecho(p.id, t)} />
                )}
              </Tarjeta>
            ))}
          </>
        )}

        {vista === "recibidos" && (
          <>
            {recibidos.length === 0 && <Vacio>No ha llegado ningún pedido esta semana.</Vacio>}
            {recibidos.map((r) => {
              const malas = r.lineas.filter((l) => l.recibida !== l.pedida).length;
              return (
                <Tarjeta key={r.id} titulo={r.proveedor} sub={`${r.recibido} · ${malas ? cuantos(malas, "diferencia", "diferencias") : "completo"}`} alerta={malas > 0} {...toggle(r.id)}>
                  <Productos lineas={r.lineas.map((l) => ({ id: l.id, nombre: l.nombre, cantidad: l.recibida === l.pedida ? `${num(l.pedida)} ${l.enQue}` : `${l.recibida === null ? "Sin contar" : `Llegó ${num(l.recibida)}`} de ${num(l.pedida)}`, mal: l.recibida !== l.pedida }))} />
                  {(r.factura || r.pago) && <p className="m-0 text-[15px] leading-[21px]">{[r.factura ? `Factura ${posMoney(r.factura)}` : null, r.pago].filter(Boolean).join(" · ")}</p>}
                  {r.nota && <p className="m-0 text-[15px] leading-[21px]">«{r.nota}»</p>}
                  <Chat e={r.evidencia} />
                </Tarjeta>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}

const Vacio = ({ children }: { children: React.ReactNode }) => <p className="m-0 py-6 text-center text-[17px] text-[#606060]">{children}</p>;

function Productos({ lineas }: { lineas: { id: string; nombre: string; cantidad: string; mal?: boolean }[] }) {
  return (
    <ul className="m-0 p-0 list-none">
      {lineas.map((l) => (
        <li key={l.id} className="flex justify-between gap-3 py-2 border-b-2 border-[#502b1c]/15 text-base leading-[21px]">
          <span className="min-w-0">{l.nombre}</span>
          <span className="shrink-0 font-bold" style={{ color: l.mal ? ROJO : undefined }}>{l.cantidad}</span>
        </li>
      ))}
    </ul>
  );
}

type Hacer = (accion: () => Promise<Resultado>, listo: string) => void;

function Cancelar({ p, disabled, hacer }: { p: { id: string; proveedor: string }; disabled: boolean; hacer: Hacer }) {
  return (
    <button type="button" className={enlace} disabled={disabled} onClick={() => { if (window.confirm(`¿Cancelar el pedido a ${p.proveedor}?`)) hacer(() => cancelarPedidoAction(p.id), "Pedido cancelado."); }}>
      Cancelar pedido
    </button>
  );
}

/** One supplier: how much of each thing (− past one lot leaves it out) and the WhatsApp. */
function Proveedor({ g, unidades, onHecho, mal }: { g: PorPedirGrupo; unidades: Record<string, ItemUnidad>; onHecho: (t: string) => void; mal: (t: string) => void }) {
  const [qty, setQty] = React.useState<Record<string, number>>({});
  const [ocupado, setOcupado] = React.useState(false);
  const [copiar, setCopiar] = React.useState<string | null>(null);
  const cant = (l: PorPedirGrupo["lineas"][number]) => qty[l.key] ?? l.qty;
  const elegidas = g.lineas.filter((l) => cant(l) > 0);

  async function pedir() {
    if (ocupado) return;
    setOcupado(true);
    // Opened in the tap itself: a window opened after an await is blocked on phones.
    const w = g.whatsapp ? window.open("", "_blank") : null;
    try {
      const r = await armarPedido({ proveedorId: g.proveedorId, lineas: elegidas.map((l) => ({ key: l.key, qty: cant(l) })) });
      if (!r.ok) {
        w?.close();
        return mal(r.error);
      }
      if (w && r.wa) {
        w.location.href = r.wa;
        return onHecho(`Pedido a ${g.nombre} listo. Confírmalo cuando responda.`);
      }
      w?.close();
      setCopiar(r.mensaje);
    } catch {
      w?.close();
      mal("Sin conexión. Intenta otra vez.");
    } finally {
      setOcupado(false);
    }
  }

  if (copiar) {
    return (
      <>
        <p className="m-0 whitespace-pre-line text-[15px] leading-[21px]">{copiar}</p>
        <Boton onClick={() => { void navigator.clipboard?.writeText(copiar); onHecho("Mensaje copiado. Envíaselo al proveedor y confírmalo cuando responda."); }}>Copiar mensaje</Boton>
      </>
    );
  }
  return (
    <>
      <ul className="m-0 p-0 list-none">
        {g.lineas.map((l) => {
          const q = cant(l);
          const paso = (dir: 1 | -1) => setQty((m) => ({ ...m, [l.key]: dir === 1 ? (q === 0 ? l.paso : ajustar(q, l.paso, 1)) : q <= l.paso ? 0 : ajustar(q, l.paso, -1) }));
          return (
            <li key={l.key} className="flex items-center gap-2 min-h-16 py-2 border-b-2 border-[#502b1c]/15">
              <span className="flex-1 min-w-0" style={{ opacity: q ? 1 : 0.55 }}>
                <span className="block text-base leading-[21px] font-bold">{l.nombre}</span>
                <span className="block text-[15px] leading-5" style={{ color: l.marca === "agotado" && q ? ROJO : "#606060" }}>{q ? qtyLegible(q, l.ingredienteId ? unidades[l.ingredienteId] : undefined) : "No pedir"}{l.marca === "agotado" && q ? " · agotado" : ""}</span>
              </span>
              <button type="button" aria-label={`Menos ${l.nombre}`} disabled={!q} onClick={() => paso(-1)} className="size-11 shrink-0 grid place-items-center rounded-full border-2 border-[#502b1c] disabled:opacity-35"><Minus size={18} strokeWidth={2.6} /></button>
              <button type="button" aria-label={`Más ${l.nombre}`} onClick={() => paso(1)} className="size-11 shrink-0 grid place-items-center rounded-full border-2 border-[#502b1c]"><Plus size={18} strokeWidth={2.6} /></button>
            </li>
          );
        })}
      </ul>
      <Boton ocupado={ocupado} disabled={!elegidas.length} onClick={() => void pedir()}>{g.whatsapp ? "Pedir por WhatsApp" : "Armar pedido"}</Boton>
    </>
  );
}

/** Sent; the supplier answered: when it arrives, how much and how it is paid. */
function PorConfirmar({ p, today, ocupado, hacer, mal }: { p: BorradorView; today: string; ocupado: boolean; hacer: Hacer; mal: (t: string) => void }) {
  const [llega, setLlega] = React.useState(p.llegaSugerida < today ? today : p.llegaSugerida);
  const [total, setTotal] = React.useState("");
  const [pago, setPago] = React.useState<"caja" | "transferencia" | null>(null);
  function confirmar(e: React.FormEvent) {
    e.preventDefault();
    const t = parseMonto(total);
    if (!llega || llega < today) return mal("Elige el día en que llega.");
    if (t === null || t <= 0) return mal("Escribe el total del pedido.");
    if (!pago) return mal("Elige cómo se paga.");
    hacer(() => confirmarPedido({ id: p.id, llega, total: t, pago }), `Pedido a ${p.proveedor} confirmado.`);
  }
  return (
    <form onSubmit={confirmar} className="flex flex-col gap-3">
      <Productos lineas={p.lineas.map((l, i) => ({ id: String(i), ...l }))} />
      <Chat e={p.evidencia} sinConfirmar />
      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1 min-w-0 text-[15px] font-medium">Llega el<input type="date" value={llega} min={today} onChange={(e) => setLlega(e.target.value)} className={campo} /></label>
        <label className="flex flex-col gap-1 min-w-0 text-[15px] font-medium">Total<input value={total} onChange={(e) => setTotal(e.target.value)} inputMode="numeric" placeholder="$0" className={campo} /></label>
      </div>
      <Opciones label="Cómo se paga" valor={pago} onChange={setPago} opciones={[{ id: "caja", texto: "De la caja, al llegar" }, { id: "transferencia", texto: "Ya transferí" }]} />
      <Boton type="submit" ocupado={ocupado}>Confirmar pedido</Boton>
      <div className="flex justify-between gap-3">
        <Cancelar p={p} disabled={ocupado} hacer={hacer} />
        {p.wa && <a href={p.wa} target="_blank" rel="noreferrer" className={`${enlace} inline-flex items-center`}>{p.evidencia.enviado ? "Abrir WhatsApp" : "Enviar otra vez"}</a>}
      </div>
    </form>
  );
}

/** Something the team asked for that isn't in the inventory: whose is it. */
function Nuevo({ n, proveedores, ocupado, hacer }: { n: NuevoView; proveedores: { id: string; name: string }[]; ocupado: boolean; hacer: Hacer }) {
  const [prov, setProv] = React.useState("");
  return (
    <>
      {n.nota && <p className="m-0 text-[15px] leading-[21px]">«{n.nota}»</p>}
      <select value={prov} onChange={(e) => setProv(e.target.value)} aria-label="Proveedor" className={campo}>
        <option value="" disabled>¿A quién se lo pides?</option>
        {proveedores.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        <option value="otro">Otro proveedor</option>
      </select>
      <Boton ocupado={ocupado} disabled={!prov} onClick={() => hacer(() => nuevoALista({ sugerenciaId: n.id, proveedorId: prov === "otro" ? null : prov }), `${n.nombre} ya está por pedir.`)}>Agregar</Boton>
      <button type="button" className={enlace} disabled={ocupado} onClick={() => hacer(() => descartarSugerencia({ id: n.id }), "Descartado.")}>Descartar</button>
    </>
  );
}
