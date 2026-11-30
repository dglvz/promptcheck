import type { SuiteResult } from "../runner/evaluate.js";
import type { SuiteStats } from "../stats/aggregate.js";
import type { BaselineComparison } from "../stats/baseline.js";
import { formatBroken, formatDelta } from "./baseline.js";
import { formatPercent, formatUsd } from "./terminal.js";

/**
 * Resumen en Markdown para `$GITHUB_STEP_SUMMARY` (modo `--ci`, sección 13): por suite, la
 * tabla de modelos con la diferencia contra el baseline y los casos que dejaron de aprobar.
 * Función pura.
 */

export interface SummarySuite {
  suite: SuiteResult;
  stats: SuiteStats;
  /** `null` si la suite no tiene baseline. */
  comparison: BaselineComparison | null;
  /** Ruta del baseline (para decir dónde falta). */
  baselineFile: string;
}

/** Escapa lo que rompería una tabla o el formato de Markdown. */
export const escapeMarkdown = (text: string): string =>
  text.replace(/[\\`*_[\]|<>]/g, (ch) => `\\${ch}`);

function suiteVerdict(s: SummarySuite): string {
  if (s.suite.aborted) {
    return `✘ Corrida detenida: [${s.suite.aborted.kind}] ${escapeMarkdown(s.suite.aborted.message)}`;
  }
  if (s.suite.budgetStopped) return "✘ Tope de gasto alcanzado (reporte parcial)";
  const parts = [s.stats.pass ? "✔ Suite aprobada" : "✘ Suite bajo el umbral"];
  if (s.comparison?.regression === true) parts.push("✘ regresión contra el baseline");
  return parts.join(" · ");
}

function suiteSection(s: SummarySuite): string {
  const lines = [
    `### ${escapeMarkdown(s.suite.name)} (\`${s.suite.file.replaceAll("`", "")}\`)`,
    "",
    suiteVerdict(s),
    "",
    "| Modelo | Aprobación | Baseline | Diferencia | Trials | Costo |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const m of s.stats.models) {
    const cmp = s.comparison?.models.find((x) => x.model === m.model);
    const rate =
      m.passRate === null ? "—" : `${formatPercent(m.passRate)} ${m.meetsThreshold ? "✔" : "✘"}`;
    const baseline =
      cmp?.baseline === null || cmp === undefined ? "—" : formatPercent(cmp.baseline);
    const delta =
      cmp === undefined
        ? "—"
        : cmp.delta === null
          ? cmp.baseline === null
            ? "nuevo"
            : "—"
          : `${formatDelta(cmp.delta)}${cmp.regressed ? " ✘" : ""}`;
    lines.push(
      `| ${escapeMarkdown(m.model)} | ${rate} | ${baseline} | ${delta} | ` +
        `${String(m.passed)}/${String(m.executed)} | ${formatUsd(m.costUsd)} |`,
    );
  }
  const threshold = `Umbral: ${formatPercent(s.suite.thresholds.pass_rate)}`;
  if (s.comparison === null) {
    lines.push("", threshold);
    lines.push("", `Sin baseline (\`${s.baselineFile.replaceAll("`", "")}\`): no se comparó.`);
  } else {
    lines.push(
      "",
      `${threshold} · caída máxima permitida: ${formatPercent(s.comparison.maxRegression)}` +
        ` · baseline del ${s.comparison.savedAt}`,
    );
    if (s.comparison.broken.length > 0) {
      lines.push("", "**Casos que dejaron de aprobar:**", "");
      for (const b of s.comparison.broken) lines.push(`- ${escapeMarkdown(formatBroken(b))}`);
    }
  }
  return lines.join("\n");
}

export function renderGithubSummary(suites: readonly SummarySuite[], exitCode: number): string {
  const ok = exitCode === 0;
  const header = `## promptcheck: ${ok ? "✔ todo aprobado" : "✘ falló"}`;
  return `${[header, ...suites.map(suiteSection)].join("\n\n")}\n`;
}
