import Link from "next/link";
import { tipoConteo } from "@/lib/caja/tipos";
import { requireAdmin } from "@/lib/auth";
import { getActiveSede } from "@/lib/data/sede";
import { baseSugerida, listCierres } from "@/lib/caja/cierres";
import { posMoney } from "@/lib/pos/types";
import { fechaCorta, formatTime, todayInTz } from "@/lib/utils";
import { baseEstado, describirLineas } from "@/lib/caja/base";
import { Button, PageHeader } from "@/components/ui";
import { CajaCard } from "../hoy/[date]/turnos/caja-card";
import { listMovimientos } from "@/lib/caja/movimientos-db";
import { MOTIVO_CAJA, MOTIVOS_CAJA, porConfirmar, resumenCaja, type MotivoCaja } from "@/lib/caja/movimientos";
import { CAJA_FOTOS } from "@/lib/caja/movimientos-db";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { inicioDia } from "@/lib/inventario/mermas-db";

export const dynamic = "force-dynamic";
export const metadata = { title: "Caja · Comanda" };

const money = (n: number) => (n < 0 ? `-${posMoney(-n)}` : posMoney(n));
const STATUS: Record<string, { label: string; color: string }> = {
  pendiente: { label: "Pendiente", color: "var(--amber)" },
  aprobado: { label: "Aprobado", color: "var(--green)" },
  rechazado: { label: "Rechazado", color: "var(--red)" },
};

/**
 * Caja for the owner: the cierres the team sent (pending ones first, with
 * Aprobar / Rechazar), the base currently in the drawer and the trail of
 * base inicial → base que queda across days.
 */
export default async function CajaAdminPage({ searchParams }: { searchParams: Promise<{ motivo?: string }> }) {
  const [{ profile, supabase }, sede, sp] = await Promise.all([requireAdmin(), getActiveSede(), searchParams]);
  const filtro = (MOTIVOS_CAJA as readonly string[]).includes(sp.motivo ?? "") ? (sp.motivo as MotivoCaja) : null;
  const tz = sede?.tz ?? "America/Bogota";
  const today = todayInTz(tz);
  const [cierres, movs, base] = await Promise.all([
    listCierres(supabase, profile.organization_id, 60),
    listMovimientos(supabase, { orgId: profile.organization_id, restaurantId: sede?.id }, inicioDia(today, 6), 100),
    sede ? baseSugerida(supabase, sede.id) : Promise.resolve({ monto: 0, fecha: null, turno: null, counted_by_name: null }),
  ]);
  // Photos are in a private bucket: sign them for an hour.
  const paths = movs.map((m) => m.fotoPath).filter((p): p is string => !!p);
  const { data: signed } = paths.length ? await createSupabaseAdminClient().storage.from(CAJA_FOTOS).createSignedUrls(paths, 3600) : { data: [] };
  const fotoUrl = new Map((signed ?? []).map((x) => [x.path, x.signedUrl]));
  const vivos = movs.filter((m) => !m.anuladoAt);
  const porMotivo = MOTIVOS_CAJA.map((m) => ({ motivo: m, monto: vivos.filter((v) => v.motivo === m).reduce((a, v) => a + v.monto, 0), n: vivos.filter((v) => v.motivo === m).length })).filter((x) => x.n > 0);
  const sinComprobante = vivos.filter((m) => porConfirmar({ motivo: m.motivo, fotoPath: m.fotoPath, compraConFactura: m.compraConFactura }));
  const lista = filtro ? movs.filter((m) => m.motivo === filtro) : movs;
  const pendientes = cierres.filter((c) => c.status === "pendiente");
  const aprobados = cierres.filter((c) => c.status === "aprobado");
  const diffTotal = aprobados.reduce((s, c) => s + (c.pagos_count > 0 ? c.diferencia_cop : 0), 0);
  const entregas = aprobados.reduce((s, c) => s + (c.contado_cop - c.base_dejada_cop), 0);

  const stat = (label: string, value: string, color?: string, hint?: string) => (
    <div key={label} style={{ padding: "12px 14px", border: "1px solid var(--line)", borderRadius: 16, background: "var(--surface)", minWidth: 150, flex: "1 1 150px" }}>
      <div className="text-muted" style={{ fontSize: 15 }}>{label}</div>
      <div className="cmd-num font-bold" style={{ fontSize: 22, lineHeight: 1.1, marginTop: 2, color: color ?? "var(--ink)" }}>{value}</div>
      {hint && <div className="text-muted" style={{ fontSize: 13, marginTop: 2 }}>{hint}</div>}
    </div>
  );

  return (
    <div className="mx-auto w-full max-w-[1100px]">
      <PageHeader
        title="Caja"
        sub="Arqueos, bases y entradas/salidas"
        back="/mas"
        actions={
          <>
            <Button href="/caja/consignar" size="sm">
              Consignar
            </Button>
            <Button href="/turno/caja" variant="ghost" size="sm">
              Caja en la tablet →
            </Button>
          </>
        }
      />
      <div className="px-4 sm:px-7 pb-12">
        <div className="flex flex-wrap" style={{ gap: 8 }}>
          {stat("Base en caja", posMoney(base.monto), undefined, base.fecha ? `dejada el ${fechaCorta(base.fecha)}${base.turno ? ` · ${base.turno}` : ""}${base.counted_by_name ? ` · ${base.counted_by_name}` : ""}` : "sin cierres todavía")}
          {stat("Por aprobar", String(pendientes.length), pendientes.length ? "var(--amber)" : undefined)}
          {stat("Diferencia acumulada", money(diffTotal), diffTotal < 0 ? "var(--red)" : diffTotal > 0 ? "var(--amber)" : "var(--green)", `${aprobados.length} cierre${aprobados.length === 1 ? "" : "s"} aprobado${aprobados.length === 1 ? "" : "s"}`)}
          {stat("Entregado", posMoney(entregas), undefined, "suma de las entregas aprobadas")}
        </div>

        <section aria-label="Entradas y salidas" style={{ marginTop: 24 }}>
          {(() => {
            const t = resumenCaja(movs.map((m) => ({ ...m, anulado: !!m.anuladoAt })));
            return (
              <div className="text-muted" style={{ fontSize: 13, marginBottom: 6, display: "flex", gap: 16, flexWrap: "wrap" }}>
                <span>Entradas y salidas · 7 días · {vivos.length}</span>
                <span>entró <b className="cmd-num" style={{ color: "var(--green)" }}><span className="ui-money">{posMoney(t.ingresos)}</span></b></span>
                <span>salió <b className="cmd-num" style={{ color: "var(--red)" }}><span className="ui-money">{posMoney(t.salidas)}</span></b></span>
                <Link href="/turno/caja" style={{ color: "var(--ink)" }}>abrir Caja en la tablet →</Link>
              </div>
            );
          })()}
          {porMotivo.length > 0 && (
            <div className="flex flex-wrap" style={{ gap: 8, margin: "8px 0 10px" }}>
              {porMotivo.map((x) => stat(MOTIVO_CAJA[x.motivo].label, posMoney(x.monto), MOTIVO_CAJA[x.motivo].tipo === "ingreso" ? "var(--green)" : MOTIVO_CAJA[x.motivo].tipo === "salida" ? "var(--red)" : undefined, `${x.n} movimiento${x.n === 1 ? "" : "s"}`))}
            </div>
          )}
          {sinComprobante.length > 0 && (
            <div style={{ border: "1.5px solid var(--amber)", padding: "8px 12px", fontSize: 15, margin: "0 0 10px" }}>
              <b style={{ color: "var(--amber)" }}>{sinComprobante.length} por confirmar</b> · {sinComprobante.map((m) => `${MOTIVO_CAJA[m.motivo].label} ${posMoney(m.monto)} (${fechaCorta(todayInTz(tz, new Date(m.createdAt)))})`).join(" · ")} — falta la foto; el equipo la sube desde el detalle del movimiento en la tablet.
            </div>
          )}
          {/* A GET form: a router.push to the same route with only a new query would no-op. */}
          <form method="get" className="flex flex-wrap" style={{ gap: 6, alignItems: "center", margin: "0 0 6px" }}>
            <button type="submit" name="motivo" value="" className={`cmd-btn sm ${filtro ? "ghost" : ""}`}>Todos</button>
            {MOTIVOS_CAJA.filter((m) => movs.some((v) => v.motivo === m)).map((m) => (
              <button key={m} type="submit" name="motivo" value={m} className={`cmd-btn sm ${filtro === m ? "" : "ghost"}`}>{MOTIVO_CAJA[m].label}</button>
            ))}
          </form>
          {lista.length === 0 && <div style={{ fontSize: 15, color: "var(--muted)", padding: "8px 0" }}>Nada registrado. Domicilios, consignaciones, pagos a proveedor y el sencillo se registran en la tablet (Caja) con su ¿por qué?, y el arqueo los cuenta.</div>}
          {lista.map((m) => {
            const falta = porConfirmar({ motivo: m.motivo, fotoPath: m.fotoPath, compraConFactura: m.compraConFactura, anulado: !!m.anuladoAt });
            const extra = [m.detalle.plataforma, m.detalle.orden && `orden ${m.detalle.orden}`, m.detalle.quien && `la lleva ${m.detalle.quien}`, m.detalle.denominaciones?.length ? describirLineas(m.detalle.denominaciones, posMoney) : null].filter(Boolean).join(" · ");
            const url = m.fotoPath ? fotoUrl.get(m.fotoPath) : null;
            return (
              <div key={m.id} style={{ display: "flex", alignItems: "baseline", gap: 12, padding: "7px 0", borderBottom: "1px dashed var(--rule)", fontSize: 15, opacity: m.anuladoAt ? 0.6 : 1 }}>
                <span className="cmd-num text-muted" style={{ fontSize: 14, whiteSpace: "nowrap", minWidth: 0 }}>{fechaCorta(todayInTz(tz, new Date(m.createdAt)))} {formatTime(m.createdAt, tz)}</span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <b>{MOTIVO_CAJA[m.motivo].label}</b>{m.compraFolio ? <> · <Link href="/inventario/pedidos" style={{ color: "var(--ink)" }}>pedido #{m.compraFolio}{m.compraProveedor ? ` ${m.compraProveedor}` : ""}</Link></> : null}
                  <span className="text-muted"> · «{m.justificacion}»{extra ? ` · ${extra}` : ""} · {m.by ?? "—"}</span>
                  {url && <> · <a href={url} target="_blank" rel="noreferrer" style={{ color: "var(--ink)" }}>foto</a></>}
                  {falta && <span style={{ color: "var(--amber)", fontWeight: 700 }}> · por confirmar: {falta}</span>}
                  {m.anuladoAt && <span style={{ color: "var(--red)", fontWeight: 700 }}> · anulado{m.anuladoBy ? ` por ${m.anuladoBy}` : ""}{m.anuladoMotivo ? `: «${m.anuladoMotivo}»` : ""}</span>}
                </span>
                <span className="cmd-num" style={{ fontWeight: 700, whiteSpace: "nowrap", color: m.tipo === "ingreso" ? "var(--green)" : "var(--red)", textDecoration: m.anuladoAt ? "line-through" : undefined }}>{m.tipo === "ingreso" ? "+" : "−"}<span className="ui-money">{posMoney(m.monto)}</span></span>
              </div>
            );
          })}
        </section>

        {pendientes.length > 0 && (
          <section style={{ marginTop: 24 }}>
            <div className="text-muted" style={{ fontSize: 13, marginBottom: 10 }}>Por aprobar · {pendientes.length}</div>
            <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(340px, 100%), 1fr))", gap: 12 }}>
              {pendientes.map((c) => (
                <div key={c.id}>
                  <div style={{ fontSize: 15, marginBottom: 6 }}>
                    <b>{c.shift_date ? fechaCorta(c.shift_date) : fechaCorta(c.submitted_at.slice(0, 10))}</b> · {tipoConteo(c.tipo)}{c.shift_name ? ` · ${c.shift_name}` : ""} · contó {c.counted_by_name ?? "—"} · enviado {formatTime(c.submitted_at, tz)}
                  </div>
                  <CajaCard cierre={c} window={`${formatTime(c.ventana_desde, tz)} – ${formatTime(c.ventana_hasta, tz)}`} hasCajaTask={false} />
                </div>
              ))}
            </div>
          </section>
        )}

        <section style={{ marginTop: 28 }}>
          <div className="text-muted" style={{ fontSize: 13, marginBottom: 6 }}>Historial de cierres · base que entra y base que queda</div>
          {cierres.length === 0 ? (
            <div className="text-muted" style={{ fontSize: 13, padding: "12px 0" }}>Todavía no hay cierres. El equipo los envía desde el tablet (Turno → Caja) o desde su turno (Caja · arqueo).</div>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 15 }}>
                <thead>
                  <tr className="text-muted" style={{ fontSize: 15, textAlign: "left" }}>
                    <th style={{ padding: "6px 8px 6px 0", fontWeight: 500 }}>Fecha</th>
                    <th style={{ padding: "6px 8px", fontWeight: 500 }}>Turno</th>
                    <th style={{ padding: "6px 8px", fontWeight: 500 }}>Contó</th>
                    <th style={{ padding: "6px 8px", fontWeight: 500, textAlign: "right" }}>Base inicial</th>
                    <th style={{ padding: "6px 8px", fontWeight: 500, textAlign: "right" }}>Efectivo POS</th>
                    <th style={{ padding: "6px 8px", fontWeight: 500, textAlign: "right" }}>Contado</th>
                    <th style={{ padding: "6px 8px", fontWeight: 500, textAlign: "right" }}>Diferencia</th>
                    <th style={{ padding: "6px 8px", fontWeight: 500, textAlign: "right" }}>Base que queda</th>
                    <th style={{ padding: "6px 8px", fontWeight: 500 }}>Base armada</th>
                    <th style={{ padding: "6px 8px", fontWeight: 500, textAlign: "right" }}>Entrega</th>
                    <th style={{ padding: "6px 0 6px 8px", fontWeight: 500 }}>Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {cierres.map((c) => {
                    const st = STATUS[c.status];
                    const noPos = c.pagos_count === 0;
                    const tone = c.diferencia_cop < 0 ? "var(--red)" : c.diferencia_cop > 0 ? "var(--amber)" : "var(--green)";
                    const entrega = c.contado_cop - c.base_dejada_cop;
                    const dim = c.status === "rechazado";
                    return (
                      <tr key={c.id} style={{ borderTop: "1px solid var(--rule-soft, var(--rule))", opacity: dim ? 0.55 : 1 }}>
                        <td className="cmd-num" style={{ padding: "8px 8px 8px 0", whiteSpace: "nowrap" }}>
                          {c.shift_date ? (
                            <Link href={`/hoy/${c.shift_date}/turnos${c.shift_instance_id ? `?turno=${c.shift_instance_id}` : ""}`} className="cmd-link">{fechaCorta(c.shift_date)}</Link>
                          ) : fechaCorta(c.submitted_at.slice(0, 10))}
                          <span className="text-muted"> {formatTime(c.submitted_at, tz)}</span>
                        </td>
                        <td style={{ padding: "8px" }}>{tipoConteo(c.tipo)}{c.shift_name ? <div className="text-muted" style={{ fontSize: 12 }}>{c.shift_name}</div> : null}</td>
                        <td style={{ padding: "8px", whiteSpace: "nowrap" }}>{c.counted_by_name ?? "—"}</td>
                        <td className="cmd-num" style={{ padding: "8px", textAlign: "right" }}><span className="ui-money">{posMoney(c.base_inicial_cop)}</span></td>
                        <td className="cmd-num" style={{ padding: "8px", textAlign: "right", color: noPos ? "var(--muted)" : undefined }}>{noPos ? "—" : posMoney(c.efectivo_cop)}{c.anteriores_efectivo_cop > 0 && <div className="text-muted" style={{ fontSize: 12 }}>incl. <span className="ui-money">{posMoney(c.anteriores_efectivo_cop)}</span> de días anteriores</div>}</td>
                        <td className="cmd-num" style={{ padding: "8px", textAlign: "right" }}><span className="ui-money">{posMoney(c.contado_cop)}</span></td>
                        <td className="cmd-num" style={{ padding: "8px", textAlign: "right", color: noPos ? "var(--muted)" : tone, fontWeight: 700 }}>{noPos ? "—" : money(c.diferencia_cop)}</td>
                        <td className="cmd-num" style={{ padding: "8px", textAlign: "right", fontWeight: 700 }}><span className="ui-money">{posMoney(c.base_dejada_cop)}</span></td>
                        <td style={{ padding: "8px", fontSize: 14, lineHeight: 1.4, minWidth: 180 }}>
                          <span style={{ color: baseEstado(c).color, fontWeight: 700, fontSize: 15 }}>{baseEstado(c).label}</span>
                          {c.base_denominaciones.length > 0 && <div className="text-muted">{describirLineas(c.base_denominaciones, posMoney)}</div>}
                          {c.base_validada_at && !c.base_validada_ok && (
                            <div style={{ color: "var(--red)" }}>encontró {c.base_encontrada_cop != null ? posMoney(c.base_encontrada_cop) : "—"}{c.base_validada_nota ? ` · “${c.base_validada_nota}”` : ""}{c.base_validada_by_name ? ` · ${c.base_validada_by_name}` : ""}</div>
                          )}
                        </td>
                        <td className="cmd-num" style={{ padding: "8px", textAlign: "right", color: entrega < 0 ? "var(--red)" : undefined }}><span className="ui-money">{money(entrega)}</span></td>
                        <td style={{ padding: "8px 0 8px 8px", whiteSpace: "nowrap" }}>
                          <span style={{ fontSize: 15, color: st.color, fontWeight: 700 }}>{st.label}</span>
                          {c.note && <span className="text-muted" title={c.note} style={{ marginLeft: 6 }}>✎</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="text-muted" style={{ fontSize: 14, marginTop: 10, lineHeight: 1.5 }}>
            La base que queda de un cierre es la base inicial sugerida del siguiente; «base armada» dice qué piezas quedaron (las más pequeñas que suman la base), si quien cerró confirmó apartarlas y si quien abrió las encontró. Entrega = contado − base que queda. Diferencia = contado − (base inicial + efectivo del POS en la ventana del turno); los cierres sin pagos en el POS no se comparan.
          </p>
        </section>
      </div>
    </div>
  );
}
