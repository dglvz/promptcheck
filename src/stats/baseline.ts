import { z } from "zod";
import type { SuiteStats } from "./aggregate.js";

/**
 * Baseline y regresiones (sección 10). Funciones puras.
 *
 * El baseline se versiona en git, así que guarda solo tasas por modelo y por caso: nada de
 * prompts ni respuestas. Se compara contra la corrida actual de la misma suite.
 *
 * Hay regresión si, en algún modelo:
 * - la tasa de la suite cae más de `thresholds.max_regression`, o
 * - un caso que aprobaba en todos sus trials ahora falla en todos.
 *
 * Los modelos y casos que no están en el baseline se informan como nuevos, sin fallar: pasa al
 * agregar un modelo a la suite o al cambiar su `effort` (la etiqueta pasa a `id@effort`).
 */

export const BASELINE_FORMAT_VERSION = 1;

const count = z.int().nonnegative();

export const Baseline = z.object({
  formatVersion: z.literal(BASELINE_FORMAT_VERSION),
  suite: z.string(),
  savedAt: z.string(),
  promptcheckVersion: z.string(),
  models: z.array(
    z.object({
      model: z.string(),
      passRate: z.number().min(0).max(1),
      executed: count,
      passed: count,
    }),
  ),
  cases: z.array(
    z.object({ caseId: z.string(), model: z.string(), executed: count, passed: count }),
  ),
});
export type Baseline = z.output<typeof Baseline>;

/** Arma el baseline de una suite a partir de sus estadísticas. */
export function toBaseline(
  suite: string,
  stats: SuiteStats,
  meta: { savedAt: string; promptcheckVersion: string },
): Baseline {
  return {
    formatVersion: BASELINE_FORMAT_VERSION,
    suite,
    savedAt: meta.savedAt,
    promptcheckVersion: meta.promptcheckVersion,
    // Un modelo sin trials ejecutados no tiene tasa que comparar.
    models: stats.models.flatMap((m) =>
      m.passRate === null
        ? []
        : [{ model: m.model, passRate: m.passRate, executed: m.executed, passed: m.passed }],
    ),
    cases: stats.cases.map((c) => ({
      caseId: c.caseId,
      model: c.model,
      executed: c.executed,
      passed: c.passed,
    })),
  };
}

export interface ModelComparison {
  model: string;
  /** `null` si el modelo no está en el baseline (es nuevo). */
  baseline: number | null;
  /** `null` si no se ejecutó ningún trial en esta corrida. */
  current: number | null;
  /** `current - baseline`; `null` si falta alguno de los dos. */
  delta: number | null;
  regressed: boolean;
}

export interface BrokenCase {
  caseId: string;
  model: string;
  /** En el baseline aprobaba todos sus trials. */
  baseline: { passed: number; executed: number };
  /** Ahora falla todos. */
  current: { passed: number; executed: number };
}

export interface BaselineComparison {
  savedAt: string;
  maxRegression: number;
  models: ModelComparison[];
  broken: BrokenCase[];
  regression: boolean;
}

/** Tolerancia para no marcar como regresión una caída igual al límite por redondeo. */
const EPSILON = 1e-9;

export function compareToBaseline(
  stats: SuiteStats,
  baseline: Baseline,
  maxRegression: number,
): BaselineComparison {
  const models = stats.models.map((m): ModelComparison => {
    const before = baseline.models.find((b) => b.model === m.model)?.passRate ?? null;
    const delta = before === null || m.passRate === null ? null : m.passRate - before;
    return {
      model: m.model,
      baseline: before,
      current: m.passRate,
      delta,
      regressed: delta !== null && delta < -maxRegression - EPSILON,
    };
  });

  const broken = stats.cases.flatMap((c): BrokenCase[] => {
    const before = baseline.cases.find((b) => b.caseId === c.caseId && b.model === c.model);
    const passedAllBefore =
      before !== undefined && before.executed > 0 && before.passed === before.executed;
    const failsAllNow = c.executed > 0 && c.passed === 0;
    return passedAllBefore && failsAllNow
      ? [
          {
            caseId: c.caseId,
            model: c.model,
            baseline: { passed: before.passed, executed: before.executed },
            current: { passed: c.passed, executed: c.executed },
          },
        ]
      : [];
  });

  return {
    savedAt: baseline.savedAt,
    maxRegression,
    models,
    broken,
    regression: models.some((m) => m.regressed) || broken.length > 0,
  };
}

export class BaselineFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BaselineFormatError";
  }
}

export function serializeBaseline(baseline: Baseline): string {
  return `${JSON.stringify(baseline, null, 2)}\n`;
}

/** Lee y valida un baseline. Lanza `BaselineFormatError` con un mensaje para el usuario. */
export function parseBaseline(raw: string, file: string): Baseline {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    throw new BaselineFormatError(`${file}: no es JSON válido (${why})`);
  }
  const parsed = Baseline.safeParse(data);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where =
      issue === undefined || issue.path.length === 0 ? "" : ` en ${issue.path.join(".")}`;
    throw new BaselineFormatError(
      `${file}: no es un baseline válido${where}: ${issue?.message ?? "formato inválido"}. ` +
        `Vuelve a guardarlo con \`promptcheck baseline save\`.`,
    );
  }
  return parsed.data;
}
