"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Card } from "@/components/ui";
import { CONSIGNACION, errorConsignacion, totalSobres, type Consignacion, type Sobre } from "@/lib/caja/consignaciones";
import { consignar, subirReciboConsignacion } from "./actions";

const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const DIAS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const pesos = (n: number) => "$" + Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
/** «lun 14 dic» from YYYY-MM-DD, without the runtime's locale (SSR = browser). */
function dia(ymd: string) {
  const [y, m, d] = ymd.split("-").map(Number);
  return `${DIAS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${MESES[m - 1]}`;
}
/** «14 dic 2026, 8:05 p. m.» in Colombia (UTC-5). */
function cuando(iso: string) {
  const t = new Date(Date.parse(iso) - 5 * 3600_000);
  const h = t.getUTCHours();
  return `${t.getUTCDate()} ${MESES[t.getUTCMonth()]} ${t.getUTCFullYear()}, ${h % 12 || 12}:${String(t.getUTCMinutes()).padStart(2, "0")} ${h < 12 ? "a. m." : "p. m."}`;
}

async function achicar(file: File): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("foto"))), "image/jpeg", 0.8));
}

const PRINT_CSS = `@media print {
  body * { visibility: hidden !important; }
  .cons-formato, .cons-formato * { visibility: visible !important; }
  .cons-formato { position: absolute; left: 0; top: 0; width: 100%; border: none !important; }
  .cons-noprint { display: none !important; }
}`;

export function ConsignarClient({ sede, numero, sobres, historial, fotos }: { sede: string; numero: number; sobres: Sobre[]; historial: Consignacion[]; fotos: Record<string, string> }) {
  const router = useRouter();
  const total = totalSobres(sobres);
  const [monto, setMonto] = useState(String(total));
  const [nota, setNota] = useState("");
  const [foto, setFoto] = useState<{ path: string; preview: string } | null>(null);
  const [subiendo, setSubiendo] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hecho, setHecho] = useState<number | null>(null);
  const [pending, start] = useTransition();
  const montoNum = Number(monto.replace(/\D/g, "")) || 0;

  const texto = [
    `*Consignación #${numero}* · Café Pa' Yo (${sede})`,
    `Total a consignar: *${pesos(total)}*`,
    `Dónde: ${CONSIGNACION.donde}`,
    `Cuenta: ${CONSIGNACION.cuenta} ${CONSIGNACION.numero}`,
    "",
    ...sobres.map((s) => `• ${dia(s.fecha)} · sobre de ${s.quien ?? "—"}: ${pesos(s.monto)}`),
  ].join("\n");

  async function elegirFoto(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    setError(null);
    setSubiendo(true);
    try {
      const blob = await achicar(f);
      const fd = new FormData();
      fd.append("file", blob, "recibo.jpg");
      const r = await subirReciboConsignacion(fd);
      if (!r.ok) setError(r.error);
      else setFoto({ path: r.path, preview: URL.createObjectURL(blob) });
    } catch {
      setError("No se pudo leer la foto.");
    } finally {
      setSubiendo(false);
    }
  }

  function guardar() {
    const err = errorConsignacion({ sobres: total, monto: montoNum, nota, cantidad: sobres.length });
    if (err) return setError(err);
    if (!foto) return setError("Toma la foto del recibo del corresponsal.");
    setError(null);
    start(async () => {
      const r = await consignar({ cierreIds: sobres.map((s) => s.cierreId), monto: montoNum, nota, fotoPath: foto.path });
      if (!r.ok) return setError(r.error);
      setHecho(r.numero);
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <style>{PRINT_CSS}</style>
      {hecho && (
        <div className="cons-noprint rounded-xl border border-line p-3 text-sm" style={{ borderColor: "var(--green)" }}>
          ✓ Consignación #{hecho} registrada.
        </div>
      )}

      {sobres.length ? (
        <Card className="cons-formato p-5">
          <div className="flex items-baseline gap-3">
            <h2 className="m-0 flex-1 text-xl font-bold">Formato de consignación #{numero}</h2>
            <span className="text-sm text-muted">Café Pa&apos; Yo · {sede}</span>
          </div>

          <div className="mt-4 rounded-xl p-4" style={{ background: "var(--accent, #f2a900)", color: "var(--ink, #2b1a12)" }}>
            <p className="m-0 text-xs font-bold uppercase tracking-wider">Total a consignar</p>
            <p className="m-0 text-4xl font-bold tabular-nums">
              <span className="ui-money">{pesos(total)}</span>
            </p>
          </div>

          <dl className="m-0 mt-4 grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-line p-3">
              <dt className="text-xs font-bold uppercase tracking-wider text-muted">Dónde consignar</dt>
              <dd className="m-0 mt-1 text-lg font-semibold">{CONSIGNACION.donde}</dd>
            </div>
            <div className="rounded-xl border border-line p-3">
              <dt className="text-xs font-bold uppercase tracking-wider text-muted">A qué cuenta</dt>
              <dd className="m-0 mt-1 text-lg font-semibold">
                {CONSIGNACION.cuenta} <span className="tabular-nums">{CONSIGNACION.numero}</span>
              </dd>
            </div>
          </dl>

          <h3 className="m-0 mt-5 text-base font-bold">Sobres que van en esta consignación</h3>
          <table className="mt-2 w-full text-sm tabular-nums">
            <thead>
              <tr className="text-left text-muted">
                <th className="py-1 font-medium">Cierre</th>
                <th className="py-1 font-medium">Cerró</th>
                <th className="py-1 font-medium text-right">Sobre</th>
              </tr>
            </thead>
            <tbody>
              {sobres.map((s) => (
                <tr key={s.cierreId} className="border-t border-line">
                  <td className="py-1.5 first-letter:uppercase">{dia(s.fecha)}</td>
                  <td className="py-1.5">{s.quien ?? "—"}</td>
                  <td className="py-1.5 text-right">
                    <span className="ui-money">{pesos(s.monto)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-line font-bold">
                <td className="py-1.5" colSpan={2}>
                  {sobres.length} sobre{sobres.length === 1 ? "" : "s"}
                </td>
                <td className="py-1.5 text-right">
                  <span className="ui-money">{pesos(total)}</span>
                </td>
              </tr>
            </tfoot>
          </table>

          <ol className="m-0 mt-5 list-decimal pl-5 text-sm leading-relaxed">
            <li>Junta los sobres de la lista y cuenta el dinero: debe dar {pesos(total)}.</li>
            <li>
              En el {CONSIGNACION.donde}, pide consignar a {CONSIGNACION.cuenta} {CONSIGNACION.numero} el total.
            </li>
            <li>Toma la foto del recibo y regístrala aquí abajo.</li>
          </ol>

          <div className="cons-noprint mt-4 flex flex-wrap gap-2">
            <button type="button" className="cmd-btn sm ghost" onClick={() => window.print()}>
              Imprimir o guardar PDF
            </button>
            <a className="cmd-btn sm ghost" href={`https://wa.me/?text=${encodeURIComponent(texto)}`} target="_blank" rel="noreferrer">
              Compartir por WhatsApp
            </a>
          </div>
        </Card>
      ) : (
        <Card className="p-5">
          <p className="m-0 font-semibold">No hay sobres por consignar.</p>
          <p className="m-0 mt-1 text-sm text-muted">
            Cada «Cierre del día» deja un sobre con lo que pasa de la base. Cuando haya sobres, aquí sale la consignación #{numero}.
          </p>
        </Card>
      )}

      {sobres.length > 0 && (
        <Card className="cons-noprint p-5">
          <h3 className="m-0 text-base font-bold">Registrar la consignación #{numero}</h3>
          <label className="mt-3 block text-sm font-medium">
            Valor consignado
            <input
              inputMode="numeric"
              className="mt-1 block w-full rounded-lg border border-line bg-surface px-3 py-2 text-lg tabular-nums"
              value={monto ? pesos(montoNum) : ""}
              onChange={(e) => setMonto(e.target.value.replace(/\D/g, ""))}
            />
          </label>
          {montoNum !== total && montoNum > 0 && (
            <p className="m-0 mt-1 text-sm" style={{ color: "var(--amber)" }}>
              Es distinto a los sobres ({pesos(total)}): explica la diferencia.
            </p>
          )}
          <label className="mt-3 block text-sm font-medium">
            Nota {montoNum === total ? "(opcional)" : ""}
            <textarea className="mt-1 block w-full rounded-lg border border-line bg-surface px-3 py-2" rows={2} value={nota} onChange={(e) => setNota(e.target.value.slice(0, 300))} />
          </label>
          <div className="mt-3">
            <p className="m-0 text-sm font-medium">Foto del recibo</p>
            {foto ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={foto.preview} alt="Recibo de la consignación" className="mt-2 max-h-64 rounded-lg border border-line" />
            ) : null}
            <label className="cmd-btn sm ghost mt-2 inline-block cursor-pointer">
              {subiendo ? "Subiendo…" : foto ? "Cambiar foto" : "Tomar foto del recibo"}
              <input type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => void elegirFoto(e)} disabled={subiendo} />
            </label>
          </div>
          {error && (
            <p className="m-0 mt-3 text-sm" style={{ color: "var(--red)" }}>
              {error}
            </p>
          )}
          <button type="button" className="cmd-btn mt-4 w-full" disabled={pending || subiendo} onClick={guardar}>
            {pending ? "Guardando…" : `Registrar consignación #${numero} · ${pesos(montoNum)}`}
          </button>
        </Card>
      )}

      {historial.length > 0 && (
        <section className="cons-noprint">
          <h3 className="m-0 text-base font-bold">Consignaciones hechas</h3>
          <ul className="m-0 mt-2 flex list-none flex-col gap-2 p-0">
            {historial.map((c) => (
              <li key={c.id} className="rounded-xl border border-line p-3 text-sm">
                <div className="flex items-baseline gap-2">
                  <strong className="flex-1">
                    #{c.numero} · <span className="ui-money">{pesos(c.monto)}</span>
                  </strong>
                  <span className="text-muted">{cuando(c.hechaAt)}</span>
                </div>
                <p className="m-0 mt-1 text-muted">
                  {c.cantidadSobres} sobre{c.cantidadSobres === 1 ? "" : "s"} ({pesos(c.sobres)}) · {c.destino} · {c.quien ?? "—"}
                  {c.fotoPath && fotos[c.fotoPath] ? (
                    <>
                      {" · "}
                      <a href={fotos[c.fotoPath]} target="_blank" rel="noreferrer" style={{ color: "var(--ink)" }}>
                        ver recibo
                      </a>
                    </>
                  ) : null}
                </p>
                {c.nota && <p className="m-0 mt-1">{c.nota}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
