import { costOf } from "../pricing/cost.js";
import type { Trial } from "../planner/plan.js";
import type { Usage } from "../providers/provider.js";

/**
 * Estimación de `--dry-run` (sección 9). Función pura: recibe los tokens ya contados.
 *
 * - Entrada: los tokens que devolvió `countTokens` para cada petición.
 * - Salida: entre 0 (mínimo) y `max_tokens` (máximo), que es la cota que pone la API.
 * - Sin prompt caching: con caché la entrada real puede salir más barata que el mínimo.
 * - Un trial con respuesta en la caché de respuestas no cuesta nada.
 * - Las llamadas al juez se cuentan pero no se estiman: su entrada incluye la respuesta.
 */

export interface TrialEstimate {
  trial: Trial;
  /** La respuesta ya está en la caché de respuestas: no se llamaría a la API. */
  cached: boolean;
  /** Tokens de entrada contados; `null` si está en caché (no hizo falta contarlos). */
  inputTokens: number | null;
}

export interface ModelEstimate {
  model: string;
  trials: number;
  cached: number;
  inputTokens: number;
  /** `null` si el modelo no tiene precio conocido. */
  minUsd: number | null;
  maxUsd: number | null;
}

export interface SuiteEstimate {
  models: ModelEstimate[];
  /** Llamadas al juez que haría la corrida (una por aserción `llm_judge` de cada trial). */
  judgeCalls: number;
  minUsd: number | null;
  maxUsd: number | null;
}

const usage = (input: number, output: number): Usage => ({
  input,
  output,
  cacheRead: 0,
  cacheWrite: 0,
});

/** Costo mínimo (sin salida) y máximo (salida = `max_tokens`) de una petición. */
export function requestRange(
  model: string,
  inputTokens: number,
  maxTokens: number,
): { minUsd: number; maxUsd: number } | null {
  const min = costOf(model, usage(inputTokens, 0));
  const max = costOf(model, usage(inputTokens, maxTokens));
  return min === null || max === null ? null : { minUsd: min, maxUsd: max };
}

const add = (a: number | null, b: number | null): number | null =>
  a === null || b === null ? null : a + b;

export function summarizeEstimate(estimates: readonly TrialEstimate[]): SuiteEstimate {
  const byModel = new Map<string, ModelEstimate>();
  let judgeCalls = 0;

  for (const e of estimates) {
    const { trial } = e;
    judgeCalls += trial.assertions.filter((a) => a.type === "llm_judge").length;

    let m = byModel.get(trial.modelLabel);
    if (m === undefined) {
      m = { model: trial.modelLabel, trials: 0, cached: 0, inputTokens: 0, minUsd: 0, maxUsd: 0 };
      byModel.set(trial.modelLabel, m);
    }
    m.trials++;
    if (e.cached || e.inputTokens === null) {
      m.cached++;
      continue;
    }
    m.inputTokens += e.inputTokens;
    // Se cobra por el id del modelo (la etiqueta puede llevar `@effort`).
    const range = requestRange(trial.model.id, e.inputTokens, trial.request.maxTokens);
    m.minUsd = add(m.minUsd, range?.minUsd ?? null);
    m.maxUsd = add(m.maxUsd, range?.maxUsd ?? null);
  }

  const models = [...byModel.values()];
  return {
    models,
    judgeCalls,
    minUsd: models.reduce<number | null>((s, m) => add(s, m.minUsd), 0),
    maxUsd: models.reduce<number | null>((s, m) => add(s, m.maxUsd), 0),
  };
}
