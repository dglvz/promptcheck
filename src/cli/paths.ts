import { basename, dirname, extname, join } from "node:path";

/** Rutas que usa la CLI. Las de `.promptcheck/` están ignoradas en git. */

/** Caché de respuestas, relativa al directorio actual. */
export const CACHE_DIR = ".promptcheck/cache";

/** Dónde se escriben `run.json` y `report.html` si no se pasa `--out`. */
export const DEFAULT_OUT_DIR = ".promptcheck/last-run";

/**
 * Dónde vive el baseline de una suite: `.baseline/<nombre>.json` en la carpeta de la suite
 * (`evals/tickets.yaml` → `evals/.baseline/tickets.json`). Las carpetas ocultas no se buscan
 * como suites, y el archivo se versiona en git junto a la suite.
 */
export function baselinePath(suiteFile: string): string {
  const name = basename(suiteFile, extname(suiteFile));
  return join(dirname(suiteFile), ".baseline", `${name}.json`);
}
