"use client";

/**
 * «Comisiones del equipo» in «Hoy en ventas»: the team pool of this week, live
 * (today, the week, and each person's equal share), plus a sheet with the past
 * weeks and the breakdown of any week (by day, each order with torta/pastel,
 * each rated cup). Rules in lib/pagos/comisiones.ts.
 */

import * as React from "react";
import {
  comisionesPos,
  detalleComisionesPos,
  historialComisionesPos,
  type ComisionesPosResult,
  type DetalleComisionesResult,
  type HistorialComisionesResult,
} from "../actions";
import { money } from "./ordenes";

type Vivo = Extract<ComisionesPosResult, { ok: true }>["vivo"];
type Semana = Extract<HistorialComisionesResult, { ok: true }>["semanas"][number];
type Detalle = Extract<DetalleComisionesResult, { ok: true }>["semana"];

const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const DIAS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];

const fecha = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${DIAS[dow]} ${d} ${MESES[m - 1]}`;
};
const semanaTxt = (lunes: string) => {
  const [y, m, d] = lunes.split("-").map(Number);
  const fin = new Date(Date.UTC(y, m - 1, d + 6));
  const a = `${d} ${MESES[m - 1]}`;
  const b = `${fin.getUTCDate()} ${MESES[fin.getUTCMonth()]}`;
  return `${a} – ${b}`;
};
/** "h:mm a. m." in Colombia (UTC-5), deterministic. */
const hora = (iso: string) => {
  const t = new Date(Date.parse(iso) - 5 * 3600_000);
  const h = t.getUTCHours();
  const mm = String(t.getUTCMinutes()).padStart(2, "0");
  return `${h % 12 || 12}:${mm} ${h < 12 ? "a. m." : "p. m."}`;
};
const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;

/** The live card. `sig` changes with every sale, so the numbers follow the register. */
export function ComisionesCard({ sig }: { sig: string }) {
  const [vivo, setVivo] = React.useState<Vivo | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [abierto, setAbierto] = React.useState(false);
  const req = React.useRef(0);

  const load = React.useCallback(async () => {
    const id = ++req.current;
    let r: ComisionesPosResult | null = null;
    try { r = await comisionesPos(); } catch { r = null; }
    if (id !== req.current) return;
    if (r?.ok) { setVivo(r.vivo); setError(null); }
    else if (r) setError(r.error);
    else setError("Sin conexión: las comisiones se ven con internet.");
  }, []);

  React.useEffect(() => {
    const t = window.setTimeout(() => void load(), 700);
    return () => window.clearTimeout(t);
  }, [sig, load]);
  React.useEffect(() => {
    const id = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 60_000);
    return () => window.clearInterval(id);
  }, [load]);

  return (
    <section className="card tight vt-com" aria-labelledby="vt-com">
      <div className="vt-com-h">
        <h2 id="vt-com" className="h2">Comisiones del equipo</h2>
        <button type="button" className="btn ghost sm" onClick={() => setAbierto(true)}>Historial</button>
      </div>
      {!vivo && <p className="muted vt-none">{error ?? "Cargando comisiones…"}</p>}
      {vivo && (
        <>
          <div className="vt-com-nums">
            <div>
              <span className="label">Hoy</span>
              <span className="v"><span className="ui-money">{money(vivo.hoy.total)}</span></span>
              <span className="d">{plural(vivo.hoy.pedidosConTorta, "pedido con torta", "pedidos con torta")} · {plural(vivo.hoy.vasosCalificados, "vaso calificado", "vasos calificados")}</span>
            </div>
            <div>
              <span className="label">Esta semana</span>
              <span className="v"><span className="ui-money">{money(vivo.total)}</span></span>
              <span className="d">desde el lunes {semanaTxt(vivo.lunes).split(" – ")[0]}</span>
            </div>
          </div>
          <div className="vt-com-parte">
            <span className="grow">
              {vivo.personas.length
                ? <>Cada uno lleva <b className="ui-money">{money(vivo.parte)}</b> · {money(vivo.total)} ÷ {plural(vivo.personas.length, "persona", "personas")}</>
                : "Todavía nadie ha trabajado un turno esta semana."}
            </span>
          </div>
          {vivo.personas.length > 0 && (
            <div className="vt-com-people">
              {vivo.personas.map((p) => (
                <span key={p.id} className="vt-com-pill">{p.nombre.split(" ")[0]} · <span className="ui-money">{money(p.parte)}</span></span>
              ))}
            </div>
          )}
          <p className="muted vt-com-rule">
            {money(vivo.reglas.porPedido)} por pedido con bebida y torta o pastel de pollo · {money(vivo.reglas.porVaso)} por vaso calificado con {vivo.reglas.estrellasMin}+ estrellas. Se reparte en partes iguales y se paga con el comprobante del lunes.
          </p>
        </>
      )}
      {abierto && <HistorialSheet onClose={() => setAbierto(false)} />}
    </section>
  );
}

function HistorialSheet({ onClose }: { onClose: () => void }) {
  const [semanas, setSemanas] = React.useState<Semana[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [lunes, setLunes] = React.useState<string | null>(null);

  React.useEffect(() => {
    let vivo = true;
    historialComisionesPos()
      .then((r) => { if (!vivo) return; if (r.ok) setSemanas(r.semanas); else setError(r.error); })
      .catch(() => vivo && setError("Sin conexión."));
    return () => { vivo = false; };
  }, []);

  React.useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (lunes) setLunes(null);
      else onClose();
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [lunes, onClose]);

  return (
    <div className="scrim" onClick={onClose}>
      <section className="sheet vt-com-sheet" role="dialog" aria-modal="true" aria-labelledby="vt-com-t" onClick={(e) => e.stopPropagation()}>
        <header className="vt-com-sh">
          {lunes && <button type="button" className="btn ghost sm" onClick={() => setLunes(null)}>‹ Semanas</button>}
          <h2 id="vt-com-t" className="h2 grow">{lunes ? `Semana ${semanaTxt(lunes)}` : "Historial de comisiones"}</h2>
          <button type="button" className="btn ghost sm" onClick={onClose}>Cerrar</button>
        </header>
        {lunes ? (
          <DetalleSemana lunes={lunes} />
        ) : (
          <div className="vt-com-list">
            {!semanas && <p className="muted">{error ?? "Cargando…"}</p>}
            {semanas?.map((s) => (
              <button key={s.lunes} type="button" className="vt-com-row" onClick={() => setLunes(s.lunes)}>
                <span className="grow">
                  <b>{semanaTxt(s.lunes)}</b>{s.enCurso && <span className="vt-com-pill vt-com-now">En curso</span>}
                  <span className="muted d">
                    {plural(s.pedidosConTorta, "pedido con torta", "pedidos con torta")} · {plural(s.vasosCalificados, "vaso", "vasos")} · {plural(s.personas.length, "persona", "personas")}
                  </span>
                </span>
                <span className="vt-com-amt">
                  <span className="ui-money">{money(s.total)}</span>
                  <span className="muted d">{s.enCurso ? `${money(s.parte)} c/u hasta ahora` : s.conComprobantes ? pagadoTxt(s) : `${money(s.parte)} c/u`}</span>
                </span>
                <span aria-hidden className="muted">›</span>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

/** What the receipts paid: one amount if equal, else the range. */
function pagadoTxt(s: Semana) {
  const montos = [...new Set(s.personas.map((p) => p.parte))];
  if (montos.length === 1) return montos[0] ? `${money(montos[0])} c/u en el comprobante` : "Sin comisiones en el comprobante";
  return `${money(Math.min(...montos))} – ${money(Math.max(...montos))} en los comprobantes`;
}

function DetalleSemana({ lunes }: { lunes: string }) {
  const [d, setD] = React.useState<Detalle | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    let vivo = true;
    detalleComisionesPos({ lunes })
      .then((r) => { if (!vivo) return; if (r.ok) setD(r.semana); else setError(r.error); })
      .catch(() => vivo && setError("Sin conexión."));
    return () => { vivo = false; };
  }, [lunes]);
  if (!d) return <p className="muted">{error ?? "Cargando desglose…"}</p>;
  const dias = d.dias.filter((x) => x.total > 0);
  return (
    <div className="vt-com-det">
      <div className="vt-com-sum">
        <div><span className="label">Pedidos con torta</span><b>{d.pedidosConTorta}</b><span className="muted ui-money">{money(d.torta)}</span></div>
        <div><span className="label">Vasos calificados</span><b>{d.vasosCalificados}</b><span className="muted ui-money">{money(d.vasos)}</span></div>
        <div><span className="label">Total del equipo</span><b className="ui-money">{money(d.total)}</b><span className="muted">÷ {plural(d.personas.length, "persona", "personas")}</span></div>
      </div>

      <h3 className="vt-com-h3">Por persona{d.enCurso ? " (hasta ahora)" : d.conComprobantes ? " (según el comprobante)" : ""}</h3>
      {d.personas.length ? (
        <div className="vt-com-tab">
          {d.personas.map((p) => (
            <div key={p.id} className="tr"><span className="grow">{p.nombre}</span><span className="ui-money">{money(p.parte)}</span></div>
          ))}
        </div>
      ) : <p className="muted">Nadie trabajó un turno pagado esa semana.</p>}

      <h3 className="vt-com-h3">Por día</h3>
      {dias.length ? (
        <div className="vt-com-tab">
          {dias.map((x) => (
            <div key={x.fecha} className="tr">
              <span className="grow">{fecha(x.fecha)}</span>
              <span className="muted">{plural(x.conTorta, "torta", "tortas")} · {plural(x.vasos, "vaso", "vasos")}</span>
              <span className="ui-money">{money(x.total)}</span>
            </div>
          ))}
        </div>
      ) : <p className="muted">Sin comisiones esa semana.</p>}

      {d.detalle.pedidos.length > 0 && (
        <>
          <h3 className="vt-com-h3">Pedidos con torta o pastel ({d.detalle.pedidos.length})</h3>
          <div className="vt-com-tab">
            {d.detalle.pedidos.map((p) => (
              <div key={p.id} className="tr">
                <span className="vt-com-when">{fecha(p.fecha)} · {hora(p.at)}</span>
                <span className="grow vt-com-ped">
                  {p.folio && <b>{p.folio}</b>}
                  <span className="vt-com-items">
                    {(p.items?.length ? p.items : p.productos.map((n) => ({ nombre: n, qty: 1, tipo: "torta" as const }))).map((it, i) => (
                      <span key={i} className={"vt-com-item" + (it.tipo ? ` ${it.tipo}` : "")}>
                        {it.qty > 1 ? `${it.qty}× ` : ""}{it.nombre}
                      </span>
                    ))}
                  </span>
                </span>
                <span className="ui-money">{money(p.monto)}</span>
              </div>
            ))}
          </div>
        </>
      )}
      {d.detalle.vasos.length > 0 && (
        <>
          <h3 className="vt-com-h3">Vasos calificados ({d.detalle.vasos.length})</h3>
          <div className="vt-com-tab">
            {d.detalle.vasos.map((v, i) => (
              <div key={`${v.ordenId}-${i}`} className="tr">
                <span className="vt-com-when">{fecha(v.fecha)} · {hora(v.usadaAt)}</span>
                <span className="grow">{v.folio ? `${v.folio} · ` : ""}{"★".repeat(v.estrellas)}</span>
                <span className="ui-money">{money(v.monto)}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
