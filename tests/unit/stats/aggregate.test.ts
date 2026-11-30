import { describe, expect, it } from "vitest";
import type { SuiteResult, TrialResult } from "../../../src/runner/evaluate.js";
import { aggregate, percentile } from "../../../src/stats/aggregate.js";

let seq = 0;
/** Trial completado (o con el estado indicado) con latencia y tokens fijos. */
export function trial(
  caseId: string,
  model: string,
  pass: boolean,
  overrides: Partial<TrialResult> = {},
): TrialResult {
  seq++;
  return {
    id: `${caseId}/${model}/${seq}`,
    caseId,
    model,
    trial: seq,
    status: "completed",
    input: { user: "u" },
    assertions: [],
    completion: {
      text: "x",
      stopReason: "end_turn",
      model,
      latencyMs: 100 * seq,
      usage: { input: 10, output: 5, cacheRead: 2, cacheWrite: 1 },
    },
    grades: [],
    pass,
    score: pass ? 1 : 0,
    costUsd: 0.001,
    cached: false,
    ...overrides,
  };
}

const suite = (
  results: TrialResult[],
  pass_rate = 0.9,
  aborted?: SuiteResult["aborted"],
  cacheSystem = false,
) =>
  ({
    name: "S",
    file: "s.yaml",
    thresholds: { pass_rate, max_regression: 0.05 },
    cacheSystem,
    maxTokens: 1024,
    results,
    ...(aborted ? { aborted } : {}),
  }) satisfies SuiteResult;

describe("percentile", () => {
  it.each([
    [[5], 50, 5],
    [[5], 95, 5],
    [[1, 2, 3, 4], 50, 2],
    [[4, 1, 3, 2], 95, 4],
    [[10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 50, 50],
    [[10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 95, 100],
    [[1, 2, 3], 0, 1],
  ])("%j p%i = %i", (values, p, expected) => {
    expect(percentile(values, p)).toBe(expected);
  });

  it("rechaza una lista vacía", () => {
    expect(() => percentile([], 50)).toThrow(RangeError);
  });
});

describe("aggregate", () => {
  it("la tasa de la suite es el promedio de las tasas de los casos (cada caso pesa igual)", () => {
    const stats = aggregate(
      suite([
        // caso a: 1/1; caso b: 1/3 → (1 + 1/3) / 2 = 2/3 (no 2/4)
        trial("a", "m", true),
        trial("b", "m", true),
        trial("b", "m", false),
        trial("b", "m", false),
      ]),
    );
    expect(stats.models[0]?.passRate).toBeCloseTo(2 / 3);
    expect(stats.models[0]).toMatchObject({ executed: 4, passed: 2, meetsThreshold: false });
    expect(stats.pass).toBe(false);
  });

  it("separa por modelo y conserva el orden del plan", () => {
    const stats = aggregate(
      suite([trial("a", "opus", true), trial("a", "haiku", false), trial("b", "opus", true)]),
    );
    expect(stats.models.map((m) => [m.model, m.passRate])).toEqual([
      ["opus", 1],
      ["haiku", 0],
    ]);
    expect(stats.cases.map((c) => `${c.caseId}/${c.model}`)).toEqual([
      "a/opus",
      "b/opus",
      "a/haiku",
    ]);
  });

  it("marca casos inestables y casos que fallan siempre", () => {
    const stats = aggregate(
      suite([
        trial("estable", "m", true),
        trial("estable", "m", true),
        trial("flaky", "m", true),
        trial("flaky", "m", false),
        trial("roto", "m", false),
        trial("roto", "m", false),
      ]),
    );
    expect(stats.models[0]?.flakyCases).toEqual(["flaky"]);
    expect(stats.models[0]?.failingCases).toEqual(["roto"]);
    expect(stats.cases.find((c) => c.caseId === "flaky")).toMatchObject({
      executed: 2,
      passed: 1,
      rate: 0.5,
      flaky: true,
    });
  });

  it("los errores cuentan como no aprobados; los omitidos no cuentan", () => {
    const stats = aggregate(
      suite([
        trial("a", "m", true),
        trial("a", "m", false, {
          status: "error",
          completion: null,
          error: { kind: "rate_limit", message: "x", fatal: false },
        }),
        trial("a", "m", false, { status: "skipped", completion: null }),
      ]),
    );
    expect(stats.models[0]).toMatchObject({
      executed: 2,
      passed: 1,
      errors: 1,
      skipped: 1,
      passRate: 0.5,
    });
  });

  it("suma tokens y calcula latencias solo de los trials completados", () => {
    seq = 0;
    const stats = aggregate(
      suite([
        trial("a", "m", true), // 100 ms
        trial("b", "m", true), // 200 ms
        trial("c", "m", false, { status: "error", completion: null }),
      ]),
    );
    expect(stats.models[0]?.tokens).toEqual({ input: 20, output: 10, cacheRead: 4, cacheWrite: 2 });
    expect(stats.models[0]?.latency).toEqual({ p50: 100, p95: 200 });
  });

  it("aprueba si todos los modelos llegan al umbral", () => {
    const results = [trial("a", "opus", true), trial("a", "haiku", true)];
    expect(aggregate(suite(results, 1)).pass).toBe(true);
    expect(aggregate(suite([...results, trial("b", "haiku", false)], 0.9)).pass).toBe(false);
    expect(aggregate(suite([...results, trial("b", "haiku", false)], 0.5)).pass).toBe(true);
  });

  it("una corrida abortada nunca aprueba", () => {
    const aborted = { kind: "authentication" as const, message: "x", fatal: true };
    expect(aggregate(suite([trial("a", "m", true)], 0.5, aborted)).pass).toBe(false);
  });

  it("un modelo sin trials ejecutados no tiene tasa ni latencia", () => {
    const stats = aggregate(
      suite([trial("a", "m", false, { status: "skipped", completion: null })]),
    );
    expect(stats.models[0]).toMatchObject({ passRate: null, latency: null, meetsThreshold: false });
  });

  it("una suite sin resultados no aprueba", () => {
    expect(aggregate(suite([])).pass).toBe(false);
  });
});

describe("métricas de caché y del juez", () => {
  const noCache = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 };
  const withUsage = (usage: typeof noCache) =>
    trial("a", "m", true, {
      completion: { text: "x", stopReason: "end_turn", model: "m", latencyMs: 1, usage },
    });

  it("avisa si la suite pidió caché y no se cacheó nada", () => {
    expect(
      aggregate(suite([withUsage(noCache)], 0.9, undefined, true)).models[0]?.cacheUnused,
    ).toBe(true);
  });

  it.each([
    ["hubo lecturas", { ...noCache, cacheRead: 600 }, true],
    ["hubo escrituras", { ...noCache, cacheWrite: 600 }, true],
    ["la suite no pidió caché", noCache, false],
  ])("no avisa si %s", (_name, usage, cacheSystem) => {
    expect(
      aggregate(suite([withUsage(usage)], 0.9, undefined, cacheSystem)).models[0]?.cacheUnused,
    ).toBe(false);
  });

  it("no avisa si no hubo trials completados", () => {
    const skipped = trial("a", "m", false, { status: "skipped", completion: null });
    expect(aggregate(suite([skipped], 0.9, undefined, true)).models[0]?.cacheUnused).toBe(false);
  });

  it("suma las llamadas al juez aparte de los tokens del prompt", () => {
    const judged = (cacheRead: number) =>
      trial("a", "m", true, {
        grades: [
          { pass: true, score: 1, reason: "ok" },
          {
            pass: true,
            score: 0.9,
            reason: "juez",
            costUsd: 0.002,
            judge: {
              model: "claude-opus-5-5",
              latencyMs: 5,
              usage: { input: 100, output: 20, cacheRead, cacheWrite: 0 },
            },
          },
        ],
      });
    const stats = aggregate(suite([judged(0), judged(700), judged(700)]));
    expect(stats.judge).toEqual({
      models: ["claude-opus-5-5"],
      calls: 3,
      tokens: { input: 300, output: 60, cacheRead: 1400, cacheWrite: 0 },
      costUsd: 0.006,
      cacheUnused: false,
    });
    expect(stats.models[0]?.tokens.input).toBe(30);
    expect(stats.models[0]?.costUsd).toBeCloseTo(0.003, 10);
    expect(stats.costUsd).toBeCloseTo(0.009, 10);
    expect(aggregate(suite([judged(0)])).judge?.cacheUnused).toBe(true);
  });

  it("sin juez, judge es null", () => {
    expect(aggregate(suite([trial("a", "m", true)])).judge).toBeNull();
  });
});

describe("costos", () => {
  it("suma el costo por modelo; uno desconocido hace desconocido al modelo y al total", () => {
    const stats = aggregate(
      suite([
        trial("a", "m", true),
        trial("b", "m", true),
        trial("a", "sin-precio", true, { costUsd: null }),
        trial("b", "sin-precio", true),
      ]),
    );
    expect(stats.models.map((m) => m.costUsd)).toEqual([0.002, null]);
    expect(stats.costUsd).toBeNull();
  });

  it("los trials con error no suman costo (no se cobran)", () => {
    const stats = aggregate(
      suite([trial("a", "m", true), trial("b", "m", false, { status: "error", costUsd: 0 })]),
    );
    expect(stats.models[0]?.costUsd).toBe(0.001);
  });

  it("si el juez no tiene precio, su costo y el total son desconocidos", () => {
    const judgedNoPrice = trial("a", "m", true, {
      grades: [
        {
          pass: true,
          score: 1,
          reason: "juez",
          judge: {
            model: "juez-sin-precio",
            latencyMs: 1,
            usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
          },
        },
      ],
    });
    const stats = aggregate(suite([judgedNoPrice]));
    expect(stats.judge?.costUsd).toBeNull();
    expect(stats.models[0]?.costUsd).toBe(0.001);
    expect(stats.costUsd).toBeNull();
  });
});

describe("rechazos, cortes y errores por tipo", () => {
  const stopped = (stopReason: string, refusalCategory?: string) =>
    trial("a", "m", false, {
      completion: {
        text: "",
        stopReason,
        model: "m",
        latencyMs: 1,
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
        ...(refusalCategory === undefined ? {} : { refusalCategory }),
      },
    });
  const failed = (kind: "rate_limit" | "overloaded") =>
    trial("a", "m", false, {
      status: "error",
      completion: null,
      error: { kind, message: "x", fatal: false },
    });

  it("cuenta rechazos por categoría, cortes y errores por tipo", () => {
    const m = aggregate(
      suite([
        stopped("refusal", "cyber"),
        stopped("refusal", "cyber"),
        stopped("refusal"),
        stopped("max_tokens"),
        stopped("end_turn"),
        failed("rate_limit"),
        failed("rate_limit"),
        failed("overloaded"),
      ]),
    ).models[0];
    expect(m?.refusals).toEqual({ cyber: 2, unspecified: 1 });
    expect(m?.truncated).toBe(1);
    expect(m?.errorKinds).toEqual({ rate_limit: 2, overloaded: 1 });
  });

  it("sin incidentes, todo vacío", () => {
    const m = aggregate(suite([trial("a", "m", true)])).models[0];
    expect(m).toMatchObject({ refusals: {}, truncated: 0, errorKinds: {} });
  });
});

describe("caché de respuestas", () => {
  it("las respuestas de la caché no cuentan en tokens ni costo, pero sí en la aprobación", () => {
    const stats = aggregate(
      suite([trial("a", "m", true), trial("b", "m", false, { cached: true })]),
    );
    const m = stats.models[0];
    expect(m?.executed).toBe(2);
    expect(m?.passed).toBe(1);
    expect(m?.cachedTrials).toBe(1);
    expect(m?.tokens).toEqual({ input: 10, output: 5, cacheRead: 2, cacheWrite: 1 });
    expect(m?.costUsd).toBe(0.001);
    expect(m?.latency).not.toBeNull();
  });

  it("si todo vino de la caché, no avisa de prompt caching sin efecto", () => {
    const allCached = [trial("a", "m", true, { cached: true })];
    expect(aggregate(suite(allCached, 0.9, undefined, true)).models[0]?.cacheUnused).toBe(false);
  });
});
