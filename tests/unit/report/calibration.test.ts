import { describe, expect, it } from "vitest";
import {
  CalibrationFormatError,
  parseCalibration,
  renderCalibrationReport,
  serializeCalibration,
} from "../../../src/report/calibration.js";
import { compareCalibration, toCalibrationFile } from "../../../src/stats/calibration.js";
import type { CalibrationFile, CalibrationStats } from "../../../src/stats/calibration.js";

const calibration = (): CalibrationFile =>
  toCalibrationFile(
    [
      {
        id: "ana/claude-haiku-5-5/1#1",
        caseId: "ana",
        model: "claude-haiku-5-5",
        rubric: "Saluda a Ana por su nombre.\nSin emojis.",
        input: "Saluda a Ana",
        response: 'Hola Ana: "bienvenida"\n  # no es un comentario',
        judge: { pass: true, score: 0.9, reason: "Saluda por el nombre." },
      },
      {
        id: "luis/claude-haiku-5-5/1#1",
        caseId: "luis",
        model: "claude-haiku-5-5",
        rubric: "Saluda a Luis por su nombre.",
        input: "Saluda a Luis",
        response: "Hola",
        judge: { pass: false, score: 0.2, reason: "No dice el nombre." },
      },
    ],
    {
      suite: "Saludos",
      file: "evals/saludos.yaml",
      source: ".promptcheck/last-run/run.json",
      exportedAt: "2026-12-01T10:00:00.000Z",
    },
  );

describe("serializeCalibration / parseCalibration", () => {
  it("escribe el archivo con instrucciones y human vacío, y lo vuelve a leer igual", () => {
    const text = serializeCalibration(calibration());
    expect(text).toMatchSnapshot();
    expect(parseCalibration(text, "calibration.yaml")).toEqual(calibration());
  });

  it("deja los veredictos del juez después de todos los ítems", () => {
    const text = serializeCalibration(calibration());
    const lastItem = text.lastIndexOf("human:");
    expect(text.indexOf("judge:")).toBeGreaterThan(lastItem);
    expect(text.indexOf("Saluda por el nombre.")).toBeGreaterThan(lastItem);
  });

  it("lee las etiquetas y notas que agrega la persona", () => {
    const text = serializeCalibration(calibration())
      .replace("human: # pass o fail", "human: fail\n    note: no debía usar comillas")
      .replace("human: # pass o fail", "human: fail");
    const parsed = parseCalibration(text, "calibration.yaml");
    expect(parsed.items.map((i) => i.human)).toEqual(["fail", "fail"]);
    expect(parsed.items[0]?.note).toBe("no debía usar comillas");
  });

  it.each([
    ["formatVersion: 1\nitems: [\n", /^c\.yaml:\d+: YAML inválido/],
    ["- 1\n", /^c\.yaml:1: archivo de calibración inválido: /],
  ])("rechaza YAML inválido: %j", (text, message) => {
    expect(() => parseCalibration(text, "c.yaml")).toThrow(message);
  });

  it("dice la línea y el campo de una etiqueta inválida", () => {
    const text = serializeCalibration(calibration()).replace(
      "human: # pass o fail",
      "human: quizás",
    );
    const line = text.split("\n").findIndex((l) => l.includes("human: quizás")) + 1;
    expect(() => parseCalibration(text, "c.yaml")).toThrow(
      new CalibrationFormatError(
        `c.yaml:${String(line)}: archivo de calibración inválido (items.0.human): ` +
          "debe ser pass o fail (o quedar vacío)",
      ),
    );
  });

  it("rechaza un ítem sin veredicto del juez o con id repetido", () => {
    const missing = calibration();
    missing.judge = {};
    expect(() => parseCalibration(serializeCalibration(missing), "c.yaml")).toThrow(
      /\(items\.0\.id\): no tiene veredicto del juez/,
    );
    const repeated = calibration();
    const first = repeated.items[0];
    if (first !== undefined) repeated.items.push(first);
    expect(() => parseCalibration(serializeCalibration(repeated), "c.yaml")).toThrow(
      /\(items\.2\.id\): id repetido/,
    );
  });
});

describe("renderCalibrationReport", () => {
  const stats = (over: Partial<CalibrationStats>): CalibrationStats => ({
    ...compareCalibration(calibration()),
    ...over,
  });

  it("muestra la tabla, la concordancia, kappa y los desacuerdos", () => {
    const labeled = calibration();
    const [ana, luis] = labeled.items;
    if (ana === undefined || luis === undefined) throw new Error("faltan ítems");
    ana.human = "fail";
    ana.note = "no debía usar comillas";
    luis.human = "fail";
    expect(
      renderCalibrationReport(compareCalibration(labeled), { color: false, suite: "Saludos" }),
    ).toMatchSnapshot();
  });

  it("recomienda revisar la rúbrica según hacia dónde se equivoca el juez", () => {
    const strict = renderCalibrationReport(
      stats({ labeled: 20, agreement: 0.5, falseNegatives: 10, trustworthy: false }),
      { color: false, suite: "s" },
    );
    expect(strict).toContain("El juez reprueba de más");
    const lenient = renderCalibrationReport(
      stats({ labeled: 20, agreement: 0.5, falsePositives: 10, trustworthy: false }),
      { color: false, suite: "s" },
    );
    expect(lenient).toContain("El juez aprueba de más");
  });

  it("aprueba al juez con 85 % o más y no avisa de pocas etiquetas desde 20", () => {
    const out = renderCalibrationReport(
      stats({ labeled: 20, agreement: 0.9, bothPass: 18, kappa: 0.5, trustworthy: true }),
      { color: false, suite: "s" },
    );
    expect(out).toContain("Concordancia: 90 % ✔");
    expect(out).toContain("Kappa de Cohen: 0,50");
    expect(out).toContain("✔ El juez coincide con tus etiquetas");
    expect(out).not.toContain("poco precisa");
  });
});
