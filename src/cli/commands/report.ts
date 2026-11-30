import { dirname, join, relative, resolve } from "node:path";
import { renderHtmlReport } from "../../report/html.js";
import { ReportFormatError, parseRunReport } from "../../report/json.js";
import { EXIT } from "../exit-codes.js";
import type { ExitCode } from "../exit-codes.js";
import type { RunDeps } from "./run.js";

export interface ReportFlags {
  /** Archivo HTML de salida; por defecto, `report.html` junto al JSON. */
  output?: string;
}

/** `promptcheck report <run.json>`: regenera el HTML desde un JSON, sin llamar a la API. */
export async function reportCommand(
  input: string,
  flags: ReportFlags,
  deps: Pick<RunDeps, "cwd" | "stdout" | "stderr" | "readFile" | "writeFile">,
): Promise<ExitCode> {
  const source = resolve(deps.cwd, input);
  const shown = relative(deps.cwd, source) || source;

  let raw: string;
  try {
    raw = await deps.readFile(source);
  } catch {
    deps.stderr(`Error: no se pudo leer ${shown}`);
    return EXIT.CONFIG;
  }

  let html: string;
  try {
    html = renderHtmlReport(parseRunReport(raw, shown));
  } catch (err) {
    if (err instanceof ReportFormatError) {
      deps.stderr(`Error: ${err.message}`);
      return EXIT.CONFIG;
    }
    throw err;
  }

  const target = resolve(deps.cwd, flags.output ?? join(dirname(source), "report.html"));
  await deps.writeFile(target, html);
  deps.stdout(`Reporte: ${relative(deps.cwd, target) || target}`);
  return EXIT.OK;
}
