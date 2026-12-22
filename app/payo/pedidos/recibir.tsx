"use client";

import * as React from "react";
import { Camera, Check, Loader2 } from "lucide-react";
import { recibirPedido, subirFotoCompra } from "@/app/turno/pedidos/actions";
import type { Pedido } from "@/app/turno/pedidos/pedidos-screen";
import { achicarFoto } from "@/lib/achicar-foto";
import { parseMonto } from "@/lib/caja/movimientos";
import { errorRecepcion, PAGO_RECEPCION, PAGOS_RECEPCION, type PagoRecepcion } from "@/lib/compras/recepcion";
import { parseCount } from "@/lib/inventario/conteo";
import { posMoney } from "@/lib/pos/types";
import { AMARILLO, Boton, CAFE, campo, CREMA, Opciones, ROJO } from "./piezas";

const num = (n: number) => String(n).replace(".", ",");

/** What came against what was ordered, two photos, the invoice and how it was paid. */
export function Recibir({ p, onHecho }: { p: Pedido; onHecho: (msg: string) => void }) {
  // Per line: null = not checked yet; the typed text when it came different.
  const [llego, setLlego] = React.useState<Record<string, string>>({});
  const [distinto, setDistinto] = React.useState<Record<string, boolean>>({});
  const [fotoRecibido, setFotoRecibido] = React.useState<string | null>(null);
  const [fotoFactura, setFotoFactura] = React.useState<string | null>(null);
  const [total, setTotal] = React.useState("");
  const [pago, setPago] = React.useState<PagoRecepcion | null>(p.yaPagado > 0 ? "dueno" : p.pagarDeCaja ? "efectivo_caja" : null);
  const [nota, setNota] = React.useState("");
  const [ocupado, setOcupado] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function enviar(e: React.FormEvent) {
    e.preventDefault();
    if (ocupado) return;
    const t = parseMonto(total);
    const lineas = p.lineas.map((l) => ({ itemId: l.id, recibida: (llego[l.id] ?? "").trim() ? parseCount(llego[l.id]) : null, costo: null }));
    const mal = errorRecepcion({ lineas, fotoRecibido, fotoFactura, facturaTotal: t, pago });
    if (mal) return setError(mal);
    const resta = Math.max(0, (t ?? 0) - p.yaPagado);
    if (pago === "efectivo_caja" && resta === 0) return setError("El dueño ya pagó todo el pedido: elige «Ya lo pagó el dueño».");
    if (pago === "efectivo_caja" && !window.confirm(`Salen ${posMoney(resta)} de la caja. ¿Continuar?`)) return;
    setOcupado(true);
    setError(null);
    try {
      const r = await recibirPedido({ compraId: p.id, lineas, fotoRecibido, fotoFactura, facturaTotal: t, pago, nota: nota.trim() || undefined });
      if (!r.ok) return setError(r.error);
      onHecho(`Pedido de ${p.proveedor} recibido.${r.salida ? ` Salieron ${posMoney(r.salida)} de la caja.` : ""}`);
    } catch {
      setError("Sin conexión. Intenta otra vez.");
    } finally {
      setOcupado(false);
    }
  }

  return (
    <form onSubmit={(e) => void enviar(e)} aria-label={`Recibir pedido de ${p.proveedor}`} className="flex flex-col gap-4">
      {p.nota && <p className="m-0 text-[15px] leading-[21px]">«{p.nota}»</p>}
      <ul className="m-0 p-0 list-none">
        {p.lineas.map((l) => {
          const ok = !distinto[l.id] && !!llego[l.id];
          return (
            <li key={l.id} data-linea={l.nombre} className="flex items-center gap-3 min-h-16 py-2 border-b-2 border-[#502b1c]/15">
              <button type="button" role="checkbox" aria-checked={ok} aria-label={`${l.nombre}: llegó completo`} onClick={() => { setDistinto((d) => ({ ...d, [l.id]: false })); setLlego((x) => ({ ...x, [l.id]: ok ? "" : num(l.pedida) })); }} className="size-11 shrink-0 grid place-items-center rounded-full border-2 border-[#502b1c]" style={{ background: ok ? AMARILLO : CREMA }}>
                {ok && <Check size={22} strokeWidth={3} />}
              </button>
              <span className="flex-1 min-w-0">
                <span className="block text-base leading-[21px] font-bold">{l.nombre}</span>
                <span className="block text-[15px] leading-5 text-[#606060]">{num(l.pedida)} {l.enQue}</span>
              </span>
              {distinto[l.id] ? (
                <input autoFocus value={llego[l.id] ?? ""} onChange={(e) => setLlego((x) => ({ ...x, [l.id]: e.target.value }))} inputMode="decimal" placeholder="Llegó" aria-label={`Cuánto llegó de ${l.nombre}`} className={campo} style={{ width: 88, textAlign: "center" }} />
              ) : (
                <button type="button" onClick={() => { setDistinto((d) => ({ ...d, [l.id]: true })); setLlego((x) => ({ ...x, [l.id]: "" })); }} className="min-h-11 px-1 text-[15px] font-medium underline underline-offset-4">Diferente</button>
              )}
            </li>
          );
        })}
      </ul>
      <div className="grid grid-cols-2 gap-2">
        <Foto compraId={p.id} kind="recibido" texto="Lo que llegó" lista={!!fotoRecibido} onChange={setFotoRecibido} />
        <Foto compraId={p.id} kind="factura" texto="Factura" lista={!!fotoFactura} onChange={setFotoFactura} />
      </div>
      <input value={total} onChange={(e) => setTotal(e.target.value)} inputMode="numeric" placeholder="Total de la factura" aria-label="Total de la factura" className={campo} />
      {p.yaPagado > 0 && <p className="m-0 text-[15px] font-bold">El dueño ya pagó {posMoney(p.yaPagado)}.</p>}
      <Opciones label="Cómo se pagó" valor={pago} onChange={setPago} opciones={PAGOS_RECEPCION.map((m) => ({ id: m, texto: PAGO_RECEPCION[m].label }))} />
      <input value={nota} onChange={(e) => setNota(e.target.value)} maxLength={300} placeholder="Nota (opcional)" aria-label="Nota" className={campo} />
      {error && <p role="alert" className="m-0 text-[15px] font-bold" style={{ color: ROJO }}>{error}</p>}
      <Boton type="submit" ocupado={ocupado}>Recibir pedido</Boton>
    </form>
  );
}

function Foto({ compraId, kind, texto, lista, onChange }: { compraId: string; kind: "recibido" | "factura"; texto: string; lista: boolean; onChange: (path: string) => void }) {
  const ref = React.useRef<HTMLInputElement>(null);
  const [ocupado, setOcupado] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  async function elegir(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setOcupado(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.set("file", await achicarFoto(file), `${kind}.jpg`);
      fd.set("compra_id", compraId);
      fd.set("kind", kind);
      const r = await subirFotoCompra(fd);
      if (r.ok) onChange(r.path);
      else setError(r.error);
    } catch {
      setError("No se pudo subir la foto.");
    } finally {
      setOcupado(false);
    }
  }
  return (
    <div>
      <input ref={ref} type="file" accept="image/*" capture="environment" onChange={(e) => void elegir(e)} aria-label={`Foto: ${texto}`} className="hidden" />
      <button type="button" onClick={() => ref.current?.click()} disabled={ocupado} className={`w-full rounded-2xl border-2 border-[#502b1c] flex flex-col items-center justify-center gap-1 text-[15px] font-medium ${lista ? "" : "border-dashed"}`} style={{ minHeight: 84, background: lista ? AMARILLO : CREMA, color: CAFE }}>
        {ocupado ? <Loader2 size={22} className="animate-spin" /> : lista ? <Check size={22} strokeWidth={3} /> : <Camera size={22} />}
        {texto}
      </button>
      {error && <p role="alert" className="m-0 mt-1 text-sm font-bold" style={{ color: ROJO }}>{error}</p>}
    </div>
  );
}
