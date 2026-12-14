"use client";

import * as React from "react";
import { FlowBar, PiezasPicker } from "./parts";
import { plata } from "./model";
import { IcoAlerta, IcoCheck } from "./icons";

/**
 * «Verificar caja»: count the drawer and compare it with what it should
 * hold right now. Only counts and shows — nothing is saved, no window
 * resets, no base, no sobre. For an official count use «Contar la caja».
 */
export function VerificarFlow({ esperado, onSalir }: { esperado: number; onSalir: () => void }) {
  const [piezas, setPiezas] = React.useState<Record<number, number>>({});
  const contado = Object.entries(piezas).reduce((s, [v, c]) => s + Number(v) * c, 0);
  const diferencia = contado - esperado;
  const empezado = contado > 0;
  const tono = !empezado ? undefined : diferencia === 0 ? "var(--green)" : diferencia < 0 ? "var(--red)" : "var(--amber)";

  return (
    <>
      <FlowBar back="Volver" onBack={onSalir} title="Verificar caja" tone="ink" pick="Solo contar · no se guarda" />
      <div className="cj-split">
        <section className="cj-col cj-verif">
          <PiezasPicker piezas={piezas} onChange={setPiezas} verbo="entra" tone="in" titulo="Cuenta los billetes y monedas del cajón" editable />
        </section>
        <aside className="cj-aside">
          <div className="cj-card" style={{ padding: "18px 20px" }}>
            <span className="cj-lab">Debería haber</span>
            <span className="cj-slab cj-total"><span className="ui-money">{plata(esperado)}</span></span>
            <span className="cj-lab" style={{ marginTop: 10 }}>Contaste</span>
            <span className="cj-slab cj-total"><span className="ui-money">{plata(contado)}</span></span>
            <span className="cj-lab" style={{ marginTop: 10 }}>Diferencia</span>
            <span className="cj-slab cj-total" style={{ color: tono }}>
              <span className="ui-money">{empezado ? `${diferencia > 0 ? "+" : diferencia < 0 ? "−" : ""}${plata(Math.abs(diferencia))}` : "—"}</span>
            </span>
          </div>
          {empezado &&
            (diferencia === 0 ? (
              <div className="cj-warn green"><IcoCheck />La caja cuadra.</div>
            ) : (
              <div className="cj-warn red">
                <IcoAlerta />
                {diferencia < 0 ? `Faltan ${plata(-diferencia)}.` : `Sobran ${plata(diferencia)}.`} Vuelve a contar; si sigue igual, revisa las entradas y salidas de hoy o avisa al dueño.
              </div>
            ))}
          <span className="cj-mute" style={{ fontSize: 12, lineHeight: 1.45 }}>
            Esta verificación no se guarda ni cambia la caja. Para el cambio de turno o el cierre usa «Contar la caja».
          </span>
          <div className="cj-grow" />
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="cj-btn" onClick={() => setPiezas({})}>Empezar de nuevo</button>
            <button type="button" className="cj-btn dark" style={{ flex: 1 }} onClick={onSalir}>Listo</button>
          </div>
        </aside>
      </div>
    </>
  );
}
