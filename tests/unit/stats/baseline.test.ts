import { describe, expect, it } from "vitest";
import type { CaseStats, ModelStats, SuiteStats } from "../../../src/stats/aggregate.js";
import {
  BASELINE_FORMAT_VERSION,
  BaselineFormatError,
  compareToBaseline,
  parseBaseline,
  serializeBaseline,
  toBaseline,
} from "../../../src/stats/baseline.js";
import type { Baseline } from "../../../src/stats/baseline.js";

/** Estadísticas mínimas: solo lo que usa la comparación. */
const model = (name: string, passRate: number | null, passed = 0, executed = 0): ModelStats =>
  ({ model: name, passRate, passed, executed }) as ModelStats;
const kase = (caseId: string, modelName: string, passed: number, executed: number): CaseStats => ({
  caseId,
  model: modelName,
  passed,
  executed,
  errors: 0,
  rate: executed === 0 ? 0 : passed / executed,
  flaky: passed > 0 && passed < executed,
});
const stats = (models: ModelStats[], cases: CaseStats[] = []): SuiteStats => ({
  models,
  cases,
  judge: null,
  costUsd: 0,
  pass: true,
});

const baseline = (
  models: { model: string; passRate: number }[],
  cases: { caseId: string; model: string; passed: number; executed: number }[] = [],
): Baseline => ({
  formatVersion: BASELINE_FORMAT_VERSION,
  suite: "s",
  savedAt: "2026-12-01T10:00:00.000Z",
  promptcheckVersion: "0.2.0",
  models: models.map((m) => ({ ...m, passed: 0, executed: 0 })),
  cases,
});

describe("compareToBaseline: tasa por modelo", () => {
  it.each([
    ["igual", 0.9, 0.9, false],
    ["mejora", 0.8, 1, false],
    ["cae dentro de la tolerancia", 0.9, 0.86, false],
    ["cae justo el límite (no es más de 0,05)", 0.9, 0.85, false],
    ["cae más que la tolerancia", 0.9, 0.84, true],
    ["se desploma", 1, 0.5, true],
  ])("%s: %f → %f", (_name, before, now, regressed) => {
    const cmp = compareToBaseline(
      stats([model("m", now)]),
      baseline([{ model: "m", passRate: before }]),
      0.05,
    );
    expect(cmp.models[0]?.regressed).toBe(regressed);
    expect(cmp.models[0]?.delta).toBeCloseTo(now - before, 10);
    expect(cmp.regression).toBe(regressed);
  });

  it("un modelo nuevo o sin trials ejecutados no se compara ni falla", () => {
    const cmp = compareToBaseline(
      stats([model("nuevo", 0.1), model("cortado", null)]),
      baseline([{ model: "cortado", passRate: 1 }]),
      0.05,
    );
    expect(cmp.models).toEqual([
      { model: "nuevo", baseline: null, current: 0.1, delta: null, regressed: false },
      { model: "cortado", baseline: 1, current: null, delta: null, regressed: false },
    ]);
    expect(cmp.regression).toBe(false);
  });
});

describe("compareToBaseline: casos que dejaron de aprobar", () => {
  it.each([
    ["aprobaba todo y ahora falla todo", [3, 3], [0, 3], true],
    ["aprobaba todo y ahora es inestable", [3, 3], [1, 3], false],
    ["ya era inestable y ahora falla todo", [2, 3], [0, 3], false],
    ["fallaba todo y sigue igual", [0, 3], [0, 3], false],
    ["no se ejecutó ahora", [3, 3], [0, 0], false],
  ] as const)("%s", (_name, [bp, be], [np, ne], broken) => {
    const cmp = compareToBaseline(
      stats([model("m", 1)], [kase("c", "m", np, ne)]),
      baseline(
        [{ model: "m", passRate: 1 }],
        [{ caseId: "c", model: "m", passed: bp, executed: be }],
      ),
      1, // tolerancia total: solo cuenta el caso
    );
    expect(cmp.broken.length > 0).toBe(broken);
    expect(cmp.regression).toBe(broken);
  });

  it("detalla el caso roto", () => {
    const cmp = compareToBaseline(
      stats([model("m", 0.5)], [kase("reset", "m", 0, 2)]),
      baseline(
        [{ model: "m", passRate: 0.5 }],
        [{ caseId: "reset", model: "m", passed: 2, executed: 2 }],
      ),
      0.05,
    );
    expect(cmp.broken).toEqual([
      {
        caseId: "reset",
        model: "m",
        baseline: { passed: 2, executed: 2 },
        current: { passed: 0, executed: 2 },
      },
    ]);
  });

  it("un caso nuevo no es regresión", () => {
    const cmp = compareToBaseline(
      stats([model("m", 0)], [kase("nuevo", "m", 0, 2)]),
      baseline([{ model: "m", passRate: 0 }]),
      0.05,
    );
    expect(cmp.regression).toBe(false);
  });
});

describe("toBaseline", () => {
  it("guarda solo tasas por modelo y por caso; omite modelos sin trials", () => {
    const b = toBaseline(
      "Tickets",
      stats([model("a", 0.75, 3, 4), model("b", null)], [kase("c", "a", 3, 4)]),
      { savedAt: "2026-12-01T10:00:00.000Z", promptcheckVersion: "0.2.0" },
    );
    expect(b).toEqual({
      formatVersion: 1,
      suite: "Tickets",
      savedAt: "2026-12-01T10:00:00.000Z",
      promptcheckVersion: "0.2.0",
      models: [{ model: "a", passRate: 0.75, executed: 4, passed: 3 }],
      cases: [{ caseId: "c", model: "a", executed: 4, passed: 3 }],
    });
  });
});

describe("parseBaseline", () => {
  it("ida y vuelta", () => {
    const b = baseline([{ model: "m", passRate: 0.5 }]);
    expect(parseBaseline(serializeBaseline(b), "b.json")).toEqual(b);
  });

  it.each([
    ["no es JSON", "{", "b.json: no es JSON válido"],
    ["otra versión", '{"formatVersion": 2}', "b.json: no es un baseline válido en formatVersion"],
    [
      "tasa fuera de rango",
      serializeBaseline(baseline([{ model: "m", passRate: 1.5 }])),
      "b.json: no es un baseline válido en models.0.passRate",
    ],
  ])("rechaza %s", (_name, raw, message) => {
    expect(() => parseBaseline(raw, "b.json")).toThrow(BaselineFormatError);
    expect(() => parseBaseline(raw, "b.json")).toThrow(message);
  });
});
