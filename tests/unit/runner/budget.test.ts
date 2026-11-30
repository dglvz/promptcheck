import { describe, expect, it } from "vitest";
import type { Trial } from "../../../src/planner/plan.js";
import { FakeProvider } from "../../../src/providers/fake.js";
import { ProviderError } from "../../../src/providers/provider.js";
import { MemoryCache } from "../../../src/cache/store.js";
import { cacheKey } from "../../../src/cache/key.js";
import { Budget, withBudget } from "../../../src/runner/budget.js";
import { runTrials } from "../../../src/runner/run.js";

// Claude Sonnet 5.5: entrada a $2 por MTok, sin tramos → 50.000 tokens de entrada = US$0,10.
const MODEL = "claude-sonnet-5-5";
const pricey = () =>
  new FakeProvider({ default: { text: "ok", usage: { input: 50_000, output: 0 } } });

const trials = (n: number): Trial[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `c${i}/${MODEL}/1`,
    caseId: `c${i}`,
    model: { id: MODEL },
    modelLabel: MODEL,
    trial: 1,
    request: { model: MODEL, user: `pregunta ${i}`, maxTokens: 10 },
    assertions: [],
  }));

describe("Budget", () => {
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])("rechaza un tope de %s", (limit) => {
    expect(() => new Budget(limit)).toThrow(RangeError);
  });

  it("suma el costo real y deja de permitir llamadas al llegar al tope", () => {
    const budget = new Budget(0.25);
    const completion = {
      text: "",
      stopReason: "end_turn",
      model: MODEL,
      latencyMs: 1,
      usage: { input: 50_000, output: 0, cacheRead: 0, cacheWrite: 0 },
    };
    expect(budget.allow()).toBe(true);
    budget.charge(MODEL, completion);
    budget.charge(MODEL, completion);
    expect(budget.spentUsd).toBeCloseTo(0.2, 10);
    expect(budget.reached).toBe(false);
    expect(budget.stoppedSomething).toBe(false);
    budget.charge(MODEL, completion);
    expect(budget.reached).toBe(true);
    expect(budget.allow()).toBe(false);
    expect(budget.stoppedSomething).toBe(true);
  });

  it("no puede cobrar un modelo sin precio", () => {
    const budget = new Budget(1);
    expect(() => {
      budget.charge("sin-precio", {
        text: "",
        stopReason: "end_turn",
        model: "sin-precio",
        latencyMs: 1,
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
      });
    }).toThrow("--max-cost necesita el precio");
  });
});

describe("runTrials con tope de gasto", () => {
  it("deja de lanzar trials al alcanzar el tope y marca el resto como omitidos por gasto", async () => {
    const budget = new Budget(0.25);
    const fake = pricey();
    const { runs, aborted } = await runTrials(trials(5), {
      provider: fake,
      budget,
      concurrency: 1,
    });
    expect(fake.calls).toHaveLength(3);
    expect(runs.map((r) => (r.status === "skipped" ? r.reason : r.status))).toEqual([
      "completed",
      "completed",
      "completed",
      "budget",
      "budget",
    ]);
    expect(budget.spentUsd).toBeCloseTo(0.3, 10);
    expect(budget.stoppedSomething).toBe(true);
    expect(aborted).toBeUndefined();
  });

  it("las respuestas de la caché no gastan y se usan aunque se haya llegado al tope", async () => {
    const cache = new MemoryCache();
    const plan = trials(3);
    const cachedTrial = plan[2];
    if (cachedTrial === undefined) throw new Error("plan vacío");
    await cache.set(cacheKey(cachedTrial), {
      text: "de la caché",
      stopReason: "end_turn",
      model: MODEL,
      latencyMs: 1,
      usage: { input: 5_000_000, output: 0, cacheRead: 0, cacheWrite: 0 },
    });
    const budget = new Budget(0.05);
    const { runs } = await runTrials(plan, { provider: pricey(), budget, cache, concurrency: 1 });
    expect(runs.map((r) => (r.status === "skipped" ? r.reason : r.status))).toEqual([
      "completed",
      "budget",
      "completed",
    ]);
    expect(budget.spentUsd).toBeCloseTo(0.1, 10);
  });

  it("sin llegar al tope, no omite nada", async () => {
    const budget = new Budget(10);
    const { runs } = await runTrials(trials(3), { provider: pricey(), budget });
    expect(runs.every((r) => r.status === "completed")).toBe(true);
    expect(budget.stoppedSomething).toBe(false);
  });
});

describe("withBudget", () => {
  it("cobra cada llamada y rechaza las nuevas al llegar al tope", async () => {
    const budget = new Budget(0.15);
    const provider = withBudget(pricey(), budget);
    const req = { model: MODEL, user: "x", maxTokens: 10 };
    await provider.complete(req);
    await provider.complete(req);
    const third = provider.complete(req);
    await expect(third).rejects.toBeInstanceOf(ProviderError);
    await expect(third).rejects.toMatchObject({ kind: "budget", fatal: false });
    expect(budget.stoppedSomething).toBe(true);
    expect(await provider.countTokens(req)).toBeGreaterThan(0);
  });
});
