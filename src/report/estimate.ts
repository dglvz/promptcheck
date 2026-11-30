import Table from "cli-table3";
import pc from "picocolors";
import { PRICES_UPDATED } from "../pricing/prices.js";
import type { SuiteEstimate } from "../stats/estimate.js";
import { formatInt, formatUsd } from "./terminal.js";

/** Reporte de `--dry-run`: lo que costaría la corrida, sin generar respuestas. */

export interface EstimateOptions {
  color: boolean;
}

/** `US$0,01 – US$0,25`, o `desconocido` si falta algún precio. */
export const formatRange = (min: number | null, max: number | null): string =>
  min === null || max === null ? "desconocido" : `${formatUsd(min)} – ${formatUsd(max)}`;

export function renderEstimateReport(
  name: string,
  file: string,
  estimate: SuiteEstimate,
  options: EstimateOptions,
): string {
  const c = pc.createColors(options.color);
  const lines = [
    `${c.bold(name)}  ${c.dim(file)}  ${c.cyan("(estimación, sin llamar al modelo)")}`,
  ];

  const table = new Table({
    head: ["Modelo", "Trials", "En caché", "Tokens de entrada", "Costo estimado"],
    style: { head: [], border: [] },
  });
  for (const m of estimate.models) {
    table.push([
      m.model,
      String(m.trials),
      String(m.cached),
      formatInt(m.inputTokens),
      m.minUsd === null ? c.yellow("desconocido") : formatRange(m.minUsd, m.maxUsd),
    ]);
  }
  lines.push(table.toString());
  lines.push(
    c.dim(
      `Total: ${formatRange(estimate.minUsd, estimate.maxUsd)} · mínimo sin salida, máximo con ` +
        `max_tokens de salida, sin prompt caching · precios al ${PRICES_UPDATED}`,
    ),
  );
  if (estimate.judgeCalls > 0) {
    lines.push(
      c.dim(
        `+ ${formatInt(estimate.judgeCalls)} llamada(s) al juez, no incluidas: su entrada depende ` +
          `de las respuestas.`,
      ),
    );
  }
  const unpriced = estimate.models.filter((m) => m.minUsd === null).map((m) => m.model);
  if (unpriced.length > 0) {
    lines.push(c.yellow(`⚠ Sin precio registrado para ${unpriced.join(", ")}.`));
  }
  return lines.join("\n");
}
