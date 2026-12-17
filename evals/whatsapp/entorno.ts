import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/**
 * Loads `.env.neon.prod` (prod database + API key) into process.env without
 * printing it. It lives in the main checkout, so it is searched upward (a
 * worktree sits inside .claude/worktrees). EVAL_ENV_FILE overrides the path.
 */
export function cargarEntorno(): string {
  let ruta = process.env.EVAL_ENV_FILE ?? "";
  if (!ruta) {
    let dir = resolve(process.cwd());
    for (;;) {
      const p = join(dir, ".env.neon.prod");
      if (existsSync(p)) { ruta = p; break; }
      const up = dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }
  if (!ruta) throw new Error("No encontré .env.neon.prod (o define EVAL_ENV_FILE).");
  for (const linea of readFileSync(ruta, "utf8").split("\n")) {
    const m = linea.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!m || process.env[m[1]]) continue;
    process.env[m[1]] = m[2].replace(/^"|"$/g, "");
  }
  return ruta;
}
