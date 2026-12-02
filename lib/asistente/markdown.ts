/**
 * The small markdown subset «Ayuda» answers use, parsed to plain data (no
 * HTML strings: the screen renders it as React elements, so nothing the
 * model writes can inject markup). Blocks: paragraphs, numbered and bullet
 * lists, small headings. Inline: **bold**, *italic*, `code`, [AC-02] cites.
 */
export type Inline =
  | { t: "text"; v: string }
  | { t: "b"; v: string }
  | { t: "i"; v: string }
  | { t: "code"; v: string }
  | { t: "cita"; v: string };

export type Bloque =
  | { t: "p"; inl: Inline[] }
  | { t: "h"; inl: Inline[] }
  | { t: "ol"; start: number; items: Inline[][] }
  | { t: "ul"; items: Inline[][] };

export function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  const re = /\*\*([^*]+)\*\*|`([^`]+)`|\[((?:AC|PP|IN)-\d{2})\]|(?<![\w*])\*([^*\n]+)\*(?![\w*])/g;
  let last = 0;
  for (const m of s.matchAll(re)) {
    if (m.index! > last) out.push({ t: "text", v: s.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ t: "b", v: m[1] });
    else if (m[2] !== undefined) out.push({ t: "code", v: m[2] });
    else if (m[3] !== undefined) out.push({ t: "cita", v: m[3] });
    else out.push({ t: "i", v: m[4] });
    last = m.index! + m[0].length;
  }
  if (last < s.length) out.push({ t: "text", v: s.slice(last) });
  return out;
}

export function parseMarkdown(src: string): Bloque[] {
  const bloques: Bloque[] = [];
  let parrafo: string[] = [];
  const cerrarParrafo = () => {
    if (parrafo.length) bloques.push({ t: "p", inl: parseInline(parrafo.join(" ")) });
    parrafo = [];
  };
  for (const raw of src.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trimEnd();
    const ol = line.match(/^\s*(\d+)[.)]\s+(.*)$/);
    const ul = line.match(/^\s*[-*•]\s+(.*)$/);
    const h = line.match(/^#{1,6}\s+(.*)$/);
    const prev = bloques[bloques.length - 1];
    if (!line.trim()) {
      cerrarParrafo();
    } else if (ol) {
      cerrarParrafo();
      if (prev?.t === "ol") prev.items.push(parseInline(ol[2]));
      else bloques.push({ t: "ol", start: Number(ol[1]), items: [parseInline(ol[2])] });
    } else if (ul) {
      cerrarParrafo();
      if (prev?.t === "ul") prev.items.push(parseInline(ul[1]));
      else bloques.push({ t: "ul", items: [parseInline(ul[1])] });
    } else if (h) {
      cerrarParrafo();
      bloques.push({ t: "h", inl: parseInline(h[1]) });
    } else if (/^\s{2,}\S/.test(raw) && !parrafo.length && (prev?.t === "ol" || prev?.t === "ul")) {
      // Indented continuation of the last list item.
      prev.items[prev.items.length - 1].push({ t: "text", v: " " }, ...parseInline(line.trim()));
    } else {
      parrafo.push(line.trim());
    }
  }
  cerrarParrafo();
  return bloques;
}
