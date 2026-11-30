/**
 * How a WhatsApp customer is recognised. The phone number is the main key;
 * when they hide it behind a @username, Meta sends a business-scoped id
 * (BSUID, «RS.…») instead, and the @username is the human-readable fallback
 * (a file can be pre-loaded with just the @username). Pure, so it is tested.
 */
export const esTelefono = (id: string | null | undefined): id is string => !!id && /^\d+$/.test(id);

export type ClavesCliente = { waId: string; userId: string | null; username: string | null };
export type FilaClaves = { wa_id: string | null; user_id: string | null; username: string | null };

/** Normalised @username: no «@», lower case. */
export const usuario = (u: string | null | undefined) => (u ? u.replace(/^@/, "").trim().toLowerCase() || null : null);

/**
 * What to write on a file once we recognise who wrote: fill in the keys it
 * lacks, upgrade a BSUID to a real phone, and follow a changed @username.
 * Never replaces a known phone with a BSUID.
 */
export function enlazarClaves(fila: FilaClaves, c: ClavesCliente): Partial<FilaClaves> {
  const cambios: Partial<FilaClaves> = {};
  if (esTelefono(c.waId) ? fila.wa_id !== c.waId : !fila.wa_id) cambios.wa_id = c.waId;
  const userId = c.userId ?? (esTelefono(c.waId) ? null : c.waId);
  if (userId && fila.user_id !== userId) cambios.user_id = userId;
  const u = usuario(c.username);
  if (u && usuario(fila.username) !== u) cambios.username = u;
  return cambios;
}

/** The phone to look up their orders with, if we know one. */
export function telefonoDe(c: ClavesCliente, fila: FilaClaves | null): string | null {
  if (esTelefono(c.waId)) return c.waId;
  return esTelefono(fila?.wa_id) ? fila!.wa_id : null;
}

type Mods = Record<string, string | string[]>;

/**
 * Choices a customer repeats in their orders, e.g. «Leche: Deslactosada (3 de
 * 4 veces)»: an option picked at least twice and in at least 60 % of the
 * orders that had that group. `grupos` names the modifier groups by id.
 */
export function habitosDePedidos(mods: Mods[], grupos: Record<string, { name: string }>, minVeces = 2, minParte = 0.6): string[] {
  const porGrupo = new Map<string, Map<string, number>>();
  const vecesGrupo = new Map<string, number>();
  for (const m of mods) {
    for (const [gid, v] of Object.entries(m ?? {})) {
      const opciones = (Array.isArray(v) ? v : [v]).filter((o): o is string => typeof o === "string" && !!o.trim());
      if (!opciones.length || !grupos[gid]) continue;
      vecesGrupo.set(gid, (vecesGrupo.get(gid) ?? 0) + 1);
      const c = porGrupo.get(gid) ?? new Map<string, number>();
      for (const o of new Set(opciones)) c.set(o, (c.get(o) ?? 0) + 1);
      porGrupo.set(gid, c);
    }
  }
  const out: string[] = [];
  for (const [gid, c] of porGrupo) {
    const total = vecesGrupo.get(gid) ?? 0;
    const [opcion, veces] = [...c.entries()].sort((a, b) => b[1] - a[1])[0];
    if (veces >= minVeces && veces / total >= minParte) out.push(`${grupos[gid].name}: ${opcion} (${veces} de ${total} veces)`);
  }
  return out.sort();
}

/**
 * The customer's real usual: the product in at least `minimo` of their last
 * `ventana` orders (newest first), e.g. «Jugo de maracumango (3 de sus últimos
 * 6 pedidos)». Ties go to the most recent; null when nothing repeats enough.
 */
export function pedidoDeSiempre(pedidos: string[][], minimo = 3, ventana = 6): string | null {
  const recientes = pedidos.slice(0, ventana);
  const veces = new Map<string, number>();
  for (const items of recientes) {
    for (const n of new Set(items.map((x) => x.trim()).filter((x) => x && !/^empaque\b/i.test(x)))) veces.set(n, (veces.get(n) ?? 0) + 1);
  }
  // Insertion order is newest first and the sort is stable.
  const top = [...veces.entries()].sort((a, b) => b[1] - a[1])[0];
  return top && top[1] >= minimo ? `${top[0]} (${top[1]} de sus últimos ${recientes.length} pedidos)` : null;
}

/** The part of an order that says how the customer received it. */
export type EntregaOrden = {
  order_type: string;
  se_lo_llevamos?: boolean | null;
  delivery_address: string | null;
  telefono_recibe?: string | null;
  customer_name?: string | null;
};

/** Same place, however it was written: «La droguería BARCO» = «Droguería Barco». */
const claveLugar = (t: string) =>
  t
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/^(?:en )?(?:la|el) /, "");

/** How one order was received, in words (null: in the café, or unknown). */
export function lugarDeOrden(o: EntregaOrden): string | null {
  const dir = o.delivery_address?.trim();
  if (o.order_type === "domicilio") return dir ? `domicilio a ${dir}` : null;
  if (o.order_type !== "llevar") return null;
  return dir ? `${dir}, punto cercano` : "recoge en el café";
}

/**
 * Where the customer receives their orders, read from the orders themselves so
 * it never depends on the agent having saved it: the place repeated in their
 * last `ventana` orders (newest first), or else the latest one. A place they
 * told us about and isn't in their orders is added at the end.
 */
export function entregaDeSiempre(ordenes: EntregaOrden[], anotada: string | null, ventana = 6): string | null {
  const recientes = ordenes
    .map((o) => ({ o, lugar: lugarDeOrden(o) }))
    .filter((x): x is { o: EntregaOrden; lugar: string } => !!x.lugar)
    .slice(0, ventana);
  if (!recientes.length) return anotada;
  const grupos = new Map<string, { o: EntregaOrden; lugar: string; veces: number }>();
  for (const x of recientes) {
    const k = claveLugar(x.lugar);
    const g = grupos.get(k);
    if (g) g.veces += 1;
    else grupos.set(k, { ...x, veces: 1 });
  }
  // Insertion order is newest first and the sort is stable.
  const top = [...grupos.values()].sort((a, b) => b.veces - a.veces)[0];
  const deSiempre = top.veces >= 2 && top.veces / recientes.length >= 0.5;
  const g = deSiempre ? top : { ...recientes[0], veces: 1 };
  const datos =
    g.o.order_type === "domicilio"
      ? `${g.o.customer_name ? `, recibe ${g.o.customer_name}` : ""}${g.o.telefono_recibe ? `, teléfono ${g.o.telefono_recibe}` : ""}`
      : "";
  const texto = deSiempre ? `${g.lugar}${datos} (${g.veces} de sus últimos ${recientes.length} pedidos)` : `${g.lugar}${datos} (la última vez)`;
  const lugarSolo = claveLugar(g.o.delivery_address ?? g.lugar);
  return anotada && !claveLugar(anotada).includes(lugarSolo) ? `${texto}; también tenemos anotado: ${anotada}` : texto;
}

/** The name they order with: the one repeated the most, newest on a tie. */
export function nombreDeSiempre(ordenes: EntregaOrden[]): string | null {
  const veces = new Map<string, { nombre: string; n: number }>();
  for (const o of ordenes) {
    const nombre = o.customer_name?.trim();
    if (!nombre || /\bclientes?\b/i.test(nombre)) continue;
    const k = claveLugar(nombre);
    const v = veces.get(k);
    if (v) v.n += 1;
    else veces.set(k, { nombre, n: 1 });
  }
  return [...veces.values()].sort((a, b) => b.n - a.n)[0]?.nombre ?? null;
}
