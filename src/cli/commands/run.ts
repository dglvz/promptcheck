import { join, relative, resolve } from "node:path";
import type { ResponseCache } from "../../cache/store.js";
import { ConfigError, formatIssue } from "../../config/errors.js";
import { loadSuite } from "../../config/load.js";
import type { Suite } from "../../config/schema.js";
import { PlanError, planSuite } from "../../planner/plan.js";
import type { PlanOptions, Trial } from "../../planner/plan.js";
import { priceFor } from "../../pricing/cost.js";
import { ProviderError } from "../../providers/provider.js";
import type { Provider } from "../../providers/provider.js";
import { renderBaselineComparison } from "../../report/baseline.js";
import { formatRange, renderEstimateReport } from "../../report/estimate.js";
import { renderGithubSummary } from "../../report/github.js";
import type { SummarySuite } from "../../report/github.js";
import { renderHtmlReport } from "../../report/html.js";
import { RUN_FORMAT_VERSION, serializeRunReport } from "../../report/json.js";
import type { RunReport } from "../../report/json.js";
import { formatUsd, renderTerminalReport } from "../../report/terminal.js";
import { PRICES_UPDATED } from "../../pricing/prices.js";
import type { SuiteResult } from "../../runner/evaluate.js";
import { VERSION } from "../../version.js";
import { Budget } from "../../runner/budget.js";
import { countTrialTokens } from "../../runner/estimate.js";
import { evaluateSuite } from "../../runner/evaluate.js";
import { aggregate } from "../../stats/aggregate.js";
import { BaselineFormatError, compareToBaseline, parseBaseline } from "../../stats/baseline.js";
import type { Baseline } from "../../stats/baseline.js";
import { summarizeEstimate } from "../../stats/estimate.js";
import type { SuiteEstimate } from "../../stats/estimate.js";
import { EXIT } from "../exit-codes.js";
import type { ExitCode } from "../exit-codes.js";
import { UsageError, findSuiteFiles } from "../files.js";
import { DEFAULT_OUT_DIR, baselinePath } from "../paths.js";

export interface RunFlags {
  model?: string[];
  case?: string[];
  trials?: number;
  concurrency?: number;
  /** Tope de gasto en USD para toda la corrida (`--max-cost`). */
  maxCost?: number;
  /** Solo estima el costo con `countTokens`; no genera respuestas (`--dry-run`). */
  dryRun?: boolean;
  /** Carpeta de los reportes (`--out`); por defecto, `DEFAULT_OUT_DIR`. */
  out?: string;
  /** Modo CI: compara con el baseline y escribe el resumen de GitHub (`--ci`). */
  ci?: boolean;
  /** `false` con `--no-cache`: ni lee ni escribe la caché de respuestas. */
  cache?: boolean;
}

export interface RunDeps {
  /** Se crea recién cuando todas las suites son válidas, para no exigir credenciales antes. */
  createProvider: () => Provider;
  /** Caché de respuestas (por defecto, `.promptcheck/cache/` en el directorio actual). */
  createCache: () => ResponseCache;
  cwd: string;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  color: boolean;
  /** Progreso en vivo (por ejemplo, una línea que se reescribe en una TTY). */
  progress?: (done: number, total: number) => void;
  /** Escribe un archivo, creando las carpetas que falten (los reportes). */
  writeFile: (path: string, content: string) => Promise<void>;
  /** Lee un archivo de texto (`promptcheck report`). */
  readFile: (path: string) => Promise<string>;
  /** Agrega texto al final de un archivo (el resumen de GitHub). */
  appendFile: (path: string, content: string) => Promise<void>;
  /** `$GITHUB_STEP_SUMMARY` si se corre en GitHub Actions. */
  githubStepSummary?: string;
  /** Reloj para las fechas del reporte. */
  now: () => Date;
}

interface LoadedSuite {
  file: string;
  display: string;
  suite: Suite;
  trials: Trial[];
  /** Ruta del baseline de la suite, relativa al directorio actual. */
  baselineFile: string;
  /** Solo con `--ci` y si el baseline existe. */
  baseline?: Baseline;
}

/**
 * Lee el baseline de una suite. Si no existe (o no se puede leer) devuelve `undefined`: la
 * suite simplemente no se compara. Si existe pero es inválido, lanza: es un error de
 * configuración que hay que ver antes de gastar.
 */
async function readBaseline(
  path: string,
  shown: string,
  deps: RunDeps,
): Promise<Baseline | undefined> {
  let raw: string;
  try {
    raw = await deps.readFile(path);
  } catch {
    return undefined;
  }
  return parseBaseline(raw, shown);
}

/** Modelos (y juez) sin precio conocido: con ellos no se puede respetar `--max-cost`. */
export function unpricedModels(suite: Suite, trials: readonly Trial[]): string[] {
  const models = new Set(trials.map((t) => t.model.id));
  if (suite.judge !== undefined) models.add(suite.judge.model);
  return [...models].filter((m) => priceFor(m) === undefined);
}

/** Carga y valida todas las suites antes de gastar un solo token. */
async function loadAll(
  paths: readonly string[],
  plan: PlanOptions,
  deps: RunDeps,
  options: { requirePrices: boolean; withBaselines: boolean },
): Promise<LoadedSuite[] | ExitCode> {
  let files: string[];
  try {
    files = await findSuiteFiles(paths, deps.cwd);
  } catch (err) {
    if (err instanceof UsageError) {
      deps.stderr(`Error: ${err.message}`);
      return EXIT.CONFIG;
    }
    throw err;
  }

  const loaded: LoadedSuite[] = [];
  const problems: string[] = [];
  for (const file of files) {
    const display = relative(deps.cwd, file) || file;
    try {
      const suite = await loadSuite(file);
      const trials = planSuite(suite, plan); // valida filtros y trials sin ejecutar nada
      const unpriced = options.requirePrices ? unpricedModels(suite, trials) : [];
      if (unpriced.length > 0) {
        problems.push(
          `${display}  --max-cost necesita el precio de cada modelo; sin precio: ${unpriced.join(", ")}`,
        );
      }
      const baselineFile = baselinePath(file);
      const baselineShown = relative(deps.cwd, baselineFile) || baselineFile;
      const baseline = options.withBaselines
        ? await readBaseline(baselineFile, baselineShown, deps)
        : undefined;
      loaded.push({
        file,
        display,
        suite,
        trials,
        baselineFile: baselineShown,
        ...(baseline === undefined ? {} : { baseline }),
      });
    } catch (err) {
      if (err instanceof ConfigError) {
        problems.push(...err.issues.map((i) => formatIssue({ ...i, file: display })));
      } else if (err instanceof PlanError || err instanceof BaselineFormatError) {
        problems.push(`${display}  ${err.message}`);
      } else {
        throw err;
      }
    }
  }
  if (problems.length > 0) {
    const n = problems.length;
    deps.stderr(`${n === 1 ? "1 error" : `${n} errores`} de configuración:`);
    for (const p of problems) deps.stderr(`  ${p}`);
    return EXIT.CONFIG;
  }
  return loaded;
}

export async function runCommand(
  paths: readonly string[],
  flags: RunFlags,
  deps: RunDeps,
): Promise<ExitCode> {
  const plan: PlanOptions = {
    ...(flags.model === undefined ? {} : { models: flags.model }),
    ...(flags.case === undefined ? {} : { cases: flags.case }),
    ...(flags.trials === undefined ? {} : { trials: flags.trials }),
  };

  const ci = flags.ci === true;
  const loaded = await loadAll(paths, plan, deps, {
    requirePrices: flags.maxCost !== undefined,
    withBaselines: ci,
  });
  if (typeof loaded === "number") return loaded;

  const provider = deps.createProvider();
  const cache = flags.cache === false ? undefined : deps.createCache();
  if (flags.dryRun === true) return dryRun(loaded, flags, deps, provider, cache);

  const startedAt = deps.now();
  const budget = flags.maxCost === undefined ? undefined : new Budget(flags.maxCost);
  const results: SuiteResult[] = [];
  let exitCode: ExitCode | undefined;
  const summary: SummarySuite[] = [];
  let passedSuites = 0;
  for (const [i, { file, display, suite, baseline, baselineFile }] of loaded.entries()) {
    if (i > 0) deps.stdout("");
    const result = await evaluateSuite(suite, file, {
      provider,
      plan,
      ...(cache === undefined ? {} : { cache }),
      ...(budget === undefined ? {} : { budget }),
      ...(flags.concurrency === undefined ? {} : { concurrency: flags.concurrency }),
      ...(deps.progress === undefined ? {} : { onTrialDone: deps.progress }),
    });
    const shown = { ...result, file: display };
    results.push(shown);
    const stats = aggregate(result);
    deps.stdout(renderTerminalReport(shown, stats, { color: deps.color }));

    // En --ci se compara con el baseline; una corrida incompleta no se compara (no es justo).
    const complete = result.aborted === undefined && result.budgetStopped === undefined;
    const comparison =
      ci && complete && baseline !== undefined
        ? compareToBaseline(stats, baseline, suite.thresholds.max_regression)
        : null;
    if (ci && complete) {
      deps.stdout("");
      deps.stdout(renderBaselineComparison(comparison, { color: deps.color, file: baselineFile }));
    }
    summary.push({ suite: shown, stats, comparison, baselineFile });

    if (!complete) {
      const left = loaded.length - i - 1;
      if (left > 0) deps.stderr(`No se corrieron ${left} suite(s) restante(s).`);
      exitCode = result.aborted ? EXIT.API : EXIT.BUDGET;
      break;
    }
    if (stats.pass && comparison?.regression !== true) passedSuites++;
  }

  if (exitCode === undefined) {
    if (loaded.length > 1) deps.stdout(`\n${passedSuites}/${loaded.length} suites aprobadas.`);
    exitCode = passedSuites === loaded.length ? EXIT.OK : EXIT.FAILED;
  }

  if (ci && deps.githubStepSummary !== undefined) {
    try {
      await deps.appendFile(deps.githubStepSummary, renderGithubSummary(summary, exitCode));
    } catch (err) {
      deps.stderr(
        `No se pudo escribir el resumen de GitHub: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const report: RunReport = {
    formatVersion: RUN_FORMAT_VERSION,
    tool: { name: "promptcheck", version: VERSION },
    startedAt: startedAt.toISOString(),
    finishedAt: deps.now().toISOString(),
    pricesUpdated: PRICES_UPDATED,
    options: {
      ...(flags.model === undefined ? {} : { models: flags.model }),
      ...(flags.case === undefined ? {} : { cases: flags.case }),
      ...(flags.trials === undefined ? {} : { trials: flags.trials }),
      ...(flags.maxCost === undefined ? {} : { maxCost: flags.maxCost }),
      cache: flags.cache !== false,
    },
    exitCode,
    suites: results,
  };
  await writeReports(report, resolve(deps.cwd, flags.out ?? DEFAULT_OUT_DIR), deps);
  return exitCode;
}

/**
 * Escribe el JSON y el HTML de la corrida. Un fallo al escribir se avisa pero no cambia el
 * código de salida: la corrida ya terminó y su resultado se vio en la terminal.
 */
async function writeReports(report: RunReport, dir: string, deps: RunDeps): Promise<void> {
  const json = join(dir, "run.json");
  const html = join(dir, "report.html");
  try {
    await deps.writeFile(json, serializeRunReport(report));
    await deps.writeFile(html, renderHtmlReport(report));
  } catch (err) {
    deps.stderr(
      `No se pudo escribir el reporte en ${dir}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return;
  }
  deps.stdout(
    `\nReporte: ${relative(deps.cwd, html) || html}  (datos en ${relative(deps.cwd, json) || json})`,
  );
}

const addCost = (a: number | null, b: number | null): number | null =>
  a === null || b === null ? null : a + b;

/** `--dry-run`: cuenta tokens y muestra el costo estimado de cada suite. Sale con 0. */
async function dryRun(
  loaded: readonly LoadedSuite[],
  flags: RunFlags,
  deps: RunDeps,
  provider: Provider,
  cache: ResponseCache | undefined,
): Promise<ExitCode> {
  let min: number | null = 0;
  let max: number | null = 0;
  for (const [i, { display, suite, trials }] of loaded.entries()) {
    if (i > 0) deps.stdout("");
    let estimate: SuiteEstimate;
    try {
      const counted = await countTrialTokens(trials, {
        provider,
        ...(cache === undefined ? {} : { cache }),
        ...(flags.concurrency === undefined ? {} : { concurrency: flags.concurrency }),
      });
      estimate = summarizeEstimate(counted);
    } catch (err) {
      if (err instanceof ProviderError) {
        deps.stderr(`Error al contar tokens: [${err.kind}] ${err.message}`);
        return EXIT.API;
      }
      throw err;
    }
    deps.stdout(renderEstimateReport(suite.name, display, estimate, { color: deps.color }));
    min = addCost(min, estimate.minUsd);
    max = addCost(max, estimate.maxUsd);
  }

  if (loaded.length > 1) {
    deps.stdout(`\nTotal de ${loaded.length} suites: ${formatRange(min, max)}`);
  }
  if (flags.maxCost !== undefined && max !== null && max > flags.maxCost) {
    deps.stdout(
      `⚠ El máximo estimado (${formatUsd(max)}) supera --max-cost (${formatUsd(flags.maxCost)}): ` +
        `la corrida podría detenerse antes de terminar.`,
    );
  }
  return EXIT.OK;
}
