import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** Nearest file with this name, from the current folder upward (a worktree sits inside .claude/worktrees). */
function buscarArriba(nombre: string): string | null {
  let dir = resolve(process.cwd());
  for (;;) {
    const p = join(dir, nombre);
    if (existsSync(p)) return p;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/**
 * Loads the env files into process.env without printing them: `.env.local`
 * first (the current ANTHROPIC_API_KEY — the one in .env.neon.prod is stale),
 * then `.env.neon.prod` (prod database). A variable already set wins.
 * EVAL_ENV_FILE adds one more file, read first.
 */
export function cargarEntorno(): string[] {
  const rutas = [process.env.EVAL_ENV_FILE ?? null, buscarArriba(".env.local"), buscarArriba(".env.neon.prod")].filter(
    (r): r is string => !!r && existsSync(r),
  );
  if (!rutas.length) throw new Error("No encontré .env.local ni .env.neon.prod (o define EVAL_ENV_FILE).");
  for (const ruta of rutas) {
    for (const linea of readFileSync(ruta, "utf8").split("\n")) {
      const m = linea.match(/^([A-Z0-9_]+)=(.*)$/);
      if (!m || process.env[m[1]]) continue;
      process.env[m[1]] = m[2].replace(/^"|"$/g, "");
    }
  }
  return rutas;
}
