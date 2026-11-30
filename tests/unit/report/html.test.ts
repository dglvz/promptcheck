import { describe, expect, it } from "vitest";
import { Assertion } from "../../../src/config/schema.js";
import { describeAssertion, escapeHtml, renderHtmlReport } from "../../../src/report/html.js";
import { RUN_FORMAT_VERSION } from "../../../src/report/json.js";
import type { RunReport } from "../../../src/report/json.js";
import type { SuiteResult, TrialResult } from "../../../src/runner/evaluate.js";

const completion = (text: string) => ({
  text,
  stopReason: "end_turn",
  model: "m",
  latencyMs: 640,
  usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0 },
});

function trial(
  caseId: string,
  model: string,
  n: number,
  pass: boolean,
  extra: Partial<TrialResult> = {},
): TrialResult {
  return {
    id: `${caseId}/${model}/${String(n)}`,
    caseId,
    model,
    trial: n,
    status: "completed",
    input: { system: "Eres un clasificador.", user: `Ticket ${caseId}` },
    assertions: [Assertion.parse({ type: "contains", value: "cuenta" })],
    completion: completion(pass ? "cuenta" : "otro"),
    grades: [
      { pass, score: pass ? 1 : 0, reason: pass ? 'contiene "cuenta"' : 'no contiene "cuenta"' },
    ],
    pass,
    score: pass ? 1 : 0,
    costUsd: 0.0012,
    cached: false,
    ...extra,
  };
}

const suiteResult = (results: TrialResult[], extra: Partial<SuiteResult> = {}): SuiteResult => ({
  name: "Tickets",
  file: "evals/tickets.yaml",
  thresholds: { pass_rate: 0.9, max_regression: 0.05 },
  cacheSystem: false,
  maxTokens: 1024,
  results,
  ...extra,
});

const report = (suites: SuiteResult[], exitCode = 1): RunReport => ({
  formatVersion: RUN_FORMAT_VERSION,
  tool: { name: "promptcheck", version: "0.2.0" },
  startedAt: "2026-12-01T10:00:00.000Z",
  finishedAt: "2026-12-01T10:00:05.000Z",
  pricesUpdated: "2026-11-30",
  options: { cache: true },
  exitCode,
  suites,
});

describe("escapeHtml", () => {
  it.each([
    ["<script>alert(1)</script>", "&lt;script&gt;alert(1)&lt;/script&gt;"],
    [`"a" & 'b'`, "&quot;a&quot; &amp; &#39;b&#39;"],
    ["texto normal", "texto normal"],
  ])("%s", (text, escaped) => {
    expect(escapeHtml(text)).toBe(escaped);
  });
});

describe("describeAssertion", () => {
  it.each([
    [{ type: "equals", value: "sí" }, 'igual a "sí"'],
    [
      { type: "contains", value: ["a", "b"], case_insensitive: true },
      '["a","b"] (sin distinguir mayúsculas)',
    ],
    [{ type: "not_contains", value: "x" }, '"x"'],
    [{ type: "regex", pattern: "^\\d+$", flags: "m" }, "/^\\d+$/m"],
    [{ type: "max_length", chars: 280 }, "≤ 280 caracteres"],
    [{ type: "max_length", words: 50 }, "≤ 50 palabras"],
    [{ type: "json_valid" }, "JSON válido"],
    [{ type: "json_schema", schema: { type: "object" } }, "cumple el esquema"],
    [{ type: "json_path_equals", path: "a.b", value: 3 }, "a.b = 3"],
    [{ type: "latency_below", ms: 2000 }, "< 2000 ms"],
    [{ type: "cost_below", usd: 0.01 }, "< US$0.01"],
    [{ type: "llm_judge", rubric: "Es breve." }, "rúbrica (umbral 0.7): Es breve."],
  ])("%j → %s", (input, text) => {
    expect(describeAssertion(Assertion.parse(input))).toBe(text);
  });
});

describe("renderHtmlReport", () => {
  const sample = () =>
    report([
      suiteResult([
        trial("reset", "claude-opus-5-5", 1, true),
        trial("reset", "claude-haiku-5-5", 1, true),
        trial("reset", "claude-haiku-5-5", 2, false, { cached: true }),
        trial("app", "claude-opus-5-5", 1, false, {
          completion: completion("<script>alert('x')</script><b>hola</b>"),
        }),
        trial("app", "claude-haiku-5-5", 1, false, {
          status: "error",
          completion: null,
          grades: [],
          error: { kind: "overloaded", message: "la API está sobrecargada", fatal: false },
        }),
      ]),
    ]);

  it("es un documento autocontenido, sin recursos externos", () => {
    const html = renderHtmlReport(sample());
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain('<html lang="es">');
    expect(html).not.toMatch(/<link\b|\bsrc=|https?:\/\//);
  });

  it("escapa la respuesta del modelo: nunca inserta su HTML", () => {
    const html = renderHtmlReport(sample());
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<b>hola</b>");
    expect(html).toContain(
      "&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;&lt;b&gt;hola&lt;/b&gt;",
    );
  });

  it("muestra el veredicto, el resumen por modelo y la matriz caso × modelo", () => {
    const html = renderHtmlReport(sample());
    expect(html).toContain("Alguna suite no aprobó (código de salida 1)");
    expect(html).toContain(
      "✘ Suite no aprobada: bajo el umbral en claude-opus-5-5, claude-haiku-5-5",
    );
    expect(html).toContain("<th>Caso</th><th>claude-opus-5-5</th><th>claude-haiku-5-5</th>");
    expect(html).toContain('<td class="warn">1/2 ~</td>');
  });

  it("cada trial lleva su estado para los filtros, su entrada, su respuesta y sus aserciones", () => {
    const html = renderHtmlReport(sample());
    expect(html).toContain('data-state="pass" data-flaky="false" data-cached="false"');
    expect(html).toContain('data-state="fail" data-flaky="true" data-cached="true"');
    expect(html).toContain('data-state="error"');
    expect(html).toContain("<pre>Ticket reset</pre>");
    expect(html).toContain(
      "<details><summary>System</summary><pre>Eres un clasificador.</pre></details>",
    );
    expect(html).toContain(
      '<td><code>contains</code></td><td>&quot;cuenta&quot;</td><td class="bad">✘</td>',
    );
    expect(html).toContain("[overloaded] la API está sobrecargada");
    for (const filter of ["all", "failed", "flaky", "error", "pass", "skipped", "cached"]) {
      expect(html).toContain(`data-filter="${filter}"`);
    }
  });

  it("muestra los datos del juez y los motivos de una corrida detenida", () => {
    const judged = trial("a", "m", 1, true, {
      assertions: [Assertion.parse({ type: "llm_judge", rubric: "Es breve." })],
      grades: [
        {
          pass: true,
          score: 0.9,
          reason: "juez: 0.90 ≥ 0.7 — bien",
          costUsd: 0.004,
          judge: {
            model: "claude-opus-5-5",
            latencyMs: 1,
            usage: { input: 1000, output: 80, cacheRead: 0, cacheWrite: 0 },
          },
        },
      ],
    });
    const html = renderHtmlReport(
      report(
        [
          suiteResult(
            [
              judged,
              trial("b", "m", 1, false, {
                status: "skipped",
                completion: null,
                grades: [],
                skipReason: "budget",
              }),
            ],
            {
              budgetStopped: { limitUsd: 0.5, spentUsd: 0.51 },
            },
          ),
        ],
        3,
      ),
    );
    expect(html).toContain("Tope de gasto alcanzado (código de salida 3)");
    expect(html).toContain(
      "✘ Tope de gasto alcanzado: US$0,51 gastados de US$0,50. Reporte parcial.",
    );
    expect(html).toContain("juez claude-opus-5-5 · 1.000 / 80 tokens · US$0,004");
    expect(html).toContain("omitido (se alcanzó el tope de gasto)");
    expect(html).toContain("rúbrica (umbral 0.7): Es breve.");
  });

  it("una corrida abortada lo dice", () => {
    const html = renderHtmlReport(
      report(
        [
          suiteResult([trial("a", "m", 1, true)], {
            aborted: { kind: "authentication", message: "credenciales inválidas", fatal: true },
          }),
        ],
        4,
      ),
    );
    expect(html).toContain("✘ Corrida detenida: [authentication] credenciales inválidas");
    expect(html).toContain("Error de API no recuperable (código de salida 4)");
  });
});
