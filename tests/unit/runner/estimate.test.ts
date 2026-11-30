import { describe, expect, it } from "vitest";
import { cacheKey } from "../../../src/cache/key.js";
import { MemoryCache } from "../../../src/cache/store.js";
import type { Trial } from "../../../src/planner/plan.js";
import { FakeProvider, estimateTokens } from "../../../src/providers/fake.js";
import { ProviderError } from "../../../src/providers/provider.js";
import { countTrialTokens } from "../../../src/runner/estimate.js";

const trial = (caseId: string, n: number, user = `pregunta ${caseId}`): Trial => ({
  id: `${caseId}/m/${n}`,
  caseId,
  model: { id: "claude-haiku-5-5" },
  modelLabel: "claude-haiku-5-5",
  trial: n,
  request: { model: "claude-haiku-5-5", system: "Eres útil.", user, maxTokens: 100 },
  assertions: [],
});

describe("countTrialTokens", () => {
  it("cuenta una vez cada petición distinta, aunque haya varias repeticiones", async () => {
    const fake = new FakeProvider();
    const plan = [trial("a", 1), trial("a", 2), trial("a", 3), trial("b", 1)];
    const result = await countTrialTokens(plan, { provider: fake });
    expect(fake.counted).toHaveLength(2);
    expect(fake.calls).toHaveLength(0);
    const expected = estimateTokens("Eres útil.") + estimateTokens("pregunta a");
    expect(result.map((r) => r.inputTokens)).toEqual([
      expected,
      expected,
      expected,
      estimateTokens("Eres útil.") + estimateTokens("pregunta b"),
    ]);
  });

  it("no cuenta los trials que ya tienen respuesta en la caché", async () => {
    const cache = new MemoryCache();
    const plan = [trial("a", 1), trial("a", 2)];
    const first = plan[0];
    if (first === undefined) throw new Error("plan vacío");
    await cache.set(cacheKey(first), {
      text: "x",
      stopReason: "end_turn",
      model: "claude-haiku-5-5",
      latencyMs: 1,
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
    });
    const fake = new FakeProvider();
    const result = await countTrialTokens(plan, { provider: fake, cache });
    expect(result.map((r) => [r.cached, r.inputTokens === null])).toEqual([
      [true, true],
      [false, false],
    ]);
    expect(fake.counted).toHaveLength(1);
  });

  it("propaga los errores del proveedor", async () => {
    const failing = new FakeProvider();
    failing.countTokens = () =>
      Promise.reject(new ProviderError("not_found", "modelo no encontrado"));
    await expect(countTrialTokens([trial("a", 1)], { provider: failing })).rejects.toMatchObject({
      kind: "not_found",
    });
  });
});
