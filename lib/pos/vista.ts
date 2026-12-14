/**
 * «Ver como la tablet»: the owner pairs their own browser as a temporary shop
 * tablet to see exactly what the team sees. It is a real `pos_devices` row
 * (so codes, Caja signatures and Turnos all work), marked by its name and
 * revoked when they leave.
 */
export const VISTA_PREFIX = "Vista del dueño";

export function esVistaDueno(device: { name: string } | null | undefined): boolean {
  return !!device && device.name.startsWith(VISTA_PREFIX);
}
