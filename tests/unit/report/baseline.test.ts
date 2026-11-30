import { describe, expect, it } from "vitest";
import { formatDelta, renderBaselineComparison } from "../../../src/report/baseline.js";
import { escapeMarkdown, renderGithubSummary } from "../../../src/report/github.js";
import type { SummarySuite } from "../../../src/report/github.js";
import type { SuiteResult, TrialResult } from "../../../src/runner/evaluate.js";
import { aggregate } from "../../../src/stats/aggregate.js";
import { compareToBaseline } from "../../../src/stats/baseline.js";
import type { Baseline } from "../../../src/stats/baseline.js";

const t = (caseId: string, model: string, n: number, pass: boolean): TrialResult => ({
  id: `${caseId}/${model}/${String(n)}`,
  caseId,
  model,
  trial: n,
  status: "completed",
  input: { user: "u" },
  assertions: [],
  completion: {
    text: "x",
    stopReason: "end_turn",
    model,
    latencyMs: 100,
    usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 },
  },
  grades: [],
  pass,
  score: pass ? 1 : 0,
  costUsd: 0.001,
  cached: false,
});

const suite: SuiteResult = {
  name: "Tickets",
  file: "evals/tickets.yaml",
  thresholds: { pass_rate: 0.5, max_regression: 0.05 },
  cacheSystem: false,
  maxTokens: 1024,
  results: [
    t("reset", "claude-haiku-5-5", 1, false),
    t("reset", "claude-haiku-5-5", 2, false),
    t("app", "claude-haiku-5-5", 1, true),
    t("app", "claude-haiku-5-5", 2, true),
    t("reset", "claude-opus-5-5@low", 1, true),
    t("app", "claude-opus-5-5@low", 1, true),
  ],
};

const baseline: Baseline = {
  formatVersion: 1,
  suite: "Tickets",
  savedAt: "2026-11-30T09:00:00.000Z",
  promptcheckVersion: "0.2.0",
  models: [{ model: "claude-haiku-5-5", passRate: 1, executed: 4, passed: 4 }],
  cases: [
    { caseId: "reset", model: "claude-haiku-5-5", executed: 2, passed: 2 },
    { caseId: "app", model: "claude-haiku-5-5", executed: 2, passed: 2 },
  ],
};

const stats = aggregate(suite);
const comparison = compareToBaseline(stats, baseline, 0.05);

describe("formatDelta", () => {
  it.each([
    [0, "0 pts"],
    [0.05, "+5 pts"],
    [-0.25, "−25 pts"],
    [-1 / 3, "−33,3 pts"],
    [0.00001, "0 pts"],
  ])("%f → %s", (delta, text) => {
    expect(formatDelta(delta)).toBe(text);
  });
});

describe("renderBaselineComparison", () => {
  it("tabla de diferencias, casos rotos y veredicto", () => {
    expect(
      renderBaselineComparison(comparison, { color: false, file: "evals/.baseline/tickets.json" }),
    ).toMatchInlineSnapshot(`
        "Comparación con el baseline del 2026-11-30T09:00:00.000Z (caída máxima 5 %):
        ┌─────────────────────┬──────────┬───────┬────────────┐
        │ Modelo              │ Baseline │ Ahora │ Diferencia │
        ├─────────────────────┼──────────┼───────┼────────────┤
        │ claude-haiku-5-5    │ 100 %    │ 50 %  │ −50 pts ✘  │
        ├─────────────────────┼──────────┼───────┼────────────┤
        │ claude-opus-5-5@low │ —        │ 100 % │ nuevo      │
        └─────────────────────┴──────────┴───────┴────────────┘
        Casos que dejaron de aprobar:
          ✘ reset · claude-haiku-5-5 (2/2 → 0/2)
        ✘ Regresión contra el baseline"
      `);
  });

  it("sin baseline, lo dice y dónde guardarlo", () => {
    expect(
      renderBaselineComparison(null, { color: false, file: "evals/.baseline/tickets.json" }),
    ).toBe(
      "⚠ Sin baseline (evals/.baseline/tickets.json): no se compara. Guárdalo con `promptcheck baseline save`.",
    );
  });
});

describe("renderGithubSummary", () => {
  const entry = (cmp: SummarySuite["comparison"]): SummarySuite => ({
    suite,
    stats,
    comparison: cmp,
    baselineFile: "evals/.baseline/tickets.json",
  });

  it("con regresión", () => {
    expect(renderGithubSummary([entry(comparison)], 1)).toMatchInlineSnapshot(`
      "## promptcheck: ✘ falló

      ### Tickets (\`evals/tickets.yaml\`)

      ✔ Suite aprobada · ✘ regresión contra el baseline

      | Modelo | Aprobación | Baseline | Diferencia | Trials | Costo |
      | --- | --- | --- | --- | --- | --- |
      | claude-haiku-5-5 | 50 % ✔ | 100 % | −50 pts ✘ | 2/4 | US$0,004 |
      | claude-opus-5-5@low | 100 % ✔ | — | nuevo | 2/2 | US$0,002 |

      Umbral: 50 % · caída máxima permitida: 5 % · baseline del 2026-11-30T09:00:00.000Z

      **Casos que dejaron de aprobar:**

      - reset · claude-haiku-5-5 (2/2 → 0/2)
      "
    `);
  });

  it("sin baseline", () => {
    expect(renderGithubSummary([entry(null)], 0)).toMatchInlineSnapshot(`
      "## promptcheck: ✔ todo aprobado

      ### Tickets (\`evals/tickets.yaml\`)

      ✔ Suite aprobada

      | Modelo | Aprobación | Baseline | Diferencia | Trials | Costo |
      | --- | --- | --- | --- | --- | --- |
      | claude-haiku-5-5 | 50 % ✔ | — | — | 2/4 | US$0,004 |
      | claude-opus-5-5@low | 100 % ✔ | — | — | 2/2 | US$0,002 |

      Umbral: 50 %

      Sin baseline (\`evals/.baseline/tickets.json\`): no se comparó.
      "
    `);
  });

  it.each([
    ["a|b", "a\\|b"],
    ["`x`", "\\`x\\`"],
    ["<script>", "\\<script\\>"],
    ["normal", "normal"],
  ])("escapeMarkdown(%j) = %j", (text, escaped) => {
    expect(escapeMarkdown(text)).toBe(escaped);
  });
});
