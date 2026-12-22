import { horaLocal } from "@/lib/inventario/acabando";
import { fechaCorta } from "@/lib/utils";
import type { MensajeChat } from "@/lib/compras/compras-db";

/** What an order card needs to show its WhatsApp evidence (serializable, server → client). */
export interface EvidenciaView {
  /** Code in the message («261222-LGV»); null on orders made before the codes. */
  codigo: string | null;
  /** «22 dic · 10:32» when the message was seen leaving the café's WhatsApp; null = not seen. */
  enviado: string | null;
  /** The supplier has a WhatsApp number saved (without it nothing can be checked). */
  conWhatsapp: boolean;
  mensajes: { autor: MensajeChat["autor"]; texto: string; hora: string }[];
}

export function evidenciaDe(c: { wa_codigo: string | null; wa_enviado_at: string | null; proveedor_whatsapp: string | null }, mensajes: MensajeChat[] | undefined): EvidenciaView {
  const cuando = (iso: string) => {
    const h = horaLocal(iso);
    return `${fechaCorta(h.fecha)} · ${h.hora}`;
  };
  return {
    codigo: c.wa_codigo,
    enviado: c.wa_enviado_at ? cuando(c.wa_enviado_at) : null,
    conWhatsapp: !!c.proveedor_whatsapp,
    mensajes: (mensajes ?? []).map((m) => ({ autor: m.autor, texto: m.texto, hora: cuando(m.at) })),
  };
}

/**
 * Proof that the order went out: the check that the message left the café's
 * WhatsApp with its code, and the chat with the supplier from then on
 * (folded; the order message itself is the first bubble).
 */
export function ChatPedido({ e }: { e: EvidenciaView }) {
  const estado = e.enviado
    ? { color: "var(--green)", texto: `✓ Enviado por WhatsApp · ${e.enviado}` }
    : !e.codigo
      ? null
      : !e.conWhatsapp
        ? { color: "var(--muted)", texto: "Este proveedor no tiene WhatsApp guardado: no se puede comprobar el envío." }
        : { color: "var(--amber)", texto: "Todavía no vemos el mensaje salir del WhatsApp del café. Envíalo desde el WhatsApp Business del café para que quede comprobado." };
  if (!estado) return null;
  const respuestas = e.mensajes.filter((m) => m.autor === "proveedor").length;
  return (
    <div data-evidencia style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: estado.color, lineHeight: 1.4 }}>
        {estado.texto}
        {e.codigo && <span style={{ fontWeight: 400, color: "var(--muted)" }}> · código {e.codigo}</span>}
      </div>
      {e.mensajes.length > 0 && (
        <details>
          <summary style={{ fontSize: 12, cursor: "pointer", color: "var(--ink-2)" }}>
            Chat con el proveedor · {e.mensajes.length} {e.mensajes.length === 1 ? "mensaje" : "mensajes"}
            {respuestas === 0 ? " · aún no responde" : ` · ${respuestas} ${respuestas === 1 ? "respuesta" : "respuestas"}`}
          </summary>
          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8, padding: "8px", background: "var(--paper)", borderRadius: 6, border: "1px solid var(--rule)", maxHeight: 360, overflowY: "auto" }}>
            {e.mensajes.map((m, i) => (
              <div key={i} style={{ alignSelf: m.autor === "cafe" ? "flex-end" : "flex-start", maxWidth: "85%", padding: "6px 9px", borderRadius: 8, background: m.autor === "cafe" ? "var(--ink)" : "var(--paper-lt)", color: m.autor === "cafe" ? "var(--paper-lt)" : "var(--ink)", border: m.autor === "cafe" ? "none" : "1px solid var(--rule)" }}>
                <div style={{ fontSize: 12.5, whiteSpace: "pre-wrap", lineHeight: 1.4, overflowWrap: "anywhere" }}>{m.texto}</div>
                <div style={{ fontSize: 10, opacity: 0.7, marginTop: 2, textAlign: "right" }}>{m.autor === "cafe" ? "Café" : "Proveedor"} · {m.hora}</div>
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
