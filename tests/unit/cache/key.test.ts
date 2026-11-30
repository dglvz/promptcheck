import { describe, expect, it } from "vitest";
import { cacheKey } from "../../../src/cache/key.js";
import type { CompletionRequest } from "../../../src/providers/provider.js";

const base: CompletionRequest = {
  model: "claude-haiku-5-5",
  system: "Eres un clasificador.",
  user: "Ticket: no me llega el correo",
  maxTokens: 1024,
  effort: "low",
  cacheSystem: true,
};
const key = (request: Partial<CompletionRequest> = {}, trial = 1) =>
  cacheKey({ request: { ...base, ...request }, trial });

describe("cacheKey", () => {
  it("es un SHA-256 en hexadecimal y estable", () => {
    expect(key()).toMatch(/^[0-9a-f]{64}$/);
    expect(key()).toBe(key());
  });

  it.each<[string, Partial<CompletionRequest>]>([
    ["modelo", { model: "claude-opus-5-5" }],
    ["system", { system: "Otro system." }],
    ["user", { user: "Ticket: otro" }],
    ["max_tokens", { maxTokens: 2048 }],
    ["esfuerzo", { effort: "high" }],
  ])("cambia con %s", (_name, change) => {
    expect(key(change)).not.toBe(key());
  });

  it("cambia con el número de trial", () => {
    expect(key({}, 2)).not.toBe(key({}, 1));
  });

  it("distingue un campo ausente de uno vacío", () => {
    const { system: _s, effort: _e, ...bare } = base;
    expect(cacheKey({ request: bare, trial: 1 })).not.toBe(key({ system: "" }));
    expect(cacheKey({ request: bare, trial: 1 })).not.toBe(key());
  });

  it("no depende de cache_system: el prompt caching no cambia la respuesta", () => {
    expect(key({ cacheSystem: false })).toBe(key({ cacheSystem: true }));
  });
});
