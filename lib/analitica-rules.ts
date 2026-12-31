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

/**
 * The same value with every string in it cleaned, at any depth. A recording's
 * data ($snapshot_data) passes untouched: it is compressed, and cutting text
 * out of it breaks the replay. It is masked while recording (taparAtributo).
 */
export function limpiar<T>(v: T): T {
  if (typeof v === "string") return limpiarTexto(v) as T;
  if (Array.isArray(v)) return v.map(limpiar) as T;
  if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "$snapshot_data" ? x : limpiar(x)])) as T;
  }
  return v;
}

/**
 * Session replay records the public shop window only: the café's Home and the
 * menu. Never the register, the panel, the points pages or a cup's code.
 */
export function seGraba(host: string, path: string): boolean {
  if (path === "/menu" || path === "/menu/inicio") return true;
  return path === "/" && (host === "cafepayo.com" || host === "www.cafepayo.com");
}

/** Attributes as a recording keeps them: no order in a link, no name in a field's hint. */
export function taparAtributo(nombre: string, valor: string, etiqueta?: string): string {
  if (nombre === "placeholder") return "…";
  if (nombre === "href" && etiqueta?.toLowerCase() === "a") return limpiarTexto(valor);
  return valor;
}
