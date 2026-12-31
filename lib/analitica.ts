import posthog from "posthog-js";

/**
 * The customers' actions we count in PostHog. No names, @, phones, addresses
 * or free text here: only what was done and with which product.
 */
export interface Eventos {
  producto_visto: { sku: string };
  producto_agregado: { sku: string; cantidad: number };
  /** Tapped «Enviar pedido»: WhatsApp opens; whether they send it is not known. */
  pedido_whatsapp_abierto: { unidades: number; total_cop: number; entrega: string; skus: string[] };
  menu_compartido: { medio: "copiar" | "compartir" };
  calificacion_enviada: { estrellas: number | null; con_puntos: boolean; con_sugerencia: boolean };
}

/** Never throws: analytics must not break an order. Does nothing without a key. */
export function capturar<K extends keyof Eventos>(evento: K, datos: Eventos[K]): void {
  if (!process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN) return;
  try {
    posthog.capture(evento, datos);
  } catch {
    /* not worth telling the customer */
  }
}
