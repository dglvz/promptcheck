import type { Assertion } from "../config/schema.js";
import { sumCosts } from "../pricing/cost.js";
import type { SuiteResult, TrialResult } from "../runner/evaluate.js";
import { aggregate } from "../stats/aggregate.js";
import type { CaseStats, ModelStats, SuiteStats } from "../stats/aggregate.js";
import type { RunReport } from "./json.js";
import {
  formatCache,
  formatInt,
  formatPercent,
  formatUsd,
  trialFailureReason,
} from "./terminal.js";

/**
 * Reporte HTML (sección 13): un único archivo autocontenido, sin CDN ni recursos externos.
 *
 * - Resumen de la corrida, tabla por modelo y matriz caso × modelo de cada suite.
 * - Cada trial con su entrada, la respuesta completa y la razón de cada aserción.
 * - Filtros por estado y búsqueda por texto (sin JavaScript se ve todo).
 * - Todo el texto que viene de la suite o del modelo se escapa: una respuesta puede traer HTML.
 *
 * Función pura: recibe el reporte JSON y devuelve el documento.
 */

export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const esc = escapeHtml;

const EXIT_LABELS: Readonly<Record<number, string>> = {
  0: "Todo aprobado",
  1: "Alguna suite no aprobó",
  2: "Error de configuración",
  3: "Tope de gasto alcanzado",
  4: "Error de API no recuperable",
};

/** Valor de una aserción como JSON. Viene del YAML validado, así que siempre es un valor JSON. */
const show = (value: unknown): string => JSON.stringify(value);

/** Resumen de una aserción para leer junto a su razón. */
export function describeAssertion(a: Assertion): string {
  switch (a.type) {
    case "equals":
      return `igual a ${show(a.value)}`;
    case "contains":
    case "not_contains":
      return `${show(a.value)}${a.case_insensitive ? " (sin distinguir mayúsculas)" : ""}`;
    case "regex":
      return `/${a.pattern}/${a.flags ?? ""}`;
    case "max_length":
      return a.chars === undefined
        ? `≤ ${String(a.words)} palabras`
        : `≤ ${String(a.chars)} caracteres`;
    case "json_valid":
      return "JSON válido";
    case "json_schema":
      return "cumple el esquema";
    case "json_path_equals":
      return `${a.path} = ${show(a.value)}`;
    case "latency_below":
      return `< ${String(a.ms)} ms`;
    case "cost_below":
      return `< US$${String(a.usd)}`;
    case "llm_judge":
      return `rúbrica (umbral ${String(a.threshold)}): ${a.rubric}`;
  }
}

type TrialState = "pass" | "fail" | "error" | "skipped";

const stateOf = (t: TrialResult): TrialState =>
  t.status === "skipped"
    ? "skipped"
    : t.status === "error" || t.grades.some((g) => g.error === true)
      ? "error"
      : t.pass
        ? "pass"
        : "fail";

const STATE_LABEL: Readonly<Record<TrialState, string>> = {
  pass: "✔ aprobado",
  fail: "✘ no aprobado",
  error: "⚠ error",
  skipped: "· omitido",
};

function modelRow(m: ModelStats): string {
  const rate =
    m.passRate === null
      ? "—"
      : `<span class="${m.meetsThreshold ? "ok" : "bad"}">${formatPercent(m.passRate)} ${m.meetsThreshold ? "✔" : "✘"}</span>`;
  return `<tr><th scope="row">${esc(m.model)}</th><td>${rate}</td><td>${String(m.passed)}/${String(m.executed)}</td><td>${String(m.flakyCases.length)}</td><td>${String(m.errors)}</td><td>${formatInt(m.tokens.input)} / ${formatInt(m.tokens.output)}</td><td>${esc(formatCache(m.tokens))}</td><td>${esc(formatUsd(m.costUsd))}</td><td>${m.latency === null ? "—" : `${formatInt(m.latency.p50)} / ${formatInt(m.latency.p95)} ms`}</td></tr>`;
}

function matrixCell(cs: CaseStats | undefined): string {
  if (cs === undefined || cs.executed === 0) return `<td class="muted">—</td>`;
  const count = `${String(cs.passed)}/${String(cs.executed)}`;
  if (cs.flaky) return `<td class="warn">${count} ~</td>`;
  return cs.passed === cs.executed
    ? `<td class="ok">${count} ✔</td>`
    : `<td class="bad">${count} ✘</td>`;
}

function caseMatrix(stats: SuiteStats): string {
  const models = stats.models.map((m) => m.model);
  const caseIds = [...new Set(stats.cases.map((c) => c.caseId))];
  const rows = caseIds.map(
    (caseId) =>
      `<tr><th scope="row">${esc(caseId)}</th>${models
        .map((model) =>
          matrixCell(stats.cases.find((c) => c.caseId === caseId && c.model === model)),
        )
        .join("")}</tr>`,
  );
  return `<table class="matrix"><thead><tr><th>Caso</th>${models.map((m) => `<th>${esc(m)}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`;
}

function gradesTable(t: TrialResult): string {
  if (t.grades.length === 0) return "";
  const rows = t.grades.map((g, i) => {
    const a = t.assertions[i];
    const result = g.error === true ? "⚠ no evaluable" : g.pass ? "✔" : "✘";
    const cls = g.error === true ? "warn" : g.pass ? "ok" : "bad";
    const judge =
      g.judge === undefined
        ? ""
        : `<div class="muted">juez ${esc(g.judge.model)} · ${formatInt(g.judge.usage.input)} / ${formatInt(g.judge.usage.output)} tokens · ${esc(formatUsd(g.costUsd ?? null))}</div>`;
    return `<tr><td><code>${esc(a?.type ?? "?")}</code></td><td>${a === undefined ? "" : esc(describeAssertion(a))}</td><td class="${cls}">${result}</td><td>${esc(g.reason)}${judge}</td></tr>`;
  });
  return `<table class="grades"><thead><tr><th>Aserción</th><th>Espera</th><th>Resultado</th><th>Razón</th></tr></thead><tbody>${rows.join("")}</tbody></table>`;
}

function trialBlock(t: TrialResult, flaky: boolean): string {
  const state = stateOf(t);
  const c = t.completion;
  const meta = [
    c === null ? "" : `${formatInt(c.latencyMs)} ms`,
    c === null ? "" : esc(formatUsd(t.costUsd)),
    t.cached ? "caché" : "",
    flaky ? "inestable" : "",
  ].filter(Boolean);
  const search = esc(`${t.caseId} ${t.model}`.toLowerCase());

  const system =
    t.input.system === undefined
      ? ""
      : `<details><summary>System</summary><pre>${esc(t.input.system)}</pre></details>`;
  const response =
    c === null
      ? `<p class="${state === "skipped" ? "muted" : "bad"}">${esc(trialFailureReason(t))}</p>`
      : `<h4>Respuesta <span class="muted">· ${esc(c.model)} · stop_reason ${esc(c.stopReason)} · tokens ${formatInt(c.usage.input)} / ${formatInt(c.usage.output)} · caché ${esc(formatCache(c.usage))}</span></h4><pre>${esc(c.text)}</pre>`;
  const stop = t.stopIssue === undefined ? "" : `<p class="warn">${esc(t.stopIssue)}</p>`;

  return `<details class="trial" data-state="${state}" data-flaky="${String(flaky)}" data-cached="${String(t.cached)}" data-search="${search}"><summary><span class="state ${state}">${STATE_LABEL[state]}</span> <strong>${esc(t.caseId)}</strong> · ${esc(t.model)} · trial ${String(t.trial)}${meta.length > 0 ? ` <span class="muted">· ${meta.join(" · ")}</span>` : ""}</summary><div class="body"><h4>Entrada</h4>${system}<pre>${esc(t.input.user)}</pre>${response}${stop}${gradesTable(t)}</div></details>`;
}

function suiteVerdict(suite: SuiteResult, stats: SuiteStats): string {
  if (suite.aborted) {
    return `<p class="verdict bad">✘ Corrida detenida: [${esc(suite.aborted.kind)}] ${esc(suite.aborted.message)}</p>`;
  }
  if (suite.budgetStopped) {
    return `<p class="verdict bad">✘ Tope de gasto alcanzado: ${esc(formatUsd(suite.budgetStopped.spentUsd))} gastados de ${esc(formatUsd(suite.budgetStopped.limitUsd))}. Reporte parcial.</p>`;
  }
  if (stats.pass) return `<p class="verdict ok">✔ Suite aprobada</p>`;
  const below = stats.models.filter((m) => !m.meetsThreshold).map((m) => m.model);
  return `<p class="verdict bad">✘ Suite no aprobada: bajo el umbral en ${esc(below.join(", "))}</p>`;
}

function suiteSection(suite: SuiteResult, stats: SuiteStats, index: number): string {
  const flaky = new Set(
    stats.cases.filter((c) => c.flaky).map((c) => `${c.caseId}\u0000${c.model}`),
  );
  const judge =
    stats.judge === null
      ? ""
      : `<p class="muted">Juez (${esc(stats.judge.models.join(", "))}): ${String(stats.judge.calls)} evaluación(es) · tokens ${formatInt(stats.judge.tokens.input)} / ${formatInt(stats.judge.tokens.output)} · costo ${esc(formatUsd(stats.judge.costUsd))}</p>`;
  const trials = suite.results
    .map((t) => trialBlock(t, flaky.has(`${t.caseId}\u0000${t.model}`)))
    .join("\n");
  return `<section class="suite" id="suite-${String(index)}">
<h2>${esc(suite.name)} <span class="muted">${esc(suite.file)}</span></h2>
${suiteVerdict(suite, stats)}
<table class="models"><thead><tr><th>Modelo</th><th>Aprobación</th><th>Trials</th><th>Inestables</th><th>Errores</th><th>Tokens (ent/sal)</th><th>Caché (lect/escr)</th><th>Costo</th><th>Latencia p50/p95</th></tr></thead><tbody>${stats.models.map(modelRow).join("")}</tbody></table>
<p class="muted">Umbral de aprobación: ${formatPercent(suite.thresholds.pass_rate)} · costo de la suite ${esc(formatUsd(stats.costUsd))}</p>
${judge}
${stats.models.length > 1 ? `<h3>Resultados por caso</h3>${caseMatrix(stats)}` : ""}
<h3>Trials</h3>
<div class="trials">
${trials}
</div>
</section>`;
}

const CSS = `
:root{color-scheme:light dark;--bg:#fff;--fg:#1b1d21;--muted:#646b75;--line:#dde1e6;--panel:#f6f7f9;--ok:#17803d;--bad:#c0262d;--warn:#a15c00}
@media (prefers-color-scheme:dark){:root{--bg:#121416;--fg:#e6e8eb;--muted:#9aa2ad;--line:#2b3036;--panel:#1a1d21;--ok:#4cc27a;--bad:#ff6b6b;--warn:#f0b04a}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1120px;margin:0 auto;padding:32px 20px 64px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:18px;margin:40px 0 8px}h3{font-size:15px;margin:24px 0 8px}h4{font-size:13px;margin:14px 0 6px}
.muted{color:var(--muted);font-weight:400}.ok{color:var(--ok)}.bad{color:var(--bad)}.warn{color:var(--warn)}
.verdict{font-weight:600;margin:4px 0 12px}
table{border-collapse:collapse;width:100%;font-size:13px;margin:8px 0;font-variant-numeric:tabular-nums}
th,td{border-bottom:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}thead th{color:var(--muted);font-weight:500}
.matrix td{white-space:nowrap}
.toolbar{position:sticky;top:0;background:var(--bg);border-bottom:1px solid var(--line);padding:10px 0;display:flex;flex-wrap:wrap;gap:6px;align-items:center;z-index:1}
.toolbar button{font:inherit;font-size:13px;border:1px solid var(--line);background:var(--panel);color:var(--fg);border-radius:6px;padding:4px 10px;cursor:pointer}
.toolbar button[aria-pressed=true]{border-color:var(--fg)}
.toolbar input{font:inherit;font-size:13px;border:1px solid var(--line);background:var(--bg);color:var(--fg);border-radius:6px;padding:4px 8px;margin-left:auto;min-width:220px}
.trial{border:1px solid var(--line);border-radius:8px;margin:6px 0;background:var(--panel)}
.trial>summary{cursor:pointer;padding:8px 12px;list-style-position:inside}
.trial .body{padding:0 12px 12px}
.state{display:inline-block;min-width:110px;font-weight:600}.state.pass{color:var(--ok)}.state.fail{color:var(--bad)}.state.error{color:var(--warn)}.state.skipped{color:var(--muted)}
pre{white-space:pre-wrap;word-break:break-word;background:var(--bg);border:1px solid var(--line);border-radius:6px;padding:10px;margin:4px 0;font:12.5px/1.45 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;max-height:420px;overflow:auto}
code{font:12.5px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.empty{display:none;color:var(--muted);padding:8px 0}
`;

const SCRIPT = `
(function(){
  var filter="all";var query="";
  var trials=[].slice.call(document.querySelectorAll(".trial"));
  var buttons=[].slice.call(document.querySelectorAll("[data-filter]"));
  var empty=document.getElementById("empty");
  function matches(t){
    var s=t.dataset;
    if(query&&s.search.indexOf(query)<0)return false;
    if(filter==="failed")return s.state!=="pass";
    if(filter==="flaky")return s.flaky==="true";
    if(filter==="cached")return s.cached==="true";
    return filter==="all"||s.state===filter;
  }
  function apply(){
    var shown=0;
    trials.forEach(function(t){var ok=matches(t);t.hidden=!ok;if(ok)shown++;});
    empty.style.display=shown===0?"block":"none";
  }
  buttons.forEach(function(b){b.addEventListener("click",function(){
    filter=b.dataset.filter;
    buttons.forEach(function(o){o.setAttribute("aria-pressed",String(o===b));});
    apply();
  });});
  document.getElementById("search").addEventListener("input",function(e){query=e.target.value.trim().toLowerCase();apply();});
})();
`;

const FILTERS: readonly [string, string][] = [
  ["all", "Todos"],
  ["failed", "No aprobados"],
  ["flaky", "Inestables"],
  ["error", "Errores"],
  ["pass", "Aprobados"],
  ["skipped", "Omitidos"],
  ["cached", "De caché"],
];

export function renderHtmlReport(report: RunReport): string {
  const suites = report.suites.map((suite) => ({ suite, stats: aggregate(suite) }));
  const total = sumCosts(suites.map((s) => s.stats.costUsd));
  const exit = EXIT_LABELS[report.exitCode] ?? `Código ${String(report.exitCode)}`;
  const exitClass = report.exitCode === 0 ? "ok" : "bad";
  const toolbar = `<div class="toolbar" role="toolbar" aria-label="Filtrar trials">${FILTERS.map(
    ([key, label]) =>
      `<button type="button" data-filter="${key}" aria-pressed="${String(key === "all")}">${label}</button>`,
  ).join(
    "",
  )}<input id="search" type="search" placeholder="Buscar caso o modelo" aria-label="Buscar caso o modelo"></div>`;

  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>promptcheck · ${esc(report.suites.map((s) => s.name).join(", ") || "corrida")}</title>
<style>${CSS}</style>
</head>
<body>
<main>
<h1>Reporte de promptcheck</h1>
<p class="muted">${esc(report.startedAt)} · promptcheck ${esc(report.tool.version)} · ${String(report.suites.length)} suite(s) · costo ${esc(formatUsd(total))} · precios al ${esc(report.pricesUpdated)}</p>
<p class="verdict ${exitClass}">${esc(exit)} (código de salida ${String(report.exitCode)})</p>
<p class="muted">Este archivo contiene los prompts y las respuestas completos: no lo compartas ni lo versiones si incluyen datos sensibles.</p>
${toolbar}
<p id="empty" class="empty">Ningún trial coincide con el filtro.</p>
${suites.map(({ suite, stats }, i) => suiteSection(suite, stats, i)).join("\n")}
</main>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
