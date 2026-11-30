import { describe, expect, it } from "vitest";
import { costOf, priceFor, promptTokens, sumCosts } from "../../../src/pricing/cost.js";
import { PRICES, PRICES_UPDATED } from "../../../src/pricing/prices.js";
import type { Usage } from "../../../src/providers/provider.js";

const usage = (u: Partial<Usage>): Usage => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  ...u,
});

describe("tabla de precios", () => {
  it("tiene fecha de actualización", () => {
    expect(PRICES_UPDATED).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  // La escritura de 5 minutos es siempre 1.25× la entrada: detecta un valor mal copiado.
  it.each(Object.entries(PRICES))("%s: escritura de caché = 1.25 × entrada", (_model, p) => {
    expect(p.cacheWrite).toBeCloseTo(p.input * 1.25, 10);
    if (p.longPrompt) {
      expect(p.longPrompt.rates.cacheWrite).toBeCloseTo(p.longPrompt.rates.input * 1.25, 10);
    }
  });

  it.each([
    ["claude-opus-5-5", 4, 20, 0.2],
    ["claude-sonnet-5-5", 2, 10, 0.1],
    ["claude-haiku-5-5", 0.1, 0.5, 0.01],
  ])("%s: entrada %f, salida %f, lectura %f", (model, input, output, cacheRead) => {
    expect(PRICES[model]).toMatchObject({ input, output, cacheRead });
  });
});

describe("priceFor", () => {
  it("busca por id exacto", () => {
    expect(priceFor("claude-opus-5-5")?.input).toBe(4);
    expect(priceFor("claude-opus-5-5-20260401")).toBeUndefined();
    expect(priceFor("toString")).toBeUndefined();
  });
});

describe("costOf", () => {
  it.each([
    // Ejemplo de la documentación: 10.000 sin caché + 40.000 leídos de caché + 15.000 de salida.
    ["claude-opus-5-5", usage({ input: 10_000, cacheRead: 40_000, output: 15_000 }), 0.348],
    ["claude-opus-5-5", usage({ cacheWrite: 1_000_000 }), 5],
    ["claude-sonnet-5-5", usage({ input: 1_000_000, output: 1_000_000 }), 12],
    ["claude-haiku-5-5", usage({ input: 100_000, output: 1_000 }), 0.0105],
  ])("%s %j → US$%f", (model, u, expected) => {
    expect(costOf(model, u)).toBeCloseTo(expected, 10);
  });

  it("Haiku 5.5 pasa al tramo de prompt largo por encima de 100.000 tokens", () => {
    const long = usage({ input: 100_001, output: 1_000 });
    expect(costOf("claude-haiku-5-5", long)).toBeCloseTo((100_001 * 0.5 + 1_000 * 2.5) / 1e6, 10);
  });

  it("el largo del prompt cuenta también las lecturas y escrituras de caché", () => {
    const u = usage({ input: 1_000, cacheRead: 99_000, cacheWrite: 1, output: 0 });
    expect(promptTokens(u)).toBe(100_001);
    expect(costOf("claude-haiku-5-5", u)).toBeCloseTo(
      (1_000 * 0.5 + 99_000 * 0.05 + 1 * 0.625) / 1e6,
      10,
    );
  });

  it("un modelo sin precio da null, nunca 0", () => {
    expect(costOf("claude-desconocido", usage({ input: 10 }))).toBeNull();
    expect(costOf("claude-desconocido", usage({}))).toBeNull();
  });

  it("acepta otra tabla", () => {
    const table = { m: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.25 } };
    expect(costOf("m", usage({ input: 1_000_000, output: 1_000_000 }), table)).toBe(3);
  });
});

describe("sumCosts", () => {
  it.each([
    [[], 0],
    [[0.1, 0.2], 0.30000000000000004],
    [[0.1, null], null],
  ])("%j → %s", (costs, total) => {
    expect(sumCosts(costs)).toBe(total);
  });
});
