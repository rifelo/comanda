"use client";

import * as React from "react";
import { DENOMINACIONES_COP, faltaJustificar, NOTA_DIFERENCIA_MIN, totalContado } from "@/lib/caja/arqueo";
import { describirLineas, planBase, type PlanBase } from "@/lib/caja/base";
import { MOTIVO_CAJA } from "@/lib/caja/movimientos";
import type { CierreInput, EnviarCierreResult, TipoConteo } from "@/lib/caja/cierres";
import type { CajaCierre, CajaDenominacion } from "@/lib/types";
import { IcoAlerta, IcoCheck, IcoInfo, IcoNube, IcoSigue } from "./icons";
import { hora, nuevoRef, plata, plataSigno, type MovVista } from "./model";
import { FirmaPaso, type Firma, type Persona } from "./firma";
import { Contador, FlowBar, piezasTexto, type StepState } from "./parts";

export type ResultadoCierre = Extract<EnviarCierreResult, { ok: true }>;
type Draft = { cantidades: Record<string, number>; baseInicial: number | null; clientRef?: string; tipo?: TipoConteo; firma?: Firma };

/** One count in progress per sede and day: it survives a reload or a lost tab. */
const draftKey = (today: string) => `caja:draft:${today}:conteo`;
function readDraft(key: string): Draft | null {
  try {
    const raw = window.localStorage.getItem(key);
    const d = raw ? (JSON.parse(raw) as Draft) : null;
    if (d?.cantidades) for (const k of Object.keys(d.cantidades)) d.cantidades[k] = Math.max(0, Math.round(Number(d.cantidades[k]) || 0));
    if (d && d.baseInicial != null) d.baseInicial = Number.isFinite(Number(d.baseInicial)) ? Math.max(0, Math.round(Number(d.baseInicial))) : null;
    return d;
  } catch {
    return null;
  }
}
export function writeDraft(key: string, d: Draft | null) {
  try {
    if (d) window.localStorage.setItem(key, JSON.stringify(d));
    else window.localStorage.removeItem(key);
  } catch {
    /* private mode */
  }
}
export { draftKey };

const NOTAS_DIF = ["Di mal una vuelta", "Un domicilio sin registrar", "Conté mal, ya revisé", "No sé qué pasó"];

/** What each kind of count is for (lib/caja/cierres TIPOS_CONTEO). */
export const TIPO_CONTEO: Record<TipoConteo, { label: string; titulo: string; texto: string }> = {
  entrega: { label: "Cambio de turno", titulo: "Conteo de cambio de turno", texto: "Todo queda en el cajón. Quien sigue lo recibe y lo cuenta." },
  cierre: { label: "Cierre del día", titulo: "Arqueo de cierre", texto: "Queda la base para mañana; el resto sale en el sobre para el dueño." },
  revision: { label: "Solo revisar", titulo: "Revisión de la caja", texto: "Un conteo en medio del día. No sale plata y nadie tiene que recibirla." },
};

/** What the base step needs, from a result just sent or from a count already stored. */
interface BaseData {
  cierreId: string;
  contado: number;
  diferencia: number | null;
  baseDejada: number;
  plan: PlanBase;
  denominaciones: CajaDenominacion[];
  confirmadaAt: string | null;
  confirmadaBy: string | null;
}

function baseDeResultado(r: ResultadoCierre, contadas: CajaDenominacion[]): BaseData {
  return { cierreId: r.cierreId, contado: r.contado, diferencia: r.diferencia, baseDejada: r.baseDejada, plan: r.plan, denominaciones: contadas, confirmadaAt: null, confirmadaBy: null };
}
function baseDeCierre(c: CajaCierre): BaseData {
  const total = c.base_denominaciones.reduce((s, l) => s + l.valor * l.cantidad, 0);
  const enBase = new Map(c.base_denominaciones.map((l) => [l.valor, l.cantidad]));
  const resto = c.denominaciones.map((d) => ({ valor: d.valor, cantidad: d.cantidad - (enBase.get(d.valor) ?? 0) })).filter((d) => d.cantidad > 0);
  return {
    cierreId: c.id,
    contado: c.contado_cop,
    diferencia: c.diferencia_cop,
    baseDejada: c.base_dejada_cop,
    plan: { objetivo: c.base_dejada_cop, lineas: c.base_denominaciones, resto, total, exacto: c.base_exacta, faltante: Math.max(0, c.base_dejada_cop - total) },
    denominaciones: c.denominaciones,
    confirmadaAt: c.base_confirmada_at,
    confirmadaBy: c.base_confirmada_by_name,
  };
}

type Paso = "quien" | "contar" | "resultado" | "base";
type Steps = Array<{ label: string; s: StepState }>;

/**
 * «Contar la caja» on the tablet (docs/independizar/PLAN.md). 0 · who counts
 * (name + Payo code) and what for; 1 · blind count by denomination (the
 * expected amount shows only after sending); 2 · counted vs expected, the
 * difference and, when there is one, what happened; 3 · «Cierre del día»:
 * the pieces that stay as base and the entrega; «Cambio de turno»: everything
 * stays; «Solo revisar» ends at 2. Without internet the count waits on the
 * tablet and goes out when it's back (CajaApp sends it).
 */
export function ArqueoFlow(props: {
  today: string;
  tz: string;
  actorName: string;
  online: boolean;
  /** A count already sent and not finished (base not confirmed): resume it. */
  cierre: CajaCierre | null;
  baseInicial: number;
  baseInicialHint: string;
  movimientos: MovVista[];
  resultado: { r: ResultadoCierre; contadas: CajaDenominacion[] } | null;
  pendiente: boolean;
  personas: Persona[];
  enTablet: boolean;
  firmar: (profileId: string, codigo: string) => Promise<{ ok: true; firma: string; nombre: string } | { ok: false; error: string }>;
  enviar: (input: CierreInput) => Promise<{ ok: true } | { ok: false; error: string }>;
  guardarNota: (cierreId: string, nota: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  confirmar: (cierreId: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  ajustar: (cierreId: string, baseDejada: number) => Promise<{ ok: true; plan: PlanBase } | { ok: false; error: string }>;
  onSalir: () => void;
}) {
  const { resultado, cierre } = props;
  const [tipo, setTipo] = React.useState<TipoConteo | null>(resultado?.r.tipo ?? cierre?.tipo ?? null);
  const [firma, setFirma] = React.useState<Firma | null>(null);
  const [paso, setPaso] = React.useState<Paso>(resultado ? "resultado" : cierre ? "base" : "quien");
  // A count left halfway on this tablet comes back with its person and kind.
  React.useEffect(() => {
    if (resultado || cierre) return;
    const d = readDraft(draftKey(props.today));
    if (d?.tipo && d.firma) {
      queueMicrotask(() => {
        setTipo(d.tipo!);
        setFirma(d.firma!);
        setPaso("contar");
      });
    }
  }, [props.today, resultado, cierre]);
  // A result arriving later (sent from the offline queue) takes the screen to it.
  React.useEffect(() => {
    if (resultado) {
      queueMicrotask(() => {
        setTipo(resultado.r.tipo);
        setPaso((p) => (p === "contar" || p === "quien" ? "resultado" : p));
      });
    }
  }, [resultado]);
  const t = tipo ?? "cierre";
  const steps = (p: Paso): Steps => {
    const labels = ["Quién", "Contar", "Resultado", ...(t === "revision" ? [] : [t === "entrega" ? "Entregar" : "Base"])];
    const at = ["quien", "contar", "resultado", "base"].indexOf(p);
    return labels.map((label, i) => ({ label, s: i < at ? "done" : i === at ? "on" : "todo" }));
  };

  // A difference nobody explained yet: the explanation comes before the base, always.
  const [explicado, setExplicado] = React.useState(false);
  if (paso === "quien" || (!resultado && !cierre && (!tipo || !firma))) {
    return (
      <Quien
        {...props}
        tipo={tipo}
        steps={steps("quien")}
        onTipo={setTipo}
        onListo={(tp, f) => {
          setTipo(tp);
          setFirma(f);
          setPaso("contar");
        }}
      />
    );
  }
  if (paso === "contar" || (!resultado && !cierre)) return <Conteo {...props} tipo={t} firma={firma} steps={steps("contar")} onCambiar={() => setPaso("quien")} />;
  if (paso === "resultado" && resultado) return <Resultado {...props} tipo={t} r={resultado.r} steps={steps("resultado")} onNext={() => (t === "revision" ? props.onSalir() : setPaso("base"))} />;
  if (!resultado && cierre && !explicado && faltaJustificar(cierre)) {
    return <Justificar {...props} tipo={t} cierre={cierre} steps={steps("resultado")} onNext={() => (t === "revision" ? props.onSalir() : setExplicado(true))} />;
  }
  const data = resultado ? baseDeResultado(resultado.r, resultado.contadas) : baseDeCierre(cierre!);
  return <Base {...props} tipo={t} data={data} steps={steps("base")} onBack={resultado ? () => setPaso("resultado") : props.onSalir} />;
}

type Props = Parameters<typeof ArqueoFlow>[0];

/** 0 · Who counts and what for. */
function Quien({ tipo, steps, onSalir, personas, enTablet, actorName, online, firmar, onTipo: setTipo, onListo }: Props & { tipo: TipoConteo | null; steps: Steps; onTipo: (t: TipoConteo | null) => void; onListo: (t: TipoConteo, f: Firma) => void }) {
  return (
    <>
      <FlowBar back="Cancelar" onBack={onSalir} title="Contar la caja" tone="ink" pick={tipo ? TIPO_CONTEO[tipo].label : undefined} steps={steps} />
      {!tipo ? (
        <div className="cj-col" style={{ gap: 12 }}>
          <span className="cj-lab">¿Para qué cuentas?</span>
          {(["entrega", "cierre", "revision"] as const).map((k) => (
            <button key={k} type="button" className="cj-btn tall" style={{ flexDirection: "column", alignItems: "flex-start", gap: 4, textAlign: "left" }} onClick={() => setTipo(k)}>
              <b style={{ fontSize: 18 }}>{TIPO_CONTEO[k].label}</b>
              <small className="cj-mute" style={{ fontSize: 14, fontWeight: 500 }}>{TIPO_CONTEO[k].texto}</small>
            </button>
          ))}
        </div>
      ) : (
        <>
          <button type="button" className="cj-btn xs" style={{ alignSelf: "flex-start" }} onClick={() => setTipo(null)}>Cambiar: {TIPO_CONTEO[tipo].label}</button>
          <FirmaPaso
            titulo="¿Quién cuenta?"
            ayuda="El conteo queda a tu nombre, aunque la tablet esté a nombre de otra persona."
            personas={personas}
            enTablet={enTablet}
            actorName={actorName}
            online={online}
            firmar={firmar}
            onFirmado={(f) => onListo(tipo, f)}
          />
        </>
      )}
    </>
  );
}

function Conteo({ today, tz, online, baseInicial, baseInicialHint, movimientos, pendiente, enviar, onSalir, steps, tipo, firma, onCambiar }: Props & { tipo: TipoConteo; firma: Firma | null; steps: Steps; onCambiar: () => void }) {
  const [cant, setCant] = React.useState<Record<string, number>>({});
  const [baseIni, setBaseIni] = React.useState<number>(baseInicial);
  const [clientRef, setClientRef] = React.useState<string>(() => nuevoRef());
  const [editBase, setEditBase] = React.useState(false);
  const [sending, setSending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const loaded = React.useRef(false);
  const key = draftKey(today);

  // Counting takes minutes: a reload or a lost tab must not lose it.
  React.useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    const d = readDraft(key);
    if (d) {
      queueMicrotask(() => {
        setCant(d.cantidades ?? {});
        if (d.baseInicial != null) setBaseIni(d.baseInicial);
        if (d.clientRef) setClientRef(d.clientRef);
      });
    }
  }, [key]);
  React.useEffect(() => {
    if (loaded.current) writeDraft(key, { cantidades: cant, baseInicial: baseIni, clientRef, tipo, firma: firma ?? undefined });
  }, [key, cant, baseIni, clientRef, tipo, firma]);

  const lines = DENOMINACIONES_COP.map((valor) => ({ valor, cantidad: cant[valor] ?? 0 }));
  const contado = totalContado(lines);
  const billetes = lines.filter((l) => l.valor >= 2000).reduce((s, l) => s + l.cantidad, 0);
  const monedas = lines.filter((l) => l.valor < 2000).reduce((s, l) => s + l.cantidad, 0);

  async function doEnviar() {
    if (sending) return;
    if (contado === 0 && !window.confirm("No contaste nada: la caja quedaría en $ 0. ¿Enviar de todos modos?")) return;
    setSending(true);
    setError(null);
    const r = await enviar({
      clientRef,
      tipo,
      firma: firma?.firma ?? undefined,
      contadoAt: new Date().toISOString(),
      denominaciones: lines.filter((l) => l.cantidad > 0).map((l) => ({ valor: l.valor, cantidad: Math.round(Number(l.cantidad)) })),
      baseInicial: Math.max(0, Math.round(Number(baseIni) || 0)),
    });
    setSending(false);
    if (!r.ok) setError(r.error);
  }

  return (
    <>
      <FlowBar back="Cancelar" onBack={onSalir} title={TIPO_CONTEO[tipo].titulo} tone="ink" pick={firma ? `Cuenta ${firma.nombre.split(" ")[0]}` : undefined} steps={steps} />
      <div className="cj-split">
        <section className="cj-col">
          <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
            <span className="cj-lab">Cuenta todo lo que hay en el cajón</span>
            <span className="cj-mute" style={{ fontSize: 12 }}>Toca + / − o escribe la cantidad</span>
          </div>
          <div className="cj-den-grid">
            {DENOMINACIONES_COP.map((valor) => {
              const c = cant[valor] ?? 0;
              const tipoPieza = valor >= 2000 ? "Billetes" : "Monedas";
              return (
                <div key={valor} className="cj-den-card" data-on={c > 0 ? "1" : undefined}>
                  <span className="cj-den-card-top">
                    <b className="cj-slab"><span className="ui-money">{plata(valor)}</span>{valor === 1000 ? <small className="cj-mute" style={{ fontFamily: "var(--font-mono)", fontSize: 11 }}> · moneda</small> : null}</b>
                    <span className="cj-mute" style={{ fontSize: 12 }}>= {plata(c * valor)}</span>
                  </span>
                  <span className="cj-den-card-row">
                    <Contador value={c} onChange={(v) => setCant((x) => ({ ...x, [valor]: v }))} label={`${tipoPieza} de ${plata(valor)}`} />
                  </span>
                </div>
              );
            })}
          </div>
        </section>
        <aside className="cj-aside">
          <div className="cj-card" style={{ padding: "18px 20px" }}>
            <span className="cj-lab">Total contado · en vivo</span>
            <span className="cj-slab cj-total"><span className="ui-money">{plata(contado)}</span></span>
            <span className="cj-mute" style={{ fontSize: 13 }}>{billetes + monedas} piezas · {billetes} billetes · {monedas} monedas</span>
          </div>
          <div className="cj-info"><IcoInfo />Conteo a ciegas: el esperado se muestra solo después de enviar, para que el conteo sea real.</div>
          <div className="cj-card soft">
            <span className="cj-lab">Base con la que arrancó</span>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              {editBase ? (
                <input className="cj-field sm" style={{ width: 180 }} inputMode="numeric" autoFocus aria-label="Base con la que arrancó" value={baseIni ? String(baseIni) : ""} onChange={(e) => setBaseIni(Number(e.target.value.replace(/\D/g, "").slice(0, 8)) || 0)} />
              ) : (
                <span className="cj-slab" style={{ fontSize: 24 }}><span className="ui-money">{plata(baseIni)}</span></span>
              )}
              <button type="button" className="cj-btn xs" onClick={() => setEditBase((e) => !e)}>{editBase ? "Listo" : "Corregir"}</button>
            </div>
            <span className="cj-mute" style={{ fontSize: 12, lineHeight: 1.4 }}>{baseInicialHint}</span>
          </div>
          <EntradasHoy movimientos={movimientos} tz={tz} />
          <div className="cj-grow" />
          {pendiente && <div className="cj-warn amber"><IcoNube size={20} />El conteo está guardado en la tablet: se envía solo cuando vuelva el internet.</div>}
          {!online && !pendiente && <div className="cj-warn amber"><IcoNube size={20} />Sin internet: también se puede contar. Se envía al dueño cuando vuelva.</div>}
          {error && <div role="alert" className="cj-warn red"><IcoAlerta />{error}</div>}
          <span className="cj-fine">Datáfono y transferencia no se cuentan aquí; salen del POS. {firma ? `Cuenta ${firma.nombre}. ` : ""}<button type="button" className="cj-btn xs" onClick={onCambiar}>Cambiar</button></span>
          <button type="button" className="cj-btn dark big" disabled={sending || pendiente} onClick={() => void doEnviar()}>{sending ? "Enviando…" : pendiente ? "En espera de internet…" : "Enviar conteo"}</button>
        </aside>
      </div>
    </>
  );
}

/**
 * The money that came into the drawer today (entradas, voided ones apart),
 * with the bills and coins each one brought, and those pieces added up. It
 * shows while counting: it says nothing about the sales, so the count stays
 * blind, but it tells the person why there is more change in the drawer.
 */
export function EntradasHoy({ movimientos, tz }: { movimientos: MovVista[]; tz: string }) {
  const entradas = movimientos.filter((m) => m.tipo === "ingreso" && !m.anuladoAt && !m.error).sort((a, b) => a.at.localeCompare(b.at));
  const [abierto, setAbierto] = React.useState(false);
  const total = entradas.reduce((s, m) => s + m.monto, 0);
  const porValor = new Map<number, number>();
  for (const m of entradas) for (const l of m.detalle.denominaciones ?? []) porValor.set(l.valor, (porValor.get(l.valor) ?? 0) + l.cantidad);
  const piezas = [...porValor].map(([valor, cantidad]) => ({ valor, cantidad }));
  const anuladas = movimientos.filter((m) => m.tipo === "ingreso" && m.anuladoAt).length;
  return (
    <div className="cj-card soft">
      <button type="button" onClick={() => setAbierto((a) => !a)} aria-expanded={abierto} style={{ all: "unset", cursor: "pointer", display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 10 }}>
        <span className="cj-lab">Entradas de hoy · {entradas.length}</span>
        <span style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
          <b className="cj-in">+ <span className="ui-money">{plata(total)}</span></b>
          <span className="cj-mute" style={{ fontSize: 12 }}>{abierto ? "Ocultar" : "Ver"}</span>
        </span>
      </button>
      {entradas.length === 0 ? (
        <span className="cj-mute" style={{ fontSize: 13 }}>Hoy no se registró ninguna entrada de plata.</span>
      ) : (
        <>
          {piezas.length > 0 && <span style={{ fontSize: 13 }}>Piezas que entraron: <b>{piezasTexto(piezas)}</b></span>}
          {abierto && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 4 }}>
              {entradas.map((m) => (
                <div key={m.key} style={{ display: "flex", flexDirection: "column", gap: 2, borderTop: "1px solid var(--line, #e5e5e5)", paddingTop: 8 }}>
                  <span className="cj-kv">
                    <span><b>{MOTIVO_CAJA[m.motivo].label}</b> · {hora(m.at, tz)}{m.by ? ` · ${m.by.split(" ")[0]}` : ""}{m.espera ? " · en espera" : ""}</span>
                    <b className="cj-in">+ <span className="ui-money">{plata(m.monto)}</span></b>
                  </span>
                  {m.detalle.denominaciones?.length ? (
                    <span style={{ fontSize: 13 }}>{piezasTexto(m.detalle.denominaciones)}</span>
                  ) : (
                    <span className="cj-mute" style={{ fontSize: 12 }}>Sin detalle de billetes</span>
                  )}
                  <small className="cj-mute">“{m.justificacion}”</small>
                </div>
              ))}
              {anuladas > 0 && <span className="cj-mute" style={{ fontSize: 12 }}>{anuladas} entrada{anuladas === 1 ? "" : "s"} anulada{anuladas === 1 ? "" : "s"} no se cuenta{anuladas === 1 ? "" : "n"}.</span>}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Resultado({ tz, online, r, movimientos, guardarNota, onSalir, steps, onNext, tipo }: Props & { tipo: TipoConteo; r: ResultadoCierre; steps: Steps; onNext: () => void }) {
  const hayDif = r.diferencia !== 0;
  const [nota, setNota] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const t0 = Date.parse(r.ventana.desde);
  const t1 = Date.parse(r.ventana.hasta);
  const enVentana = movimientos.filter((m) => !m.anuladoAt && !m.espera && Date.parse(m.at) >= t0 && Date.parse(m.at) < t1).sort((a, b) => a.at.localeCompare(b.at));
  const tone = r.diferencia < 0 ? "bad" : r.diferencia > 0 ? "over" : "ok";
  const salir = () => {
    if (hayDif) setError("Hay una diferencia: cuenta qué pasó antes de salir.");
    else onSalir();
  };

  async function siguiente() {
    if (hayDif) {
      if (nota.trim().length < NOTA_DIFERENCIA_MIN) return;
      setBusy(true);
      setError(null);
      const res = await guardarNota(r.cierreId, nota.trim());
      setBusy(false);
      if (!res.ok) {
        setError(res.error);
        return;
      }
    }
    onNext();
  }

  return (
    <>
      <FlowBar back="Inicio" onBack={salir} title={TIPO_CONTEO[tipo].titulo} tone="ink" pick="Conteo enviado · pendiente de aprobar" steps={steps} />
      <div className="cj-split">
        <section className="cj-col">
          <div className="cj-vs">
            <div className="cj-card"><span className="cj-lab">Contaste</span><span className="cj-slab"><span className="ui-money">{plata(r.contado)}</span></span></div>
            <div className="cj-card"><span className="cj-lab">Debería haber</span><span className="cj-slab"><span className="ui-money">{plata(r.esperado)}</span></span></div>
          </div>
          <div className={`cj-diff ${tone}`}>
            <span className="cj-lab" style={{ color: "inherit" }}>Diferencia</span>
            <b className="cj-slab">{r.diferencia === 0 ? "Cuadra ✓" : r.diferencia < 0 ? `Faltan ${plata(-r.diferencia)}` : `Sobran ${plata(r.diferencia)}`}</b>
            {r.pagos.count === 0 && r.ingresos === 0 && r.salidas === 0 && <span style={{ fontSize: 13 }}>Sin ventas en efectivo ni movimientos desde el último conteo: debería estar la misma base.</span>}
          </div>
          {hayDif && (
            <>
              <label style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <span className="cj-lab">Hay diferencia: cuéntanos qué pasó · obligatorio</span>
                <textarea className="cj-textarea" value={nota} onChange={(e) => setNota(e.target.value.slice(0, 300))} aria-label="Nota sobre la diferencia" rows={3} />
              </label>
              <div className="cj-chips">
                {NOTAS_DIF.map((f) => (
                  <button key={f} type="button" className="cj-chip" style={{ minHeight: 48, fontSize: 14 }} aria-pressed={nota === f} onClick={() => setNota(f)}>{f}</button>
                ))}
              </div>
            </>
          )}
          <div className="cj-grow" />
          {error && <div role="alert" className="cj-warn red"><IcoAlerta />{error}</div>}
          {hayDif && !online && <div className="cj-warn amber"><IcoNube size={20} />Sin internet: la nota se guarda cuando vuelva.</div>}
          <button type="button" className="cj-btn dark tall" disabled={busy || (hayDif && (nota.trim().length < NOTA_DIFERENCIA_MIN || !online))} onClick={() => void siguiente()}>
            {busy ? "Guardando…" : tipo === "revision" ? "Listo" : tipo === "entrega" ? "Siguiente: dejar la caja" : "Siguiente: armar la base"} {tipo === "revision" ? <IcoCheck /> : <IcoSigue />}
          </button>
        </section>
        <aside className="cj-aside">
          <span className="cj-lab">De dónde sale el esperado</span>
          <div className="cj-ledger">
            <div><span><b>Base</b> del conteo anterior<br /><small>desde las {hora(r.ventana.desde, tz)}</small></span><span><span className="ui-money">{plata(r.baseInicial)}</span></span></div>
            <div><span><b>Ventas en efectivo</b> · {r.pagos.count - (r.pagos.anteriores?.count ?? 0)} pago{r.pagos.count - (r.pagos.anteriores?.count ?? 0) === 1 ? "" : "s"} del POS</span><span>+ <span className="ui-money">{plata(r.pagos.efectivo - (r.pagos.anteriores?.efectivo ?? 0))}</span></span></div>
            {(r.pagos.anteriores?.efectivo ?? 0) > 0 && (
              <div><span><b>Cobros de días anteriores</b> · en efectivo<br /><small>pedidos que quedaron por cobrar; la venta queda en su día</small></span><span>+ <span className="ui-money">{plata(r.pagos.anteriores!.efectivo)}</span></span></div>
            )}
            {enVentana.map((m) => (
              <div key={m.key}>
                <span><b>{m.tipo === "ingreso" ? "Entrada" : "Salida"}</b> · {MOTIVO_CAJA[m.motivo].label} · {hora(m.at, tz)}{m.by ? ` · ${m.by.split(" ")[0]}` : ""}<br /><small>“{m.justificacion}”</small>{m.detalle.denominaciones?.length ? <><br /><small>{piezasTexto(m.detalle.denominaciones)}</small></> : null}</span>
                <span className={m.tipo === "ingreso" ? "cj-in" : "cj-out"}>{m.tipo === "ingreso" ? "+" : "−"} <span className="ui-money">{plata(m.monto)}</span></span>
              </div>
            ))}
            <div className="tot"><span>Debería haber</span><span><span className="ui-money">{plata(r.esperado)}</span></span></div>
          </div>
          <div className="cj-card soft">
            <span className="cj-lab">Solo informativo · no se cuentan en el cajón</span>
            <div style={{ display: "flex", gap: 16, flexWrap: "wrap", fontSize: 13 }}>
              <span>Datáfono <b><span className="ui-money">{plata(r.pagos.datafono)}</span></b></span>
              <span>Transferencias <b><span className="ui-money">{plata(r.pagos.transferencia)}</span></b></span>
              <span>Total desde el último conteo <b><span className="ui-money">{plata(r.pagos.efectivo + r.pagos.datafono + r.pagos.transferencia)}</span></b></span>
              {(r.pagos.anteriores?.count ?? 0) > 0 && (
                <span>Incluye cobros de días anteriores <b><span className="ui-money">{plata(r.pagos.anteriores!.efectivo + r.pagos.anteriores!.datafono + r.pagos.anteriores!.transferencia)}</span></b></span>
              )}
            </div>
          </div>
        </aside>
      </div>
    </>
  );
}

/**
 * The arqueo was sent but its difference has no explanation (the tablet was
 * left on the result step, or the page reloaded). Nothing else of the close
 * moves until it has one: not the base, not «Cerrar el turno».
 */
function Justificar({ online, cierre, guardarNota, steps, onNext, tipo }: Props & { tipo: TipoConteo; cierre: CajaCierre; steps: Steps; onNext: () => void }) {
  const [nota, setNota] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const d = cierre.diferencia_cop;
  async function guardar() {
    if (nota.trim().length < NOTA_DIFERENCIA_MIN) return;
    setBusy(true);
    setError(null);
    const res = await guardarNota(cierre.id, nota.trim());
    setBusy(false);
    if (!res.ok) return setError(res.error);
    onNext();
  }
  return (
    <>
      <FlowBar back="Inicio" onBack={() => setError("Hay una diferencia: cuenta qué pasó antes de salir.")} title={TIPO_CONTEO[tipo].titulo} tone="ink" pick="Falta explicar la diferencia" steps={steps} />
      <div className="cj-split">
        <section className="cj-col">
          <div className="cj-vs">
            <div className="cj-card"><span className="cj-lab">Contaste</span><span className="cj-slab"><span className="ui-money">{plata(cierre.contado_cop)}</span></span></div>
            <div className="cj-card"><span className="cj-lab">Debería haber</span><span className="cj-slab"><span className="ui-money">{plata(cierre.esperado_cop)}</span></span></div>
          </div>
          <div className={`cj-diff ${d < 0 ? "bad" : "over"}`}>
            <span className="cj-lab" style={{ color: "inherit" }}>Diferencia</span>
            <b className="cj-slab">{d < 0 ? `Faltan ${plata(-d)}` : `Sobran ${plata(d)}`}</b>
          </div>
          <label style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <span className="cj-lab">Hay diferencia: cuéntanos qué pasó · obligatorio</span>
            <textarea className="cj-textarea" value={nota} onChange={(e) => setNota(e.target.value.slice(0, 300))} aria-label="Nota sobre la diferencia" rows={3} />
          </label>
          <div className="cj-chips">
            {NOTAS_DIF.map((f) => (
              <button key={f} type="button" className="cj-chip" style={{ minHeight: 48, fontSize: 14 }} aria-pressed={nota === f} onClick={() => setNota(f)}>{f}</button>
            ))}
          </div>
          <div className="cj-grow" />
          {error && <div role="alert" className="cj-warn red"><IcoAlerta />{error}</div>}
          {!online && <div className="cj-warn amber"><IcoNube size={20} />Sin internet: la explicación se guarda cuando vuelva.</div>}
          <button type="button" className="cj-btn dark tall" disabled={busy || !online || nota.trim().length < NOTA_DIFERENCIA_MIN} onClick={() => void guardar()}>
            {busy ? "Guardando…" : tipo === "revision" ? "Listo" : tipo === "entrega" ? "Siguiente: dejar la caja" : "Siguiente: armar la base"} <IcoSigue />
          </button>
        </section>
      </div>
    </>
  );
}

function Base(props: Props & { tipo: TipoConteo; data: BaseData; steps: Steps; onBack: () => void }) {
  if (props.tipo !== "cierre") return <Relevo {...props} />;
  return <BaseCierre {...props} />;
}

/**
 * Cambio de turno: what was counted stays in the drawer; whoever takes it
 * receives it («Recibir la caja»). Confirming closes nothing else: the turno
 * ends in «Turnos».
 */
function Relevo({ tz, online, data, confirmar, onSalir, steps, onBack }: Props & { data: BaseData; steps: Steps; onBack: () => void }) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [hecho, setHecho] = React.useState<string | null>(data.confirmadaAt);
  const contadas = data.denominaciones.filter((d) => d.cantidad > 0).sort((a, b) => b.valor - a.valor);
  async function doConfirm() {
    setBusy(true);
    setError(null);
    const r = await confirmar(data.cierreId);
    setBusy(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setHecho(new Date().toISOString());
  }
  return (
    <>
      <FlowBar back="Atrás" onBack={onBack} title={TIPO_CONTEO.entrega.titulo} tone="ink" pick={hecho ? "Caja lista ✓" : "Todo queda en el cajón"} steps={steps} />
      <div className="cj-split">
        <section className="cj-col">
          <div className="cj-card soft" style={{ borderColor: "var(--ink)" }}>
            <span className="cj-lab">Todo queda en el cajón para el siguiente turno</span>
            <span className="cj-slab cj-total"><span className="ui-money">{plata(data.contado)}</span></span>
            <span className="cj-mute" style={{ fontSize: 13 }}>No saques plata. Quien sigue la recibe en Caja: la cuenta y escribe su código.</span>
          </div>
          {contadas.length > 0 && (
            <div className="cj-card soft">
              <span className="cj-lab">Lo que contaste</span>
              <span className="cj-mute" style={{ fontSize: 13 }}>{describirLineas(contadas, plata)}</span>
            </div>
          )}
          <div className="cj-grow" />
          {error && <div role="alert" className="cj-warn red"><IcoAlerta />{error}</div>}
          {hecho ? (
            <>
              <div className="cj-warn green"><IcoCheck />Caja lista{data.confirmadaBy ? ` (${data.confirmadaBy})` : ""} a las {hora(hecho, tz)}. Quien sigue toca «Recibir la caja». Para irte, toca «Terminar turno» en «Turnos».</div>
              <button type="button" className="cj-btn dark tall" onClick={onSalir}>Volver a Caja</button>
            </>
          ) : (
            <button type="button" className="cj-btn green tall" disabled={busy || !online} onClick={() => void doConfirm()}>
              <IcoCheck size={24} w={3} />{busy ? "Guardando…" : online ? "Listo: la caja queda en el cajón" : "Sin internet: confirma cuando vuelva"}
            </button>
          )}
        </section>
        <aside className="cj-aside">
          <div className="cj-card soft">
            <span className="cj-lab">Resumen de la entrega</span>
            <span className="cj-kv"><span>Contado</span><b><span className="ui-money">{plata(data.contado)}</span></b></span>
            <span className="cj-kv"><span>Diferencia</span><b style={{ color: data.diferencia == null ? undefined : data.diferencia < 0 ? "var(--red)" : data.diferencia > 0 ? "var(--amber)" : "var(--green)" }}>{data.diferencia == null ? "—" : plataSigno(data.diferencia)}</b></span>
            <span className="cj-kv"><span>Queda en el cajón</span><b><span className="ui-money">{plata(data.contado)}</span></b></span>
            <span className="cj-kv"><span>Sale para el dueño</span><b><span className="ui-money">{plata(0)}</span></b></span>
          </div>
        </aside>
      </div>
    </>
  );
}

function BaseCierre({ tz, online, data, confirmar, ajustar, onSalir, steps, onBack }: Props & { data: BaseData; steps: Steps; onBack: () => void }) {
  const [plan, setPlan] = React.useState<PlanBase>(data.plan);
  const [baseDejada, setBaseDejada] = React.useState(data.baseDejada);
  const [ajuste, setAjuste] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [hecho, setHecho] = React.useState<string | null>(data.confirmadaAt);
  const enBase = new Map(plan.lineas.map((l) => [l.valor, l.cantidad]));
  const contadas = data.denominaciones.filter((d) => d.cantidad > 0).sort((a, b) => b.valor - a.valor);
  const entrega = data.contado - plan.total;
  const resto = contadas.map((d) => ({ valor: d.valor, cantidad: d.cantidad - (enBase.get(d.valor) ?? 0) })).filter((d) => d.cantidad > 0);
  const preview = ajuste !== null && ajuste !== "" ? planBase(contadas, Number(ajuste)) : null;

  async function doConfirm() {
    setBusy(true);
    setError(null);
    const r = await confirmar(data.cierreId);
    setBusy(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setHecho(new Date().toISOString());
  }
  async function doAjustar() {
    if (ajuste === null || ajuste === "") return;
    setBusy(true);
    setError(null);
    const r = await ajustar(data.cierreId, Number(ajuste));
    setBusy(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setPlan(r.plan);
    setBaseDejada(Math.max(Number(ajuste), r.plan.total));
    setAjuste(null);
  }

  const fila = (d: CajaDenominacion) => {
    const n = enBase.get(d.valor) ?? 0;
    const coin = d.valor < 2000;
    return (
      <div key={d.valor} className="cj-piece" data-on={n > 0 ? "1" : undefined}>
        <span className="cj-slab cj-piece-v"><span className="ui-money">{plata(d.valor)}</span></span>
        <span className="cj-slab cj-piece-n">{n}</span>
        <span className={`cj-piece-stack ${coin ? "coin" : ""}`} aria-hidden="true">{Array.from({ length: Math.min(n, 8) }, (_, i) => <span key={i} />)}</span>
        <small>{n === 0 ? "todos salen" : `= ${plata(n * d.valor)}`}</small>
      </div>
    );
  };

  return (
    <>
      <FlowBar back="Atrás" onBack={onBack} title={TIPO_CONTEO.cierre.titulo} tone="ink" pick={hecho ? "Base confirmada ✓" : "Conteo enviado · pendiente de aprobar"} steps={steps} />
      <div className="cj-split">
        <section className="cj-col">
          <div className="cj-card soft" style={{ borderColor: "var(--ink)" }}>
            <span className="cj-lab">Deja esto en el cajón para mañana · base <span className="ui-money">{plata(baseDejada)}</span></span>
            <span className="cj-mute" style={{ fontSize: 13 }}>Se quedan primero las monedas y los billetes pequeños; lo que no cabe en la base va al sobre.</span>
            {plan.total > plan.objetivo && <span className="cj-mute" style={{ fontSize: 13 }}>Con estas piezas no se arma exacta: la base queda en <span className="ui-money">{plata(plan.total)}</span> ({plata(plan.total - plan.objetivo)} más que {plata(plan.objetivo)}).</span>}
          </div>
          {!plan.exacto && <div className="cj-warn red"><IcoAlerta />Con lo contado no se arma la base exacta: quedan <span className="ui-money">{plata(plan.total)}</span> (faltan <span className="ui-money">{plata(plan.faltante)}</span>). Consigue cambio o ajusta la base.</div>}
          {contadas.length === 0 ? (
            <div className="cj-empty">No se contó efectivo: no hay piezas para la base.</div>
          ) : (
            <div className="cj-tray">
              {contadas.some((d) => d.valor >= 2000) && <div className="cj-tray-col"><span className="cj-lab">Billetes</span>{contadas.filter((d) => d.valor >= 2000).map(fila)}</div>}
              {contadas.some((d) => d.valor < 2000) && <div className="cj-tray-col"><span className="cj-lab">Monedas</span>{contadas.filter((d) => d.valor < 2000).map(fila)}</div>}
            </div>
          )}
          <div className="cj-grow" />
          {error && <div role="alert" className="cj-warn red"><IcoAlerta />{error}</div>}
          {hecho ? (
            <>
              <div className="cj-warn green"><IcoCheck />Base armada y confirmada{data.confirmadaBy ? ` (${data.confirmadaBy})` : ""} a las {hora(hecho, tz)}.</div>
              <button type="button" className="cj-btn dark tall" onClick={onSalir}>Volver a Caja</button>
            </>
          ) : (
            <button type="button" className="cj-btn green tall" disabled={busy || !online || contadas.length === 0} onClick={() => void doConfirm()}>
              <IcoCheck size={24} w={3} />{busy ? "Guardando…" : online ? "Ya armé la base" : "Sin internet: confirma cuando vuelva"}
            </button>
          )}
        </section>
        <aside className="cj-aside">
          <div className="cj-card" style={{ padding: "18px 20px" }}>
            <span className="cj-lab">Entrega · sale del cajón para el dueño</span>
            <span className="cj-slab cj-total" style={{ color: entrega < 0 ? "var(--red)" : undefined }}><span className="ui-money">{plataSigno(entrega)}</span></span>
            {resto.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {resto.map((d) => (
                  <span key={d.valor} className="cj-kv"><span>{d.cantidad} × <span className="ui-money">{plata(d.valor)}</span></span><b><span className="ui-money">{plata(d.cantidad * d.valor)}</span></b></span>
                ))}
              </div>
            )}
            <span className="cj-mute" style={{ fontSize: 12, lineHeight: 1.45 }}>Mételo en el sobre con la fecha. El dueño lo recibe y aprueba el arqueo desde el panel.</span>
          </div>
          <div className="cj-card soft">
            <span className="cj-lab">Resumen del cierre</span>
            <span className="cj-kv"><span>Contado</span><b><span className="ui-money">{plata(data.contado)}</span></b></span>
            <span className="cj-kv"><span>Diferencia</span><b style={{ color: data.diferencia == null ? undefined : data.diferencia < 0 ? "var(--red)" : data.diferencia > 0 ? "var(--amber)" : "var(--green)" }}>{data.diferencia == null ? "—" : plataSigno(data.diferencia)}</b></span>
            <span className="cj-kv"><span>Base que queda</span><b><span className="ui-money">{plata(plan.total)}</span></b></span>
            <span className="cj-kv"><span>Entrega</span><b><span className="ui-money">{plataSigno(entrega)}</span></b></span>
            {plan.lineas.length > 0 && <span className="cj-mute" style={{ fontSize: 12 }}>{describirLineas(plan.lineas, plata)}</span>}
          </div>
          <div className="cj-grow" />
          {!hecho && (ajuste === null ? (
            <button type="button" className="cj-btn ghost" disabled={!online} onClick={() => setAjuste(String(baseDejada))}>No me alcanzan las piezas · ajustar base</button>
          ) : (
            <div className="cj-card soft">
              <span className="cj-lab">Base que queda para mañana</span>
              <input className="cj-field sm" inputMode="numeric" autoFocus aria-label="Nueva base" value={ajuste} onChange={(e) => setAjuste(e.target.value.replace(/\D/g, "").slice(0, 8))} />
              {preview && <span className="cj-mute" style={{ fontSize: 12 }}>{preview.exacto ? `Se arma con ${describirLineas(preview.lineas, plata)}.` : `Solo se arman ${plata(preview.total)}.`}</span>}
              <div style={{ display: "flex", gap: 8 }}>
                <button type="button" className="cj-btn sm dark" disabled={busy || ajuste === ""} onClick={() => void doAjustar()}>Recalcular</button>
                <button type="button" className="cj-btn sm" onClick={() => setAjuste(null)}>Cancelar</button>
              </div>
            </div>
          ))}
        </aside>
      </div>
    </>
  );
}
