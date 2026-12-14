import { describe, expect, it } from "vitest";
import { enCambioTurno, estadoActual, horasDelDia, puedeAvanzar, tareaDelMomento, tareaVencida, ventanasCambioTurno } from "./estado";

const horas = { abrir: "07:00", ultimoPedido: "19:30", cierre: "20:00" };

describe("estadoActual", () => {
  it("before anybody arrives and before opening time: cerrado", () => {
    expect(estadoActual({ estado: null }, horas, "05:50")).toMatchObject({ estado: "cerrado", auto: false });
  });
  it("first arrival → alistamiento, then the button opens", () => {
    expect(estadoActual({ estado: "alistamiento", llegada: "06:02" }, horas, "06:30")).toMatchObject({ estado: "alistamiento", desde: "06:02", auto: false });
    expect(estadoActual({ estado: "abierto", abierto: "06:55" }, horas, "08:00")).toMatchObject({ estado: "abierto", desde: "06:55", auto: false });
  });
  it("nobody pressed «Abrir al público»: the clock opens at 7:00, marked automatic", () => {
    expect(estadoActual({ estado: "alistamiento", llegada: "06:02" }, horas, "07:01")).toMatchObject({ estado: "abierto", desde: "07:00", auto: true });
  });
  it("the clock moves through último pedido and cierre", () => {
    expect(estadoActual({ estado: "abierto", abierto: "06:55" }, horas, "19:45")).toMatchObject({ estado: "ultimo_pedido", desde: "19:30", auto: true });
    expect(estadoActual({ estado: "abierto", abierto: "06:55" }, horas, "20:10")).toMatchObject({ estado: "cierre", desde: "20:00", auto: true });
  });
  it("a button pressed early is kept, never moved back", () => {
    expect(estadoActual({ estado: "ultimo_pedido", ultimoPedido: "19:10" }, horas, "19:20")).toMatchObject({ estado: "ultimo_pedido", desde: "19:10", auto: false });
  });
  it("the day's last arqueo closes it for good", () => {
    expect(estadoActual({ estado: "cerrado", cerrado: "20:40" }, horas, "23:00")).toMatchObject({ estado: "cerrado", terminado: true });
  });
  it("a sede without hours only moves by button", () => {
    expect(estadoActual({ estado: "alistamiento" }, { abrir: null, ultimoPedido: null, cierre: null }, "12:00").estado).toBe("alistamiento");
  });
});

describe("puedeAvanzar", () => {
  it("only forward", () => {
    expect(puedeAvanzar(null, "alistamiento")).toBe(true);
    expect(puedeAvanzar("abierto", "ultimo_pedido")).toBe(true);
    expect(puedeAvanzar("cierre", "abierto")).toBe(false);
    expect(puedeAvanzar("abierto", "abierto")).toBe(false);
    expect(puedeAvanzar("cierre", "cerrado")).toBe(true);
    // Somebody arriving after the day's last arqueo does not reopen the local.
    expect(puedeAvanzar("cerrado", "alistamiento")).toBe(false);
  });
});

describe("cambio de turno", () => {
  const mat = { inicio: "06:00:00", fin: "13:30:00" };
  const noc = { inicio: "12:30:00", fin: "20:00:00" };
  it("PAYO: 12:30–13:30", () => {
    expect(ventanasCambioTurno([noc, mat])).toEqual([{ desde: "12:30", hasta: "13:30" }]);
  });
  it("one turno: no window; back-to-back turnos: no window", () => {
    expect(ventanasCambioTurno([mat])).toEqual([]);
    expect(ventanasCambioTurno([mat, { inicio: "13:30", fin: "20:00" }])).toEqual([]);
  });
  it("three turnos: two windows", () => {
    const tres = [
      { inicio: "06:00", fin: "11:00" },
      { inicio: "10:30", fin: "16:00" },
      { inicio: "15:30", fin: "21:00" },
    ];
    expect(ventanasCambioTurno(tres)).toEqual([
      { desde: "10:30", hasta: "11:00" },
      { desde: "15:30", hasta: "16:00" },
    ]);
  });
  it("enCambioTurno", () => {
    const v = ventanasCambioTurno([mat, noc]);
    expect(enCambioTurno(v, "12:45")).toEqual({ desde: "12:30", hasta: "13:30" });
    expect(enCambioTurno(v, "13:30")).toBeNull();
  });
});

describe("tareas del momento y vencidas", () => {
  const abierto = estadoActual({ estado: "abierto", abierto: "06:55" }, horas, "10:00");
  const v = [{ desde: "12:30", hasta: "13:30" }];
  it("shows the current state's tasks, and cambio de turno only in the window", () => {
    expect(tareaDelMomento({ estado: "abierto" }, abierto, null)).toBe(true);
    expect(tareaDelMomento({ estado: "cierre" }, abierto, null)).toBe(false);
    expect(tareaDelMomento({ estado: "cambio_turno" }, abierto, null)).toBe(false);
    expect(tareaDelMomento({ estado: "cambio_turno" }, abierto, v[0])).toBe(true);
  });
  it("without a deadline: late once the local left its state", () => {
    expect(tareaVencida({ estado: "alistamiento" }, abierto, "10:00")).toBe(true);
    expect(tareaVencida({ estado: "abierto" }, abierto, "10:00")).toBe(false);
    expect(tareaVencida({ estado: "cierre" }, abierto, "10:00")).toBe(false);
  });
  it("with a deadline: late after it, but not for a state still ahead", () => {
    expect(tareaVencida({ estado: "abierto", due_time: "09:30:00" }, abierto, "10:00")).toBe(true);
    expect(tareaVencida({ estado: "cierre", due_time: "09:30:00" }, abierto, "10:00")).toBe(false);
  });
  it("cambio de turno: late after the window", () => {
    expect(tareaVencida({ estado: "cambio_turno" }, abierto, "13:00", v)).toBe(false);
    expect(tareaVencida({ estado: "cambio_turno" }, abierto, "13:40", v)).toBe(true);
  });
  it("legacy tasks (no state) only by time", () => {
    expect(tareaVencida({ due_time: "09:30" }, abierto, "10:00")).toBe(true);
    expect(tareaVencida({}, abierto, "10:00")).toBe(false);
  });
});

describe("horasDelDia", () => {
  const fila = { hora_abrir: "07:00:00", hora_ultimo_pedido: "19:15:00", hora_cierre: "19:30:00", horas_por_dia: { "5": { abrir: "08:00" } } };
  it("uses the default hours on a weekday without override", () => {
    expect(horasDelDia(fila, 0)).toEqual({ abrir: "07:00", ultimoPedido: "19:15", cierre: "19:30" });
  });
  it("overrides only what the weekday sets", () => {
    expect(horasDelDia(fila, 5)).toEqual({ abrir: "08:00", ultimoPedido: "19:15", cierre: "19:30" });
  });
  it("tolerates a missing row or column", () => {
    expect(horasDelDia(null, 5)).toEqual({ abrir: null, ultimoPedido: null, cierre: null });
    expect(horasDelDia({ hora_abrir: "07:00:00" }, 5).abrir).toBe("07:00");
  });
});
