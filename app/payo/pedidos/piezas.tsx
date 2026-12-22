"use client";

import * as React from "react";
import { ChevronDown, Loader2 } from "lucide-react";
import type { EvidenciaView } from "@/app/(admin)/inventario/pedidos/chat-pedido";
import { cn } from "@/lib/utils";

// Payo's look (same values as payo-screen.tsx): cream, coffee lines, one yellow button per step.
export const CREMA = "#f9f7e8";
export const PAPEL = "#fffdf2";
export const CAFE = "#502b1c";
export const AMARILLO = "#f1a900";
export const ROJO = "#a82a18";
export const campo = "w-full min-w-0 h-12 rounded-2xl border-2 border-[#502b1c] bg-[#f9f7e8] px-3.5 text-[17px] text-[#502b1c] placeholder:text-[#502b1c]/50";
export const enlace = "min-h-11 px-1 text-[15px] font-medium text-[#502b1c] underline underline-offset-4 disabled:opacity-40";

export function Boton({ ocupado, children, ...p }: { ocupado?: boolean } & React.ComponentProps<"button">) {
  return (
    <button type="button" {...p} disabled={p.disabled || ocupado} className="w-full min-h-12 rounded-full border-2 border-[#502b1c] px-5 flex items-center justify-center gap-2 text-[17px] font-bold disabled:opacity-50" style={{ background: AMARILLO, color: CAFE }}>
      {ocupado ? <Loader2 size={20} className="animate-spin" aria-label="Guardando" /> : children}
    </button>
  );
}

/** One order or supplier: closed it is two lines; open it shows what to do. */
export function Tarjeta({ titulo, sub, alerta, abierta, onToggle, children }: { titulo: string; sub: string; alerta?: boolean; abierta: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <section aria-label={titulo} className="rounded-[20px] border-2 border-[#502b1c]" style={{ background: PAPEL }}>
      <button type="button" aria-expanded={abierta} onClick={onToggle} className="w-full min-h-16 px-4 py-3 flex items-center gap-3 text-left">
        <span className="flex-1 min-w-0">
          <span className="block font-slab text-[17px] leading-6">{titulo}</span>
          <span className="block text-[15px] leading-[21px]" style={{ color: alerta ? ROJO : "#606060", fontWeight: alerta ? 700 : 400 }}>{sub}</span>
        </span>
        <ChevronDown size={20} className={cn("shrink-0 transition-transform", abierta && "rotate-180")} />
      </button>
      {abierta && <div className="px-4 pb-4 flex flex-col gap-3">{children}</div>}
    </section>
  );
}

/** Two or more answers, one chosen. */
export function Opciones<T extends string>({ label, valor, opciones, onChange }: { label: string; valor: T | null; opciones: readonly { id: T; texto: string }[]; onChange: (v: T) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="grid grid-cols-2 gap-2">
      {opciones.map((o) => (
        <button key={o.id} type="button" role="radio" aria-checked={valor === o.id} onClick={() => onChange(o.id)} className="min-h-12 rounded-2xl border-2 border-[#502b1c] px-3 py-1.5 text-[15px] leading-5 font-medium" style={valor === o.id ? { background: CAFE, color: CREMA } : { background: CREMA, color: CAFE }}>
          {o.texto}
        </button>
      ))}
    </div>
  );
}

/** Did it leave the café's WhatsApp, and what the supplier answered. */
export function Chat({ e, sinConfirmar }: { e: EvidenciaView; sinConfirmar?: boolean }) {
  const sinSalir = sinConfirmar && !!e.codigo && !e.enviado && e.conWhatsapp;
  if (!sinSalir && !e.enviado && !e.mensajes.length) return null;
  return (
    <div data-evidencia className="flex flex-col gap-2 text-[15px] leading-[21px]">
      {sinSalir && <p className="m-0 font-bold" style={{ color: ROJO }}>El mensaje no ha salido del WhatsApp del café.</p>}
      {e.enviado && !e.mensajes.length && <p className="m-0 text-[#606060]">Enviado {e.enviado}</p>}
      {e.mensajes.length > 0 && (
        <details>
          <summary className="min-h-11 flex items-center cursor-pointer font-medium underline underline-offset-4">Ver chat{e.mensajes.some((m) => m.autor === "proveedor") ? "" : " · aún no responde"}</summary>
          <div className="flex flex-col gap-2 max-h-80 overflow-y-auto pt-1">
            {e.mensajes.map((m, i) => (
              <div key={i} className={cn("max-w-[85%] rounded-2xl px-3 py-2", m.autor === "cafe" ? "self-end" : "self-start border-2 border-[#502b1c]")} style={m.autor === "cafe" ? { background: CAFE, color: CREMA } : { background: CREMA }}>
                <p className="m-0 whitespace-pre-wrap break-words">{m.texto}</p>
                <p className="m-0 text-[13px] opacity-80 text-right">{m.hora}</p>
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
