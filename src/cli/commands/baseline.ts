import { join, relative, resolve } from "node:path";
import { ReportFormatError, parseRunReport } from "../../report/json.js";
import { aggregate } from "../../stats/aggregate.js";
import { serializeBaseline, toBaseline } from "../../stats/baseline.js";
import { VERSION } from "../../version.js";
import { EXIT } from "../exit-codes.js";
import type { ExitCode } from "../exit-codes.js";
import { DEFAULT_OUT_DIR, baselinePath } from "../paths.js";
import type { RunDeps } from "./run.js";

type Deps = Pick<RunDeps, "cwd" | "stdout" | "stderr" | "readFile" | "writeFile" | "now">;

/** `promptcheck baseline save [run.json]`: guarda las tasas de una corrida como baseline. */
export async function baselineSaveCommand(
  input: string | undefined,
  deps: Deps,
): Promise<ExitCode> {
  const source = resolve(deps.cwd, input ?? join(DEFAULT_OUT_DIR, "run.json"));
  const shown = relative(deps.cwd, source) || source;

  let raw: string;
  try {
    raw = await deps.readFile(source);
  } catch {
    deps.stderr(
      `Error: no se pudo leer ${shown}. Corre primero \`promptcheck run\` o indica un run.json.`,
    );
    return EXIT.CONFIG;
  }

  let report;
  try {
    report = parseRunReport(raw, shown);
  } catch (err) {
    if (err instanceof ReportFormatError) {
      deps.stderr(`Error: ${err.message}`);
      return EXIT.CONFIG;
    }
    throw err;
  }

  // Un baseline incompleto haría parecer regresión (o mejora) lo que solo fue un corte.
  const incomplete = report.suites.filter(
    (s) => s.aborted !== undefined || s.budgetStopped !== undefined,
  );
  if (incomplete.length > 0) {
    deps.stderr(
      `Error: la corrida está incompleta (${incomplete.map((s) => s.name).join(", ")} se detuvo ` +
        `antes de terminar); no se guardó ningún baseline.`,
    );
    return EXIT.CONFIG;
  }
  if (report.suites.length === 0) {
    deps.stderr(`Error: ${shown} no tiene suites.`);
    return EXIT.CONFIG;
  }

  const { models, cases } = report.options;
  if (models !== undefined || cases !== undefined) {
    deps.stdout(
      "Nota: la corrida se filtró con --model o --case; el baseline solo tendrá esos modelos y casos.",
    );
  }

  const savedAt = deps.now().toISOString();
  for (const suite of report.suites) {
    const target = baselinePath(resolve(deps.cwd, suite.file));
    const baseline = toBaseline(suite.name, aggregate(suite), {
      savedAt,
      promptcheckVersion: VERSION,
    });
    await deps.writeFile(target, serializeBaseline(baseline));
    deps.stdout(`Baseline de "${suite.name}": ${relative(deps.cwd, target) || target}`);
  }
  deps.stdout(
    "Versiona estos archivos en git para que `promptcheck run --ci` compare contra ellos.",
  );
  return EXIT.OK;
}
