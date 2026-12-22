"use client";

import * as React from "react";
import { updateRecibo } from "../_actions";
import { Button, Field, TextArea } from "@/components/ui";

export type ReciboInitial = {
  recibo_nombre: string;
  recibo_encabezado: string;
  recibo_pie: string;
  transferencia_llave: string;
  transferencia_titular: string;
  datafono_liquidacion: string;
  meta_diaria: string;
  base_caja: string;
  aprobaciones_whatsapp: string;
  domiciliarios: string;
  puntos_cercanos: string;
  pedido_direccion: string;
  pedido_recibe: string;
};

/**
 * What the POS prints on the customer's receipt (80 mm printer) and shows on
 * the payment pages. Empty fields are simply left off.
 */
export function ReciboForm({ initial }: { initial: ReciboInitial }) {
  const [v, setV] = React.useState(initial);
  const [pending, startTransition] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const [saved, setSaved] = React.useState(false);
  const field = (k: keyof ReciboInitial) => ({
    value: v[k],
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => { setSaved(false); setV((p) => ({ ...p, [k]: e.target.value })); },
  });

  function save() {
    setError(null);
    setSaved(false);
    startTransition(async () => {
      const r = await updateRecibo(v);
      if ("error" in r && r.error) setError(r.error);
      else setSaved(true);
    });
  }

  return (
    <div className="flex flex-col gap-5">
      <Field label="Nombre en el recibo" hint="Va grande debajo del ícono, en la precuenta y la comanda. Vacío = el nombre de la organización." maxLength={60} placeholder="Café Pa'Yo" {...field("recibo_nombre")} />
      <TextArea
        label="Encabezado del recibo"
        hint="Va debajo del nombre: ciudad, redes, NIT, teléfono… una cosa por línea."
        rows={4}
        maxLength={300}
        placeholder={"NIT 123.456.789-0\nCalle 00 # 00-00, Barrio\nTel. 300 000 0000"}
        {...field("recibo_encabezado")}
      />
      <TextArea
        label="Pie del recibo"
        hint="La frase grande del cierre. Vacío = «Tómalo con calma.»"
        rows={2}
        maxLength={200}
        placeholder="Tómalo con calma."
        {...field("recibo_pie")}
      />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 border-t border-line pt-5">
        <Field label="Llave Bre-B / cuenta" hint="Se muestra al cobrar por transferencia." maxLength={80} {...field("transferencia_llave")} />
        <Field label="Titular de la cuenta" maxLength={80} {...field("transferencia_titular")} />
        <Field label="Datáfono: cuándo llega la plata" hint="Ej.: 1–2 días hábiles." maxLength={60} {...field("datafono_liquidacion")} />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 border-t border-line pt-5">
        <Field label="Meta de ventas del día" hint="El equipo la ve en el POS (Hoy en ventas). La semana = 7 × la del día. Vacía = sin meta." inputMode="numeric" placeholder="600.000" maxLength={20} {...field("meta_diaria")} />
        <Field label="Base de caja" hint="Lo que cada «Cierre del día» deja en el cajón para el siguiente turno; lo demás va al sobre. La tablet deja primero monedas y billetes pequeños." inputMode="numeric" placeholder="300.000" maxLength={20} {...field("base_caja")} />
        <Field label="WhatsApp para aprobar descuentos" hint="Cuando la caja pide un descuento, le llega aquí un mensaje con el enlace para aprobarlo." inputMode="tel" placeholder="300 000 0000" maxLength={20} {...field("aprobaciones_whatsapp")} />
      </div>
      <div className="border-t border-line pt-5">
        <TextArea
          label="Domiciliarios"
          hint="Uno por línea: nombre y WhatsApp. En el POS, «Contactar domiciliario» abre WhatsApp con el pedido listo para enviárselo."
          placeholder={"Danny 314 469 5514"}
          rows={3}
          maxLength={600}
          {...field("domiciliarios")}
        />
        <TextArea
          label="Entregas cercanas gratis"
          hint="Puntos a los que llevamos el pedido sin costo y sin domiciliario. Uno por línea: el nombre y, después de «:», cómo le dicen los clientes. El agente de WhatsApp guarda el pedido con el nombre."
          placeholder={"Droguería Multisalud"}
          rows={3}
          maxLength={600}
          {...field("puntos_cercanos")}
        />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 border-t border-line pt-5">
        <Field label="Pedidos a proveedores: dirección" hint="Va arriba en cada pedido que se envía por WhatsApp desde Inventario › Pedidos." placeholder="Carrera 14 #33B - 04, Yopal, Casanare" maxLength={160} {...field("pedido_direccion")} />
        <Field label="Pedidos a proveedores: quién recibe" hint="Nombre y teléfono. Vacío = no se pone en el mensaje." placeholder="Nombre · 300 000 0000" maxLength={80} {...field("pedido_recibe")} />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" onClick={save} loading={pending}>Guardar</Button>
        {saved ? <span className="text-ok font-semibold">✓ Cambios guardados</span> : null}
        {error ? <span role="alert" className="text-late font-semibold">{error}</span> : null}
      </div>
    </div>
  );
}
