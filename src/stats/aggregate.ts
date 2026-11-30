import { sumCosts } from "../pricing/cost.js";
import type { Usage } from "../providers/provider.js";
import type { SuiteResult, TrialResult } from "../runner/evaluate.js";

/**
 * Estadísticas de una corrida (sección 10). Funciones puras.
 *
 * - Tasa del caso = trials aprobados / trials ejecutados (los omitidos por un aborto no cuentan;
 *   un trial con error del proveedor sí cuenta, como no aprobado).
 * - Tasa de la suite (por modelo) = promedio de las tasas de sus casos: cada caso pesa igual,
 *   tenga los trials que tenga.
 * - Caso inestable (flaky): aprueba en unos trials y falla en otros.
 * - Un modelo cumple si su tasa es ≥ `thresholds.pass_rate`; la suite aprueba si cumplen todos.
 * - Los tokens y el costo del juez se cuentan aparte de los del prompt evaluado ("costo de
 *   evaluación" frente a "costo del prompt"). Un costo es `null` (desconocido) si algún trial
 *   o llamada no tiene precio: nunca se suma como 0.
 */

export interface CaseStats {
  caseId: string;
  model: string;
  executed: number;
  passed: number;
  errors: number;
  rate: number;
  flaky: boolean;
}

export interface TokenTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface ModelStats {
  model: string;
  executed: number;
  passed: number;
  errors: number;
  skipped: number;
  /** `null` si no se ejecutó ningún trial (por ejemplo, tras un aborto). */
  passRate: number | null;
  meetsThreshold: boolean;
  flakyCases: string[];
  failingCases: string[];
  latency: { p50: number; p95: number } | null;
  /** Tokens pedidos a la API en esta corrida (sin las respuestas de la caché de respuestas). */
  tokens: TokenTotals;
  /**
   * Gasto del prompt evaluado en esta corrida, en USD (sin las respuestas de la caché de
   * respuestas); `null` si el modelo no tiene precio conocido.
   */
  costUsd: number | null;
  /** Trials cuya respuesta vino de la caché de respuestas. */
  cachedTrials: number;
  /**
   * La suite pidió prompt caching pero ningún trial leyó ni escribió caché: casi siempre el
   * system está por debajo del mínimo cacheable del modelo (512 tokens en los modelos 5.5).
   */
  cacheUnused: boolean;
  /** Respuestas con `stop_reason: "refusal"`, por categoría de `stop_details`. */
  refusals: Record<string, number>;
  /** Respuestas cortadas por `max_tokens`. */
  truncated: number;
  /** Errores del proveedor, por tipo (`rate_limit`, `overloaded`…). */
  errorKinds: Record<string, number>;
}

export interface JudgeStats {
  /** Modelos que respondieron como juez (normalmente uno). */
  models: string[];
  calls: number;
  tokens: TokenTotals;
  /** Costo de evaluación en USD; `null` si el modelo del juez no tiene precio conocido. */
  costUsd: number | null;
  /** Ninguna llamada al juez leyó ni escribió caché (prefijo por debajo del mínimo). */
  cacheUnused: boolean;
}

export interface SuiteStats {
  models: ModelStats[];
  cases: CaseStats[];
  /** `null` si ningún trial se calificó con el juez. */
  judge: JudgeStats | null;
  /** Costo total en USD (prompt + juez); `null` si alguna parte es desconocida. */
  costUsd: number | null;
  pass: boolean;
}

const emptyTokens = (): TokenTotals => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

export function sumUsage(usages: readonly Usage[]): TokenTotals {
  return usages.reduce<TokenTotals>(
    (acc, u) => ({
      input: acc.input + u.input,
      output: acc.output + u.output,
      cacheRead: acc.cacheRead + u.cacheRead,
      cacheWrite: acc.cacheWrite + u.cacheWrite,
    }),
    emptyTokens(),
  );
}

/** Cuenta ocurrencias conservando el orden de primera aparición. */
export function countBy<T>(items: readonly T[], key: (t: T) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    const k = key(item);
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return counts;
}

const noCacheActivity = (t: TokenTotals): boolean => t.cacheRead === 0 && t.cacheWrite === 0;

function judgeStats(results: readonly TrialResult[]): JudgeStats | null {
  const graded = results.flatMap((t) => t.grades.filter((g) => g.judge !== undefined));
  const calls = graded.flatMap((g) => (g.judge ? [g.judge] : []));
  if (calls.length === 0) return null;
  const tokens = sumUsage(calls.map((c) => c.usage));
  return {
    models: [...new Set(calls.map((c) => c.model))],
    calls: calls.length,
    tokens,
    costUsd: sumCosts(graded.map((g) => g.costUsd ?? null)),
    cacheUnused: noCacheActivity(tokens),
  };
}

/** Percentil por el método del rango más cercano: siempre devuelve un valor observado. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) throw new RangeError("percentile de una lista vacía");
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(Math.max(rank, 1), sorted.length) - 1] ?? 0;
}

const mean = (xs: readonly number[]): number => xs.reduce((s, x) => s + x, 0) / xs.length;

/** Agrupa conservando el orden de primera aparición (el orden del plan). */
function groupBy<T>(items: readonly T[], key: (t: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const group = groups.get(k);
    if (group) group.push(item);
    else groups.set(k, [item]);
  }
  return groups;
}

function caseStats(caseId: string, model: string, trials: readonly TrialResult[]): CaseStats {
  const executed = trials.filter((t) => t.status !== "skipped");
  const passed = executed.filter((t) => t.pass).length;
  return {
    caseId,
    model,
    executed: executed.length,
    passed,
    errors: executed.filter((t) => t.status === "error").length,
    rate: executed.length === 0 ? 0 : passed / executed.length,
    flaky: passed > 0 && passed < executed.length,
  };
}

export function aggregate(result: SuiteResult): SuiteStats {
  const cases: CaseStats[] = [];
  const models: ModelStats[] = [];

  for (const [model, trials] of groupBy(result.results, (t) => t.model)) {
    const perCase = [...groupBy(trials, (t) => t.caseId)].map(([caseId, ts]) =>
      caseStats(caseId, model, ts),
    );
    cases.push(...perCase);

    const ran = perCase.filter((c) => c.executed > 0);
    const passRate = ran.length === 0 ? null : mean(ran.map((c) => c.rate));
    const completions = trials.flatMap((t) => (t.completion ? [t.completion] : []));
    const latencies = completions.map((c) => c.latencyMs);
    // Tokens, costo y caché de prompts miden lo que se pidió a la API en esta corrida: las
    // respuestas que vinieron de la caché de respuestas no cuentan.
    const fresh = trials.filter((t) => !t.cached);
    const tokens = sumUsage(fresh.flatMap((t) => (t.completion ? [t.completion.usage] : [])));

    models.push({
      model,
      executed: ran.reduce((s, c) => s + c.executed, 0),
      passed: ran.reduce((s, c) => s + c.passed, 0),
      errors: ran.reduce((s, c) => s + c.errors, 0),
      skipped: trials.filter((t) => t.status === "skipped").length,
      passRate,
      meetsThreshold: passRate !== null && passRate >= result.thresholds.pass_rate,
      flakyCases: perCase.filter((c) => c.flaky).map((c) => c.caseId),
      failingCases: perCase.filter((c) => c.executed > 0 && c.passed === 0).map((c) => c.caseId),
      latency:
        latencies.length === 0
          ? null
          : { p50: percentile(latencies, 50), p95: percentile(latencies, 95) },
      tokens,
      costUsd: sumCosts(fresh.map((t) => t.costUsd)),
      cachedTrials: trials.length - fresh.length,
      cacheUnused:
        result.cacheSystem && fresh.some((t) => t.completion !== null) && noCacheActivity(tokens),
      refusals: countBy(
        completions.filter((c) => c.stopReason === "refusal"),
        (c) => c.refusalCategory ?? "unspecified",
      ),
      truncated: completions.filter((c) => c.stopReason === "max_tokens").length,
      errorKinds: countBy(
        trials.flatMap((t) => (t.error ? [t.error] : [])),
        (e) => e.kind,
      ),
    });
  }

  const judge = judgeStats(result.results);
  return {
    models,
    cases,
    judge,
    costUsd: sumCosts([...models.map((m) => m.costUsd), judge === null ? 0 : judge.costUsd]),
    pass:
      result.aborted === undefined &&
      result.budgetStopped === undefined &&
      models.length > 0 &&
      models.every((m) => m.meetsThreshold),
  };
}
