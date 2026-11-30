import { describe, expect, it } from "vitest";
import { Suite } from "../../../src/config/schema.js";
import { FakeProvider, failure, refusal } from "../../../src/providers/fake.js";
import {
  RUN_FORMAT_VERSION,
  ReportFormatError,
  parseRunReport,
  serializeRunReport,
} from "../../../src/report/json.js";
import type { RunReport } from "../../../src/report/json.js";
import { evaluateSuite } from "../../../src/runner/evaluate.js";

const suite = Suite.parse({
  name: "Tickets",
  models: [{ id: "claude-haiku-5-5", effort: "low" }, "claude-futuro-9"],
  defaults: { trials: 2 },
  judge: { model: "claude-opus-5-5" },
  prompt: { system: "Clasifica.", user: "Ticket: {{texto}}" },
  cases: [
    {
      id: "reset",
      vars: { texto: "no llega el correo" },
      expect: [
        { type: "json_path_equals", path: "categoria", value: null },
        { type: "llm_judge", rubric: "Es la categoría correcta." },
      ],
    },
  ],
});

/** Una corrida real con FakeProvider: respuestas, rechazo, error y juez. */
async function sampleReport(): Promise<RunReport> {
  const model = new FakeProvider({ default: '{"categoria":null}' }).when(
    { model: "claude-futuro-9" },
    refusal("cyber"),
    failure("overloaded"),
  );
  const judge = new FakeProvider({
    default: JSON.stringify({ reasoning: "ok", score: 0.9, pass: true }),
  });
  const result = await evaluateSuite(suite, "evals/tickets.yaml", {
    provider: model,
    judgeProvider: judge,
  });
  return {
    formatVersion: RUN_FORMAT_VERSION,
    tool: { name: "promptcheck", version: "0.2.0" },
    startedAt: "2026-12-01T10:00:00.000Z",
    finishedAt: "2026-12-01T10:00:05.000Z",
    pricesUpdated: "2026-11-30",
    options: { trials: 2, cache: true },
    exitCode: 1,
    suites: [result],
  };
}

describe("reporte JSON", () => {
  it("ida y vuelta: lo que se escribe se lee igual", async () => {
    const report = await sampleReport();
    const parsed = parseRunReport(serializeRunReport(report), "run.json");
    expect(parsed).toEqual(report);
  });

  it("guarda la entrada, las aserciones, la respuesta completa y el detalle de cada trial", async () => {
    const report = await sampleReport();
    const [first, , refused, failed] = report.suites[0]?.results ?? [];
    expect(first).toMatchObject({
      id: "reset/claude-haiku-5-5@low/1",
      model: "claude-haiku-5-5@low",
      input: { system: "Clasifica.", user: "Ticket: no llega el correo" },
      completion: { text: '{"categoria":null}' },
      cached: false,
    });
    expect(first?.assertions.map((a) => a.type)).toEqual(["json_path_equals", "llm_judge"]);
    expect(first?.grades[1]?.judge?.model).toBe("claude-opus-5-5");
    expect(refused?.completion?.refusalCategory).toBe("cyber");
    expect(refused?.costUsd).toBeNull();
    expect(failed).toMatchObject({ status: "error", error: { kind: "overloaded" } });
  });

  it("termina en salto de línea y está indentado", async () => {
    const text = serializeRunReport(await sampleReport());
    expect(text.endsWith("}\n")).toBe(true);
    expect(text).toContain('\n  "formatVersion": 1,');
  });

  it.each([
    ["no es JSON", "{", "run.json: no es JSON válido"],
    ["otra versión", '{"formatVersion": 2}', "run.json: formatVersion 2 no es compatible"],
    ["sin versión", "{}", "run.json: formatVersion ausente no es compatible"],
    ["un arreglo", "[]", "run.json: formatVersion ausente no es compatible"],
  ])("rechaza %s", (_name, raw, message) => {
    expect(() => parseRunReport(raw, "run.json")).toThrow(ReportFormatError);
    expect(() => parseRunReport(raw, "run.json")).toThrow(message);
  });

  it("indica dónde está el problema si la forma no es la esperada", async () => {
    const report = await sampleReport();
    const broken = JSON.parse(serializeRunReport(report)) as {
      suites: { results: { cached: unknown }[] }[];
    };
    const trial = broken.suites[0]?.results[0];
    if (trial) trial.cached = "sí";
    expect(() => parseRunReport(JSON.stringify(broken), "run.json")).toThrow(
      "run.json: el reporte no tiene la forma esperada en suites.0.results.0.cached",
    );
  });
});
