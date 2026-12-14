"use client";

import { VerificarFlow } from "./verificar";
import * as React from "react";
import { useRouter } from "next/navigation";
import { esperadoCaja } from "@/lib/caja/arqueo";
import { MOTIVO_CAJA, porConfirmar } from "@/lib/caja/movimientos";
import type { CierreInput } from "@/lib/caja/cierres";
import type { CajaEstado } from "@/lib/caja/estado";
import type { CajaCierre } from "@/lib/types";
import { fechaCorta, todayInTz } from "@/lib/utils";
import {
  adjuntarFotoMovimientoCaja,
  ajustarBaseCaja,
  anularMovimientoCaja,
  confirmarBaseCaja,
  enviarCierreCaja,
  firmarCaja,
  fotoMovimientoCaja,
  notaCierreCaja,
  registrarMovimientoCaja,
  validarBaseCaja,
} from "../actions";
import { ArqueoFlow, draftKey, TIPO_CONTEO, writeDraft, type ResultadoCierre } from "./arqueo";
import type { Persona } from "./firma";
import { CAJA_CSS } from "./caja-css";
import { DetalleMovimiento } from "./detalle";
import { EntradaFlow } from "./entrada";
import { IcoCheck, IcoNube } from "./icons";
import { Inicio, type LineaEstado } from "./inicio";
import { guardarCola, hora, leerCola, nuevoRef, plata, sumaVentana, unirMovimientos, type MovPendiente } from "./model";
import { subirDataUrl } from "./parts";
import { SalidaFlow, type NuevoMovimiento } from "./salida";
import { ValidarBase } from "./validar";

type View = "inicio" | "salida" | "entrada" | "arqueo" | "verificar";
const CIERRE_KEY = "caja:cierre-pendiente";

function leerCierrePend(): CierreInput | null {
  try {
    const raw = window.localStorage.getItem(CIERRE_KEY);
    const c = raw ? (JSON.parse(raw) as CierreInput) : null;
    // A count saved by the old screen (per turno) can't be sent any more: count again.
    return c?.clientRef && c.tipo ? c : null;
  } catch {
    return null;
  }
}
function guardarCierrePend(c: CierreInput | null) {
  try {
    if (c) window.localStorage.setItem(CIERRE_KEY, JSON.stringify(c));
    else window.localStorage.removeItem(CIERRE_KEY);
  } catch {
    /* private mode */
  }
}

/**
 * The Caja module on the shop tablet (/turno/caja): one client screen so it
 * keeps working when the internet drops — movements wait in a localStorage
 * queue (photos too) and go out on their own; a count waits the same way.
 * The caja stands on its own (docs/independizar/PLAN.md): counts are signed
 * by whoever counts, with their Payo code, and never close a turno. Server
 * data comes from lib/caja/estado.ts and refreshes after every write.
 */
export function CajaApp({ estado, tz, actor, inicial, personas, enTablet }: {
  estado: CajaEstado;
  tz: string;
  actor: { name: string; isAdmin: boolean };
  /** First screen: home, a new movement (Hoy's «+ Entrada / − Salida») or a count. */
  inicial?: View;
  /** Who can sign a count or a reception: the people in the local first. */
  personas: Persona[];
  /** The shared tablet (device cookie): counts are signed with a Payo code. */
  enTablet: boolean;
}) {
  const router = useRouter();
  const [view, setView] = React.useState<View>(inicial ?? "inicio");
  const [detalle, setDetalle] = React.useState<string | null>(null);
  const [validarLuego, setValidarLuego] = React.useState(false);
  const [validada, setValidada] = React.useState(false);
  const [cola, setCola] = React.useState<MovPendiente[]>([]);
  const [enviados, setEnviados] = React.useState<MovPendiente[]>([]);
  const [online, setOnline] = React.useState(true);
  const [now, setNow] = React.useState<number | null>(null);
  const [flash, setFlash] = React.useState<{ text: string; tone: "ok" | "bad" } | null>(null);
  const [resultado, setResultado] = React.useState<{ r: ResultadoCierre; contadas: CierreInput["denominaciones"] } | null>(null);
  const [cierrePend, setCierrePend] = React.useState<CierreInput | null>(null);
  /** The count picked up halfway: held here, since confirming its base takes it out of «a medias». */
  const [retomado, setRetomado] = React.useState<CajaCierre | null>(null);
  const cargada = React.useRef(false);
  const enviando = React.useRef(false);

  // The queue and a pending count survive a reload or a lost tab.
  React.useEffect(() => {
    const c = leerCola();
    const p = leerCierrePend();
    cargada.current = true;
    queueMicrotask(() => {
      if (c.length) setCola(c);
      if (p) setCierrePend(p);
      setNow(Date.now());
      setOnline(navigator.onLine);
    });
    const sync = () => setOnline(navigator.onLine);
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
      window.clearInterval(t);
    };
  }, []);
  React.useEffect(() => {
    if (cargada.current) guardarCola(cola);
  }, [cola]);
  React.useEffect(() => {
    if (!flash) return;
    const t = window.setTimeout(() => setFlash(null), 4500);
    return () => window.clearTimeout(t);
  }, [flash]);

  // What came back from the server no longer needs its local copy.
  React.useEffect(() => {
    const llegaron = new Set(estado.movimientos.map((m) => m.clientRef));
    queueMicrotask(() => setEnviados((e) => (e.some((p) => llegaron.has(p.clientRef)) ? e.filter((p) => !llegaron.has(p.clientRef)) : e)));
  }, [estado.movimientos]);

  const enviar = React.useCallback(
    async (lote: MovPendiente[]) => {
      if (enviando.current || !navigator.onLine) return;
      enviando.current = true;
      let llegaron = 0;
      try {
        for (const p of lote) {
          if (p.error) continue;
          let fotoPath = p.fotoPath;
          if (!fotoPath && p.fotoData) {
            const up = await subirDataUrl(p.fotoData);
            if (!up.ok) break;
            fotoPath = up.path;
            setCola((c) => c.map((x) => (x.clientRef === p.clientRef ? { ...x, fotoPath, fotoData: null } : x)));
          }
          const r = await registrarMovimientoCaja({ clientRef: p.clientRef, tipo: p.tipo, monto: p.monto, motivo: p.motivo, justificacion: p.justificacion, detalle: p.detalle, fotoPath, compraId: p.compraId, at: p.at });
          if (r.ok) {
            llegaron += 1;
            setCola((c) => c.filter((x) => x.clientRef !== p.clientRef));
            setEnviados((e) => [...e, { ...p, fotoPath, fotoData: null }]);
          } else if (r.retry) {
            break;
          } else {
            setCola((c) => c.map((x) => (x.clientRef === p.clientRef ? { ...x, error: r.error } : x)));
            setFlash({ text: `No se pudo registrar: ${r.error}`, tone: "bad" });
          }
        }
      } catch {
        // No answer: what is left stays queued and goes out with the next retry.
      } finally {
        enviando.current = false;
        if (llegaron) router.refresh();
      }
    },
    [router],
  );

  // Send what is queued as soon as it can: now, when the internet is back, and every 15 s while something waits.
  React.useEffect(() => {
    const listos = cola.filter((p) => !p.error);
    if (!listos.length || !online) return;
    queueMicrotask(() => void enviar(listos));
    const t = window.setInterval(() => void enviar(listos), 15_000);
    return () => window.clearInterval(t);
  }, [cola, online, enviar]);

  // The POS keeps selling: refresh the cash every 90 s on the home screen.
  React.useEffect(() => {
    if (view !== "inicio" || !online) return;
    const t = window.setInterval(() => router.refresh(), 90_000);
    return () => window.clearInterval(t);
  }, [view, online, router]);

  const enviarCierre = React.useCallback(
    async (input: CierreInput): Promise<{ ok: true } | { ok: false; error: string }> => {
      const enEspera = () => {
        setCierrePend(input);
        guardarCierrePend(input);
        return { ok: true as const };
      };
      if (!navigator.onLine) return enEspera();
      try {
        const r = await enviarCierreCaja(input);
        if (!r.ok) return r;
        writeDraft(draftKey(estado.today), null);
        setResultado({ r, contadas: input.denominaciones });
        router.refresh();
        return { ok: true };
      } catch {
        return enEspera();
      }
    },
    [estado.today, router],
  );

  // A count saved without internet goes out when it's back.
  React.useEffect(() => {
    if (!cierrePend || !online) return;
    let alive = true;
    void (async () => {
      try {
        const r = await enviarCierreCaja(cierrePend);
        if (!alive) return;
        setCierrePend(null);
        guardarCierrePend(null);
        if (r.ok) {
          writeDraft(draftKey(estado.today), null);
          setResultado({ r, contadas: cierrePend.denominaciones });
          setFlash({ text: "Volvió el internet: el conteo se envió.", tone: "ok" });
          router.refresh();
        } else {
          setFlash({ text: `El conteo guardado no se pudo enviar: ${r.error}`, tone: "bad" });
        }
      } catch {
        /* still no answer: try again on the next «online» */
      }
    })();
    return () => {
      alive = false;
    };
  }, [cierrePend, online, estado.today, router]);

  const rows = React.useMemo(() => unirMovimientos(estado.movimientos, [...enviados, ...cola]), [estado.movimientos, enviados, cola]);
  const suma = sumaVentana(rows, estado.ventana.desde);
  const esperado = esperadoCaja(estado.baseInicial, estado.pagos.efectivo, suma.ingresos, suma.salidas);
  const enEspera = rows.filter((r) => r.espera).length;

  const prev = estado.base.cierre;
  const porValidar = estado.porValidar && !validada ? estado.porValidar : null;
  const aMedias = estado.aMedias;
  const hayCierre = estado.conteosHoy.some((c) => c.tipo === "cierre");
  const tardeSinCierre = !hayCierre && !!estado.cierreAt && !!now && now > Date.parse(estado.cierreAt);
  const porConfirmarN = rows.filter((r) => !r.espera && porConfirmar({ motivo: r.motivo, fotoPath: r.tieneFoto ? "x" : null, compraConFactura: r.compraConFactura, anulado: !!r.anuladoAt })).length;
  const nombre = (n: string | null | undefined) => n?.split(" ")[0] ?? "—";

  const baseHint = prev
    ? `Último conteo: ${TIPO_CONTEO[prev.tipo].label.toLowerCase()}, ${prev.counted_by_name ?? "—"}, ${fechaCorta(prev.shift_date ?? prev.submitted_at.slice(0, 10))} ${hora(prev.submitted_at, tz)}${prev.base_validada_ok === false && prev.base_encontrada_cop != null ? ` · al recibir encontraron ${plata(prev.base_encontrada_cop)}` : ""}.`
    : "No hay un conteo anterior registrado: corrígela si arrancaste con otra base.";

  const lineas: LineaEstado[] = [];
  if (porValidar) lineas.push({ tone: "pend", text: "Recibe la caja", sub: `${TIPO_CONTEO[porValidar.tipo].label} · ${nombre(porValidar.counted_by_name)}`, onClick: () => setValidarLuego(false) });
  else if (prev?.base_validada_at && todayInTz(tz, new Date(prev.base_validada_at)) === estado.today)
    lineas.push(prev.base_validada_ok ? { tone: "ok", text: "Caja recibida ✓", sub: `${nombre(prev.base_validada_by_name)} · ${hora(prev.base_validada_at, tz)}` } : { tone: "bad", text: `Caja recibida con diferencia: ${plata(prev.base_encontrada_cop ?? 0)}`, sub: nombre(prev.base_validada_by_name) });
  else if (validada) lineas.push({ tone: "ok", text: "Caja recibida ✓" });
  else if (!prev) lineas.push({ tone: "mute", text: "Sin conteo anterior registrado" });
  if (cierrePend) lineas.push({ tone: "pend", text: "Conteo guardado en la tablet", sub: "se envía al volver el internet" });
  else if (aMedias) lineas.push({ tone: "pend", text: aMedias.tipo === "cierre" ? "Falta confirmar la base de mañana" : "Falta confirmar que la caja quedó lista", sub: nombre(aMedias.counted_by_name), onClick: () => { setRetomado(aMedias); setView("arqueo"); } });
  for (const c of estado.conteosHoy.slice(0, 3))
    lineas.push({ tone: "ok", text: `${TIPO_CONTEO[c.tipo].label} · ${c.status === "aprobado" ? "aprobado ✓" : "enviado"}`, sub: `${nombre(c.counted_by_name)} · ${hora(c.submitted_at, tz)}` });
  if (tardeSinCierre) lineas.push({ tone: "pend", text: "Falta el arqueo de cierre", sub: `el local cierra a las ${hora(estado.cierreAt!, tz)}`, onClick: () => setView("arqueo") });
  if (porConfirmarN) lineas.push({ tone: "pend", text: `${porConfirmarN} movimiento${porConfirmarN === 1 ? "" : "s"} por confirmar`, sub: "falta la foto" });

  const arqueoBtn = aMedias
    ? { label: "Terminar el conteo", sub: `${TIPO_CONTEO[aMedias.tipo].label} · ${nombre(aMedias.counted_by_name)}`, hot: true, onClick: () => { setRetomado(aMedias); setView("arqueo"); } }
    : { label: "Contar la caja", sub: prev ? `Desde el último conteo · ${hora(prev.ventana_hasta, tz)}` : "Primer conteo", hot: tardeSinCierre, onClick: () => { setRetomado(null); setView("arqueo"); } };

  const notaBase = prev?.base_validada_at && todayInTz(tz, new Date(prev.base_validada_at)) === estado.today
    ? { at: prev.base_validada_at, text: `${nombre(prev.base_validada_by_name)} ${prev.base_validada_ok ? `recibió la caja: ${plata(prev.base_dejada_cop)} ✓` : `recibió ${plata(prev.base_encontrada_cop ?? 0)} (dejaron ${plata(prev.base_dejada_cop)})`}` }
    : null;

  const firmar = React.useCallback(
    (profileId: string, codigo: string) => firmarCaja({ profileId, codigo }).catch(() => ({ ok: false as const, error: "Sin conexión. Intenta otra vez." })),
    [],
  );

  function registrar(m: NuevoMovimiento) {
    const p: MovPendiente = { ...m, clientRef: nuevoRef(), at: new Date().toISOString(), by: actor.name };
    setCola((c) => [...c, p]);
    setView("inicio");
    setFlash({ text: `${m.tipo === "ingreso" ? "Entrada" : "Salida"} de ${plata(m.monto)} · ${MOTIVO_CAJA[m.motivo].label}${navigator.onLine ? " registrada." : " guardada en la tablet."}`, tone: "ok" });
  }

  const verFoto = React.useCallback((id: string) => fotoMovimientoCaja({ id }), []);
  const mov = detalle ? rows.find((r) => r.key === detalle) ?? null : null;

  return (
    <div className="cj">
      <style>{CAJA_CSS}</style>
      {!online && (
        <div className="cj-band" role="status">
          <IcoNube size={26} />
          <span style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <b>Sin internet: lo guardamos en la tablet.</b>
            <small>Puedes seguir registrando. Todo se enviará solo cuando vuelva el internet; las fotos también.</small>
          </span>
          {enEspera > 0 && <span className="cj-band-count">{enEspera} en espera</span>}
        </div>
      )}
      {flash && (
        <div className="cj-band" role="status" style={{ background: flash.tone === "ok" ? "var(--green)" : "var(--red)", color: "var(--paper-lt)" }}>
          <IcoCheck />
          <b>{flash.text}</b>
        </div>
      )}

      {view === "inicio" && porValidar && !validarLuego ? (
        <ValidarBase
          key={porValidar.id}
          cierre={porValidar}
          tz={tz}
          online={online}
          personas={personas}
          enTablet={enTablet}
          actorName={actor.name}
          firmar={firmar}
          validate={async (input) => {
            try {
              return await validarBaseCaja(input);
            } catch {
              return { ok: false, error: "Sin conexión. Intenta otra vez." };
            }
          }}
          onDone={() => {
            setValidada(true);
            setFlash({ text: "Caja recibida. Ya puedes vender en efectivo.", tone: "ok" });
            router.refresh();
          }}
          onLater={() => setValidarLuego(true)}
        />
      ) : view === "inicio" ? (
        <Inicio
          esperado={esperado}
          desglose={{ baseInicial: estado.baseInicial, efectivo: estado.pagos.efectivo, pagos: estado.pagos.count, ...suma, enEspera, desde: estado.ventana.desde }}
          baseObjetivo={estado.baseObjetivo}
          estado={lineas}
          arqueo={arqueoBtn}
          nuevo={null}
          rows={rows}
          tz={tz}
          online={online}
          notaBase={notaBase}
          onEntrada={() => setView("entrada")}
          onVerificar={() => setView("verificar")}
          onSalida={() => setView("salida")}
          onOpen={setDetalle}
        />
      ) : view === "salida" ? (
        <SalidaFlow disponible={esperado} porPagar={estado.porPagar} actorName={actor.name} online={online} onCancel={() => setView("inicio")} onRegistrar={registrar} />
      ) : view === "verificar" ? (
        <VerificarFlow esperado={esperado} onSalir={() => setView("inicio")} />
      ) : view === "entrada" ? (
        <EntradaFlow actorName={actor.name} online={online} onCancel={() => setView("inicio")} onRegistrar={registrar} />
      ) : (
        <ArqueoFlow
          key={retomado?.id ?? "nuevo"}
          today={estado.today}
          tz={tz}
          actorName={actor.name}
          online={online}
          cierre={retomado}
          baseInicial={estado.baseInicial}
          baseInicialHint={baseHint}
          movimientos={rows}
          resultado={resultado}
          pendiente={!!cierrePend}
          personas={personas}
          enTablet={enTablet}
          firmar={firmar}
          enviar={enviarCierre}
          guardarNota={(cierreId, nota) => notaCierreCaja({ cierreId, nota }).catch(() => ({ ok: false as const, error: "Sin conexión. Intenta otra vez." }))}
          confirmar={(cierreId) =>
            confirmarBaseCaja({ cierreId })
              .then((r) => {
                if (r.ok) router.refresh();
                return r;
              })
              .catch(() => ({ ok: false as const, error: "Sin conexión. Intenta otra vez." }))
          }
          ajustar={(cierreId, baseDejada) => ajustarBaseCaja({ cierreId, baseDejada }).catch(() => ({ ok: false as const, error: "Sin conexión. Intenta otra vez." }))}
          onSalir={() => {
            setResultado(null);
            setRetomado(null);
            setView("inicio");
            router.refresh();
          }}
        />
      )}

      {mov && (
        <DetalleMovimiento
          key={mov.key}
          mov={mov}
          tz={tz}
          online={online}
          verFoto={verFoto}
          adjuntar={async (id, path) => {
            const r = await adjuntarFotoMovimientoCaja({ id, path }).catch(() => ({ ok: false as const, error: "Sin conexión." }));
            if (r.ok) {
              setFlash({ text: "Foto guardada: el movimiento quedó confirmado.", tone: "ok" });
              router.refresh();
            }
            return r;
          }}
          anular={async (id, motivo) => {
            const r = await anularMovimientoCaja({ id, motivo }).catch(() => ({ ok: false as const, error: "Sin conexión." }));
            if (r.ok) {
              setFlash({ text: "Movimiento anulado.", tone: "ok" });
              router.refresh();
            }
            return r;
          }}
          descartar={(key) => setCola((c) => c.filter((p) => p.clientRef !== key))}
          onClose={() => setDetalle(null)}
        />
      )}
    </div>
  );
}
