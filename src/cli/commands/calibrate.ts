import { join, relative, resolve } from "node:path";
import {
  CalibrationFormatError,
  parseCalibration,
  renderCalibrationReport,
  serializeCalibration,
} from "../../report/calibration.js";
import { ReportFormatError, parseRunReport } from "../../report/json.js";
import type { RunReport } from "../../report/json.js";
import {
  DEFAULT_SAMPLE_SIZE,
  compareCalibration,
  judgeSamples,
  selectSample,
  toCalibrationFile,
} from "../../stats/calibration.js";
import { EXIT } from "../exit-codes.js";
import type { ExitCode } from "../exit-codes.js";
import { DEFAULT_OUT_DIR } from "../paths.js";
import type { RunDeps } from "./run.js";

type Deps = Pick<RunDeps, "cwd" | "stdout" | "stderr" | "readFile" | "writeFile" | "now" | "color">;

/** Archivo de calibración por defecto, en el directorio actual. */
export const DEFAULT_CALIBRATION_FILE = "calibration.yaml";

export interface CalibrateExportFlags {
  suite?: string;
  size?: number;
  output?: string;
  force?: boolean;
}

const shownPath = (cwd: string, path: string): string => relative(cwd, path) || path;

async function readRunReport(source: string, deps: Deps): Promise<RunReport | undefined> {
  const shown = shownPath(deps.cwd, source);
  let raw: string;
  try {
    raw = await deps.readFile(source);
  } catch {
    deps.stderr(
      `Error: no se pudo leer ${shown}. Corre primero \`promptcheck run\` o indica un run.json.`,
    );
    return undefined;
  }
  try {
    return parseRunReport(raw, shown);
  } catch (err) {
    if (err instanceof ReportFormatError) {
      deps.stderr(`Error: ${err.message}`);
      return undefined;
    }
    throw err;
  }
}

/**
 * `promptcheck calibrate export [run.json]`: exporta una muestra de las calificaciones del juez
 * a un YAML para etiquetarlas a mano.
 */
export async function calibrateExportCommand(
  input: string | undefined,
  flags: CalibrateExportFlags,
  deps: Deps,
): Promise<ExitCode> {
  const source = resolve(deps.cwd, input ?? join(DEFAULT_OUT_DIR, "run.json"));
  const report = await readRunReport(source, deps);
  if (report === undefined) return EXIT.CONFIG;

  const withJudge = report.suites.filter((s) => judgeSamples(s).length > 0);
  const wanted = flags.suite;
  const candidates =
    wanted === undefined
      ? withJudge
      : withJudge.filter(
          (s) => s.name === wanted || resolve(deps.cwd, s.file) === resolve(deps.cwd, wanted),
        );
  const suite = candidates[0];
  if (suite === undefined || candidates.length > 1) {
    const names = withJudge.map((s) => `"${s.name}"`).join(", ");
    deps.stderr(
      withJudge.length === 0
        ? `Error: ninguna suite de ${shownPath(deps.cwd, source)} tiene calificaciones del juez (aserciones llm_judge con veredicto).`
        : wanted === undefined
          ? `Error: la corrida tiene varias suites con juez (${names}); elige una con --suite.`
          : `Error: no hay una suite con juez llamada "${wanted}". Las que tienen juez: ${names}.`,
    );
    return EXIT.CONFIG;
  }

  const target = resolve(deps.cwd, flags.output ?? DEFAULT_CALIBRATION_FILE);
  const shownTarget = shownPath(deps.cwd, target);
  if (flags.force !== true) {
    // Las etiquetas son trabajo manual: no se pisan sin pedirlo.
    const exists = await deps.readFile(target).then(
      () => true,
      () => false,
    );
    if (exists) {
      deps.stderr(
        `Error: ${shownTarget} ya existe y puede tener etiquetas. Usa --force para reemplazarlo ` +
          `o -o para escribir en otro archivo.`,
      );
      return EXIT.CONFIG;
    }
  }

  const all = judgeSamples(suite);
  const sample = selectSample(all, flags.size ?? DEFAULT_SAMPLE_SIZE);
  const file = toCalibrationFile(sample, {
    suite: suite.name,
    file: suite.file,
    source: shownPath(deps.cwd, source),
    exportedAt: deps.now().toISOString(),
  });
  await deps.writeFile(target, serializeCalibration(file));

  const passed = sample.filter((s) => s.judge.pass).length;
  deps.stdout(
    `Exporté ${String(sample.length)} de ${String(all.length)} calificaciones del juez de ` +
      `"${suite.name}" a ${shownTarget} (${String(passed)} aprobadas y ` +
      `${String(sample.length - passed)} reprobadas por el juez).`,
  );
  if (passed === 0 || passed === sample.length) {
    deps.stdout(
      `Nota: el juez ${passed === 0 ? "reprobó" : "aprobó"} todas las respuestas de la muestra; ` +
        `no se podrán medir ${passed === 0 ? "falsos positivos" : "falsos negativos"}.`,
    );
  }
  if (sample.length < 20) {
    deps.stdout(
      "Nota: con menos de 20 respuestas la medida es poco precisa; corre más trials si puedes.",
    );
  }
  deps.stdout(
    `Completa \`human: pass|fail\` en cada ítem y luego corre \`promptcheck calibrate compare ${shownTarget}\`.`,
  );
  return EXIT.OK;
}

/**
 * `promptcheck calibrate compare [calibration.yaml]`: compara las etiquetas humanas con el juez.
 * Sale con 1 si la concordancia queda bajo el objetivo.
 */
export async function calibrateCompareCommand(
  input: string | undefined,
  deps: Deps,
): Promise<ExitCode> {
  const source = resolve(deps.cwd, input ?? DEFAULT_CALIBRATION_FILE);
  const shown = shownPath(deps.cwd, source);
  let raw: string;
  try {
    raw = await deps.readFile(source);
  } catch {
    deps.stderr(
      `Error: no se pudo leer ${shown}. Créalo con \`promptcheck calibrate export\` o indica la ruta.`,
    );
    return EXIT.CONFIG;
  }

  let file;
  try {
    file = parseCalibration(raw, shown);
  } catch (err) {
    if (err instanceof CalibrationFormatError) {
      deps.stderr(`Error: ${err.message}`);
      return EXIT.CONFIG;
    }
    throw err;
  }

  const stats = compareCalibration(file);
  if (stats.labeled === 0) {
    deps.stderr(
      `Error: ${shown} no tiene etiquetas. Completa \`human: pass\` o \`human: fail\` en cada ítem.`,
    );
    return EXIT.CONFIG;
  }
  deps.stdout(renderCalibrationReport(stats, { color: deps.color, suite: file.suite }));
  return stats.trustworthy === true ? EXIT.OK : EXIT.FAILED;
}
