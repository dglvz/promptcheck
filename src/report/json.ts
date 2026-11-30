import { z } from "zod";
import { Assertion, Thresholds } from "../config/schema.js";
import { PROVIDER_ERROR_KINDS } from "../providers/provider.js";
import type { SuiteResult } from "../runner/evaluate.js";

/**
 * Reporte JSON de una corrida (sección 13): todo el detalle por trial. Es la fuente del HTML,
 * del baseline y de la calibración, así que se versiona con `formatVersion` y se valida con zod
 * al leerlo (es un archivo que pudo editarse a mano o venir de otra versión).
 *
 * No guarda estadísticas: se recalculan desde los resultados con `aggregate`, para que no
 * puedan contradecirse.
 */

export const RUN_FORMAT_VERSION = 1;

const nonNegative = z.number().nonnegative();
const opt = <T extends z.ZodType>(schema: T) => schema.exactOptional();

const Usage = z.object({
  input: nonNegative,
  output: nonNegative,
  cacheRead: nonNegative,
  cacheWrite: nonNegative,
});

const Completion = z.object({
  text: z.string(),
  stopReason: z.string(),
  model: z.string(),
  latencyMs: nonNegative,
  usage: Usage,
  refusalCategory: opt(z.string()),
});

const TrialErrorSchema = z.object({
  kind: z.enum(PROVIDER_ERROR_KINDS),
  message: z.string(),
  fatal: z.boolean(),
  status: opt(z.number()),
});

const Grade = z.object({
  pass: z.boolean(),
  score: z.number(),
  reason: z.string(),
  error: opt(z.boolean()),
  costUsd: opt(z.number()),
  judge: opt(z.object({ model: z.string(), usage: Usage, latencyMs: nonNegative })),
  judgeError: opt(
    z.object({ kind: z.enum(PROVIDER_ERROR_KINDS), message: z.string(), fatal: z.boolean() }),
  ),
});

const TrialResultSchema = z.object({
  id: z.string(),
  caseId: z.string(),
  model: z.string(),
  trial: z.int().positive(),
  status: z.enum(["completed", "error", "skipped"]),
  input: z.object({ system: opt(z.string()), user: z.string() }),
  assertions: z.array(Assertion),
  completion: Completion.nullable(),
  error: opt(TrialErrorSchema),
  skipReason: opt(z.enum(["aborted", "budget"])),
  grades: z.array(Grade),
  pass: z.boolean(),
  score: z.number(),
  costUsd: z.number().nullable(),
  cached: z.boolean(),
  stopIssue: opt(z.string()),
});

export const SuiteResultSchema = z.object({
  name: z.string(),
  file: z.string(),
  thresholds: Thresholds,
  cacheSystem: z.boolean(),
  maxTokens: z.int().positive(),
  results: z.array(TrialResultSchema),
  aborted: opt(TrialErrorSchema),
  cacheWriteError: opt(z.string()),
  budgetStopped: opt(z.object({ limitUsd: z.number(), spentUsd: z.number() })),
});

export const RunReport = z.object({
  formatVersion: z.literal(RUN_FORMAT_VERSION),
  tool: z.object({ name: z.literal("promptcheck"), version: z.string() }),
  startedAt: z.string(),
  finishedAt: z.string(),
  /** Fecha de la tabla de precios con la que se calcularon los costos. */
  pricesUpdated: z.string(),
  /** Flags que cambian qué se corrió (no incluye la salida ni los colores). */
  options: z.object({
    models: opt(z.array(z.string())),
    cases: opt(z.array(z.string())),
    trials: opt(z.int().positive()),
    maxCost: opt(z.number().positive()),
    cache: z.boolean(),
  }),
  exitCode: z.int().min(0),
  suites: z.array(SuiteResultSchema),
});
export type RunReport = z.output<typeof RunReport>;

// Si cambia SuiteResult y no el esquema (o al revés), esto deja de compilar.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Assert<T extends true> = T;
export type _SuiteResultMatchesSchema = Assert<
  Same<z.output<typeof SuiteResultSchema>, SuiteResult>
>;

export function serializeRunReport(report: RunReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

export class ReportFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReportFormatError";
  }
}

/** Lee y valida un `run.json`. Lanza `ReportFormatError` con un mensaje para el usuario. */
export function parseRunReport(raw: string, file: string): RunReport {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    throw new ReportFormatError(`${file}: no es JSON válido (${why})`);
  }
  const version =
    typeof data === "object" && data !== null && "formatVersion" in data
      ? data.formatVersion
      : undefined;
  if (version !== RUN_FORMAT_VERSION) {
    throw new ReportFormatError(
      `${file}: formatVersion ${(JSON.stringify(version) as string | undefined) ?? "ausente"} no es compatible ` +
        `(esta versión de promptcheck lee la ${String(RUN_FORMAT_VERSION)})`,
    );
  }
  const parsed = RunReport.safeParse(data);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue === undefined ? "" : issue.path.join(".");
    throw new ReportFormatError(
      `${file}: el reporte no tiene la forma esperada${where === "" ? "" : ` en ${where}`}: ` +
        (issue?.message ?? "formato inválido"),
    );
  }
  return parsed.data;
}
