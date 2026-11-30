import Table from "cli-table3";
import pc from "picocolors";
import type { BaselineComparison, BrokenCase } from "../stats/baseline.js";
import { formatPercent } from "./terminal.js";

/** Comparación con el baseline en la terminal (modo `--ci`). */

const pts = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 1 });

/** Diferencia de tasas en puntos porcentuales: `+5 pts`, `−25 pts`, `0 pts`. */
export function formatDelta(delta: number): string {
  const value = Math.round(delta * 1000) / 10;
  if (value === 0) return "0 pts";
  return `${value > 0 ? "+" : "−"}${pts.format(Math.abs(value))} pts`;
}

export const formatBroken = (b: BrokenCase): string =>
  `${b.caseId} · ${b.model} (${String(b.baseline.passed)}/${String(b.baseline.executed)} → ` +
  `${String(b.current.passed)}/${String(b.current.executed)})`;

export interface BaselineRenderOptions {
  color: boolean;
  /** Ruta del baseline, para decir dónde falta. */
  file: string;
}

export function renderBaselineComparison(
  comparison: BaselineComparison | null,
  options: BaselineRenderOptions,
): string {
  const c = pc.createColors(options.color);
  if (comparison === null) {
    return c.yellow(
      `⚠ Sin baseline (${options.file}): no se compara. Guárdalo con \`promptcheck baseline save\`.`,
    );
  }

  const lines = [
    c.bold(
      `Comparación con el baseline del ${comparison.savedAt} ` +
        `(caída máxima ${formatPercent(comparison.maxRegression)}):`,
    ),
  ];
  const table = new Table({
    head: ["Modelo", "Baseline", "Ahora", "Diferencia"],
    style: { head: [], border: [] },
  });
  for (const m of comparison.models) {
    const delta =
      m.delta === null
        ? c.dim(m.baseline === null ? "nuevo" : "—")
        : m.regressed
          ? c.red(`${formatDelta(m.delta)} ✘`)
          : formatDelta(m.delta);
    table.push([
      m.model,
      m.baseline === null ? "—" : formatPercent(m.baseline),
      m.current === null ? "—" : formatPercent(m.current),
      delta,
    ]);
  }
  lines.push(table.toString());

  if (comparison.broken.length > 0) {
    lines.push(c.red("Casos que dejaron de aprobar:"));
    for (const b of comparison.broken) lines.push(`  ${c.red("✘")} ${formatBroken(b)}`);
  }
  lines.push(
    comparison.regression
      ? c.red("✘ Regresión contra el baseline")
      : c.green("✔ Sin regresiones contra el baseline"),
  );
  return lines.join("\n");
}
