import Table from "cli-table3";
import pc from "picocolors";
import { Document, LineCounter, isNode, isPair, isScalar, parseDocument } from "yaml";
import { spanishErrors } from "../config/schema.js";
import { AGREEMENT_TARGET, CalibrationFile } from "../stats/calibration.js";
import type { CalibrationStats } from "../stats/calibration.js";
import { formatPercent } from "./terminal.js";

/**
 * Archivo de calibración (`calibration.yaml`) y su reporte en la terminal (sección 11).
 *
 * Lo edita una persona, así que se escribe con comentarios que explican qué hacer y se lee
 * validando con zod, con la línea del problema. Los veredictos del juez van al final, en una
 * sección aparte, para etiquetar las respuestas sin verlos.
 */

const HEADER = `Calibración del juez de promptcheck.

Para cada ítem, lee la rúbrica, la entrada y la respuesta, y completa \`human:\` con
pass o fail según tu propio criterio. Puedes agregar \`note:\` para explicar un caso.
Los ítems que dejes vacíos no se cuentan.

No mires la sección \`judge\` del final hasta terminar: es el veredicto del juez y
conocerlo sesga la etiqueta. El system prompt está en la suite.

Cuando termines: promptcheck calibrate compare <este archivo>`;

export function serializeCalibration(file: CalibrationFile): string {
  const doc = new Document(file);
  doc.commentBefore = HEADER.split("\n")
    .map((l) => (l === "" ? "" : ` ${l}`))
    .join("\n");

  const root = doc.contents;
  if (root !== null && "items" in root) {
    for (const pair of root.items) {
      if (!isPair(pair) || !isScalar(pair.key)) continue;
      if (pair.key.value === "judge") {
        pair.key.commentBefore = " ── Veredictos del juez: no los mires antes de etiquetar ──";
        pair.key.spaceBefore = true;
      }
      if (pair.key.value === "items") pair.key.spaceBefore = true;
    }
  }
  const items = doc.getIn(["items"], true);
  if (isNode(items) && "items" in items) {
    for (const item of items.items) {
      if (!isNode(item) || !("items" in item)) continue;
      for (const field of item.items) {
        if (isPair(field) && isScalar(field.key) && field.key.value === "human") {
          if (isScalar(field.value)) field.value.comment = " pass o fail";
        }
      }
    }
  }
  return doc.toString({ nullStr: "", lineWidth: 0 });
}

export class CalibrationFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CalibrationFormatError";
  }
}

/** Lee y valida un archivo de calibración. Lanza `CalibrationFormatError` con la línea. */
export function parseCalibration(raw: string, file: string): CalibrationFile {
  const lines = new LineCounter();
  const doc = parseDocument(raw, { lineCounter: lines, prettyErrors: false, uniqueKeys: true });
  const first = doc.errors[0];
  if (first !== undefined) {
    const { line } = lines.linePos(first.pos[0]);
    throw new CalibrationFormatError(
      `${file}:${String(line)}: YAML inválido: ${first.message.split("\n")[0] ?? first.message}`,
    );
  }

  const parsed = CalibrationFile.safeParse(doc.toJS(), { error: spanishErrors });
  if (parsed.success) return parsed.data;

  const issue = parsed.error.issues[0];
  const path = (issue?.path ?? []).filter((p) => typeof p !== "symbol");
  // Línea del campo, o del ancestro más cercano que exista (un campo faltante no tiene línea).
  let where = "";
  for (let depth = path.length; depth >= 0; depth--) {
    const node: unknown = depth === 0 ? doc.contents : doc.getIn(path.slice(0, depth), true);
    const offset = isNode(node) ? node.range?.[0] : undefined;
    if (offset !== undefined) {
      where = `:${String(lines.linePos(offset).line)}`;
      break;
    }
  }
  const field = path.length === 0 ? "" : ` (${path.join(".")})`;
  throw new CalibrationFormatError(
    `${file}${where}: archivo de calibración inválido${field}: ${issue?.message ?? "formato inválido"}`,
  );
}

const decimal = new Intl.NumberFormat("es-ES", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export interface CalibrationRenderOptions {
  color: boolean;
  suite: string;
}

export function renderCalibrationReport(
  stats: CalibrationStats,
  options: CalibrationRenderOptions,
): string {
  const c = pc.createColors(options.color);
  const lines = [c.bold(`Calibración del juez: ${options.suite}`)];
  const pending =
    stats.unlabeled > 0 ? ` (${String(stats.unlabeled)} sin etiquetar, no se cuentan)` : "";
  lines.push(`Etiquetas: ${String(stats.labeled)}${pending}`);
  if (stats.agreement === null) return lines.join("\n");

  const table = new Table({
    head: ["", "Persona: pass", "Persona: fail"],
    style: { head: [], border: [] },
  });
  table.push(
    ["Juez: pass", String(stats.bothPass), `${String(stats.falsePositives)} (falsos positivos)`],
    ["Juez: fail", `${String(stats.falseNegatives)} (falsos negativos)`, String(stats.bothFail)],
  );
  lines.push(table.toString());

  const agreement = `Concordancia: ${formatPercent(stats.agreement)}`;
  lines.push(stats.trustworthy === true ? c.green(`${agreement} ✔`) : c.red(`${agreement} ✘`));
  lines.push(
    stats.kappa === null
      ? c.dim("Kappa de Cohen: no se puede calcular (los dos dieron siempre el mismo veredicto)")
      : `Kappa de Cohen: ${decimal.format(stats.kappa)}`,
  );

  if (stats.disagreements.length > 0) {
    lines.push("", c.bold("Desacuerdos:"));
    for (const d of stats.disagreements) {
      const judge = `juez ${d.judge.pass ? "pass" : "fail"} (${decimal.format(d.judge.score)})`;
      lines.push(`  ✘ ${d.id}: persona ${d.human}, ${judge}`);
      lines.push(c.dim(`      juez: ${d.judge.reason}`));
      if (d.note !== undefined) lines.push(c.dim(`      nota: ${d.note}`));
    }
  }

  lines.push("");
  if (stats.trustworthy === true) {
    lines.push(
      c.green(
        `✔ El juez coincide con tus etiquetas (al menos ${formatPercent(AGREEMENT_TARGET)}).`,
      ),
    );
  } else {
    const lenient = stats.falsePositives > stats.falseNegatives;
    const strict = stats.falseNegatives > stats.falsePositives;
    const hint = lenient
      ? " El juez aprueba de más: haz la rúbrica más exigente o más concreta."
      : strict
        ? " El juez reprueba de más: aclara en la rúbrica qué es suficiente para aprobar."
        : "";
    lines.push(
      c.red(
        `✘ Concordancia menor que ${formatPercent(AGREEMENT_TARGET)}: revisa la rúbrica antes de ` +
          `confiar en esta suite.${hint}`,
      ),
    );
  }
  if (stats.labeled < 20) {
    lines.push(
      c.yellow(
        `⚠ Con ${String(stats.labeled)} etiquetas la medida es poco precisa; se recomiendan entre 20 y 30.`,
      ),
    );
  }
  return lines.join("\n");
}
