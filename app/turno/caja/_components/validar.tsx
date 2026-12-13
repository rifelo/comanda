"use client";

import * as React from "react";
import { DENOMINACIONES_COP, totalContado } from "@/lib/caja/arqueo";
import type { ValidarBaseInput } from "@/lib/caja/cierres";
import type { CajaCierre } from "@/lib/types";
import { fechaCorta } from "@/lib/utils";
import { FirmaPaso, type Firma, type Persona } from "./firma";
import { IcoAlerta, IcoCheck } from "./icons";
import { hora, plata } from "./model";
import { Contador, FlowBar } from "./parts";

const FRASES = ["Lo conté dos veces", "Había un billete de menos", "Sobraba", "El sobre estaba abierto"];
const TIPO: Record<CajaCierre["tipo"], string> = { entrega: "Cambio de turno", cierre: "Cierre del día", revision: "Revisión" };

type Validar = (input: ValidarBaseInput & { firma?: string }) => Promise<{ ok: true } | { ok: false; error: string }>;

/**
 * «Recibir la caja»: whoever takes the drawer (next morning, or the next
 * turno at a cambio de turno) signs with their Payo code and counts it
 * blind, piece by piece. The server compares with what was left; when it
 * doesn't match, the why is required and the difference stays with the
 * count before.
 */
export function ValidarBase({ cierre, tz, online, personas, enTablet, actorName, firmar, validate, onDone, onLater }: {
  cierre: CajaCierre;
  tz: string;
  online: boolean;
  personas: Persona[];
  enTablet: boolean;
  actorName: string;
  firmar: (profileId: string, codigo: string) => Promise<{ ok: true; firma: string; nombre: string } | { ok: false; error: string }>;
  validate: Validar;
  onDone: () => void;
  onLater: () => void;
}) {
  const [firma, setFirma] = React.useState<Firma | null>(null);
  const [cant, setCant] = React.useState<Record<string, number>>({});
  const [comparado, setComparado] = React.useState(false);
  const [porque, setPorque] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const lines = DENOMINACIONES_COP.map((valor) => ({ valor, cantidad: cant[valor] ?? 0 }));
  const contado = totalContado(lines);
  const base = cierre.base_dejada_cop;
  const dif = contado - base;
  const fecha = cierre.shift_date ?? cierre.submitted_at.slice(0, 10);
  const origen = `${TIPO[cierre.tipo]} · contó ${cierre.counted_by_name ?? "—"} · ${fechaCorta(fecha)} ${hora(cierre.submitted_at, tz)}`;

  async function send() {
    if (busy) return;
    setBusy(true);
    setError(null);
    const r = await validate({
      cierreId: cierre.id,
      ok: dif === 0,
      nota: dif === 0 ? undefined : porque.trim(),
      denominaciones: lines.filter((l) => l.cantidad > 0),
      firma: firma?.firma ?? undefined,
    });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    onDone();
  }

  return (
    <>
      <FlowBar back="Ahora no" onBack={onLater} title="Recibir la caja" tone="ink" pick={firma ? `Recibe ${firma.nombre.split(" ")[0]}` : origen} />
      {!firma ? (
        <FirmaPaso
          titulo="¿Quién recibe la caja?"
          ayuda={`La dejaron en el cajón (${origen}). Quien la recibe la cuenta antes de vender en efectivo.`}
          personas={personas}
          enTablet={enTablet}
          actorName={actorName}
          online={online}
          firmar={firmar}
          onFirmado={setFirma}
        />
      ) : !comparado ? (
        <div className="cj-split">
          <section className="cj-col">
            <span className="cj-lab">Cuenta lo que hay en el cajón</span>
            <div className="cj-den-grid">
              {DENOMINACIONES_COP.map((valor) => {
                const c = cant[valor] ?? 0;
                return (
                  <div key={valor} className="cj-den-card" data-on={c > 0 ? "1" : undefined}>
                    <span className="cj-den-card-top">
                      <b className="cj-slab"><span className="ui-money">{plata(valor)}</span></b>
                      <span className="cj-mute" style={{ fontSize: 12 }}>= {plata(c * valor)}</span>
                    </span>
                    <span className="cj-den-card-row">
                      <Contador value={c} onChange={(v) => setCant((x) => ({ ...x, [valor]: v }))} label={`${valor >= 2000 ? "Billetes" : "Monedas"} de ${plata(valor)}`} />
                    </span>
                  </div>
                );
              })}
            </div>
          </section>
          <aside className="cj-aside">
            <div className="cj-card" style={{ padding: "18px 20px" }}>
              <span className="cj-lab">Total contado</span>
              <span className="cj-slab cj-total"><span className="ui-money">{plata(contado)}</span></span>
            </div>
            <div className="cj-info">A ciegas: lo que dejaron se muestra después de contar.</div>
            <div className="cj-grow" />
            <button type="button" className="cj-btn dark big" onClick={() => setComparado(true)}>Comparar</button>
          </aside>
        </div>
      ) : (
        <div className="cj-col" style={{ maxWidth: 640 }}>
          <div className="cj-vs">
            <div className="cj-card"><span className="cj-lab">Contaste</span><span className="cj-slab"><span className="ui-money">{plata(contado)}</span></span></div>
            <div className="cj-card"><span className="cj-lab">Dejaron</span><span className="cj-slab"><span className="ui-money">{plata(base)}</span></span></div>
          </div>
          <div className={`cj-diff ${dif === 0 ? "ok" : dif < 0 ? "bad" : "over"}`}>
            <span className="cj-lab" style={{ color: "inherit" }}>Diferencia</span>
            <b className="cj-slab">{dif === 0 ? "Está completa ✓" : dif < 0 ? `Faltan ${plata(-dif)}` : `Sobran ${plata(dif)}`}</b>
          </div>
          {dif !== 0 && (
            <>
              <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="cj-lab">¿Por qué? · obligatorio</span>
                <input className="cj-field sm" value={porque} onChange={(e) => setPorque(e.target.value.slice(0, 300))} aria-label="Por qué la caja es distinta" />
              </label>
              <div className="cj-chips">
                {FRASES.map((f) => (
                  <button key={f} type="button" className="cj-chip" style={{ minHeight: 48, fontSize: 13, padding: "6px 12px" }} aria-pressed={porque === f} onClick={() => setPorque(f)}>{f}</button>
                ))}
              </div>
              <span className="cj-fine">El dueño lo ve en el panel. La diferencia queda en el conteo anterior, no en el tuyo.</span>
            </>
          )}
          {error && <div role="alert" className="cj-warn red"><IcoAlerta />{error}</div>}
          {!online && <div className="cj-warn amber"><IcoAlerta />Sin internet: recibe cuando vuelva.</div>}
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <button type="button" className="cj-btn" onClick={() => setComparado(false)}>Volver a contar</button>
            <button type="button" className={`cj-btn tall ${dif === 0 ? "green" : "red"}`} style={{ flex: 1 }} disabled={busy || !online || (dif !== 0 && porque.trim().length < 3)} onClick={() => void send()}>
              <IcoCheck size={22} w={3} />{busy ? "Guardando…" : dif === 0 ? "Recibí la caja" : `Recibí ${plata(contado)}`}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
