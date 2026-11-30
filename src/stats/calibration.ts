import { z } from "zod";
import type { SuiteResult } from "../runner/evaluate.js";

/**
 * Calibración del juez (sección 11). Funciones puras.
 *
 * Un juez LLM también se equivoca. Para medir cuánto, se exporta una muestra de sus
 * calificaciones, una persona etiqueta cada respuesta (`human: pass|fail`) y se compara:
 * concordancia, falsos positivos (el juez aprobó lo que la persona reprobó), falsos negativos
 * (al revés) y kappa de Cohen (concordancia descontando la que se daría por azar).
 */

export const CALIBRATION_FORMAT_VERSION = 1;

/** Por debajo de esta concordancia conviene revisar la rúbrica antes de confiar en la suite. */
export const AGREEMENT_TARGET = 0.85;

/** Tamaño de la muestra por defecto (la propuesta pide entre 20 y 30). */
export const DEFAULT_SAMPLE_SIZE = 25;

export const CalibrationVerdict = z.object({
  pass: z.boolean(),
  score: z.number().min(0).max(1),
  reason: z.string(),
});
export type CalibrationVerdict = z.output<typeof CalibrationVerdict>;

const nonEmpty = z.string().min(1);

export const CalibrationItem = z.strictObject({
  id: nonEmpty,
  case: nonEmpty,
  model: nonEmpty,
  rubric: z.string(),
  input: z.string(),
  response: z.string(),
  human: z.enum(["pass", "fail"], { error: "debe ser pass o fail (o quedar vacío)" }).nullable(),
  note: z.string().nullable().exactOptional(),
});
export type CalibrationItem = z.output<typeof CalibrationItem>;

export const CalibrationFile = z
  .object({
    formatVersion: z.literal(CALIBRATION_FORMAT_VERSION),
    suite: z.string(),
    file: z.string(),
    source: z.string(),
    exportedAt: z.string(),
    items: z.array(CalibrationItem),
    /** Veredictos del juez, aparte de los ítems para etiquetar sin verlos. */
    judge: z.record(z.string(), CalibrationVerdict),
  })
  .superRefine((data, ctx) => {
    const seen = new Set<string>();
    data.items.forEach((item, i) => {
      if (seen.has(item.id)) {
        ctx.addIssue({ code: "custom", path: ["items", i, "id"], message: "id repetido" });
      }
      seen.add(item.id);
      if (!(item.id in data.judge)) {
        ctx.addIssue({
          code: "custom",
          path: ["items", i, "id"],
          message: "no tiene veredicto del juez en la sección `judge`",
        });
      }
    });
  });
export type CalibrationFile = z.output<typeof CalibrationFile>;

/** Una calificación del juez que se puede exportar para etiquetar. */
export interface JudgeSample {
  /** Id del trial y número de la aserción (1-indexado): `caso/modelo/1#2`. */
  id: string;
  caseId: string;
  model: string;
  rubric: string;
  input: string;
  response: string;
  judge: CalibrationVerdict;
}

/**
 * Todas las calificaciones del juez de una suite que tienen veredicto: trials con respuesta y
 * aserciones `llm_judge` que el juez pudo evaluar (un error del juez no es un veredicto).
 */
export function judgeSamples(suite: SuiteResult): JudgeSample[] {
  return suite.results.flatMap((r) => {
    if (r.completion === null) return [];
    const text = r.completion.text;
    return r.assertions.flatMap((a, i): JudgeSample[] => {
      const grade = r.grades[i];
      if (a.type !== "llm_judge" || grade === undefined || grade.error === true) return [];
      return [
        {
          id: `${r.id}#${String(i + 1)}`,
          caseId: r.caseId,
          model: r.model,
          rubric: a.rubric,
          input: r.input.user,
          response: text,
          judge: { pass: grade.pass, score: grade.score, reason: grade.reason },
        },
      ];
    });
  });
}

/** `k` elementos repartidos a lo largo de la lista (no los primeros), conservando el orden. */
export function spread<T>(items: readonly T[], k: number): T[] {
  if (k >= items.length) return [...items];
  return Array.from({ length: k }, (_, i) => items[Math.floor((i * items.length) / k)] as T);
}

/**
 * Elige la muestra a etiquetar: mitad aprobadas y mitad reprobadas por el juez cuando se puede
 * (con solo aprobadas no se medirían falsos negativos), repartidas entre casos y modelos.
 * Es determinista: la misma corrida da la misma muestra.
 */
export function selectSample(samples: readonly JudgeSample[], size: number): JudgeSample[] {
  const passed = samples.filter((s) => s.judge.pass);
  const failed = samples.filter((s) => !s.judge.pass);
  const failCount = Math.min(failed.length, Math.max(size - passed.length, Math.floor(size / 2)));
  const passCount = Math.min(passed.length, size - failCount);
  const chosen = new Set([...spread(passed, passCount), ...spread(failed, failCount)]);
  return samples.filter((s) => chosen.has(s));
}

/** Arma el archivo de calibración a partir de la muestra. */
export function toCalibrationFile(
  sample: readonly JudgeSample[],
  meta: { suite: string; file: string; source: string; exportedAt: string },
): CalibrationFile {
  return {
    formatVersion: CALIBRATION_FORMAT_VERSION,
    ...meta,
    items: sample.map((s) => ({
      id: s.id,
      case: s.caseId,
      model: s.model,
      rubric: s.rubric,
      input: s.input,
      response: s.response,
      human: null,
    })),
    judge: Object.fromEntries(sample.map((s) => [s.id, s.judge])),
  };
}

export interface Disagreement {
  id: string;
  caseId: string;
  model: string;
  human: "pass" | "fail";
  judge: CalibrationVerdict;
  note?: string;
}

export interface CalibrationStats {
  labeled: number;
  unlabeled: number;
  /** Proporción de etiquetas en las que el juez coincide; `null` sin etiquetas. */
  agreement: number | null;
  /** Ambos aprobaron. */
  bothPass: number;
  /** Ambos reprobaron. */
  bothFail: number;
  /** El juez aprobó y la persona reprobó: el juez es más permisivo. */
  falsePositives: number;
  /** El juez reprobó y la persona aprobó: el juez es más estricto. */
  falseNegatives: number;
  /**
   * Kappa de Cohen: 1 es acuerdo perfecto, 0 el que se daría por azar. `null` si no se puede
   * calcular (sin etiquetas, o los dos dieron siempre el mismo veredicto).
   */
  kappa: number | null;
  disagreements: Disagreement[];
  /** `agreement >= AGREEMENT_TARGET`; `null` sin etiquetas. */
  trustworthy: boolean | null;
}

/** Kappa de Cohen para dos calificadores con dos categorías, desde la tabla de contingencia. */
export function cohensKappa(t: {
  bothPass: number;
  bothFail: number;
  falsePositives: number;
  falseNegatives: number;
}): number | null {
  const n = t.bothPass + t.bothFail + t.falsePositives + t.falseNegatives;
  if (n === 0) return null;
  const observed = (t.bothPass + t.bothFail) / n;
  const judgePass = (t.bothPass + t.falsePositives) / n;
  const humanPass = (t.bothPass + t.falseNegatives) / n;
  const expected = judgePass * humanPass + (1 - judgePass) * (1 - humanPass);
  // Si ambos dieron siempre el mismo veredicto, el acuerdo esperado es 1 y kappa no está definido.
  if (expected >= 1) return null;
  return (observed - expected) / (1 - expected);
}

export function compareCalibration(file: CalibrationFile): CalibrationStats {
  let bothPass = 0;
  let bothFail = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  let unlabeled = 0;
  const disagreements: Disagreement[] = [];

  for (const item of file.items) {
    const judge = file.judge[item.id];
    if (item.human === null || judge === undefined) {
      unlabeled++;
      continue;
    }
    const human = item.human === "pass";
    if (human && judge.pass) bothPass++;
    else if (!human && !judge.pass) bothFail++;
    else {
      if (judge.pass) falsePositives++;
      else falseNegatives++;
      disagreements.push({
        id: item.id,
        caseId: item.case,
        model: item.model,
        human: item.human,
        judge,
        ...(item.note === undefined || item.note === null ? {} : { note: item.note }),
      });
    }
  }

  const table = { bothPass, bothFail, falsePositives, falseNegatives };
  const labeled = bothPass + bothFail + falsePositives + falseNegatives;
  const agreement = labeled === 0 ? null : (bothPass + bothFail) / labeled;
  return {
    labeled,
    unlabeled,
    agreement,
    ...table,
    kappa: cohensKappa(table),
    disagreements,
    trustworthy: agreement === null ? null : agreement >= AGREEMENT_TARGET - 1e-9,
  };
}
