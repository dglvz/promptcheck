import { describe, expect, it } from "vitest";
import type { Assertion } from "../../../src/config/schema.js";
import type { GradeResult } from "../../../src/graders/types.js";
import type { SuiteResult, TrialResult } from "../../../src/runner/evaluate.js";
import {
  CALIBRATION_FORMAT_VERSION,
  cohensKappa,
  compareCalibration,
  judgeSamples,
  selectSample,
  spread,
  toCalibrationFile,
} from "../../../src/stats/calibration.js";
import type { CalibrationFile, JudgeSample } from "../../../src/stats/calibration.js";

const judgeAssertion = (rubric: string): Assertion => ({
  type: "llm_judge",
  rubric,
  threshold: 0.7,
  weight: 1,
});
const containsAssertion = { type: "contains", value: "Hola", weight: 1 } as unknown as Assertion;
const grade = (pass: boolean, extra: Partial<GradeResult> = {}): GradeResult => ({
  pass,
  score: pass ? 0.9 : 0.2,
  reason: pass ? "cumple" : "no cumple",
  ...extra,
});

const trial = (over: Partial<TrialResult>): TrialResult => ({
  id: "ana/claude-haiku-5-5/1",
  caseId: "ana",
  model: "claude-haiku-5-5",
  trial: 1,
  status: "completed",
  input: { user: "Saluda a Ana" },
  assertions: [],
  completion: {
    text: "Hola Ana",
    stopReason: "end_turn",
    model: "claude-haiku-5-5",
    latencyMs: 100,
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
  },
  grades: [],
  pass: true,
  score: 1,
  costUsd: 0,
  cached: false,
  ...over,
});

const suite = (results: TrialResult[]): SuiteResult => ({
  name: "s",
  file: "s.yaml",
  thresholds: { pass_rate: 0.9, max_regression: 0.05 },
  cacheSystem: false,
  maxTokens: 1024,
  results,
});

describe("judgeSamples", () => {
  it("toma solo aserciones llm_judge con veredicto, con el número de aserción en el id", () => {
    const samples = judgeSamples(
      suite([
        trial({
          assertions: [containsAssertion, judgeAssertion("Saluda a Ana.")],
          grades: [grade(true), grade(false)],
        }),
        // Error del juez: no es un veredicto.
        trial({
          id: "ana/claude-haiku-5-5/2",
          assertions: [judgeAssertion("Saluda a Ana.")],
          grades: [grade(false, { error: true })],
        }),
        // Sin respuesta: no hay nada que etiquetar.
        trial({
          id: "ana/claude-haiku-5-5/3",
          status: "error",
          completion: null,
          assertions: [judgeAssertion("Saluda a Ana.")],
        }),
      ]),
    );
    expect(samples).toEqual([
      {
        id: "ana/claude-haiku-5-5/1#2",
        caseId: "ana",
        model: "claude-haiku-5-5",
        rubric: "Saluda a Ana.",
        input: "Saluda a Ana",
        response: "Hola Ana",
        judge: { pass: false, score: 0.2, reason: "no cumple" },
      },
    ]);
  });
});

describe("spread", () => {
  it.each([
    [[1, 2, 3], 5, [1, 2, 3]],
    [[1, 2, 3, 4, 5, 6], 3, [1, 3, 5]],
    [[1, 2, 3, 4], 0, []],
    [[1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 4, [1, 3, 6, 8]],
  ])("spread(%j, %i) = %j", (items, k, expected) => {
    expect(spread(items, k)).toEqual(expected);
  });
});

describe("selectSample", () => {
  const sample = (n: number, pass: boolean): JudgeSample => ({
    id: `${pass ? "p" : "f"}${String(n).padStart(2, "0")}`,
    caseId: "c",
    model: "m",
    rubric: "r",
    input: "i",
    response: "x",
    judge: { pass, score: pass ? 1 : 0, reason: "" },
  });
  const many = (passes: number, fails: number) => [
    ...Array.from({ length: passes }, (_, i) => sample(i, true)),
    ...Array.from({ length: fails }, (_, i) => sample(i, false)),
  ];
  const counts = (s: JudgeSample[]) => [
    s.filter((x) => x.judge.pass).length,
    s.filter((x) => !x.judge.pass).length,
  ];

  it.each([
    // [aprobadas, reprobadas, tamaño, esperado [aprobadas, reprobadas]]
    [40, 40, 25, [13, 12]],
    [40, 5, 25, [20, 5]],
    [3, 40, 25, [3, 22]],
    [10, 0, 25, [10, 0]],
    [6, 4, 25, [6, 4]],
  ])("%i aprobadas y %i reprobadas, tamaño %i → %j", (passes, fails, size, expected) => {
    expect(counts(selectSample(many(passes, fails), size))).toEqual(expected);
  });

  it("es determinista y conserva el orden original", () => {
    const all = many(30, 30);
    const a = selectSample(all, 10);
    expect(selectSample(all, 10)).toEqual(a);
    expect(a.map((s) => all.indexOf(s))).toEqual(
      [...a.map((s) => all.indexOf(s))].sort((x, y) => x - y),
    );
  });
});

describe("cohensKappa", () => {
  it.each([
    // Acuerdo perfecto con ambas categorías.
    [{ bothPass: 5, bothFail: 5, falsePositives: 0, falseNegatives: 0 }, 1],
    // Acuerdo del 50 % con márgenes 50/50: igual al azar.
    [{ bothPass: 5, bothFail: 5, falsePositives: 5, falseNegatives: 5 }, 0],
    // Desacuerdo total.
    [{ bothPass: 0, bothFail: 0, falsePositives: 5, falseNegatives: 5 }, -1],
    // po = 0,8; pe = 0,6·0,6 + 0,4·0,4 = 0,52; κ = 0,28 / 0,48.
    [{ bothPass: 10, bothFail: 6, falsePositives: 2, falseNegatives: 2 }, 0.28 / 0.48],
    // Los dos siempre pass: no definido.
    [{ bothPass: 7, bothFail: 0, falsePositives: 0, falseNegatives: 0 }, null],
    [{ bothPass: 0, bothFail: 0, falsePositives: 0, falseNegatives: 0 }, null],
  ])("%j → %s", (table, expected) => {
    const kappa = cohensKappa(table);
    if (expected === null) expect(kappa).toBeNull();
    else expect(kappa).toBeCloseTo(expected, 10);
  });
});

describe("compareCalibration", () => {
  const file = (
    labels: { human: "pass" | "fail" | null; judge: boolean; note?: string }[],
  ): CalibrationFile => {
    const samples = labels.map((l, i): JudgeSample => ({
      id: `c${String(i)}/m/1#1`,
      caseId: `c${String(i)}`,
      model: "m",
      rubric: "r",
      input: "i",
      response: "x",
      judge: { pass: l.judge, score: l.judge ? 0.9 : 0.1, reason: "porque sí" },
    }));
    const f = toCalibrationFile(samples, {
      suite: "s",
      file: "s.yaml",
      source: "run.json",
      exportedAt: "2026-12-01T10:00:00.000Z",
    });
    f.items.forEach((item, i) => {
      const l = labels[i];
      if (l === undefined) return;
      item.human = l.human;
      if (l.note !== undefined) item.note = l.note;
    });
    return f;
  };

  it("arma el archivo con human vacío y los veredictos aparte", () => {
    const f = file([{ human: null, judge: true }]);
    expect(f.formatVersion).toBe(CALIBRATION_FORMAT_VERSION);
    expect(f.items[0]).not.toHaveProperty("judge");
    expect(f.judge["c0/m/1#1"]).toEqual({ pass: true, score: 0.9, reason: "porque sí" });
  });

  it("cuenta acuerdos, falsos positivos y negativos, e ignora los ítems sin etiqueta", () => {
    const stats = compareCalibration(
      file([
        { human: "pass", judge: true },
        { human: "pass", judge: true },
        { human: "fail", judge: false },
        { human: "fail", judge: true, note: "inventa un dato" },
        { human: "pass", judge: false },
        { human: null, judge: true },
      ]),
    );
    expect(stats).toMatchObject({
      labeled: 5,
      unlabeled: 1,
      agreement: 0.6,
      bothPass: 2,
      bothFail: 1,
      falsePositives: 1,
      falseNegatives: 1,
      trustworthy: false,
    });
    expect(stats.disagreements).toEqual([
      {
        id: "c3/m/1#1",
        caseId: "c3",
        model: "m",
        human: "fail",
        judge: { pass: true, score: 0.9, reason: "porque sí" },
        note: "inventa un dato",
      },
      {
        id: "c4/m/1#1",
        caseId: "c4",
        model: "m",
        human: "pass",
        judge: { pass: false, score: 0.1, reason: "porque sí" },
      },
    ]);
  });

  it.each([
    // 17/20 = 85 %: justo en el objetivo, se confía.
    [17, 3, true],
    [16, 4, false],
    [20, 0, true],
  ])("%i acuerdos y %i desacuerdos → confiable: %s", (agree, disagree, expected) => {
    const labels = [
      ...Array.from({ length: agree }, (_, i) => ({
        human: i % 2 === 0 ? ("pass" as const) : ("fail" as const),
        judge: i % 2 === 0,
      })),
      ...Array.from({ length: disagree }, () => ({ human: "fail" as const, judge: true })),
    ];
    expect(compareCalibration(file(labels)).trustworthy).toBe(expected);
  });

  it("sin etiquetas no hay concordancia", () => {
    const stats = compareCalibration(file([{ human: null, judge: true }]));
    expect(stats).toMatchObject({ labeled: 0, agreement: null, kappa: null, trustworthy: null });
  });
});
