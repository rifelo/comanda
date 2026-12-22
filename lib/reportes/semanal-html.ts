import type { RecursosComprobante } from "@/lib/pagos/comprobante";
import { COMISIONES } from "@/lib/pagos/comisiones";
import { dice, diaSemana, limpiar, lista, semanaCorta, type NotasSemana, type ResumenSemana } from "./semanal-calculo";

/** The weekly team report as HTML pages (1080 × 1528, A4 shape). Brand rules in CLAUDE.md. Printed by pdfReporte (lib/pagos/pdf.ts), which first runs PAGINAR. */
export type RecursosReporte = Pick<RecursosComprobante, "nority" | "dela" | "delightLight" | "delightBold"> & { /** base64 of the brand icon SVG */ icono: string; /** base64 of emojis.woff2 */ emojis: string };

const CSS = `@page{size:1080px 1528px;margin:0}*{box-sizing:border-box;margin:0}body{color:#502b1c;font:300 33px/1.32 Delight,Emojis,sans-serif;-webkit-print-color-adjust:exact}
section{width:1080px;height:1528px;background:#f9f7e8;padding:44px 56px 34px;display:flex;flex-direction:column;gap:26px;break-after:page;overflow:hidden}section:last-child{break-after:auto}
main{flex:1;min-height:0;display:flex;flex-direction:column;gap:26px}.f{flex:1;display:flex;flex-direction:column}.f>.bars,.f>.t,.f>table,.f>.citas{flex:1}
header{display:flex;justify-content:space-between;align-items:center}header img{width:176px}h1{font:400 70px/1 Nority,Dela}h2{font:400 31px/1.2 Dela}b{font-weight:700}
.g{display:grid;grid-template-columns:1fr 1fr;gap:26px}.g3{grid-template-columns:repeat(3,1fr)}.c{border:3px solid #502b1c;border-radius:34px;padding:28px 32px;background:#fffdf2}.y{background:#f1a900}.o{background:#502b1c;color:#f9f7e8}.o .m,.o .q{color:#f1a900}
.m{font:400 52px/1.15 Dela}.g3 .m{font-size:44px}.g3 h2{font-size:26px}.x{font-size:104px}.c>h2:first-child{margin-bottom:16px}
.bars{display:grid;gap:14px}.bars div{display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%}.bars i{width:100%;background:#502b1c;border-radius:10px 10px 0 0}.bars .top i{background:#f1a900;border:3px solid #502b1c;border-bottom:0}.bars b{font-size:25px;margin-bottom:4px}.bars span{font-size:23px;margin-top:8px;white-space:nowrap}
.t{display:grid;grid-template-columns:400px 1fr 60px;gap:6px 16px;align-items:center;font-size:32px}.t.s{grid-template-columns:255px 1fr 185px;font-size:29px}.t.e{grid-template-columns:90px 1fr 70px}.t span{white-space:nowrap}.t i{height:26px;border-radius:8px;background:#502b1c}.t i.on{background:#f1a900;border:3px solid #502b1c}.t b{text-align:right}
table{width:100%;border-collapse:collapse;font-size:30px}th{font:400 23px/1.2 Dela;text-align:left;padding:8px}td{padding:9px 8px;border-top:2px solid #502b1c26}.n{text-align:right;white-space:nowrap}tr.dia td{border-top:3px solid #502b1c}
.q{font-weight:700;font-size:38px;line-height:1.2}.w{font-size:28px}.citas{display:grid;grid-template-columns:1fr 1fr;gap:26px 32px;align-content:space-evenly}ul{padding-left:34px}li{margin:14px 0}footer{display:flex;justify-content:space-between;font-size:22px}a{color:inherit}
.nwt td,.nwt th{white-space:nowrap}.big li{font-size:46px;margin:26px 0}.big{margin:auto 0}section.r header img{width:112px}section.r h1{font-size:54px}section.r{gap:18px}.h{font-size:25px;line-height:1.25;table-layout:fixed}.h td,.h th{padding:7px 8px;vertical-align:top;overflow-wrap:anywhere}.h th{font-size:20px}.h .nw{white-space:nowrap}.h .sem td{font:400 23px/1.2 Dela;background:#f1a900;padding:10px 12px;border:0}.nada{opacity:.6}.mj li{margin:7px 0}.mj p,.mj li{font-size:31px}.mj .q{font-size:35px}.es{width:.95em;height:.95em;vertical-align:-.1em;fill:currentColor}
`;

const $ = (n: number) => "$" + String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
const dec = (n: number) => n.toFixed(2).replace(".", ",");
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const mayus = (t: string) => t[0].toUpperCase() + t.slice(1);
const dia = (d: string) => `${mayus(diaSemana(d))} ${Number(d.slice(8))}`;
const hora = (h: string) => {
  const [a, m] = h.split(":").map(Number);
  return `${a % 12 || 12}:${String(m).padStart(2, "0")} ${a < 12 ? "a. m." : "p. m."}`;
};
// Drawn, not typed: the server's fonts have no star.
const ESTRELLA = `<svg class="es" viewBox="0 0 24 24" aria-label="estrellas"><path d="M12 1.8l3.1 6.9 7.5.8-5.6 5 1.6 7.4L12 18.1l-6.6 3.8L7 14.5l-5.6-5 7.5-.8z"/></svg>`;

type Barra = { n: string; v: number; t: string; on?: boolean };
const barras = (xs: Barra[], alto: number) => {
  const m = Math.max(1, ...xs.map((x) => x.v));
  return `<div class="bars" style="grid-template-columns:repeat(${xs.length},minmax(0,1fr))">${xs.map((x) => `<div class="${x.on ? "top" : ""}"><b>${x.t}</b><i style="height:${Math.max(3, Math.round((x.v / m) * alto))}px"></i><span>${x.n}</span></div>`).join("")}</div>`;
};
const ranking = (xs: Array<[string, number]>) => `<div class="t">${xs.map(([n, v]) => `<span>${esc(n)}</span><i style="width:${Math.round((v / xs[0][1]) * 100)}%"></i><b>${v}</b>`).join("")}</div>`;
const cita = (q: string, w: string) => `<div><p class="q">«${esc(q)}»</p><p class="w">${esc(w)}</p></div>`;
const dato = (m: string, t: string, clase = "") => `<div class="c ${clase}"><p class="m">${m}</p><h2>${t}</h2></div>`;
const tabla = (cab: string[], filas: string[][]) =>
  `<table><tr>${cab.map((c, i) => `<th${i ? ' class="n"' : ""}>${c}</th>`).join("")}</tr>${filas.map((f) => `<tr>${f.map((c, i) => `<td${i ? ' class="n"' : ""}>${c}</td>`).join("")}</tr>`).join("")}</table>`;

export function htmlReporte(r: ResumenSemana, n: NotasSemana, rec: RecursosReporte): string {
  const pag = (h1: string, x: string) =>
    `<section><header><h1>${h1}</h1><img src="data:image/svg+xml;base64,${rec.icono}" alt=""></header><main>${x}</main><footer><span>Café Pa’ Yo · Semana del ${r.semana}</span><span class="np"></span></footer></section>`;
  const paginas: string[] = [];
  const mejorDia = Math.max(...r.dias.map((d) => d.t));
  const c = r.calif;

  paginas.push(
    pag(
      "Reporte de<br>la semana",
      `<div class="c y"><h2>Vendimos</h2><p class="m x">${$(r.total)}</p>${
        r.anterior && r.cambio !== null
          ? `<p>${r.cambio === 0 ? "<b>Casi igual</b> que" : `<b>${Math.abs(r.cambio)} % ${r.cambio > 0 ? "más" : "menos"}</b> que`} la semana anterior (${$(r.anterior.t)})${r.dias.length < r.anterior.dias ? `, con ${r.anterior.dias - r.dias.length === 1 ? "un día" : `${r.anterior.dias - r.dias.length} días`} menos abiertos` : ""}.</p>`
          : ""
      }</div>
<div class="g g3">${dato(String(r.pedidos), "Pedidos")}${dato($(r.porPedido), "Por pedido")}${dato($(r.porDia), "Por día abierto")}</div>
<div class="c f"><h2>Ventas por día</h2>${barras(r.dias.map((x) => ({ n: dia(x.d), v: x.t, t: $(x.t), on: x.t === mejorDia })), 285)}</div>
<p>${r.puesto <= 3 ? `Fue nuestra <b>${["", "mejor", "segunda mejor", "tercera mejor"][r.puesto]} semana</b>` : "Seguimos sumando"}${r.recordDia ? " y tuvo el <b>mejor promedio por día</b> hasta ahora" : ""}.</p>
${c ? `<p class="w">Las reseñas de la semana están al final, <a href="#todas">desde la página <b id="ir"></b></a>.</p>` : ""}`,
    ),
  );

  const semanas = r.semanas.slice(0, 14);
  const maxS = r.semanas.reduce((a, b) => (b.t > a.t ? b : a));
  paginas.push(
    pag(
      "Ventas semana<br>a semana",
      `<div class="c f"><h2>${r.semanas.length > 14 ? "Las últimas 14 semanas" : "Desde que registramos ventas"}</h2><div class="t s">${semanas.map((s) => `<span>${semanaCorta(s.w)}</span><i class="${s.w === r.lunes ? "on" : ""}" style="width:${Math.round((s.t / maxS.t) * 100)}%"></i><b>${$(s.t)}</b>`).join("")}</div></div><p class="w">La mejor semana hasta ahora fue la del <b>${semanaCorta(maxS.w)}</b>, con ${$(maxS.t)}.</p>`,
    ),
  );

  const [b1, b2] = r.bebidas;
  paginas.push(
    pag(
      "Lo más<br>destacado",
      `${b1 ? `<div class="c y"><h2>La bebida más pedida</h2><p class="m ${b1[0].length <= 14 ? "x" : ""}">${esc(b1[0])}</p><p><b>${b1[1]}</b> en la semana.${b2 ? ` Le siguió ${esc(b2[0])}, con ${b2[1]}.` : ""}</p></div>` : ""}
<div class="c o f"><h2>El pedido más grande</h2><p class="m x">${$(r.grande.t)}</p><p>${dia(r.grande.d)}, ${hora(r.grande.h)}${r.grande.personas > 1 ? ` · ${r.grande.personas} personas` : ""}</p><ul class="big">${r.grande.items.map(([k, v]) => `<li>${v} × ${esc(k)}</li>`).join("")}</ul>${r.grande.gente.length ? `<p class="w" style="margin-top:auto">En turno: ${esc(lista(r.grande.gente))}.</p>` : ""}</div>`,
    ),
  );

  if (r.bebidas.length || r.comida.length)
    paginas.push(
      pag(
        "Lo que<br>pidieron",
        `${r.bebidas.length ? `<div class="c f"><h2>Las bebidas más pedidas</h2>${ranking(r.bebidas)}</div>` : ""}${r.comida.length ? `<div class="c f"><h2>Pa’ comer</h2>${ranking(r.comida)}</div>` : ""}`,
      ),
    );

  const abre = Math.min(6, r.horas.findIndex((v) => v > 0));
  const cierra = Math.max(20, r.horas.findLastIndex((v) => v > 0));
  const pico = Math.max(...r.horas);
  paginas.push(
    pag(
      "A qué hora<br>nos visitan",
      `<div class="c f"><h2>Pedidos por hora</h2>${barras(r.horas.map((v, h) => ({ n: `${h % 12 || 12} ${h < 12 ? "a" : "p"}`, v, t: String(v), on: v === pico })).slice(abre, cierra + 1), 700)}<p class="w" style="margin-top:14px">a = mañana · p = tarde y noche</p></div>
<div class="g">${dato(String(r.whatsapp), "Llegaron por WhatsApp", "y")}${dato(String(r.llevados), "Se los llevamos al cliente", "y")}</div>`,
    ),
  );

  const mejorTurno = r.bloques.reduce((a, b) => (b.total > a.total ? b : a));
  const corte = r.bloques.find((b) => b.corte !== "24:00")?.corte;
  paginas.push(
    pag(
      "Ventas por<br>turno",
      `<div class="g"><div class="c y"><h2>Mañana</h2><p class="m">${$(r.manana.total)}</p><p>${r.manana.pedidos} pedidos</p></div><div class="c y"><h2>Tarde y noche</h2><p class="m">${$(r.total - r.manana.total)}</p><p>${r.pedidos - r.manana.pedidos} pedidos</p></div></div>
<div class="c f" style="padding:20px 22px"><table class="nwt" style="font-size:27px"><tr><th>Día</th><th>Turno</th><th>Quiénes estuvieron</th><th class="n">Pedidos</th><th class="n">Ventas</th></tr>${r.bloques
        .map((b) => `<tr class="${b.nombre === "Mañana" ? "dia" : ""}"><td>${b.nombre === "Mañana" ? `<b>${dia(b.d)}</b>` : ""}</td><td>${b.corte === "24:00" ? "Todo el día" : b.nombre}</td><td>${esc(lista(b.gente)) || "—"}</td><td class="n">${b.pedidos}</td><td class="n"><b>${$(b.total)}</b></td></tr>`)
        .join("")}</table></div>
<p class="w">${corte ? `La mañana va hasta que entra la Noche (${hora(corte)}). ` : ""}El turno que vendió más fue el del <b>${dia(mejorTurno.d).toLowerCase()}${mejorTurno.corte === "24:00" ? "" : ` en la ${mejorTurno.nombre.toLowerCase()}`}</b>. Es pa’ conocer el ritmo del café, no pa’ competir.</p>`,
    ),
  );

  if (r.historiaComisiones.length) {
    const top = Math.max(...r.comision.dias.map((d) => d.total));
    paginas.push(
      pag(
        "Comisiones",
        `<div class="c y"><h2>Juntamos entre todos</h2><p class="m x">${$(r.comision.total)}</p></div>
<div class="g"><div class="c"><p class="m">${r.conTorta}</p><h2>pedidos con torta o pastel de pollo</h2><p style="margin-top:16px">× ${$(COMISIONES.porPedido)} = <b>${$(r.comision.torta)}</b></p></div><div class="c"><p class="m">${r.vasos}</p><h2>vasos con 4 o 5 estrellas</h2><p style="margin-top:16px">× ${$(COMISIONES.porVaso)} = <b>${$(r.comision.vasos)}</b></p><p class="w" style="margin-top:16px">Cuenta un vaso por cliente al día.</p></div></div>
${r.comision.dias.length ? `<div class="c f"><h2>Lo que sumó cada día</h2>${barras(r.comision.dias.map((d) => ({ n: dia(d.fecha), v: d.total, t: $(d.total), on: d.total === top })), 160)}</div>` : ""}
${r.partes.length ? `<div class="c o"><h2>Partes iguales</h2><div class="g g3">${r.partes.map((p) => `<div><p>${esc(p.n)}</p><p class="m">${$(p.m)}</p></div>`).join("")}</div></div>` : ""}`,
      ),
      pag(
        "Historial de<br>comisiones",
        `<div class="c f"><h2>Día por día</h2>${tabla(["Día", "Pedidos", "Vasos", "Comisión"], r.comision.dias.map((d) => [dia(d.fecha), String(d.conTorta), String(d.vasos), `<b>${$(d.total)}</b>`]))}</div>
<div class="c"><h2>Semana por semana</h2>${tabla(["Semana", "Pedidos", "Vasos", "Bolsa"], r.historiaComisiones.map((h) => [semanaCorta(h.lunes), String(h.torta / COMISIONES.porPedido), String(h.vasos / COMISIONES.porVaso), `<b>${$(h.total)}</b>`]))}</div>`,
      ),
    );
  }

  const metas = `<div class="c y mj"><h2>Pa’ esta semana</h2><ul>${n.semana.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>`;
  let resenas = "";
  if (c) {
    const maxE = Math.max(1, ...r.estrellas.map(([, v]) => v));
    paginas.push(
      pag(
        "Puntuación<br>y reseñas",
        `<div class="g g3">${dato(dec(c.prom), "de 5 estrellas", "y")}${dato(`${c.cinco} de ${c.n}`, "vasos con 5 estrellas", "y")}${dato(String(c.cli), c.cli === 1 ? "cliente calificó" : "clientes calificaron", "y")}</div>
${r.escaneos.n ? `<p class="w">Los clientes escanearon el QR de <b>${r.escaneos.u}</b> de los ${r.escaneos.n} vasos de la semana (${Math.round((r.escaneos.u / r.escaneos.n) * 100)} %).</p>` : ""}
<div class="c f"><h2>Lo que más les gusta</h2><p>${esc(n.resumenGusta)}</p><div class="citas">${n.gusta.map(([q, w]) => cita(q, w)).join("")}</div></div>
${n.atencion ? `<div class="c o"><h2>La atención</h2>${cita(...n.atencion)}</div>` : ""}`,
      ),
      pag(
        "Pa’ seguir<br>mejorando",
        `${n.mejorar ? `<div class="c mj"><h2>Lo que nos dijeron</h2>${cita(n.mejorar[0], n.mejorar[1])}<p style="margin-top:16px">${esc(n.mejorar[2])}</p></div>` : ""}
<div class="c f"><h2>Estrellas de la semana</h2><div class="t e">${r.estrellas.map(([e, v]) => `<span>${e} ${ESTRELLA}</span><i style="width:${v ? Math.max(1, Math.round((v / maxE) * 100)) : 0}%"></i><b>${v}</b>`).join("")}</div></div>
${metas}`,
      ),
      pag(
        "Historial de<br>puntuaciones",
        `<div class="g g3">${dato(dec(r.promedioTotal), "promedio total", "y")}${dato(String(r.nTotal), "calificaciones", "y")}${dato(String(r.conTexto), "con comentario", "y")}</div>
<div class="c f"><h2>Semana por semana</h2>${tabla(["Semana", "Vasos calificados", "Con 5 estrellas", "Promedio"], r.calificaciones.slice(0, 14).map((x) => [x.w === r.lunes ? `<b>${semanaCorta(x.w)}</b>` : semanaCorta(x.w), String(x.n), String(x.cinco), `<b>${dec(x.prom)}</b>`]))}</div>`,
      ),
    );
    resenas = `<div id="molde" hidden>${pag("Reseñas de la semana", "")}</div><table id="filas" hidden><tr class="sem"><td colspan="5">Semana del ${semanaCorta(r.lunes)} · ${c.n} ${c.n === 1 ? "calificación" : "calificaciones"} · promedio ${dec(c.prom)}</td></tr>${r.resenas
      .map((x) => `<tr class="fila"><td class="nw">${mayus(diaSemana(x.d)).slice(0, 3)} ${Number(x.d.slice(8))}</td><td>${esc(limpiar(x.n)) || "Sin nombre"}</td><td>${esc(limpiar(x.b)) || "—"}</td><td class="nw"><b>${x.e} ${ESTRELLA}</b></td><td>${dice(x.s) ? esc(limpiar(x.s)) : '<span class="nada">Sin comentario</span>'}</td></tr>`)
      .join("")}</table>`;
  } else {
    paginas.push(pag("Pa’ seguir<br>mejorando", `<div class="c f"><h2>Esta semana nadie calificó</h2><p>Invita a escanear el QR del vaso: cada opinión nos ayuda a mejorar.</p></div>${metas}`));
  }

  const letra = (familia: string, peso: number, b: string) => `@font-face{font-family:${familia};font-weight:${peso};src:url(data:font/woff2;base64,${b})}`;
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Reporte semanal · Café Pa’ Yo</title><style>${letra("Nority", 400, rec.nority)}${letra("Dela", 400, rec.dela)}${letra("Delight", 300, rec.delightLight)}${letra("Delight", 700, rec.delightBold)}${letra("Emojis", 400, rec.emojis)}
${CSS}</style></head><body>${paginas.join("\n")}${resenas}</body></html>`;
}

/**
 * Runs in the page (plain JS, so no bundler touches it): spreads the reviews
 * over as many pages as they need, shrinks a page whose content doesn't fit,
 * and numbers them. Returns { paginas, filas, sePasan }.
 */
export const PAGINAR = String.raw`(() => {
  const molde = document.querySelector("#molde section"), src = document.querySelector("#filas");
  if (molde && src) {
    const filas = [...src.querySelectorAll("tr")], cab = '<colgroup><col style="width:106px"><col style="width:184px"><col style="width:285px"><col style="width:84px"><col></colgroup><tr><th>Día</th><th>Cliente</th><th>Bebida</th><th></th><th>Comentario</th></tr>';
    src.remove(); document.querySelector("#molde").remove();
    const sem = filas.shift(); let main, tb, n = 0;
    const nueva = () => {
      const s = molde.cloneNode(true); s.classList.add("r"); if (!n) s.id = "todas"; document.body.append(s);
      main = s.querySelector("main"); main.innerHTML = '<table class="h"><tbody>' + '</tbody></table>'; main.firstElementChild.innerHTML = cab; tb = main.querySelector("tbody");
      const t = sem.cloneNode(true); if (n) t.firstElementChild.append(" (sigue)"); tb.append(t); n++;
    };
    nueva();
    for (const f of filas) { tb.append(f); if (main.scrollHeight > main.clientHeight && tb.querySelectorAll(".fila").length > 1) { f.remove(); nueva(); tb.append(f); } }
  }
  const ss = [...document.querySelectorAll("section")], sePasan = [];
  ss.forEach((s, i) => {
    s.querySelector(".np").textContent = (i + 1) + " de " + ss.length;
    const m = s.querySelector("main"); let z = 1;
    while (m.scrollHeight > m.clientHeight + 1 && z > 0.6) { z -= 0.04; m.style.zoom = z; }
    if (m.scrollHeight > m.clientHeight + 1) sePasan.push(i + 1);
  });
  const ir = document.querySelector("#ir"); if (ir) ir.textContent = ss.findIndex((s) => s.id === "todas") + 1;
  return { paginas: ss.length, filas: document.querySelectorAll("section .fila").length, sePasan };
})()`;
