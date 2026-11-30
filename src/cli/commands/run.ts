import { relative } from "node:path";
import type { ResponseCache } from "../../cache/store.js";
import { ConfigError, formatIssue } from "../../config/errors.js";
import { loadSuite } from "../../config/load.js";
import type { Suite } from "../../config/schema.js";
import { PlanError, planSuite } from "../../planner/plan.js";
import type { PlanOptions, Trial } from "../../planner/plan.js";
import { priceFor } from "../../pricing/cost.js";
import { ProviderError } from "../../providers/provider.js";
import type { Provider } from "../../providers/provider.js";
import { formatRange, renderEstimateReport } from "../../report/estimate.js";
import { formatUsd, renderTerminalReport } from "../../report/terminal.js";
import { Budget } from "../../runner/budget.js";
import { countTrialTokens } from "../../runner/estimate.js";
import { evaluateSuite } from "../../runner/evaluate.js";
import { aggregate } from "../../stats/aggregate.js";
import { summarizeEstimate } from "../../stats/estimate.js";
import type { SuiteEstimate } from "../../stats/estimate.js";
import { EXIT } from "../exit-codes.js";
import type { ExitCode } from "../exit-codes.js";
import { UsageError, findSuiteFiles } from "../files.js";

export interface RunFlags {
  model?: string[];
  case?: string[];
  trials?: number;
  concurrency?: number;
  /** Tope de gasto en USD para toda la corrida (`--max-cost`). */
  maxCost?: number;
  /** Solo estima el costo con `countTokens`; no genera respuestas (`--dry-run`). */
  dryRun?: boolean;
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
}

interface LoadedSuite {
  file: string;
  display: string;
  suite: Suite;
  trials: Trial[];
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
  requirePrices: boolean,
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
      const unpriced = requirePrices ? unpricedModels(suite, trials) : [];
      if (unpriced.length > 0) {
        problems.push(
          `${display}  --max-cost necesita el precio de cada modelo; sin precio: ${unpriced.join(", ")}`,
        );
      }
      loaded.push({ file, display, suite, trials });
    } catch (err) {
      if (err instanceof ConfigError) {
        problems.push(...err.issues.map((i) => formatIssue({ ...i, file: display })));
      } else if (err instanceof PlanError) {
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

  const loaded = await loadAll(paths, plan, deps, flags.maxCost !== undefined);
  if (typeof loaded === "number") return loaded;

  const provider = deps.createProvider();
  const cache = flags.cache === false ? undefined : deps.createCache();
  if (flags.dryRun === true) return dryRun(loaded, flags, deps, provider, cache);

  const budget = flags.maxCost === undefined ? undefined : new Budget(flags.maxCost);
  let passedSuites = 0;
  for (const [i, { file, display, suite }] of loaded.entries()) {
    if (i > 0) deps.stdout("");
    const result = await evaluateSuite(suite, file, {
      provider,
      plan,
      ...(cache === undefined ? {} : { cache }),
      ...(budget === undefined ? {} : { budget }),
      ...(flags.concurrency === undefined ? {} : { concurrency: flags.concurrency }),
      ...(deps.progress === undefined ? {} : { onTrialDone: deps.progress }),
    });
    const stats = aggregate(result);
    deps.stdout(renderTerminalReport({ ...result, file: display }, stats, { color: deps.color }));

    if (result.aborted) {
      const left = loaded.length - i - 1;
      if (left > 0) deps.stderr(`No se corrieron ${left} suite(s) restante(s).`);
      return EXIT.API;
    }
    if (result.budgetStopped) {
      const left = loaded.length - i - 1;
      if (left > 0) deps.stderr(`No se corrieron ${left} suite(s) restante(s).`);
      return EXIT.BUDGET;
    }
    if (stats.pass) passedSuites++;
  }

  if (loaded.length > 1) deps.stdout(`\n${passedSuites}/${loaded.length} suites aprobadas.`);
  return passedSuites === loaded.length ? EXIT.OK : EXIT.FAILED;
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
