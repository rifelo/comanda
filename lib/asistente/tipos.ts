/** One procedure document as the assistant reads it (snapshot of a Drive doc). */
export type Procedimiento = {
  codigo: string;
  titulo: string;
  estado: string;
  driveId: string;
  texto: string;
};

export type MensajeChat = {
  id: string;
  rol: "user" | "assistant";
  contenido: string;
  util: -1 | 1 | null;
  /** Photo paths the person attached (Payo chat), and their signed URLs for display. */
  adjuntos?: string[];
  fotos?: string[];
};

export type ConversacionResumen = { id: string; titulo: string; updatedAt: string };

/** Link to a procedure's Google Doc, for the «Fuentes» chips under an answer. */
export function urlProcedimiento(driveId: string): string {
  return `https://docs.google.com/document/d/${driveId}/edit`;
}

/** Procedure codes the answer cites ([AC-02], PP-05…), in order, without repeats. */
export function codigosCitados(texto: string): string[] {
  const vistos: string[] = [];
  for (const m of texto.matchAll(/\b(AC|PP|IN)-\d{2}\b/g)) if (!vistos.includes(m[0])) vistos.push(m[0]);
  return vistos;
}

/** A short title for a new chat from its first question. */
export function tituloDe(pregunta: string): string {
  const limpio = pregunta.replace(/\s+/g, " ").trim().replace(/[¿?¡!.]+$/g, "").replace(/^[¿¡]+/, "");
  if (!limpio) return "Nueva conversación";
  const corto = limpio.length > 48 ? `${limpio.slice(0, 46).replace(/\s+\S*$/, "")}…` : limpio;
  return corto.charAt(0).toUpperCase() + corto.slice(1);
}
