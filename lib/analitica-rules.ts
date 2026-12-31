/**
 * What PostHog may see of our URLs. Some carry secrets or personal data: the
 * one-use code of a cup (/c/<code>), the token that links a phone
 * (/menu/puntos/vincular?t=…), a WhatsApp link with the whole order written in
 * it. So every address leaves without its query or hash, and without the code.
 * Campaign tags (utm_*) still arrive: posthog-js reads them into their own
 * properties before this runs.
 */
export function limpiarTexto(s: string): string {
  return s
    .replace(/((?:https?:\/\/|\/)[^\s"'?#]*)[?#][^\s"']*/g, "$1")
    .replace(/\/c\/[^/\s"'?#]+/g, "/c/[codigo]");
}

/** The same value with every string in it cleaned, at any depth. */
export function limpiar<T>(v: T): T {
  if (typeof v === "string") return limpiarTexto(v) as T;
  if (Array.isArray(v)) return v.map(limpiar) as T;
  if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, limpiar(x)])) as T;
  }
  return v;
}
