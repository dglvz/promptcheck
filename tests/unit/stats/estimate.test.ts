import { describe, expect, it } from "vitest";
import type { Assertion } from "../../../src/config/schema.js";
import type { Trial } from "../../../src/planner/plan.js";
import { requestRange, summarizeEstimate } from "../../../src/stats/estimate.js";
import type { TrialEstimate } from "../../../src/stats/estimate.js";

const trial = (
  modelId: string,
  n: number,
  maxTokens = 1_000,
  label = modelId,
  assertions: Assertion[] = [],
): Trial => ({
  id: `c/${label}/${n}`,
  caseId: "c",
  model: { id: modelId },
  modelLabel: label,
  trial: n,
  request: { model: modelId, user: "u", maxTokens },
  assertions,
});

const est = (t: Trial, inputTokens: number | null): TrialEstimate => ({
  trial: t,
  cached: inputTokens === null,
  inputTokens,
});

describe("requestRange", () => {
  it.each([
    // Opus 5.5: entrada $4, salida $20 por MTok.
    ["claude-opus-5-5", 1_000, 500, { minUsd: 0.004, maxUsd: 0.014 }],
    // Haiku 5.5 por encima de 100.000 tokens: entrada $0,50, salida $2,50.
    ["claude-haiku-5-5", 200_000, 1_000, { minUsd: 0.1, maxUsd: 0.1025 }],
  ])("%s, %i de entrada y %i de max_tokens", (model, input, max, expected) => {
    const r = requestRange(model, input, max);
    expect(r?.minUsd).toBeCloseTo(expected.minUsd, 10);
    expect(r?.maxUsd).toBeCloseTo(expected.maxUsd, 10);
  });

  it("sin precio, null", () => {
    expect(requestRange("sin-precio", 1, 1)).toBeNull();
  });
});

describe("summarizeEstimate", () => {
  it("suma por modelo, separa los que están en caché y cuenta las llamadas al juez", () => {
    const judged: Assertion[] = [{ type: "llm_judge", rubric: "r", threshold: 0.7, weight: 1 }];
    const s = summarizeEstimate([
      est(trial("claude-opus-5-5", 1, 500, "claude-opus-5-5@low", judged), 1_000),
      est(trial("claude-opus-5-5", 2, 500, "claude-opus-5-5@low", judged), 1_000),
      est(trial("claude-opus-5-5", 3, 500, "claude-opus-5-5@low", judged), null),
      est(trial("claude-haiku-5-5", 1, 1_000), 10_000),
    ]);
    expect(s.models.map((m) => [m.model, m.trials, m.cached, m.inputTokens])).toEqual([
      ["claude-opus-5-5@low", 3, 1, 2_000],
      ["claude-haiku-5-5", 1, 0, 10_000],
    ]);
    expect(s.models[0]?.minUsd).toBeCloseTo(0.008, 10);
    expect(s.models[0]?.maxUsd).toBeCloseTo(0.028, 10);
    expect(s.minUsd).toBeCloseTo(0.008 + 0.001, 10);
    expect(s.maxUsd).toBeCloseTo(0.028 + 0.0015, 10);
    expect(s.judgeCalls).toBe(3);
  });

  it("un modelo sin precio deja desconocido su costo y el total", () => {
    const s = summarizeEstimate([
      est(trial("sin-precio", 1), 100),
      est(trial("claude-haiku-5-5", 1), 100),
    ]);
    expect(s.models[0]).toMatchObject({ minUsd: null, maxUsd: null });
    expect(s.models[1]?.minUsd).not.toBeNull();
    expect(s.minUsd).toBeNull();
    expect(s.maxUsd).toBeNull();
  });

  it("si todo está en caché, cuesta 0", () => {
    const s = summarizeEstimate([est(trial("claude-haiku-5-5", 1), null)]);
    expect(s).toMatchObject({ minUsd: 0, maxUsd: 0, judgeCalls: 0 });
  });
});
